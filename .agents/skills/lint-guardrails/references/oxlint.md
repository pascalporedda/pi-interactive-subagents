# oxlint and Biome

## oxlint config

oxlint discovers `.oxlintrc.json` or `.oxlintrc.jsonc`, or `oxlint.config.ts` / `oxlint.config.mts` exporting `defineConfig({...})`. Use one config per directory. The TypeScript config needs Node 22.18+ or 24+. https://oxc.rs/docs/guide/usage/linter/config

## Native bans with messages

| Rule | Bans | Notes |
| --- | --- | --- |
| `no-restricted-imports` | modules, subpaths, named imports | `paths`, `patterns` (gitignore `group` or `regex`), `importNames`, `message`. Covers static imports, re-exports, and literal `import()`; not `require()` or computed imports. |
| `no-restricted-globals` | globals | `{ "name", "message" }` |
| `no-restricted-properties` | `object.property` access | `{ "object", "property", "message" }` |
| `typescript/no-restricted-types` | type names | `{ "types": { "Name": "message" } }`, no type information needed |

```json
{
  "rules": {
    "no-restricted-imports": ["error", {
      "paths": [
        { "name": "node:fs", "message": "Use src/lib/file-manager.ts." },
        { "name": "lodash", "importNames": ["isPlainObject"], "message": "Use isRecord from src/lib/guards.ts." }
      ],
      "patterns": [{ "group": ["**/legacy/*"], "message": "Use the modules in src/api/." }]
    }],
    "no-restricted-properties": ["error", {
      "object": "JSON", "property": "parse", "message": "Use parseJson from src/lib/json.ts."
    }],
    "typescript/no-restricted-types": ["error", {
      "types": { "LegacyUser": "Use User from src/api/user-schema.ts." }
    }]
  },
  "overrides": [
    { "files": ["src/lib/file-manager.ts", "src/lib/json.ts"], "rules": { "no-restricted-imports": "off", "no-restricted-properties": "off" } }
  ]
}
```

Docs: https://oxc.rs/docs/guide/usage/linter/rules/eslint/no-restricted-imports, https://oxc.rs/docs/guide/usage/linter/rules/eslint/no-restricted-properties, https://oxc.rs/docs/guide/usage/linter/rules/typescript/no-restricted-types

## Boundary rules without type information

- `typescript/consistent-type-assertions`: `assertionStyle` is `as`, `angle-bracket`, or `never`. `objectLiteralTypeAssertions` and `arrayLiteralTypeAssertions` are `allow`, `allow-as-parameter`, or `never`. Setting both literal options to `never` forces `satisfies` or annotations on fresh objects. `assertionStyle: "never"` bans every assertion; propose it only where there are almost none.
- `typescript/no-non-null-assertion`.

## Type-aware rules

These have been stable since July 2026 (tsgolint v7). They need the `oxlint-tsgolint` dependency plus `--type-aware` or root `options.typeAware: true`, and a `tsconfig.json` covering the files. They ran on TypeScript 7.0.2, where typescript-eslint's typed rules are not available.

- `typescript/no-unnecessary-type-assertion`
- `typescript/no-unnecessary-condition`: catches redundant guards on typed values and usually finds many existing violations.
- `typescript/no-unsafe-type-assertion`: also flags `JSON.parse(raw) as User` (an assertion from `any`) and `raw as User` on `unknown`.
- `typescript/no-redundant-type-constituents`

They report fixed messages; there is no custom message option.

Docs: https://oxc.rs/docs/guide/usage/linter/type-aware, https://oxc.rs/docs/guide/usage/linter/rules

## Syntax bans: JS plugins

oxlint has no native `no-restricted-syntax`. Two options:

1. `oxlint-plugin-eslint` runs ESLint's rule with esquery selectors inside oxlint. The name `eslint` is reserved, so register it under an alias:

```json
{
  "jsPlugins": [{ "name": "eslint-js", "specifier": "oxlint-plugin-eslint" }],
  "rules": {
    "eslint-js/no-restricted-syntax": ["error",
      { "selector": "NewExpression[callee.name='Promise'] CallExpression[callee.name='setTimeout']", "message": "Use sleep from src/lib/async.ts." },
      { "selector": "FunctionDeclaration[id.name=/^(isPlainObject|isObject)$/]", "message": "Use isRecord from src/lib/guards.ts." }
    ]
  }
}
```

2. A local plugin, `"jsPlugins": ["./lint/local.mjs"]`:

```js
export default {
  meta: { name: "local" },
  rules: {
    "no-legacy-read": {
      create: (context) => ({
        CallExpression(node) {
          if (node.callee.type === "Identifier" && node.callee.name === "legacyRead") {
            context.report({ node, message: "Use fileManager.read from src/lib/file-manager.ts." });
          }
        },
      }),
    },
  },
};
```

JS plugins are alpha, outside semver, and have no type information. They are much slower than native rules: one report measured 0.09 s native against 1.4 s with a single JS rule on 1,499 files. Prefer a native rule whenever one fits.

Docs: https://oxc.rs/docs/guide/usage/linter/js-plugins, https://oxc.rs/blog/2026-03-11-oxlint-js-plugins-alpha#eslint-rules, https://github.com/oxc-project/oxc/issues/31095

## Biome

- `noRestrictedImports`: messages per path, named-import restrictions, glob patterns. It also covers `require()`.
- `noRestrictedTypes`: a message per type, with an optional `use` replacement.
- `noNonNullAssertion`.
- GritQL plugins ban syntax patterns with `register_diagnostic`.

```json
{
  "plugins": ["./lint/no-legacy-read.grit"],
  "linter": { "rules": { "style": {
    "noRestrictedImports": { "level": "error", "options": { "paths": { "node:fs": "Use src/lib/file-manager.ts." } } },
    "noRestrictedTypes": { "level": "error", "options": { "types": { "LegacyUser": "Use User from src/api/user-schema.ts." } } }
  } } }
}
```

```grit
`legacyRead($args)` as $call where {
  register_diagnostic(span = $call, message = "Use fileManager.read from src/lib/file-manager.ts.")
}
```

Docs: https://biomejs.dev/linter/rules/no-restricted-imports/, https://biomejs.dev/linter/rules/no-restricted-types/, https://biomejs.dev/guides/plugins/
