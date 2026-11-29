import type { Logger } from "winston";
import type { BrowserManager } from "../core/browser-manager";
import type { CooldownManager } from "../core/cooldown-manager";
import type { DatabaseConnection } from "../databases/database-connection";
import type { CofrProductAggregate } from "../models/api/product-aggregate";
import type { Product } from "../models/api/product";
import type { WishlistResponse } from "../models/api/wishlist-response";
import type { Notifier } from "../models/notifier";
import type { StoreConfiguration } from "../models/stores/config-model";
import type { Store } from "../models/stores/store";
import {
  buildCofrConfig,
  buildExtensions,
  buildGraphQLGetRequest,
  fetchInBrowser,
  type GraphQLRequest,
  type GraphQLResponse,
} from "../utils/graphql";
import { HTTPStatusCode } from "../utils/http";
import { ProductHelper } from "../utils/product-helper";
import { sleep } from "../utils/utils";

export class WishlistChecker {
  // This is set by MM/S and a fixed constant
  readonly MAX_ITEMS_PER_QUERY = 24;

  private readonly store: Store;
  private readonly storeConfiguration: StoreConfiguration;
  private readonly logger: Logger;
  private readonly notifiers: Notifier[] = [];
  private readonly browserManager: BrowserManager;
  private readonly cooldownManager: CooldownManager;
  private readonly productHelper = new ProductHelper();
  private readonly database: DatabaseConnection | undefined;
  private readonly defaultOffset = 0;
  private readonly wishlistRaceTimeout = 10000;

  constructor(
    store: Store,
    storeConfiguration: StoreConfiguration,
    logger: Logger,
    browserManager: BrowserManager,
    cooldownManager: CooldownManager,
    notifiers: Notifier[],
    database?: DatabaseConnection,
  ) {
    this.store = store;
    this.storeConfiguration = storeConfiguration;
    this.logger = logger;
    this.browserManager = browserManager;
    this.cooldownManager = cooldownManager;
    this.notifiers = notifiers;
    this.database = database;
  }

  async checkWishlist(): Promise<Map<string, Product>> {
    if (!this.browserManager.loggedIn) {
      throw new Error("Not logged in!");
    }

    const res = await this.performWishlistQuery();
    // oxlint-disable-next-line typescript/prefer-optional-chain
    if (res.status !== HTTPStatusCode.OK || !res.body || res.body.errors) {
      await this.browserManager.handleResponseError("WishlistItems", res);
      return new Map<string, Product>();
    }

    const totalItems = res.body.data?.wishlistItems?.total;
    if (!totalItems) {
      throw new Error("Nothing on wishlist!");
    }
    const basketProducts = await this.checkProducts(this.getProducts(res.body));
    if (totalItems > this.MAX_ITEMS_PER_QUERY) {
      const additionalProducts = await this.checkAdditionalPages(totalItems);
      return new Map([...basketProducts, ...additionalProducts]);
    }
    return basketProducts;
  }

  private async checkAdditionalPages(totalItems: number): Promise<Map<string, Product>> {
    let basketProducts = new Map<string, Product>();
    const remainingQueryCalls = Math.ceil((totalItems - this.MAX_ITEMS_PER_QUERY) / this.MAX_ITEMS_PER_QUERY);
    for (let additionalQueryCalls = 1; additionalQueryCalls <= remainingQueryCalls; additionalQueryCalls += 1) {
      await sleep(this.store.getSleepTime());
      const newOffset = additionalQueryCalls * this.MAX_ITEMS_PER_QUERY;
      const innerResponse = await this.performWishlistQuery(newOffset);
      // oxlint-disable-next-line typescript/prefer-optional-chain
      if (innerResponse.status !== HTTPStatusCode.OK || !innerResponse.body || innerResponse.body.errors) {
        await this.browserManager.handleResponseError("WishlistItems", innerResponse);
        if (this.browserManager.reLoginRequired || this.browserManager.reLaunchRequired) {
          break;
        }
        continue;
      }
      const items = await this.checkProducts(this.getProducts(innerResponse.body));
      basketProducts = new Map([...basketProducts, ...items]);
    }
    return basketProducts;
  }

  private getProducts(body: WishlistResponse): CofrProductAggregate[] | undefined {
    return body.data?.wishlistItems?.items.map((item) => item.cofrProductAggregate);
  }

  private checkProducts(products: CofrProductAggregate[] | undefined): Promise<Map<string, Product>> {
    return this.productHelper.checkItems(
      products,
      this.cooldownManager,
      this.database,
      this.notifiers,
      this.store,
      this.storeConfiguration.check_online_status ?? false,
      this.storeConfiguration.check_in_assortment ?? true,
      this.storeConfiguration.cookie_ids ?? [],
    );
  }

  private async performWishlistQuery(offset = this.defaultOffset): Promise<GraphQLResponse<WishlistResponse>> {
    if (!this.browserManager.page) {
      this.logger.error("Unable to perform wishlist query: page is undefined!");
      return { status: HTTPStatusCode.Error, body: null };
    }
    try {
      return await Promise.race([
        this.browserManager.page.evaluate(fetchInBrowser<WishlistResponse>, this.buildWishlistRequest(offset)),
        sleep(this.wishlistRaceTimeout, {
          status: HTTPStatusCode.Timeout,
          body: { errors: "Timeout" },
        }),
      ]);
    } catch (error: unknown) {
      this.logger.error("Unable to perform wishlist query: %O", error);
      return { status: HTTPStatusCode.Error, body: null };
    }
  }

  private buildWishlistRequest(offset: number): GraphQLRequest {
    const variables = {
      shouldFetchBasket: true,
      isArtificialScarcityActive: true,
      limit: 24,
      offset,
      hasMarketplace: true,
      locale: `${this.store.languageCode}-${this.store.countryCode}`,
      salesLine: this.store.salesLine,
      isRefurbishedGoodsActive: true,
      isPdpFaqSectionActive: true,
      shouldIncludeYourekoRatingExp1150: true,
      isDemonstrationModelAvailabilityActive: false,
      isCrossLinkingActive: false,
      priceAlertsFilter: [],
      cofrConfig: buildCofrConfig(this.store, true),
    };
    return buildGraphQLGetRequest(
      this.store,
      "WishlistItems",
      false,
      variables,
      buildExtensions(this.store, this.storeConfiguration.wishlistSHA256, false),
    );
  }
}
