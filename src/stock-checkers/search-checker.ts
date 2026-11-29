import type { Logger } from "winston";
import type { BrowserManager } from "../core/browser-manager";
import type { CooldownManager } from "../core/cooldown-manager";
import type { DatabaseConnection } from "../databases/database-connection";
import type { SearchResponse } from "../models/api/search-response";
import type { CofrProductAggregate } from "../models/api/product-aggregate";
import type { Product } from "../models/api/product";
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

export class SearchChecker {
  private readonly store: Store;
  private readonly storeConfiguration: StoreConfiguration;
  private readonly logger: Logger;
  private readonly notifiers: Notifier[] = [];
  private readonly browserManager: BrowserManager;
  private readonly cooldownManager: CooldownManager;
  private readonly productHelper = new ProductHelper();
  private readonly database: DatabaseConnection | undefined;
  private readonly defaultPage = 0;
  private readonly searchRaceTimeout = 5000;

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

  async checkSearch(search: string, searchRegex?: string, priceRange?: number[]): Promise<Map<string, Product>> {
    const searchRegexp = searchRegex ? new RegExp(searchRegex, "iu") : null;

    const outerSearchResponse = await this.performSearchQuery(search, priceRange);

    // oxlint-disable-next-line typescript/prefer-optional-chain
    if (outerSearchResponse.status !== HTTPStatusCode.OK || !outerSearchResponse.body || outerSearchResponse.body.errors) {
      await this.browserManager.handleResponseError("SearchV4", outerSearchResponse);
      return new Map<string, Product>();
    }

    const basketProducts = await this.checkProducts(this.filterProducts(outerSearchResponse.body, searchRegexp));
    const totalPages = outerSearchResponse.body.data?.searchV4.paging.pageCount;
    if (totalPages && !Number.isNaN(totalPages) && totalPages > 1) {
      const additionalProducts = await this.checkAdditionalPages(search, totalPages, searchRegexp, priceRange);
      return new Map([...basketProducts, ...additionalProducts]);
    }
    return basketProducts;
  }

  private async checkAdditionalPages(
    search: string,
    totalPages: number,
    searchRegexp: RegExp | null,
    priceRange?: number[],
  ): Promise<Map<string, Product>> {
    let basketProducts = new Map<string, Product>();
    for (let additionalQueryCalls = 2; additionalQueryCalls <= totalPages; additionalQueryCalls += 1) {
      await sleep(this.store.getSleepTime());
      const innerSearchResponse = await this.performSearchQuery(search, priceRange, additionalQueryCalls);
      // oxlint-disable-next-line typescript/prefer-optional-chain
      if (innerSearchResponse.status !== HTTPStatusCode.OK || !innerSearchResponse.body || innerSearchResponse.body.errors) {
        await this.browserManager.handleResponseError("SearchV4", innerSearchResponse);
        if (this.browserManager.reLoginRequired || this.browserManager.reLaunchRequired) {
          break;
        }
        continue;
      }
      const items = await this.checkProducts(this.filterProducts(innerSearchResponse.body, searchRegexp));
      basketProducts = new Map([...basketProducts, ...items]);
    }
    return basketProducts;
  }

  private filterProducts(body: SearchResponse, searchRegexp: RegExp | null): CofrProductAggregate[] | undefined {
    return body.data?.searchV4.products
      ?.map((item) => item.cofrProductAggregate)
      .filter((item) => !searchRegexp || searchRegexp.test(item.cofrCoreFeature?.productName ?? ""));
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

  private async performSearchQuery(
    searchQuery: string,
    priceRange?: number[],
    page = this.defaultPage,
  ): Promise<GraphQLResponse<SearchResponse>> {
    if (!this.browserManager.page) {
      this.logger.error("Unable to perform search query: page is undefined!");
      return { status: HTTPStatusCode.Error, body: null };
    }
    try {
      return await Promise.race([
        this.browserManager.page.evaluate(fetchInBrowser<SearchResponse>, this.buildSearchRequest(searchQuery, priceRange ?? [], page)),
        sleep(this.searchRaceTimeout, {
          status: HTTPStatusCode.Timeout,
          body: { errors: "Timeout" },
        }),
      ]);
    } catch (error: unknown) {
      this.logger.error("Unable to perform category query: %O", error);
      return { status: HTTPStatusCode.Error, body: null };
    }
  }

  private buildSearchRequest(query: string, range: number[], page: number): GraphQLRequest {
    const variables = {
      bypassStandardization: false,
      hasMarketplace: true,
      isArtificialScarcityActive: true,
      shouldIncludeYourekoRatingExp1150: false,
      locale: this.store.locale,
      salesLine: this.store.salesLine,
      isRefurbishedGoodsActive: true,
      isFinancingDisplayActive: true,
      isPdpFaqSectionActive: true,
      isDemonstrationModelAvailabilityActive: false,
      isCrossLinkingActive: false,
      query,
      page,
      filters: range.length === 2 ? [`currentprice:${range[0]}-${range[1]}`] : [],
      searchExperiment: null,
      withPerfChanges: true,
      cofrConfig: buildCofrConfig(this.store, false),
    };
    return buildGraphQLGetRequest(
      this.store,
      "SearchV4",
      true,
      variables,
      buildExtensions(this.store, this.storeConfiguration.searchSHA256, true),
    );
  }
}
