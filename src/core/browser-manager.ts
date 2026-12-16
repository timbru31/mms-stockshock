import { confirm } from "@inquirer/prompts";
import { Server } from "proxy-chain";
import { chromium, type Browser, type LaunchOptions, type Page } from "patchright";
import UserAgent from "user-agents";
import type { Logger } from "winston";
import type { LoginResponse } from "../models/api/login-response";
import type { Response } from "../models/api/response";
import type { Notifier } from "../models/notifier";
import type { StoreConfiguration } from "../models/stores/config-model";
import type { Store } from "../models/stores/store";
import { applyDetectedQueryHashes } from "./hash-detector";
import { buildLoginRequest, buildLoginV2Request } from "./login-requests";
import { patchHairlineDetection, resolveGraphQLClientVersion } from "./page-helpers";
import { fetchInBrowser, hasErrors, isSuccessfulResponse, type GraphQLRequest, type GraphQLResponse } from "../utils/graphql";
import { HTTPStatusCode } from "../utils/http";
import { isNonEmpty, isNonZero, shuffle, sleep } from "../utils/utils";

export class BrowserManager {
  reLoginRequired = true;
  reLaunchRequired = false;
  loggedIn = false;
  page: Page | undefined;
  browser: Browser | undefined;

  private readonly store: Store;
  private readonly storeConfiguration: StoreConfiguration;
  private readonly logger: Logger;
  private readonly notifiers: Notifier[] = [];
  private readonly proxies: string[] = [];
  private readonly defaultProxyIndex = 0;
  private proxyIndex = this.defaultProxyIndex;
  private proxyServer: Server | undefined;
  private readonly launchRaceTimeout = 15_000;
  private readonly loginRaceTimeout = 10_000;
  private readonly freshContextRaceTimeout = 6000;
  private readonly baseWidth = 1024;
  private readonly baseHeight = 768;
  private readonly randomFactor = 100;

  private readonly millisecondsFactor = 1000;

  constructor(store: Store, storeConfiguration: StoreConfiguration, logger: Logger, notifiers: Notifier[]) {
    this.logger = logger;
    this.store = store;
    this.storeConfiguration = storeConfiguration;
    this.notifiers = notifiers;

    const proxyUrls = this.storeConfiguration.proxy_urls;
    if (proxyUrls !== undefined && proxyUrls.length > 0) {
      this.proxies = shuffle(proxyUrls);
    }
  }

  rotateProxy(): void {
    this.proxyIndex += 1;
    if (this.proxyIndex >= this.proxies.length) {
      this.proxyIndex = 0;
    }
  }

  async shutdown(): Promise<void> {
    await this.cleanOldReferences();
    await this.proxyServer?.close(true);
  }

  launchBrowser(headless = true, sandbox = true, shmUsage = true): Promise<boolean> {
    return Promise.race([this.launchBrowserWithoutTimeout(headless, sandbox, shmUsage), sleep(this.launchRaceTimeout, false)]);
  }

  async logIn(email: string, password: string, headless = true): Promise<void> {
    await this.performLogin("Login", () => buildLoginRequest(this.store, email, password, this.storeConfiguration.loginSHA256), headless);
  }

  async logInV2(email: string, password: string, headless = true): Promise<void> {
    await this.performLogin(
      "LoginV2",
      () => buildLoginV2Request(this.store, email, password, this.storeConfiguration.loginV2SHA256),
      headless,
    );
  }

  private async performLogin(query: string, buildRequest: () => GraphQLRequest, headless: boolean): Promise<void> {
    if (!this.browser || !this.page) {
      this.reLaunchRequired = true;
      this.reLoginRequired = true;
      throw new Error(`Browser context not initialized! ${this.page ? "Browser" : "Page"} is undefined.`);
    }

    let res: GraphQLResponse<LoginResponse>;
    try {
      res = await Promise.race([
        this.page.evaluate(fetchInBrowser<LoginResponse>, buildRequest()),
        sleep(this.loginRaceTimeout, {
          status: HTTPStatusCode.Timeout,
          body: { errors: "Timeout" },
        }),
      ]);
    } catch (error: unknown) {
      res = { status: HTTPStatusCode.Error, body: null };
      this.logger.error("Error, %O", error);
    }
    if (!isSuccessfulResponse(res)) {
      if (headless) {
        await this.handleResponseError(query, res);
        for (const notifier of this.notifiers) {
          await notifier.notifyAdmin(`😵 Login did not succeed. Status ${res.status}`);
        }
        this.loggedIn = false;
        this.reLoginRequired = true;
        throw new Error(`Login did not succeed. Status ${res.status}`);
      }
      await confirm({
        message: "Login did not succeed, please check browser for captcha and log in manually. Then hit enter...",
      });
    }
    this.loggedIn = true;
    this.reLoginRequired = false;
  }

  createFreshContext(): Promise<boolean> {
    return Promise.race([this.createFreshContextWithoutTimeout(), sleep(this.freshContextRaceTimeout, false)]);
  }

