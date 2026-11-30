import type { Logger } from "winston";
import { BasketAdder } from "./cookies/basket-adder";
import { BrowserManager } from "./core/browser-manager";
import { CooldownManager } from "./core/cooldown-manager";
import type { DatabaseConnection } from "./databases/database-connection";
import { DynamoDBStore } from "./databases/dynamodb-store";
import type { Product } from "./models/api/product";
import type { CliArguments } from "./models/cli";
import type { Notifier } from "./models/notifier";
import type { StoreConfiguration } from "./models/stores/config-model";
import type { Store } from "./models/stores/store";
import { DiscordNotifier, LoggerNotifier, TelegramNotifier, WebSocketNotifier } from "./notifiers";
import { CategoryChecker } from "./stock-checkers/category-checker";
import { SearchChecker } from "./stock-checkers/search-checker";
import { WishlistChecker } from "./stock-checkers/wishlist-checker";
import { notifyAdmins, reLaunchIfRequired, reLoginIfRequired } from "./core/lifecycle";
import { getStoreAndStoreConfig } from "./utils/cli-helper";
import { createLogger, isNonEmpty, loadConfig, sleep } from "./utils/utils";

interface Runtime {
  store: Store;
  storeConfig: StoreConfiguration;
  args: CliArguments;
  logger: Logger;
  notifiers: Notifier[];
  browserManager: BrowserManager;
  cooldownManager: CooldownManager;
  wishlistChecker: WishlistChecker;
  categoryChecker: CategoryChecker;
  searchChecker: SearchChecker;
  basketAdder: BasketAdder;
}

const categoryRaceTimeout = 10_000;
const wishlistRaceTimeout = 60_000;
const loginRaceTimeout = 30_000;

async function createNotifiers(store: Store, storeConfig: StoreConfiguration, logger: Logger): Promise<Notifier[]> {
  const notifiers: Notifier[] = [new LoggerNotifier(store, storeConfig, logger)];
  if (isNonEmpty(storeConfig.discord_bot_token)) {
    const discordNotifier = new DiscordNotifier(store, storeConfig, logger);
    notifiers.push(discordNotifier);

    const discordSleepTime = 500;
    while (!discordNotifier.discordBotReady) {
      logger.info("💤 Delaying start until Discord bot is ready");
      await sleep(discordSleepTime);
    }
  }

  if (storeConfig.use_websocket === true) {
    const webSocketNotifier = new WebSocketNotifier(storeConfig, logger);
    notifiers.push(webSocketNotifier);
  }

  if (isNonEmpty(storeConfig.telegram_channel_id) && isNonEmpty(storeConfig.telegram_bot_api_key)) {
    const telegramNotifier = new TelegramNotifier(store, storeConfig, logger);
    notifiers.push(telegramNotifier);
  }
  return notifiers;
}

async function createRuntime(): Promise<Runtime | undefined> {
  const logger = createLogger();
  const configFile = await loadConfig(logger);
  if (!configFile) {
    return undefined;
  }

  const { store, storeConfig, args } = await getStoreAndStoreConfig(configFile);

  if ((storeConfig.proxy_urls?.length ?? 0) > 0 && isNonEmpty(storeConfig.proxy_url)) {
    throw new Error("Can't use proxy_url and proxy_urls together, choose one!");
  }

  const cooldownManager = new CooldownManager(storeConfig);
  cooldownManager.cleanupCooldowns();

  let cookieStore: DatabaseConnection | undefined;
  if (isNonEmpty(storeConfig.dynamo_db_region) && isNonEmpty(storeConfig.dynamo_db_table_name)) {
    cookieStore = new DynamoDBStore(store, storeConfig);
  }

  const notifiers = await createNotifiers(store, storeConfig, logger);
  const browserManager = new BrowserManager(store, storeConfig, logger, notifiers);
  return {
    store,
    storeConfig,
    args,
    logger,
    notifiers,
    browserManager,
    cooldownManager,
    wishlistChecker: new WishlistChecker(store, storeConfig, logger, browserManager, cooldownManager, notifiers, cookieStore),
    categoryChecker: new CategoryChecker(store, storeConfig, logger, browserManager, cooldownManager, notifiers, cookieStore),
    searchChecker: new SearchChecker(store, storeConfig, logger, browserManager, cooldownManager, notifiers, cookieStore),
    basketAdder: new BasketAdder(store, storeConfig, logger, browserManager, cooldownManager, notifiers, cookieStore),
  };
}

function registerProcessHandlers(runtime: Runtime, state: { shouldRun: boolean }): void {
  const { logger, notifiers, cooldownManager, browserManager } = runtime;
  for (const evt of ["unhandledRejection", "uncaughtException"]) {
    process.on(evt, (reason, promise) => {
      logger.error("⚡️ Unhandled Rejection at: %O", promise);
      logger.error("⚡️ Unhandled Rejection reason: %O", reason);
      process.kill(process.pid, "SIGINT");
    });
  }

  for (const evt of ["SIGINT", "SIGTERM"]) {
    process.on(evt, () => {
      // oxlint-disable-next-line no-console
      console.log("👋 Shutting down...");
      for (const notifier of notifiers) {
        notifier.shutdown();
      }
      cooldownManager.saveCooldowns();
      // oxlint-disable-next-line no-void
      void browserManager.shutdown();
      state.shouldRun = false;
      const failure = 1;
      process.exit(failure);
    });
  }
}

