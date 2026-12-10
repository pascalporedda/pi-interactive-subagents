# ESLint

Use this only when the repo already runs ESLint. Current versions as of December 2026: ESLint 10.16, typescript-eslint 8.75.

## Config

- Flat config is the only config system in ESLint 10. eslintrc was removed.
- `defineConfig`, `globalIgnores`, and `extends` come from `eslint/config`.
- Exempt the owner with a later block scoped by `files`, not with `globalIgnores`, which stops linting the owner entirely.
- Rule options are replaced, not merged. An override that turns a rule back on must restate all of its options.
- Check the effective config for a file with `npx eslint --print-config <file>`.

Docs: https://eslint.org/docs/latest/use/configure/configuration-files, https://eslint.org/docs/latest/use/migrate-to-10.0.0

## Core bans with messages

| Rule | Bans | Notes |
| --- | --- | --- |
| `no-restricted-imports` | modules, named imports | `paths` (exact specifier) and `patterns` (`group` gitignore list or `regex`). Both take `message`, `importNames`, and `allowImportNames`; patterns also take `importNamePattern`, `allowImportNamePattern`, and `caseSensitive`. `allowTypeImports` (ESLint 9.37+) bans runtime imports but allows `import type`. Checks static imports and re-exports by the written specifier, not `import()` or `require()`. |
| `no-restricted-syntax` | esquery selectors | `{ selector, message }` |
| `no-restricted-properties` | `object.property` | `object`, `property`, `message`, `allowObjects`, `allowProperties`. Also checks destructuring. |
| `no-restricted-globals` | globals | `{ globals: [{ name, message }], checkGlobalObject: true }` also catches `globalThis.x`, `window.x`, `self.x`. |
| `no-restricted-exports` | export names | No custom message. Use a selector when the message must name the replacement. |

`@typescript-eslint/no-restricted-imports` was deprecated in typescript-eslint 8.65. Use the core rule with `allowTypeImports`.

## TypeScript rules

`@typescript-eslint/no-restricted-types` bans type names with a message, plus an optional `fixWith` autofix or `suggest` list. Neither adds an import, so autofix only when the replacement is already in scope.

Without type information:

- `consistent-type-assertions`: `assertionStyle` (`as`, `angle-bracket`, `never`), plus `objectLiteralTypeAssertions` and `arrayLiteralTypeAssertions` (`allow`, `allow-as-parameter`, `never`).
- `no-non-null-assertion`.

With type information (`parserOptions.projectService: true`):

- `no-unnecessary-condition`: redundant guards on typed values.
- `no-unnecessary-type-assertion`.
- `no-unsafe-type-assertion`: also flags `JSON.parse(raw) as User`.
- `no-redundant-type-constituents`.
- `strict-boolean-expressions`, `no-unnecessary-type-conversion`, `no-unnecessary-type-parameters`.

Typed linting costs roughly a TypeScript type check. typescript-eslint 8.75 supports TypeScript only up to 6.0 (peer `>=4.8.4 <6.1.0`). On TypeScript 7, use oxlint's type-aware rules instead; they ran on TypeScript 7.0.2.

Docs: https://typescript-eslint.io/rules/, https://typescript-eslint.io/getting-started/typed-linting/

## Example

