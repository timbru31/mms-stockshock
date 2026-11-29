import type { Logger } from "winston";
import type { BrowserManager } from "../core/browser-manager";
import type { CooldownManager } from "../core/cooldown-manager";
import type { DatabaseConnection } from "../databases/database-connection";
import type { CategoryResponse } from "../models/api/category-response";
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

export class CategoryChecker {
  private readonly store: Store;
  private readonly storeConfiguration: StoreConfiguration;
  private readonly logger: Logger;
  private readonly notifiers: Notifier[] = [];
  private readonly browserManager: BrowserManager;
  private readonly cooldownManager: CooldownManager;
  private readonly productHelper = new ProductHelper();
  private readonly database: DatabaseConnection | undefined;
  private readonly defaultPage = 0;
  private readonly categoryRaceTimeout = 5000;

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

  async checkCategory(category: string, categoryRegex?: string): Promise<Map<string, Product>> {
    const categoryRegExp = categoryRegex ? new RegExp(categoryRegex, "iu") : null;

    const outerCategoryResponse = await this.performCategoryQuery(category);

    // oxlint-disable-next-line typescript/prefer-optional-chain
    if (outerCategoryResponse.status !== HTTPStatusCode.OK || !outerCategoryResponse.body || outerCategoryResponse.body.errors) {
      await this.browserManager.handleResponseError("CategoryV4", outerCategoryResponse);
      return new Map<string, Product>();
    }

    const basketProducts = await this.checkProducts(this.filterProducts(outerCategoryResponse.body, categoryRegExp));
    const totalPages = outerCategoryResponse.body.data?.categoryV4.paging.pageCount;
    if (totalPages && !Number.isNaN(totalPages) && totalPages > 1) {
      const additionalProducts = await this.checkAdditionalPages(category, totalPages, categoryRegExp);
      return new Map([...basketProducts, ...additionalProducts]);
    }
    return basketProducts;
  }

  private async checkAdditionalPages(category: string, totalPages: number, categoryRegExp: RegExp | null): Promise<Map<string, Product>> {
    let basketProducts = new Map<string, Product>();
    for (let additionalQueryCalls = 2; additionalQueryCalls <= totalPages; additionalQueryCalls += 1) {
      await sleep(this.store.getSleepTime());
      const innerCategoryResponse = await this.performCategoryQuery(category, additionalQueryCalls);
      // oxlint-disable-next-line typescript/prefer-optional-chain
      if (innerCategoryResponse.status !== HTTPStatusCode.OK || !innerCategoryResponse.body || innerCategoryResponse.body.errors) {
        await this.browserManager.handleResponseError("CategoryV4", innerCategoryResponse);
        if (this.browserManager.reLoginRequired || this.browserManager.reLaunchRequired) {
          break;
        }
        continue;
      }
      const items = await this.checkProducts(this.filterProducts(innerCategoryResponse.body, categoryRegExp));
      basketProducts = new Map([...basketProducts, ...items]);
    }
    return basketProducts;
  }

  private filterProducts(body: CategoryResponse, categoryRegExp: RegExp | null): CofrProductAggregate[] | undefined {
    return body.data?.categoryV4.products
      ?.map((item) => item.cofrProductAggregate)
      .filter((item) => !categoryRegExp || categoryRegExp.test(item.cofrCoreFeature?.productName ?? ""));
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

  private async performCategoryQuery(category: string, page = this.defaultPage): Promise<GraphQLResponse<CategoryResponse>> {
    if (!this.browserManager.page) {
      this.logger.error("Unable to perform category query: page is undefined!");
      return { status: HTTPStatusCode.Error, body: null };
    }
    try {
      return await Promise.race([
        this.browserManager.page.evaluate(fetchInBrowser<CategoryResponse>, this.buildCategoryRequest(category, page)),
        sleep(this.categoryRaceTimeout, {
          status: HTTPStatusCode.Timeout,
          body: { errors: "Timeout" },
        }),
      ]);
    } catch (error: unknown) {
      this.logger.error("Unable to perform category query: %O", error);
      return { status: HTTPStatusCode.Error, body: null };
    }
  }

  private buildCategoryRequest(pimCode: string, page: number): GraphQLRequest {
    const variables = {
      hasMarketplace: true,
      isArtificialScarcityActive: true,
      isCrossLinkingActive: false,
      shouldIncludeYourekoRatingExp1150: false,
      locale: `${this.store.languageCode}-${this.store.countryCode}`,
      salesLine: this.store.salesLine,
      isRefurbishedGoodsActive: true,
      isFinancingDisplayActive: true,
      isPdpFaqSectionActive: true,
      isDemonstrationModelAvailabilityActive: false,
      page,
      filters: [],
      pimCode,
      searchExperiment: null,
      withPerfChanges: true,
      cofrConfig: buildCofrConfig(this.store, false),
    };
    return buildGraphQLGetRequest(
      this.store,
      "CategoryV4",
      true,
      variables,
      buildExtensions(this.store, this.storeConfiguration.categorySHA256, true),
    );
  }
}
