import type { Page } from "patchright";
import type { Logger } from "winston";
import type { StoreConfiguration } from "../models/stores/config-model";
import { isNonEmpty } from "../utils/utils";

type HashKey = "loginSHA256" | "loginV2SHA256" | "categorySHA256" | "searchSHA256" | "wishlistSHA256" | "addProductSHA256";

const OPERATION_TO_CONFIG_KEY: Record<string, HashKey> = {
  LoginProfileUser: "loginSHA256",
  InitiateLoginTransaction: "loginV2SHA256",
  CategoryV4: "categorySHA256",
  SearchV4: "searchSHA256",
  WishlistItems: "wishlistSHA256",
  AddProduct: "addProductSHA256",
};

// The persisted query manifest is embedded as an (escaped) JSON array of { id, name } objects in the JS bundles
const MANIFEST_ENTRY = /\{\\?"id\\?":\\?"([a-f0-9]{64})\\?",\\?"name\\?":\\?"(\w+)\\?"\}/gu;
const SCRIPT_URL = /(?:src|href)="([^"]+\.js)"/gu;
// Entry chunks that the bundler's bootstrap code requests right away, e.g. a.e("vendors-react")
const ENTRY_CHUNK_ID = /\.e\("([^"]+)"\)/gu;

function escapeRegExp(value: string): string {
  return value.replaceAll(/[.*+?^${}()|[\]\\]/gu, String.raw`\$&`);
}

function extractHashes(source: string, hashes: Map<string, string>): void {
  for (const [, hash, name] of source.matchAll(MANIFEST_ENTRY)) {
    hashes.set(name, hash);
  }
}

// The page has JavaScript disabled, so the lazy entry chunks never load; resolve their URLs from the bundler's chunk map instead.
function resolveEntryChunkUrls(mainSource: string, mainUrl: string): string[] {
  const baseUrl = mainUrl.slice(0, mainUrl.lastIndexOf("/") + 1);
  const urls: string[] = [];
  for (const [, chunkId] of mainSource.matchAll(ENTRY_CHUNK_ID)) {
    const chunkHash = new RegExp(String.raw`"?${escapeRegExp(chunkId)}"?:"([a-f0-9]+)"`, "u").exec(mainSource)?.[1];
    if (chunkHash !== undefined) {
      urls.push(`${baseUrl}${chunkId}.${chunkHash}.js`);
    }
  }
  return urls;
}

export async function detectQueryHashes(page: Page, logger: Logger): Promise<Map<string, string>> {
  const hashes = new Map<string, string>();
  try {
    const origin = new URL(page.url()).origin;
    const html = await page.content();
    const scriptUrls = new Set(
      [...html.matchAll(SCRIPT_URL)].map(([, src]) => new URL(src, page.url()).href).filter((url) => url.startsWith(origin)),
    );

    const fetchText = async (url: string): Promise<string> => (await page.context().request.get(url)).text();
    for (const scriptUrl of scriptUrls) {
      const source = await fetchText(scriptUrl);
      extractHashes(source, hashes);
      for (const chunkUrl of resolveEntryChunkUrls(source, scriptUrl)) {
        extractHashes(await fetchText(chunkUrl), hashes);
      }
    }
  } catch (error: unknown) {
    logger.error("Unable to detect query hashes, %O", error);
  }
  return hashes;
}

export async function applyDetectedQueryHashes(page: Page, storeConfiguration: StoreConfiguration, logger: Logger): Promise<void> {
  // Only one of the two login hashes is used, depending on the login method
  const unusedLoginKey: HashKey = storeConfiguration.use_new_login === true ? "loginSHA256" : "loginV2SHA256";
  const missingEntries = Object.entries(OPERATION_TO_CONFIG_KEY).filter(
    ([, key]) => key !== unusedLoginKey && !isNonEmpty(storeConfiguration[key]),
  );
  if (missingEntries.length === 0) {
    return;
  }

  const detected = await detectQueryHashes(page, logger);
  for (const [operation, key] of missingEntries) {
    const hash = detected.get(operation);
    if (hash === undefined) {
      logger.error(`Unable to auto-detect ${key} for ${operation}, please set ${key} in your stores.toml`);
    } else {
      storeConfiguration[key] = hash;
      logger.info(`Auto-detected ${key} for ${operation}: ${hash}`);
    }
  }
}
