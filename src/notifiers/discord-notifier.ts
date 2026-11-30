import type { TextChannel } from "discord.js";
import { ActivityType, ChannelType, Client } from "discord.js";
import type { Logger } from "winston";
import type { CofrProductAggregate } from "../models/api/product-aggregate";
import type { Product } from "../models/api/product";
import type { Notifier } from "../models/notifier";
import type { StoreConfiguration } from "../models/stores/config-model";
import type { Store } from "../models/stores/store";
import { ProductHelper } from "../utils/product-helper";
import { DiscordEmbedFactory, type EmbedSettings } from "./discord-embeds";
import { decorateMessageWithRoles } from "./discord-message";
import { isNonEmpty, noop } from "../utils/utils";

export class DiscordNotifier implements Notifier {
  discordBotReady = false;
  private discordBot: Client | undefined;
  private stockChannel: TextChannel | undefined;
  private readonly stockRegexChannel = new Map<RegExp, TextChannel[]>();
  private stockRolePing: string | undefined;
  private readonly stockRegexRolePing = new Map<RegExp, string[]>();
  private cookieChannel: TextChannel | undefined;
  private cookieRolePing: string | undefined;
  private adminChannel: TextChannel | undefined;
  private adminRolePing: string | undefined;
  private priceChangeChannel: TextChannel | undefined;
  private priceChangeRolePing: string | undefined;
  private readonly announceCookies: boolean = true;
  private readonly store: Store;
  private readonly logger: Logger;
  private readonly productHelper = new ProductHelper();
  private readonly replacements = new Map<string, string>();
  private readonly embedSettings: EmbedSettings;
  private readonly embeds: DiscordEmbedFactory;
  private readonly discordBotTimeout = 10_000;

  constructor(store: Store, storeConfig: StoreConfiguration, logger: Logger) {
    this.store = store;
    // oxlint-disable-next-line no-void
    void this.setupDiscordBot(storeConfig);
    setTimeout(() => {
      this.discordBotReady = true;
    }, this.discordBotTimeout);

    this.announceCookies = storeConfig.announce_cookies ?? true;
    this.embedSettings = {
      showMagicianLink: storeConfig.show_magician_link ?? true,
      showCookiesAmount: storeConfig.show_cookies_amount ?? true,
      showThumbnails: storeConfig.show_thumbnails ?? false,
      noCookieEmoji: undefined,
      shoppingCartAlerts: storeConfig.shopping_cart_alerts ?? true,
      checkOnlineStatus: storeConfig.check_online_status ?? false,
      checkInAssortment: storeConfig.check_in_assortment ?? true,
    };
    this.embeds = new DiscordEmbedFactory(store, this.productHelper, this.replacements, this.embedSettings);

    this.logger = logger;

    if (storeConfig.id_replacements) {
      const key = 0;
      const value = 1;
      for (const pair of storeConfig.id_replacements) {
        const id = pair[key];
        const url = pair[value];
        this.replacements.set(id, url);
      }
    }
  }

  async notifyAdmin(message: string): Promise<void> {
    if (this.adminChannel) {
      const storeName = ` [${this.store.getName()}]`;

      const storeEnrichedMessage = [message.slice(0, 2), storeName, message.slice(2)].join("");
      const decoratedMessage = decorateMessageWithRoles(storeEnrichedMessage, this.adminRolePing);
      try {
        await this.adminChannel.send(decoratedMessage);
      } catch (error: unknown) {
        this.logger.error("Error sending message, error: %O", error);
      }
    }
  }

  async notifyRateLimit(seconds?: number): Promise<void> {
    const fiveMinutesInSeconds = 300;
    if (this.adminChannel && seconds !== undefined && seconds > fiveMinutesInSeconds) {
      const precision = 2;
      const minutesFactor = 60;
      const message = decorateMessageWithRoles(
        `💤 [${this.store.getName()}] Too many requests, we need to pause ${(seconds / minutesFactor).toFixed(precision)} minutes... 😴`,
        this.adminRolePing,
      );
      try {
        await this.adminChannel.send(message);
      } catch (error: unknown) {
        this.logger.error("Error sending message, error: %O", error);
      }
    }
  }

