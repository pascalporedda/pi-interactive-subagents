# Tailwind CSS

Checked in December 2026 with Tailwind 4.3.5 and 3.4.19, eslint-plugin-better-tailwindcss 4.12.0, ESLint 10.16, and oxlint 1.97.

## Tailwind does not enforce its own theme

- v4: `@theme { --color-*: initial; --color-brand: ...; }` removes the default palette, and `--*: initial` removes every default namespace. Classes that no longer exist are skipped silently. Arbitrary values such as `bg-[#1d4ed8]` and `bg-(--x)` still compile, and so does `p-13`, because spacing is a multiplier of `--spacing`. Only an unknown utility inside `@apply` fails the build.
- v3: set `theme.colors` instead of `theme.extend.colors` to replace the palette. Check presets and per-utility overrides too.

So a passing build proves nothing about tokens. A class linter is the check.

Docs: https://tailwindcss.com/docs/theme#overriding-the-default-theme

## Class linter: eslint-plugin-better-tailwindcss

It reads `class` and `className` attributes and `clsx`, `cn`, `cva`, and `tv` calls out of the box; add project helpers with the `selectors` setting. It supports Tailwind `^3.3` and `^4.1.17`. Three rules are enough:

- `no-unknown-classes`: a class that does not exist in the project's theme, including `bg-blue-500` once the palette is removed. It was called `no-unregistered-classes` before 4.0.
- `no-restricted-classes`: regex bans with a message, and an optional fix. Use it for arbitrary values and for theme classes that have a project replacement.
- `no-concatenated-classes`: `` `bg-${tone}` ``. Use a map of complete class strings instead.

Point it at the real theme with `entryPoint` (v4, the CSS file that imports `tailwindcss`) or `tailwindConfig` (v3). Without either, it silently checks against the default theme.

ESLint, for TSX and Vue:

```js
// eslint.config.js
import { defineConfig } from "eslint/config";
import tailwind from "eslint-plugin-better-tailwindcss";
import tseslint from "typescript-eslint";
import vueParser from "vue-eslint-parser";

const tailwindRules = {
  "better-tailwindcss/no-unknown-classes": "error",
  "better-tailwindcss/no-concatenated-classes": "error",
  "better-tailwindcss/no-restricted-classes": ["error", {
    restrict: [
      { pattern: "[\\[\\]]|(?:-|/)\\(", message: "Use a theme utility from src/styles.css, not an arbitrary value." },
      { pattern: "^(.*[:-])?bg-white(?=[/!]|$)", message: "Use bg-surface." },
    ],
  }],
};

export default defineConfig([
  {
    plugins: { "better-tailwindcss": tailwind },
    settings: { "better-tailwindcss": { entryPoint: "src/styles.css" } },
    // Tailwind v3: { tailwindConfig: "tailwind.config.js" }
  },
  {
    files: ["src/**/*.tsx"],
    languageOptions: { parser: tseslint.parser, parserOptions: { ecmaFeatures: { jsx: true } } },
    rules: tailwindRules,
  },
  {
    files: ["src/**/*.vue"],
    languageOptions: { parser: vueParser, parserOptions: { parser: tseslint.parser } },
    rules: tailwindRules,
  },
]);
```

Merge the blocks into the repo's existing flat config instead of replacing its parsers. Astro uses `astro-eslint-parser` the same way.

Oxlint, for JS, JSX, TS, and TSX only:

```json
{
  "jsPlugins": ["eslint-plugin-better-tailwindcss"],
  "settings": { "better-tailwindcss": { "entryPoint": "src/styles.css" } },
  "rules": {
    "better-tailwindcss/no-unknown-classes": "error",
    "better-tailwindcss/no-concatenated-classes": "error",
    "better-tailwindcss/no-restricted-classes": ["error", {
      "restrict": [{ "pattern": "[\\[\\]]|(?:-|/)\\(", "message": "Use a theme utility from src/styles.css, not an arbitrary value." }]
    }]
  }
}
```

Oxlint does not see Vue or Astro templates, so those files need the ESLint setup. JS plugins are alpha, and one report from August 2026 measured a lint run going from 25 s to 60 s with this plugin, before later caching work. Time it on the repo.

The bracket pattern also rejects arbitrary variants such as `[&>*]:p-4`. Restriction patterns see the whole class, so account for variants (`hover:`), modifiers (`/90`), and `!`, as the `bg-white` example does.

Optional v4-only rules: `no-conflicting-classes` (`flex grid`), `no-deprecated-classes`, and `enforce-canonical-classes` (about 1 s startup). Start with the three above, not the whole preset.

Docs: https://github.com/schoero/eslint-plugin-better-tailwindcss

## Other options

- Biome 2.6 has native Tailwind rules across JSX, Vue, and Astro, including `noTailwindRestrictedClasses` with a message, plus arbitrary-value and raw-color rules. It has no unknown-class rule. Use it in repos that already run Biome. https://biomejs.dev/blog/biome-v2-6/
- `oxlint-tailwindcss` 1.17 is a separate oxlint JS plugin with `no-unknown-classes` and `no-arbitrary-value`, also TSX only. https://github.com/sergioazoc/oxlint-tailwindcss
- `eslint-plugin-tailwindcss` 4.4 has `no-arbitrary-value` and `no-custom-classname` and supports v4. https://github.com/francoismassart/eslint-plugin-tailwindcss

Only the eslint-plugin-better-tailwindcss snippets above were run; the rest are checked against docs.

## What the class linter misses

- Inline `style` attributes.
- `@apply` in CSS files; see the Tailwind section in [stylelint.md](stylelint.md).
- Class names that arrive at runtime from data.

Before a rule blocks, check per repo that a token class passes, and that a removed palette class, `bg-[#1d4ed8]`, `p-[13px]`, `bg-(--foo)`, and an interpolated class fail, in every file type the repo uses.
