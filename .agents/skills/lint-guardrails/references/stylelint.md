# stylelint

Current major: 18 (18.2.0, December 2, 2026). https://stylelint.io/changelog/

## Already in the presets

`stylelint-config-recommended`, and therefore `stylelint-config-standard`, enables these duplication rules:

- `no-duplicate-selectors`
- `declaration-block-no-duplicate-properties` (ignores consecutive duplicates with different syntaxes, used for fallbacks)
- `declaration-block-no-duplicate-custom-properties`
- `declaration-block-no-shorthand-property-overrides`
- `keyframe-block-no-duplicate-selectors`
- `no-duplicate-at-import-rules`
- `font-family-no-duplicate-names`

Do not propose these when the repo extends either preset. Check whether `declaration-block-no-redundant-longhand-properties` is enabled in the preset version the repo uses before proposing it.

Source: https://github.com/stylelint/stylelint-config-recommended/blob/main/index.js

These rules work within one block or one stylesheet. Two classes in different files with the same declarations are not caught; search for them, or use a clone detector.

## Enforcing design tokens

Every rule takes a custom message as a secondary option: `[primaryOption, { "message": "..." }]`. https://stylelint.io/user-guide/configure/#message

```json
{
  "rules": {
    "color-no-hex": [true, { "message": "Use a color token from styles/tokens.css." }],
    "color-named": ["never", { "message": "Use a color token from styles/tokens.css." }],
    "function-disallowed-list": [["rgb", "rgba", "hsl", "hsla"], { "message": "Use a color token from styles/tokens.css." }],
    "declaration-property-value-disallowed-list": [
      { "/^(margin|padding|gap)/": ["/\\d+px/"] },
      { "message": "Use a spacing token from styles/tokens.css." }
    ]
  },
  "overrides": [
    {
      "files": ["styles/tokens.css"],
      "rules": {
        "color-no-hex": null,
        "color-named": null,
        "function-disallowed-list": null,
        "declaration-property-value-disallowed-list": null
      }
    }
  ]
}
```

Stylelint 18 adds two built-in rules for custom properties:

- `value-type-custom-property-required-list` (experimental): require a custom property for value types such as `color` or `length`.
- `declaration-property-custom-property-allowed-list`: restrict which custom properties each property may use, for example only `--color-*` for `color`.

https://stylelint.io/migration-guide/to-18/

The plugin `stylelint-declaration-strict-value` (1.13.0, November 2026, supports stylelint 18) requires variables or functions per property: `"scale-unlimited/declaration-strict-value": ["/color$/", { "ignoreFunctions": false }]`. It is a new dependency, so prefer the built-in rules first. https://github.com/AndyOGo/stylelint-declaration-strict-value

## Tailwind CSS files

With Tailwind v4, the CSS entry file holds the tokens in `@theme`. These native options let it pass `stylelint-config-standard` 41 and require tokens in the custom CSS around it:

```js
// stylelint.config.js
export default {
  extends: ["stylelint-config-standard"],
  rules: {
    "at-rule-no-unknown": [true, {
      ignoreAtRules: ["theme", "utility", "variant", "custom-variant", "source", "plugin", "config", "reference"],
    }],
    "at-rule-disallowed-list": [["apply"], { message: "Put utilities in the markup or extract a component instead of @apply." }],
    "import-notation": "string",
    "custom-property-pattern": "^(?:[a-z][a-z0-9]*(?:-{1,2}[a-z0-9]+)*(?:-\\*)?|\\*)$",
    "value-type-custom-property-required-list": [
      ["color", "length"],
      { ignoreValues: ["0", "transparent", "currentcolor"], message: "Use a token from the @theme block in src/styles.css." },
    ],
  },
};
```

- `value-type-custom-property-required-list` skips custom property declarations, so the `@theme` block itself needs no override.
- `custom-property-pattern` allows the `--color-*: initial` reset.
- Banning `@apply` closes a gap: the class linter does not check its arguments. In a repo that keeps `@apply`, drop the ban and add `"at-rule-prelude-no-invalid": [true, { ignoreAtRules: ["apply"] }]`.
- Tailwind v3 CSS also needs `tailwind` and `screen` in `ignoreAtRules`.
- Legacy `theme(colors.brand)` calls need `"function-no-unknown": [true, { ignoreFunctions: ["theme"] }]` and still trip `value-no-invalid`; replace them with `var(--color-brand)`. This point is from the docs only; the config above was run.

Class names in templates are a separate check: [tailwind.md](tailwind.md).

## Rollout

Raw-value rules usually find many existing violations. Run them first, report the count, and start with `"severity": "warning"` when the count is not small.