  async notifyCookies(product?: Product, cookies?: string[]): Promise<void> {
    if (product && cookies) {
      let rawMessage = `🍪 ${cookies.length} basket cookies were made for **${product.id}**, **${product.title ?? ""}** for ${this.store.getName()}`;
      if (this.announceCookies) {
        rawMessage += `:\n\`${cookies.map((cookie) => `${this.store.baseUrl}?cookie=${cookie}`).join("\n")}\`\n`;
      }
      const message = decorateMessageWithRoles(rawMessage, this.cookieRolePing);
      if (this.cookieChannel) {
        try {
          await this.cookieChannel.send(message);
        } catch (error: unknown) {
          this.logger.error("Error sending message, error: %O", error);
        }
      }
    }
  }

  async notifyStock(item?: CofrProductAggregate, cookiesAmount?: number): Promise<void> {
    if (!isNonEmpty(item?.productId)) {
      return;
    }

    const embed = this.embeds.createStockEmbed(item, item.productId, cookiesAmount);
    if (!this.embeds.applyAvailability(embed, item)) {
      return;
    }

    const stockChannelsForItem = this.getChannelsForTitle(item.cofrCoreFeature?.productName ?? "");
    for (const stockChannelForItem of stockChannelsForItem) {
      if (stockChannelForItem) {
        try {
          await stockChannelForItem.send({
            embeds: [embed],
            content: decorateMessageWithRoles(
              `**[${this.store.getShortName()}]** ${item.cofrCoreFeature?.productName ?? ""} now in stock!`,
              await this.getRolePingsForTitle(item.cofrCoreFeature?.productName ?? "", stockChannelForItem),
            ),
          });
        } catch (error: unknown) {
          this.logger.error("Error sending message, error: %O", error);
        }
      }
    }
  }

  async notifyPriceChange(item?: CofrProductAggregate, oldPrice?: number): Promise<void> {
    if (isNonEmpty(item?.productId)) {
      const { embed, message } = this.embeds.createPriceChange(item, item.productId, oldPrice);

      if (this.priceChangeChannel) {
        try {
          await this.priceChangeChannel.send({
            embeds: [embed],
            content: decorateMessageWithRoles(message, this.priceChangeRolePing),
          });
        } catch (error: unknown) {
          this.logger.error("Error sending message, error: %O", error);
        }
      }
    }
  }

  shutdown(): void {
    noop();
  }

  private async setupDiscordBot(storeConfig: StoreConfiguration): Promise<void> {
    this.discordBot = new Client({
      intents: [],
    });
    await this.discordBot.login(storeConfig.discord_bot_token);
    // oxlint-disable-next-line no-void
    this.discordBot.once("clientReady", () => void this.setupChannelsAndRoles(storeConfig));

    this.discordBot.on("rateLimit", (error: unknown) => {
      this.logger.error("Discord API error (rateLimit), %O", error);
    });
    this.discordBot.on("error", (error: unknown) => {
      this.logger.error("Discord API error (error), %O", error);
    });
    this.discordBot.on("shardError", (error: unknown) => {
      this.logger.error("Discord API error (shardError), %O", error);
    });
  }

