import { randomUUID } from "node:crypto";
import type { Store } from "../models/stores/store";
import { HTTPStatusCode } from "./http";
import { GRAPHQL_CLIENT_VERSION } from "./utils";

export interface GraphQLRequest {
  url: string;
  method: "GET" | "POST";
  headers: Record<string, string>;
  referrer: string;
  body?: string;
}

export interface GraphQLResponse<T> {
  status: number;
  body: T | null;
  retryAfterHeader?: string | null;
}

export function hasErrors(body: { errors?: unknown }): boolean {
  return body.errors !== undefined && body.errors !== null;
}

export function isSuccessfulResponse<T extends { errors?: unknown }>(res: GraphQLResponse<T>): res is GraphQLResponse<T> & { body: T } {
  return res.status === HTTPStatusCode.OK && res.body !== null && !hasErrors(res.body);
}

// Runs inside the browser page via page.evaluate, so it must not reference anything outside its own body.
export function fetchInBrowser<T>(request: GraphQLRequest): Promise<GraphQLResponse<T>> {
  return fetch(request.url, {
    credentials: "include",
    headers: request.headers,
    referrer: request.referrer,
    method: request.method,
    mode: "cors",
    body: request.body,
  })
    .then((res) =>
      res
        .json()
        .then((data: T) => ({ status: res.status, body: data }))
        .catch((_: unknown) => ({
          status: res.status,
          body: null,
          retryAfterHeader: res.headers.get("Retry-After"),
        })),
    )
    .catch((_: unknown) => ({ status: -2, body: null }));
}

function buildHeaders(store: Store, operation: string, cacheable: boolean): Record<string, string> {
  return {
    "content-type": "application/json",
    "apollographql-client-name": "pwa-client-pqm",
    "apollographql-client-version": GRAPHQL_CLIENT_VERSION,
    "x-operation": operation,
    "x-cacheable": String(cacheable),
    "x-mms-language": store.languageCode,
    "x-mms-country": store.countryCode,
    "x-mms-salesline": store.salesLine,
    "x-flow-id": randomUUID(),
    Pragma: "no-cache",
    "Cache-Control": "no-cache",
  };
}

export function buildGraphQLGetRequest(
  store: Store,
  operation: string,
  cacheable: boolean,
  variables: object,
  extensions: object,
): GraphQLRequest {
  const params = new URLSearchParams({
    operationName: operation,
    variables: JSON.stringify(variables),
    extensions: JSON.stringify(extensions),
  });
  return {
    url: `${store.baseUrl}/api/v1/graphql?${params}`,
    method: "GET",
    headers: buildHeaders(store, operation, cacheable),
    referrer: `${store.baseUrl}/`,
  };
}

export function buildGraphQLPostRequest(store: Store, operation: string, variables: object, extensions: object): GraphQLRequest {
  return {
    url: `${store.baseUrl}/api/v1/graphql`,
    method: "POST",
    headers: buildHeaders(store, operation, false),
    referrer: `${store.baseUrl}/`,
    body: JSON.stringify({ operationName: operation, variables, extensions }),
  };
}

export function buildExtensions(store: Store, sha256Hash: string, isLoyDowngradeReq: boolean): object {
  return {
    pwa: {
      captureChannel: "DESKTOP",
      salesLine: store.salesLine,
      country: store.countryCode,
      language: store.languageCode,
      globalLoyaltyProgram: true,
      // oxlint-disable-next-line oxc/no-rest-spread-properties
      ...(isLoyDowngradeReq && { isLoyDowngradeReq }),
      isOneAccountProgramActive: true,
      shouldInactiveContractsBeHidden: true,
      isUsingXccCustomerComponent: true,
      isCheckoutPhoneCompareActive: true,
    },
    persistedQuery: {
      version: 1,
      sha256Hash,
    },
  };
}

const PRICE_FEATURES = {
  strikePriceTypes: [
    {
      strikePriceType: "lop",
    },
    {
      strikePriceType: "rrp",
      shouldBeStruck: true,
      showDiscountBadge: true,
      isLegalTextInlineAllowed: false,
    },
  ],
  isBasePriceRequiredFlagRespected: false,
  isDiscountLabelEnabled: true,
  isDiscountPercentageShown: true,
  isDisplayPriceWithStrikePriceRrpThemed: true,
  isLongerStrikePricePrefixAllowed: false,
  isPromoPriceFiltered: true,
  isPromoPriceUsedAsDisplayPriceInApp: false,
  isHistoryChartEnabled: false,
  discountPercentageMinimum: 10,
  discountPercentageMinimumFractionDigits: 0,
};

export function buildCofrConfig(store: Store, isCrossSalesLineEnabled: boolean): object {
  return {
    isEnabled: true,
    baseDomain: store.baseUrl,
    channel: "DESKTOP",
    isLegacyDataExcluded: false,
    features: {
      badges: {
        isFreeShippingBadgeIncluded: false,
      },
      crossSalesLine: {
        isEnabled: isCrossSalesLineEnabled,
        isOutputForced: false,
      },
      onlineStatus: {
        isPermanentlyNaIndexEnabled: true,
      },
      pickup: {
        isStrictPickupDisplayStatusEnabled: false,
      },
      price: PRICE_FEATURES,
      delivery: {
        isDeliveryStatusByEarliestDateEnabled: true,
        isLocationSourcingEnabled: true,
      },
      refurbishedGoods: {
        isEnabled: true,
      },
    },
  };
}