```js
// eslint.config.js
import { defineConfig, globalIgnores } from "eslint/config";
import tseslint from "typescript-eslint";

export default defineConfig([
  globalIgnores(["dist/"]),
  {
    files: ["src/**/*.ts"],
    extends: [tseslint.configs.base],
    languageOptions: { parserOptions: { projectService: true, tsconfigRootDir: import.meta.dirname } },
    rules: {
      "no-restricted-imports": ["error", {
        paths: [
          { name: "node:fs", message: "Use src/lib/file-manager.ts." },
          { name: "lodash", importNames: ["isPlainObject"], message: "Use isRecord from src/lib/guards.ts." },
          { name: "./old-types", allowTypeImports: true, message: "Runtime values moved to src/api/." },
        ],
        patterns: [{ group: ["**/legacy/*"], message: "Use the modules in src/api/." }],
      }],
      "no-restricted-syntax": ["error",
        { selector: "NewExpression[callee.name='Promise'] CallExpression[callee.name='setTimeout']", message: "Use sleep from src/lib/async.ts." },
      ],
      "no-restricted-properties": ["error", { object: "JSON", property: "parse", message: "Use parseJson from src/lib/json.ts." }],
      "@typescript-eslint/no-restricted-types": ["error", { types: { LegacyUser: { message: "Use User from src/api/user-schema.ts." } } }],
      "@typescript-eslint/no-unnecessary-condition": "error",
      "@typescript-eslint/no-unsafe-type-assertion": "error",
    },
  },
  {
    files: ["src/lib/json.ts", "src/lib/async.ts"],
    rules: { "no-restricted-properties": "off", "no-restricted-syntax": "off" },
  },
]);
```

## Local rules without a package

Register an inline plugin and report by `messageId`:

```js
const local = {
  meta: { name: "local", version: "1.0.0" },
  rules: {
    "no-legacy-read": {
      meta: { type: "problem", schema: [], messages: { useFileManager: "Use fileManager.read from src/lib/file-manager.ts." } },
      create: (context) => ({
        "CallExpression[callee.name='legacyRead']"(node) {
          context.report({ node, messageId: "useFileManager" });
        },
      }),
    },
  },
};

// in a config block:
// plugins: { local },
// rules: { "local/no-legacy-read": "error" },
```

Docs: https://eslint.org/docs/latest/extend/custom-rules

## Rolling out over existing violations

Bulk suppressions let a new rule be an error for new code right away:

```sh
npx eslint --suppress-rule no-restricted-syntax .
```

This records current violations in `eslint-suppressions.json`; new violations still fail. Commit that file, and run `npx eslint --prune-suppressions .` as violations get fixed.

## Speed

- `--cache` (with `--cache-strategy content` when checkout timestamps change) skips unchanged files, but does not track cross-file types or imports. Run CI uncached.
- `--concurrency=auto` (ESLint 9.34+, default off) uses worker threads. For small or mostly cached runs it can be slower, and typed projects repeat setup per worker. Benchmark before enabling.
- To make an ESLint repo faster, propose oxlint in front of it: run `oxlint && eslint .`, and append `...(await oxlint.buildFromConfigFile("./.oxlintrc.json"))` from `eslint-plugin-oxlint` at the end of the ESLint config so ESLint skips rules oxlint already runs. `buildFromOxlintConfigFile` is deprecated, and `configs["flat/recommended"]` only covers oxlint's default rules.

Docs: https://eslint.org/docs/latest/use/command-line-interface, https://github.com/oxc-project/eslint-plugin-oxlint

## Plugins, only for a specific gap

- `eslint-plugin-import-x` 4.19: `no-restricted-paths` bans imports between folders by resolved file, with zone messages, so it catches aliases that `no-restricted-imports` misses; it needs a resolver that understands the repo's aliases. `no-cycle` is expensive.
- `eslint-plugin-boundaries` 7.4: architecture policies between file categories, with messages. Use it for several layer rules, not for one ban.
- `eslint-plugin-sonarjs` 4.2: `no-identical-functions` and `no-duplicate-string` flag duplication within one file only.
- `eslint-plugin-vue` 10.13:
  - `vue/no-restricted-syntax` covers template expressions.
  - `vue/no-restricted-static-attribute`, `vue/no-restricted-props`, `vue/no-restricted-component-names`, and `vue/no-restricted-component-options` take messages.
  - `vue/no-restricted-class` has no message.
  - oxlint JS plugins cannot run Vue rules, because those need the Vue parser.

Each plugin is a new dependency, so ask first.

Docs: https://github.com/un-ts/eslint-plugin-import-x, https://www.jsboundaries.dev/docs/quick-start/, https://eslint.vuejs.org/rules/
