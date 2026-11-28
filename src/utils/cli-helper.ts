import yargs from "yargs";
import { hideBin } from "yargs/helpers";
import type { CliArguments } from "../models/cli";
import type { ConfigModel, StoreConfiguration } from "../models/stores/config-model";
import { MediaMarktAustria } from "../models/stores/media-markt-austria";
import { MediaMarktBelgium } from "../models/stores/media-markt-belgium";
import { MediaMarktGermany } from "../models/stores/media-markt-germany";
import { MediaMarktHungary } from "../models/stores/media-markt-hungary";
import { MediaMarktNetherlands } from "../models/stores/media-markt-netherlands";
import { MediaMarktPoland } from "../models/stores/media-markt-poland";
import { MediaMarktSpain } from "../models/stores/media-markt-spain";
import { MediaMarktSwitzerland } from "../models/stores/media-markt-switzerland";
import { MediaMarktTurkey } from "../models/stores/media-markt-turkey";
import { MediaWorldItaly } from "../models/stores/media-world-italy";
import { Saturn } from "../models/stores/saturn";
import type { Store } from "../models/stores/store";
import { select } from "@inquirer/prompts";

interface StoreDefinition {
  name: string;
  value: string;
  aliases: string[];
  configKey: keyof ConfigModel;
  create: () => Store;
}

const STORES: StoreDefinition[] = [
  {
    name: "MediaMarkt Austria",
    value: "mediamarkt austria",
    aliases: ["mmat", "mediamarktaustria", "mediamarkt austria"],
    configKey: "mmat",
    create: () => new MediaMarktAustria(),
  },
  {
    name: "MediaMarkt Belgium",
    value: "mediamarkt belgium",
    aliases: ["mmbe", "mediamarktbelgium", "mediamarkt belgium"],
    configKey: "mmbe",
    create: () => new MediaMarktBelgium(),
  },
  {
    name: "MediaMarkt Switzerland",
    value: "mediamarkt switzerland",
    aliases: ["mmch", "mediamarktswitzerland", "mediamarkt switzerland"],
    configKey: "mmch",
    create: () => new MediaMarktSwitzerland(),
  },
  {
    name: "MediaMarkt Germany",
    value: "mediamarkt germany",
    aliases: ["mmde", "mediamarktgermany", "mediamarkt germany"],
    configKey: "mmde",
    create: () => new MediaMarktGermany(),
  },
  {
    name: "MediaMarkt Hungary",
    value: "mediamarkt hungary",
    aliases: ["mmhu", "mediamarkthungary", "mediamarkt hungary"],
    configKey: "mmhu",
    create: () => new MediaMarktHungary(),
  },
  {
    name: "MediaWorld Italy",
    value: "mediaworld italy",
    aliases: ["mmit", "mwit", "mediaworlditaly", "mediamarktitaly", "mediaworld italy", "mediamarkt italy"],
    configKey: "mmit",
    create: () => new MediaWorldItaly(),
  },
  {
    name: "MediaMarkt Netherlands",
    value: "mediamarkt netherlands",
    aliases: ["mmnl", "mediamarktnetherlands", "mediamarkt netherlands"],
    configKey: "mmnl",
    create: () => new MediaMarktNetherlands(),
  },
  {
    name: "MediaMarkt Poland",
    value: "mediamarkt poland",
    aliases: ["mmpl", "mediamarktpoland", "mediamarkt poland"],
    configKey: "mmpl",
    create: () => new MediaMarktPoland(),
  },
  {
    name: "MediaMarkt Spain",
    value: "mediamarkt spain",
    aliases: ["mmes", "mediamarktspain", "mediamarkt spain"],
    configKey: "mmes",
    create: () => new MediaMarktSpain(),
  },
  {
    name: "MediaMarkt Turkey",
    value: "mediamarkt turkey",
    aliases: ["mmtr", "mediamarktturkey", "mediamarkt turkey"],
    configKey: "mmtr",
    create: () => new MediaMarktTurkey(),
  },
  {
    name: "Saturn",
    value: "saturn",
    aliases: ["saturn"],
    configKey: "saturn",
    create: () => new Saturn(),
  },
];

export async function getStoreAndStoreConfig(config: ConfigModel): Promise<{
  store: Store;
  storeConfig: StoreConfiguration;
  args: CliArguments;
}> {
  const args: CliArguments = await yargs(hideBin(process.argv))
    .options({
      headless: { type: "boolean", default: true },
      sandbox: { type: "boolean", default: true },
      shmUsage: { type: "boolean", default: true },
      store: { type: "string", default: "" },
    })
    .parseAsync();
  const storeArgument = args.store || (await promptForStore());
  const definition = STORES.find((candidate) => candidate.aliases.includes(storeArgument.toLowerCase()));
  if (!definition) {
    throw new Error("Invalid store chosen!");
  }

  const store = definition.create();
  const storeConfig = config[definition.configKey];
  store.setSleepTimes(storeConfig.min_sleep_time, storeConfig.max_sleep_time);

  return { store, storeConfig, args };
}

function promptForStore(): Promise<string> {
  return select({
    message: "Please choose the desired store...",
    choices: STORES.map(({ name, value }) => ({ name, value })),
  });
}
