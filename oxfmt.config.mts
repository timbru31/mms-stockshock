import { defineConfig } from "oxfmt";

export default defineConfig({
  printWidth: 140,
  sortPackageJson: false,
  ignorePatterns: ["node_modules/", "pnpm-lock.yaml"],
});
