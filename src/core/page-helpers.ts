import type { Page } from "puppeteer";
import type { Logger } from "winston";
import type { StoreConfiguration } from "../models/stores/config-model";
import { isNonEmpty, setGraphQLClientVersion } from "../utils/utils";

export async function resolveGraphQLClientVersion(
  page: Page | undefined,
  storeConfiguration: StoreConfiguration,
  logger: Logger,
  startUrl: string,
): Promise<boolean> {
  const graphqlClientVersion = await page?.evaluate(() => {
    const versionMetaTag = document.querySelector("meta[name='version']");
    return versionMetaTag?.getAttribute("content")?.trim() ?? null;
  });

  if (isNonEmpty(graphqlClientVersion)) {
    setGraphQLClientVersion(graphqlClientVersion);
    logger.info(`Using GraphQL client version ${graphqlClientVersion}`);
    return true;
  }

  if (isNonEmpty(storeConfiguration.graphql_version)) {
    setGraphQLClientVersion(storeConfiguration.graphql_version);
    logger.warn(`Unable to resolve GraphQL client version from ${startUrl}, falling back to configured value`);
    logger.info(`Using GraphQL client version ${storeConfiguration.graphql_version}`);
    return true;
  }

  logger.error(`Unable to resolve GraphQL client version from ${startUrl}, no fallback graphql_version configured`);
  return false;
}

// See https://intoli.com/blog/making-chrome-headless-undetectable/
export async function patchHairlineDetection(page: Page | undefined, logger: Logger): Promise<void> {
  try {
    await page?.evaluateOnNewDocument(() => {
      // Store the existing descriptor
      const elementDescriptor = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "offsetHeight");

      // Redefine the property with a patched descriptor
      Object.defineProperty(HTMLDivElement.prototype, "offsetHeight", {
        // oxlint-disable-next-line oxc/no-rest-spread-properties
        ...elementDescriptor,
        get(this: HTMLElement) {
          if (this.id === "modernizr") {
            return 1;
          }

          // oxlint-disable-next-line typescript/no-unsafe-return
          return elementDescriptor?.get?.apply(this);
        },
      });
    });
  } catch (error: unknown) {
    logger.error("Unable to patch hairline detection, error %O", error);
  }
}
