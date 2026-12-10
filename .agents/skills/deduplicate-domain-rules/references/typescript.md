# TypeScript domain rules

Examples show decisions, not permission to change behavior or add dependencies.

## Copied helper: use the owner

Bad: a local copy of a guard that already exists.

```typescript
function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
```

Good: import the owner.

```typescript
import { isRecord } from "../lib/guards.ts";
```

Check behavior first. A guard using `Object.prototype.toString.call(value) === "[object Object]"` rejects class instances and is a different rule.

## One concept, one owner

Bad: the allowed values exist three times and will drift.

```typescript
type Role = "reader" | "editor" | "admin";
const userSchema = z.object({ role: z.enum(["reader", "editor", "admin"]) });
if (!["reader", "editor", "admin"].includes(input.role)) throw new Error("Invalid role");
```

Good: one catalog, with the type and schema derived from it.

```typescript
export const roles = ["reader", "editor", "admin"] as const;
export type Role = (typeof roles)[number];
export const userSchema = z.object({ role: z.enum(roles) });
```

The inline check disappears because the schema owns it.

## Mode flags: split policy from mechanics

Bad: one function serves two policies through a boolean.

```typescript
function normalizeEmail(email: string, strict: boolean): string {
  const value = email.trim().toLowerCase();
  if (strict && !value.includes("@")) throw new Error("Invalid email");
  return value;
}
```

Good: normalization stays policy-free, and validation lives at the boundary that needs it.

```typescript
const normalizeEmail = (email: string) => email.trim().toLowerCase();
const invite = inviteSchema.parse({ ...body, email: normalizeEmail(body.email) });
```

## Similar is not the same

Do not route this through a shared `toErrorResponse` that returns plain text with status 500:

```typescript
return Response.json(
  { message: "Too many invites" },
  { status: 429, headers: { "Retry-After": String(retryAfterSeconds) } },
);
```

The shared helper would drop the status, the JSON body, and `Retry-After`. Widening it for one caller is also wrong. Keep the local response.

## Enforce with a linter

Prefer oxlint or Biome when the repo has them. Native oxlint rules in `.oxlintrc.json`:

```json
{
  "rules": {
    "no-restricted-imports": ["error", {
      "paths": [{ "name": "lodash/isPlainObject", "message": "Use isRecord from src/lib/guards.ts." }],
      "patterns": [{ "group": ["**/legacy/validation*"], "message": "Use the schemas in src/api/." }]
    }],
    "no-restricted-properties": ["error", {
      "object": "JSON", "property": "parse", "message": "Use parseJson from src/lib/json.ts."
    }],
    "typescript/no-restricted-types": ["error", {
      "types": { "LegacyUser": "Use User from src/api/user-schema.ts." }
    }]
  }
}
```

`no-restricted-imports` covers static imports, re-exports, and literal `import()`, but not `require()`.

Syntax patterns, such as a hand-written sleep, need oxlint's ESLint-compatible JS plugin. JS plugins are alpha and slower, so propose them only when a native rule cannot express the ban:

```json
{
  "jsPlugins": [{ "name": "eslint-js", "specifier": "oxlint-plugin-eslint" }],
  "rules": {
    "eslint-js/no-restricted-syntax": ["error", {
      "selector": "NewExpression[callee.name='Promise'] CallExpression[callee.name='setTimeout']",
      "message": "Use sleep from src/lib/async.ts."
    }]
  }
}
```

Biome equivalents: `noRestrictedImports` and `noRestrictedTypes` with messages, and GritQL plugins with `register_diagnostic` for syntax patterns.

Docs: https://oxc.rs/docs/guide/usage/linter/rules/eslint/no-restricted-imports, https://oxc.rs/docs/guide/usage/linter/js-plugins, https://biomejs.dev/linter/rules/no-restricted-imports/