  async handleResponseError(
    query: string,
    res: { status: number; body: Response | null; retryAfterHeader?: string | null },
  ): Promise<void> {
    this.logger.error(`${query} query did not succeed, status code: ${res.status}`);
    if (res.body !== null && hasErrors(res.body)) {
      this.logger.error("Error: %O", res.body.errors);
    }
    if (res.status <= HTTPStatusCode.Timeout || res.status === HTTPStatusCode.Forbidden || res.status === HTTPStatusCode.TooManyRequests) {
      if (this.proxies.length > 0) {
        this.rotateProxy();
        this.reLoginRequired = true;
      }
      if (this.storeConfiguration.ignore_sleep !== true && isNonEmpty(res.retryAfterHeader)) {
        let cooldown = Number(res.retryAfterHeader);
        this.logger.error(`Too many requests, we need to cooldown and sleep ${cooldown} seconds`);
        for (const notifier of this.notifiers) {
          await notifier.notifyRateLimit(cooldown);
        }
        const fiveMinutes = 300;
        const fiveMinutesWithBuffer = 320;
        if (cooldown > fiveMinutes) {
          this.reLoginRequired = true;
          cooldown = fiveMinutesWithBuffer;
        }
        await sleep(cooldown * this.millisecondsFactor);
      } else {
        this.reLoginRequired = true;
        this.reLaunchRequired = true;
      }
    }
  }

  private async launchBrowserWithoutTimeout(headless: boolean, sandbox: boolean, shmUsage: boolean): Promise<boolean> {
    await this.cleanOldReferences();

    const args: string[] = [];
    if (!sandbox) {
      args.push("--no-sandbox");
    }

    if (!shmUsage) {
      args.push("--disable-dev-shm-usage");
    }

    let proxy: LaunchOptions["proxy"];
    if ((this.storeConfiguration.proxy_urls?.length ?? 0) > 0) {
      proxy = { server: `http://127.0.0.1:${await this.startProxyServer()}` };
    } else if (isNonEmpty(this.storeConfiguration.proxy_url)) {
      proxy = { server: this.storeConfiguration.proxy_url };
      if (isNonEmpty(this.storeConfiguration.proxy_username) && isNonEmpty(this.storeConfiguration.proxy_password)) {
        proxy.username = this.storeConfiguration.proxy_username;
        proxy.password = this.storeConfiguration.proxy_password;
      }
    }

    const options: LaunchOptions = {
      headless,
      args,
      proxy,
    };
    if (isNonEmpty(process.env.CHROME_EXECUTABLE_PATH)) {
      options.executablePath = process.env.CHROME_EXECUTABLE_PATH;
    } else {
      options.channel = "chrome";
    }
    this.browser = await chromium.launch(options);

    this.reLaunchRequired = false;
    return Boolean(this.browser);
  }

  private async startProxyServer(): Promise<number> {
    if (this.proxyServer) {
      return this.proxyServer.port;
    }
    this.proxyServer = new Server({
      port: 0,
      prepareRequestFunction: (): { requestAuthentication: boolean; upstreamProxyUrl: string } => {
        this.logger.info("Using proxy %O", this.proxies[this.proxyIndex]);
        return {
          requestAuthentication: false,
          upstreamProxyUrl: this.proxies[this.proxyIndex],
        };
      },
    });
    await this.proxyServer.listen();
    return this.proxyServer.port;
  }

  private async createFreshContextWithoutTimeout(): Promise<boolean> {
    if (!this.browser) {
      this.logger.error("Unable to create fresh context, browser is undefined!");
      return false;
    }

    if (this.page) {
      await this.page.close();
      this.page = undefined;
    }
    // A new page gets its own context (fresh cookies); closing the page closes that context.
    this.page = await this.browser.newPage({
      userAgent: new UserAgent().toString(),
      viewport: {
        width: this.baseWidth + Math.floor(Math.random() * this.randomFactor),
        height: this.baseHeight + Math.floor(Math.random() * this.randomFactor),
      },
      // This is the fastest site to render without any JS or CSS bloat
      javaScriptEnabled: false,
    });
    await patchHairlineDetection(this.page, this.logger);
    const configuredStartUrl = this.storeConfiguration.start_url;
    const startUrl =
      configuredStartUrl !== undefined && configuredStartUrl.trim() !== ""
        ? configuredStartUrl
        : `${this.store.baseUrl}/${this.store.languageCode}/legal`;
    try {
      await this.page.goto(startUrl, {
        waitUntil: "networkidle",
        timeout: 5000,
      });
      if (!(await resolveGraphQLClientVersion(this.page, this.storeConfiguration, this.logger, startUrl))) {
        this.rotateProxy();
        return false;
      }
      await applyDetectedQueryHashes(this.page, this.storeConfiguration, this.logger);
    } catch (error: unknown) {
      this.logger.error("Unable to visit start page..., %O", error);
      this.rotateProxy();
      return false;
    }

    if (isNonZero(this.store.loginSleepTime)) {
      await sleep(this.store.loginSleepTime);
    }
    return Boolean(this.page);
  }

  private async cleanOldReferences(): Promise<void> {
    if (this.page) {
      try {
        await this.page.close();
      } catch (error: unknown) {
        this.logger.error("Unable to close page, %O", error);
      } finally {
        this.page = undefined;
      }
    }
    if (this.browser) {
      try {
        await this.browser.close();
      } catch (error: unknown) {
        this.logger.error("Unable to close browser, %O", error);
      } finally {
        this.browser = undefined;
      }
    }
  }
}
