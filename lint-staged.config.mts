import type { Configuration } from "lint-staged";

const config: Configuration = {
  "*.{ts,js,json,css,scss,md,yml,html}": ["oxfmt --no-error-on-unmatched-pattern"],
};

export default config;
