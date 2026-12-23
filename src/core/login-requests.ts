import type { Store } from "../models/stores/store";
import { buildExtensions, buildGraphQLPostRequest, type GraphQLRequest } from "../utils/graphql";

export function buildLoginRequest(store: Store, email: string, password: string, sha256Hash: string): GraphQLRequest {
  const variables = {
    type: "EMAIL",
    username: email,
    password,
    isLoyaltyTermsVersionCheckRequired: false,
    isMergeLoyaltyStatusRequired: false,
  };
  return buildGraphQLPostRequest(store, "InitiateLoginTransaction", variables, buildExtensions(store, sha256Hash, false));
}