async function checkWishlists(runtime: Runtime): Promise<void> {
  const { storeConfig, browserManager, args, notifiers, logger, wishlistChecker, basketAdder } = runtime;
  for (const [email, password] of storeConfig.accounts) {
    if (storeConfig.accounts.length > 1) {
      browserManager.reLoginRequired = true;
    }
    logger.info(`💌 Checking wishlist items for account ${email}`);
    try {
      await Promise.race([
        reLoginIfRequired(browserManager, args, email, password, notifiers, logger, storeConfig.use_new_login ?? false),
        sleep(loginRaceTimeout),
      ]);
    } catch (error: unknown) {
      await notifyAdmins(notifiers, `⚡️ Boop, I'm alive but checking wishlist for ${email} errored`, error);
      continue;
    }
    const basketProducts = await Promise.race([wishlistChecker.checkWishlist(), sleep(wishlistRaceTimeout, new Map<string, Product>())]);
    basketAdder.addNewProducts(basketProducts);
  }
}

async function checkCategories(runtime: Runtime): Promise<void> {
  const { storeConfig, store, browserManager, args, notifiers, logger, categoryChecker, basketAdder } = runtime;
  if ((storeConfig.categories?.length ?? 0) > 0) {
    if (storeConfig.accounts.length > 1) {
      await reLaunchIfRequired(browserManager, args, logger, notifiers, true);
    }
    for (const categoryId of storeConfig.categories ?? []) {
      await reLaunchIfRequired(browserManager, args, logger, notifiers);
      logger.info(`📄 Checking category ${categoryId}`);
      await sleep(store.getSleepTime());
      const basketProducts = await Promise.race([
        categoryChecker.checkCategory(categoryId, storeConfig.category_regex),
        sleep(categoryRaceTimeout, new Map<string, Product>()),
      ]);
      basketAdder.addNewProducts(basketProducts);
    }
  }
}

async function checkSearches(runtime: Runtime): Promise<void> {
  const { storeConfig, store, browserManager, args, notifiers, logger, searchChecker, basketAdder } = runtime;
  if ((storeConfig.searches?.length ?? 0) > 0) {
    if (storeConfig.accounts.length > 1) {
      await reLaunchIfRequired(browserManager, args, logger, notifiers, true);
    }
    for (const search of storeConfig.searches ?? []) {
      await reLaunchIfRequired(browserManager, args, logger, notifiers);
      logger.info(`📄 Checking search "${search}"`);
      await sleep(store.getSleepTime());
      const basketProducts = await Promise.race([
        searchChecker.checkSearch(search, storeConfig.search_regex, storeConfig.search_price_range),
        sleep(categoryRaceTimeout, new Map<string, Product>()),
      ]);
      basketAdder.addNewProducts(basketProducts);
    }
  }
}

async function runCycle(runtime: Runtime): Promise<void> {
  const { storeConfig, store, logger, basketAdder, cooldownManager } = runtime;
  logger.info("🤖 Beep, I'm alive and well checking your stock");

  await checkWishlists(runtime);
  await checkCategories(runtime);
  await checkSearches(runtime);

  await sleep(store.getSleepTime());
  const defaultCookiesAmount = 10;
  await basketAdder.createBasketCookies(storeConfig.cookies ?? defaultCookiesAmount);

  cooldownManager.cleanupCooldowns();
  await sleep(store.getSleepTime());
}

async function main(): Promise<void> {
  const runtime = await createRuntime();
  if (!runtime) {
    return;
  }
  const { args, browserManager, notifiers } = runtime;

  const state = { shouldRun: true };
  registerProcessHandlers(runtime, state);

  if (!(await browserManager.launchPuppeteer(args.headless, args.sandbox, args.shmUsage))) {
    for (const notifier of notifiers) {
      await notifier.notifyAdmin("⚡️ Puppeteer could not be launched, restarting!");
    }
    process.kill(process.pid, "SIGINT");
  }

  while (state.shouldRun) {
    try {
      await runCycle(runtime);
    } catch (error: unknown) {
      await notifyAdmins(notifiers, "⚡️ Boop, I'm alive but checking your stock errored!", error);
      if (error instanceof Error && error.message.includes("Failed to launch the browser process")) {
        process.kill(process.pid, "SIGINT");
      } else {
        browserManager.reLoginRequired = true;
        browserManager.reLaunchRequired = true;
      }
    }
  }
}

// oxlint-disable-next-line unicorn/prefer-top-level-await, no-void
void main();
