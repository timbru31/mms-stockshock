import type { Store } from "../models/stores/store";
import { buildExtensions, buildGraphQLPostRequest, type GraphQLRequest } from "../utils/graphql";

export function buildLoginRequest(store: Store, email: string, password: string, sha256Hash: string): GraphQLRequest {
  const variables = {
    email,
    password,
    isLoyaltyTermsVersionCheckRequired: false,
  };
  const extensions = {
    pwa: {
      captureChannel: "DESKTOP",
      country: store.countryCode,
      globalLoyaltyProgram: true,
      isMdpActive: true,
      isOneAccountProgramActive: true,
      language: store.languageCode,
      salesLine: store.salesLine,
    },
    persistedQuery: {
      version: 1,
      sha256Hash,
    },
  };
  return buildGraphQLPostRequest(store, "LoginProfileUser", variables, extensions);
}

export function buildLoginV2Request(store: Store, email: string, password: string, sha256Hash: string): GraphQLRequest {
  const variables = {
    type: "EMAIL",
    username: email,
    password,
    isLoyaltyTermsVersionCheckRequired: false,
    isMergeLoyaltyStatusRequired: false,
  };
  return buildGraphQLPostRequest(store, "InitiateLoginTransaction", variables, buildExtensions(store, sha256Hash, false));
}
