import { defineConfig } from "oxlint";

export default defineConfig({
  plugins: ["eslint", "typescript", "unicorn", "oxc"],
  categories: { correctness: "error", suspicious: "error", perf: "error", nursery: "error", pedantic: "error", restriction: "error" },
  env: { node: true, browser: true },
  options: { typeAware: true },
  rules: {
    "typescript/explicit-member-accessibility": "off",
    "oxc/no-optional-chaining": "off",
    "oxc/no-async-await": "off",
    "eslint/class-methods-use-this": "off",
    "eslint/no-undefined": "off",
    "typescript/promise-function-async": "off",
    "typescript/prefer-readonly-parameter-types": "off",
    "no-await-in-loop": "off",
    "no-underscore-dangle": ["error", { allow: ["_socket"] }],
    "no-unused-vars": [
      "error",
      {
        args: "all",
        argsIgnorePattern: "^_",
        caughtErrors: "all",
        caughtErrorsIgnorePattern: "^_",
        destructuredArrayIgnorePattern: "^_",
        varsIgnorePattern: "^_",
        ignoreRestSiblings: true,
      },
    ],
    "typescript/no-unused-vars": [
      "error",
      {
        args: "all",
        argsIgnorePattern: "^_",
        caughtErrors: "all",
        caughtErrorsIgnorePattern: "^_",
        destructuredArrayIgnorePattern: "^_",
        varsIgnorePattern: "^_",
        ignoreRestSiblings: true,
      },
    ],
    "typescript/restrict-template-expressions": ["error", { allowNumber: true }],
  },
});
