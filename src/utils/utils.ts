import colors from "@colors/colors/safe";
import { readFile } from "node:fs/promises";
import { parse } from "toml";
import type { Logger } from "winston";
import { createLogger as createWinstonLogger, format, transports } from "winston";
import type { ConfigModel } from "../models/stores/config-model";

export let GRAPHQL_CLIENT_VERSION: string;

export function setGraphQLClientVersion(version: string): void {
  GRAPHQL_CLIENT_VERSION = version;
}

function getEmojiForLevel(level: string): string {
  switch (colors.stripColors(level)) {
    case "info": {
      return "🧚";
    }
    default: {
      return "⚡️";
    }
  }
}

export function sleep(sleepTime: number): Promise<void>;
export function sleep<T>(sleepTime: number, returnValue: T): Promise<T>;
export function sleep<T>(sleepTime: number, returnValue?: T): Promise<T | undefined> {
  return new Promise<T | undefined>((resolve) => {
    setTimeout(() => {
      resolve(returnValue);
    }, sleepTime);
  });
}

export async function loadConfig(logger: Logger): Promise<ConfigModel | null> {
  const configFile = await readFile("stores.toml", "utf8");
  let config: ConfigModel | null = null;
  try {
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion
    config = parse(configFile) as ConfigModel;
  } catch (error: unknown) {
    logger.error("Uh oh! Unable to parse the config file!");
    logger.error(error);
  }
  return config;
}

export function createLogger(): Logger {
  const customLogFormat = format.printf(
    (info) => `${String(info.timestamp)} [${getEmojiForLevel(info.level)}] ${info.level}: ${String(info.message)} `,
  );

  return createWinstonLogger({
    transports: [
      // oxlint-disable-next-line typescript/no-unsafe-class-instance-assignment -- winston types File/Console as interfaces, not classes
      new transports.File({
        filename: "stockshock.log",
        format: format.combine(
          format.timestamp({
            format: "YYYY-MM-DD HH:mm:ss",
          }),
          format.errors({ stack: true }),
          format.splat(),
          customLogFormat,
        ),
      }),
      // oxlint-disable-next-line typescript/no-unsafe-class-instance-assignment -- winston types File/Console as interfaces, not classes
      new transports.Console({
        format: format.combine(
          format.colorize(),
          format.timestamp({
            format: "YYYY-MM-DD HH:mm:ss",
          }),
          format.errors({ stack: true }),
          format.splat(),
          customLogFormat,
        ),
      }),
    ],
  });
}

// See https://stackoverflow.com/a/2450976/1902598
export function shuffle<T>(array: T[]): T[] {
  let currentIndex = array.length;
  let temporaryValue: T;
  let randomIndex: number;
  const breakage = 0;
  const step = 1;

  // While there remain elements to shuffle...
  while (breakage !== currentIndex) {
    // Pick a remaining element...
    randomIndex = Math.floor(Math.random() * currentIndex);
    currentIndex -= step;

    // And swap it with the current element.
    temporaryValue = array[currentIndex];
    array[currentIndex] = array[randomIndex];
    array[randomIndex] = temporaryValue;
  }

  return array;
}

export function noop(): void {
  // Intentionally empty
}

export function noopPromise(): Promise<void> {
  return Promise.resolve();
}

export function isNonEmpty(value: string | null | undefined): value is string {
  return value !== undefined && value !== null && value !== "";
}

// Mirrors the truthiness of a number: undefined, 0 and NaN count as "no value"
export function isNonZero(value: number | null | undefined): value is number {
  return value !== undefined && value !== null && value !== 0 && !Number.isNaN(value);
}
