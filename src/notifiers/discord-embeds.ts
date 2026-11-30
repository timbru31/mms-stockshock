import { format, parseISO } from "date-fns";
import type { APIEmbedField } from "discord.js";
import { EmbedBuilder } from "discord.js";
import { version } from "../../package.json";
import type { CofrProductAggregate } from "../models/api/product-aggregate";
import type { Store } from "../models/stores/store";
import type { ProductHelper } from "../utils/product-helper";
import { isNonEmpty, isNonZero } from "../utils/utils";

export interface EmbedSettings {
  showMagicianLink: boolean;
  showCookiesAmount: boolean;
  showThumbnails: boolean;
  noCookieEmoji: string | undefined;
  shoppingCartAlerts: boolean;
  checkOnlineStatus: boolean;
  checkInAssortment: boolean;
}

export class DiscordEmbedFactory {
  private readonly zero = 0;

  constructor(
    private readonly store: Store,
    private readonly productHelper: ProductHelper,
    private readonly replacements: Map<string, string>,
    private readonly settings: EmbedSettings,
  ) {}

  createStockEmbed(item: CofrProductAggregate, productId: string, cookiesAmount?: number): EmbedBuilder {
    const embed = this.createEmbed(item);
    const price = item.cofrPriceFeature?.price?.amount ?? "0";
    const currency = item.cofrPriceFeature?.currency ?? "𑿠";
    embed.addFields([
      {
        name: "ProductID",
        value: productId,
        inline: true,
      },
      {
        name: "Price",
        value: `${price} ${currency}`,
        inline: true,
      },
    ]);
    if (this.settings.showMagicianLink) {
      embed.addFields([
        {
          name: "Magician",
          value: this.productHelper.getProductURL(item, this.store, this.replacements, true),
        },
      ]);
    }
    if (this.settings.showCookiesAmount) {
      embed.addFields([
        {
          name: "Cookies",
          value: isNonZero(cookiesAmount) ? `${cookiesAmount} 🍪` : (this.settings.noCookieEmoji ?? "👎"),
          inline: true,
        },
      ]);
    }
    embed.addFields([
      {
        name: "Availability State",
        value: item.cofrDeliveryFeature?.delivery?.deliveryStatus ?? "UNKNOWN",
        inline: true,
      },
    ]);

    this.addAuthor(embed, item);
    this.addDeliveryField(embed, item);
    return embed;
  }

  // Returns false if the alert should not be sent at all
  applyAvailability(embed: EmbedBuilder, item: CofrProductAggregate): boolean {
    const { checkOnlineStatus, checkInAssortment } = this.settings;
    if (this.productHelper.isProductBuyable(item, checkOnlineStatus, checkInAssortment)) {
      embed.setDescription("🟢 Item **available**");
      embed.setColor("#7ab05e");
    } else if (this.productHelper.canProductBeAddedToBasket(item, checkOnlineStatus, checkInAssortment)) {
      if (!this.settings.shoppingCartAlerts) {
        return false;
      }
      embed.setDescription("🛒 Item **can be added to basket**");
      embed.setColor("#60696f");
    } else {
      embed.setDescription("🟡 Item for **basket parker**");
      embed.setColor("#fcca62");
    }
    return true;
  }

  createPriceChange(item: CofrProductAggregate, productId: string, oldPrice?: number): { embed: EmbedBuilder; message: string } {
    const embed = this.createEmbed(item);
    const currency = item.cofrPriceFeature?.currency ?? "𑿠";
    const newPrice = item.cofrPriceFeature?.price?.amount ?? this.zero;
    const delta = isNonZero(oldPrice) ? newPrice - oldPrice : newPrice;
    const percentageFactor = 100;
    const precision = 2;
    const deltaPercentage = isNonZero(oldPrice) ? ((newPrice - oldPrice) / oldPrice) * percentageFactor : percentageFactor;

    const fields: APIEmbedField[] = [
      { name: "ProductID", value: productId },
      {
        name: "Old Price",
        value: isNonZero(oldPrice) ? `${oldPrice} ${currency}` : "New product! 😉",
        inline: true,
      },
      {
        name: "New Price",
        value: `${newPrice} ${currency}`,
        inline: true,
      },
      {
        name: "Store",
        value: this.store.getName(),
        inline: true,
      },
    ];
    embed.addFields(fields);

    if (isNonZero(oldPrice)) {
      fields.push({
        name: "Delta",
        value: `${delta.toFixed(precision)} ${currency} (${deltaPercentage.toFixed(precision)}%)`,
        inline: true,
      });
    }

    const emoji = isNonZero(oldPrice) ? this.getDirectionEmoji(delta) : "🚨";
    embed.setDescription(isNonZero(oldPrice) ? `${emoji} Price change` : `${emoji} New product detected`);
    embed.setColor(delta > this.zero ? "#c31515" : "#7ab05e");

    const productName = item.cofrCoreFeature?.productName ?? "(No title yet)";
    const message = isNonZero(oldPrice)
      ? `${emoji} ${productName} [${productId}] changed the price from ${oldPrice} ${currency} to ${newPrice} ${currency} (${deltaPercentage.toFixed(precision)}%)`
      : `${emoji} ${productName} [${productId}] has been added!`;
    return { embed, message };
  }

  private getDirectionEmoji(delta: number): string {
    return delta > this.zero ? "⏫" : "⏬";
  }

  private addAuthor(embed: EmbedBuilder, item: CofrProductAggregate): void {
    if (this.settings.showThumbnails) {
      embed.setAuthor({
        name: this.store.getName(),
        iconURL: this.store.thumbnail,
        url: this.productHelper.getProductURL(item, this.store, this.replacements),
      });
    }
  }

  private addDeliveryField(embed: EmbedBuilder, item: CofrProductAggregate): void {
    const fulfillmentTime = item.cofrDeliveryFeature?.delivery?.fulfillmentTime;
    if (isNonEmpty(fulfillmentTime?.earliest) && isNonEmpty(fulfillmentTime.latest)) {
      embed.addFields([
        {
          name: "Delivery",
          value: `${format(parseISO(fulfillmentTime.earliest), "dd.MM.yyyy")} - ${format(parseISO(fulfillmentTime.latest), "dd.MM.yyyy")}`,
        },
      ]);
    }
  }

  private createEmbed(item: CofrProductAggregate): EmbedBuilder {
    const embed = new EmbedBuilder().setTimestamp();
    embed.setFooter({
      text: `Stockshock v${version} • Links may be affiliate links`,
    });
    if (!item.productId) {
      return embed;
    }
    if (isNonEmpty(item.cofrMediaAssetsFeature?.productMainImage?.imageId)) {
      embed.setThumbnail(
        `https://assets.mmsrg.com/isr/166325/c1/-/${item.cofrMediaAssetsFeature.productMainImage.imageId}/mobile_200_200.png`,
      );
    }

    const url = this.productHelper.getProductURL(item, this.store, this.replacements);
    embed.setTitle(item.cofrCoreFeature?.productName ?? url);
    embed.setURL(url);
    return embed;
  }
}
