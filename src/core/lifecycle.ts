import type { Logger } from "winston";
import type { CliArguments } from "../models/cli";
import type { Notifier } from "../models/notifier";
import type { BrowserManager } from "./browser-manager";

export async function notifyAdmins(notifiers: Notifier[], message: string, error: unknown): Promise<void> {
  for (const notifier of notifiers) {
    await notifier.notifyAdmin(message, error);
  }
}

export async function reLoginIfRequired(
  browserManager: BrowserManager,
  args: CliArguments,
  email: string,
  password: string,
  notifiers: Notifier[],
  logger: Logger,
  newLoginMethod: boolean,
): Promise<void> {
  if (browserManager.reLoginRequired) {
    logger.info("Re-Login required!");
    if (browserManager.reLaunchRequired) {
      logger.info("Re-Launch required!");
      if (!(await browserManager.launchPuppeteer(args.headless, args.sandbox, args.shmUsage))) {
        for (const notifier of notifiers) {
          await notifier.notifyAdmin("⚡️ Puppeteer could not be launched, restarting!");
        }
        process.kill(process.pid, "SIGINT");
      }
    }
    if (!(await browserManager.createFreshContext())) {
      browserManager.reLoginRequired = true;
      browserManager.reLaunchRequired = true;
      throw new Error("Fresh context could not be created!");
    }
    browserManager.reLoginRequired = false;
    browserManager.reLaunchRequired = false;
    logger.info("Fresh context created!");
    await (newLoginMethod ? browserManager.logInV2(email, password, args.headless) : browserManager.logIn(email, password, args.headless));
    for (const notifier of notifiers) {
      await notifier.notifyAdmin("🤖 (Re-)Login succeeded, let's hunt");
    }
  }
}

export async function reLaunchIfRequired(
  browserManager: BrowserManager,
  args: CliArguments,
  logger: Logger,
  notifiers: Notifier[],
  createNewContext?: boolean,
): Promise<void> {
  let relaunched = false;
  if (browserManager.reLaunchRequired) {
    logger.info("Re-Launch required!");
    if (!(await browserManager.launchPuppeteer(args.headless, args.sandbox, args.shmUsage))) {
      for (const notifier of notifiers) {
        await notifier.notifyAdmin("⚡️ Puppeteer could not be launched, restarting!");
      }
      process.kill(process.pid, "SIGINT");
    }
    relaunched = true;
  }
  if (createNewContext ?? relaunched) {
    if (!(await browserManager.createFreshContext())) {
      throw new Error("Fresh context could not be created!");
    }
    logger.info("Fresh context created!");
  }
}