  private async setupChannelsAndRoles(storeConfig: StoreConfiguration): Promise<void> {
    this.logger.info("👌 Discord bot integration ready");
    this.discordBotReady = true;
    this.discordBot?.user?.setStatus("online");
    this.discordBot?.user?.setActivity({
      name: storeConfig.discord_activity_message ?? "eating your cookies. 🍪",
      type: ActivityType.Playing,
    });

    this.stockChannel = await this.fetchTextChannel(storeConfig.stock_discord_channel ?? storeConfig.discord_channel);
    this.setupRegexChannels(storeConfig);
    this.setupStockRolePings(storeConfig);

    this.cookieChannel = await this.fetchTextChannel(storeConfig.cookie_discord_channel ?? storeConfig.discord_channel);
    this.cookieRolePing = this.emptyToUndefined(storeConfig.cookie_discord_role_ping ?? storeConfig.discord_role_ping);

    this.adminChannel = await this.fetchTextChannel(storeConfig.admin_discord_channel ?? storeConfig.discord_channel);
    this.adminRolePing = this.emptyToUndefined(storeConfig.admin_discord_role_ping ?? storeConfig.discord_role_ping);

    this.priceChangeChannel = await this.fetchTextChannel(storeConfig.price_change_discord_channel ?? storeConfig.discord_channel);
    this.priceChangeRolePing = this.emptyToUndefined(storeConfig.price_change_discord_role_ping ?? storeConfig.discord_role_ping);

    this.embedSettings.noCookieEmoji = storeConfig.discord_nocookie_emoji;
  }

  private setupRegexChannels(storeConfig: StoreConfiguration): void {
    const key = 0;
    const value = 1;
    if (storeConfig.stock_discord_regex_channel) {
      // oxlint-disable-next-line no-void
      void storeConfig.stock_discord_regex_channel.map(async (pair) => {
        const regexpStr = pair[key];
        const channelIds = pair[value].split(",");
        const tempChannels: TextChannel[] = [];
        for (const channelId of channelIds) {
          const tempChannel = await this.fetchTextChannel(channelId);
          if (tempChannel) {
            tempChannels.push(tempChannel);
          }
        }
        const regexp = new RegExp(regexpStr, "iu");
        this.stockRegexChannel.set(regexp, tempChannels);
      });
    }
  }

  private setupStockRolePings(storeConfig: StoreConfiguration): void {
    const key = 0;
    const value = 1;
    this.stockRolePing = this.emptyToUndefined(storeConfig.stock_discord_role_ping ?? storeConfig.discord_role_ping);
    if (storeConfig.stock_discord_regex_role_ping) {
      for (const pair of storeConfig.stock_discord_regex_role_ping) {
        const regexpStr = pair[key];
        const roleId = pair[value].split(",");
        const regexp = new RegExp(regexpStr, "iu");
        this.stockRegexRolePing.set(regexp, roleId);
      }
    }
  }

  private async fetchTextChannel(channelId: string | undefined): Promise<TextChannel | undefined> {
    if (!isNonEmpty(channelId)) {
      return undefined;
    }
    const tempChannel = await this.discordBot?.channels.fetch(channelId);
    return tempChannel?.type === ChannelType.GuildText ? tempChannel : undefined;
  }

  private emptyToUndefined(value: string | undefined): string | undefined {
    return value === "" ? undefined : value;
  }

  private async getRolePingsForTitle(title: string, stockChannel: TextChannel): Promise<string[] | undefined> {
    if (this.stockRegexRolePing.size === 0) {
      return this.stockRolePing?.split(",");
    }

    let threshold = 1;
    const rolePings: string[] = [];
    for (const [regexp, ids] of this.stockRegexRolePing.entries()) {
      if (!regexp.test(title)) {
        continue;
      }
      for (const id of ids) {
        if (!(await stockChannel.guild.roles.fetch(id))) {
          continue;
        }
        // In case we have the wildcard role active, increase the threshold for the fallback
        if (regexp.source === ".*") {
          threshold += 1;
        }
        rolePings.push(id);
      }
    }
    if (rolePings.length < threshold) {
      return [...rolePings, ...(this.stockRolePing?.split(",") ?? [])];
    }
    return rolePings;
  }

  private getChannelsForTitle(title: string): (TextChannel | undefined)[] {
    if (this.stockRegexChannel.size > 0) {
      for (const [regexp, channel] of this.stockRegexChannel.entries()) {
        if (regexp.test(title)) {
          return channel;
        }
      }
    }
    return [this.stockChannel];
  }
}
