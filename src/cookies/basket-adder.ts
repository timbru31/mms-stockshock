import type { Logger } from "winston";
import type { BrowserManager } from "../core/browser-manager";
import type { CooldownManager } from "../core/cooldown-manager";
import type { DatabaseConnection } from "../databases/database-connection";
import type { AddProductResponse } from "../models/api/add-product-response";
import type { Product } from "../models/api/product";
import type { Notifier } from "../models/notifier";
import type { StoreConfiguration } from "../models/stores/config-model";
import type { Store } from "../models/stores/store";
import { buildExtensions, buildGraphQLPostRequest, fetchInBrowser, type GraphQLRequest, type GraphQLResponse } from "../utils/graphql";
import { HTTPStatusCode } from "../utils/http";
import { sleep } from "../utils/utils";

export class BasketAdder {
  private basketProducts = new Map<string, Product>();
  private readonly store: Store;
  private readonly storeConfiguration: StoreConfiguration;
  private readonly logger: Logger;
  private readonly notifiers: Notifier[] = [];
  private readonly browserManager: BrowserManager;
  private readonly cooldownManager: CooldownManager;
  private readonly database: DatabaseConnection | undefined;
  private readonly defaultCookieAmount = 10;
  private readonly oneCookie = 1;
  private readonly addProductRaceTimeout = 2000;

  constructor(
    store: Store,
    storeConfiguration: StoreConfiguration,
    logger: Logger,
    browserManager: BrowserManager,
    cooldownManager: CooldownManager,
    notifiers: Notifier[],
    database: DatabaseConnection | undefined,
  ) {
    this.store = store;
    this.storeConfiguration = storeConfiguration;
    this.logger = logger;
    this.browserManager = browserManager;
    this.cooldownManager = cooldownManager;
    this.notifiers = notifiers;
    this.database = database;
  }

  clearBasketProducts(): void {
    this.basketProducts.clear();
  }

  addNewProducts(newProducts: Map<string, Product>): void {
    this.basketProducts = new Map([...this.basketProducts, ...newProducts]);
  }

  async createBasketCookies(cookieAmount = this.defaultCookieAmount, newSession = true): Promise<void> {
    if (!this.browserManager.page) {
      this.logger.error("Unable to to create cookies: page is undefined!");
      return;
    }

    if (this.basketProducts.size > 0 && cookieAmount) {
      const amount = newSession ? cookieAmount : this.oneCookie;
      for (const [id, product] of this.basketProducts.entries()) {
        const cookies = await this.createCookiesForProduct(id, amount, newSession);
        if (cookies.length > 0) {
          await this.announceCookies(product, cookies);
        }
      }
      this.basketProducts.clear();
      this.browserManager.reLoginRequired = true;
    }
  }

  private async createCookiesForProduct(id: string, cookieAmount: number, newSession: boolean): Promise<string[]> {
    const cookies: string[] = [];
    for (let i = 0; i < cookieAmount; i += 1) {
      if (newSession && !(await this.createFreshContext())) {
        this.logger.error(`Unable to create new context for ${id} try ${i} of ${cookieAmount}. Skipping`);
        await sleep(this.store.getSleepTime());
        continue;
      }
      if (await this.addProduct(id)) {
        await this.collectCookie(id, cookies);
      } else {
        this.logger.error(`Unable to create cookie for ${id} try ${i} of ${cookieAmount}`);
      }
      await sleep(this.store.getSleepTime());
    }
    return cookies;
  }

  private async createFreshContext(): Promise<boolean> {
    try {
      return await this.browserManager.createFreshContext();
    } catch (error: unknown) {
      this.logger.error("Context creation failed, error %O", error);
      return false;
    }
  }

  private async addProduct(productId: string): Promise<boolean> {
    let res: GraphQLResponse<AddProductResponse>;
    try {
      const { page } = this.browserManager;
      if (!page) {
        throw new Error("Page is undefined");
      }
      res = await Promise.race([
        page.evaluate(fetchInBrowser<AddProductResponse>, this.buildAddProductRequest(productId)),
        sleep(this.addProductRaceTimeout, {
          status: HTTPStatusCode.Timeout,
          body: null,
        }),
      ]);
    } catch (error: unknown) {
      res = { status: HTTPStatusCode.Error, body: null };
      this.logger.error("Error, %O", error);
    }
    return res.status === HTTPStatusCode.OK && res.body !== null;
  }

  private buildAddProductRequest(productId: string): GraphQLRequest {
    const variables = {
      items: [
        {
          outletId: null,
          productId,
          quantity: 1,
          serviceIds: null,
          warrantyIds: null,
        },
      ],
    };
    return buildGraphQLPostRequest(
      this.store,
      "AddProduct",
      variables,
      buildExtensions(this.store, this.storeConfiguration.addProductSHA256, true),
    );
  }

  private async collectCookie(productId: string, cookies: string[]): Promise<void> {
    try {
      const { browser } = this.browserManager;
      if (!browser) {
        throw new Error("Browser is undefined");
      }
      const browserCookies = await browser.cookies();
      const basketCookie = browserCookies.find((cookie) => cookie.name === "r");
      if (basketCookie) {
        cookies.push(basketCookie.value);
        this.logger.info(`Made cookie ${basketCookie.value} for product ${productId}: ${this.store.baseUrl}?cookie=${basketCookie.value}`);
      }
    } catch (error: unknown) {
      this.logger.error("Unable to get cookie from page, error %O", error);
    }
  }

  private async announceCookies(product: Product, cookies: string[]): Promise<void> {
    for (const notifier of this.notifiers) {
      await notifier.notifyCookies(product, cookies);
    }
    this.cooldownManager.addToBasketCooldownMap(product);
    if (this.database) {
      await this.database.storeCookies(product, cookies);
    }
  }
}
