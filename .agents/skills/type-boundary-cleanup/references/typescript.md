# TypeScript boundary cleanup

TypeScript types are erased. An annotation, assertion, generic argument, or user-written type predicate does not validate runtime data. Trace the producer before trusting its type. Use the project's existing validation tools when available.

## Trusted values: remove only redundant checks

Assume `loadValidatedNames` actually validates every element and returns `string[] | null`.

Bad — repeats guarantees already established by the producer:

```typescript
const names = loadValidatedNames();
const count = names !== null && Array.isArray(names) ? names.length : 0;
```

Good — retains the null fallback, including zero for an empty array:

```typescript
const names = loadValidatedNames();
const count = names?.length ?? 0;
```

Do not make this change if the producer merely casts JSON to that return type.

## Unknown input: validate what you actually use

Bad — parsing JSON does not establish a contract:

```typescript
const payload = JSON.parse(raw) as { name: string };
return payload.name.trim();
```

Good — narrow the unknown value before accessing it:

```typescript
const payload: unknown = JSON.parse(raw);
if (
  typeof payload !== "object" ||
  payload === null ||
  !("name" in payload) ||
  typeof payload.name !== "string"
) {
  throw new Error("Invalid name");
}
return payload.name.trim();
```

This establishes only the shape needed here, not a complete DTO. Do not label it as one. Preserve existing parse errors, property-presence policy, and validation order; changing malformed-input handling is a behavior change.

## Owned catalogs: avoid membership casts

Bad — asserts that external input is already a catalog member:

```typescript
const roles = ["reader", "editor"] as const;
if (roles.includes(input as (typeof roles)[number])) {
  return input;
}
return "reader";
```

Good — derive the narrowed value from the catalog:

```typescript
const roles = ["reader", "editor"] as const;
return roles.find((role) => role === input) ?? "reader";
```

Assume `input` is a string. Preserve strict equality and the fallback; do not add coercion or case normalization. `as const` preserves literal types; it is not runtime validation.

## Fresh producers: check contracts without assertions

Bad — a cast can conceal a producer mismatch:

```typescript
type Response = { count: number };
const response = { count: names.length } as Response;
```

Good — check a freshly constructed value:

```typescript
type Response = { count: number };
const response = { count: names.length } satisfies Response;
```

`satisfies` is a compile-time check, not validation for external data. A brand or type predicate is only as trustworthy as the code establishing it.

## Restated types: derive from the owner

Bad: hand-written copies of a schema type and of a value list.

```typescript
interface InviteUser {
  id: string;
  email: string;
  role: "reader" | "editor" | "admin";
}
export const STATUSES = ["pending", "accepted"];
export type Status = "pending" | "accepted";
```

Good: use `User` directly and derive the rest.

```typescript
import type { User } from "../api/user-schema.ts";

type InviteSummary = Pick<User, "id" | "email">;
export const STATUSES = ["pending", "accepted"] as const;
export type Status = (typeof STATUSES)[number];
```

Use `z.infer`, generated OpenAPI or ORM types, `Pick`, `Omit`, `ReturnType`, `Parameters`, and indexed access. A deliberately different contract, such as a public response that hides fields, may have its own type; build it from the owner with `Pick` or `Omit` when that expresses it.

## Silent fallbacks: do not invent values

Assume `createHost` writes the host and its counter in the same transaction.

Bad: the fallback and clamp turn a broken invariant into a plausible number.

```typescript
const count = (await tx.getCounter(domain)) ?? 1;
await tx.setCounter(domain, Math.max(0, count - 1));
```

Good: fail where the guarantee breaks.

```typescript
const count = await tx.getCounter(domain);
if (count === undefined) throw new Error(`Missing host counter for ${domain}`);
await tx.setCounter(domain, count - 1);
```

Keep the fallback when absence is a real state, such as a counter created lazily on first use.

## Repository-owned values are trusted

Bad: validating a constant defined in the repository.

```typescript
import { shareDomains } from "../config/share-domains.ts";
if (!Array.isArray(shareDomains)) throw new Error("shareDomains must be an array");
```

Good: use it. Validate config only where it is loaded from outside, such as from the environment or a user-provided file.

```typescript
return shareDomains.map((domain) => domain.toLowerCase());
```

## Checks that often remain necessary

- Nullish checks and discriminant narrowing for genuine unions.
- Element validation for unknown arrays: `Array.isArray` alone says nothing about their contents.
- `Number.isFinite`, range and integer checks: the `number` type includes `NaN` and infinities.
- Own-property checks when inherited keys must not count. Index signatures and `Record` types do not prove that an external key exists.
- Narrow, documented assertions at framework seams when better producer typing is impractical.

Verify existing behavior for null, undefined, zero, false, empty strings, malformed input, and error order where relevant. Do not replace `||` with `??` as incidental cleanup: their fallback behavior differs.

## Enforce with a linter

Candidate oxlint rules for `.oxlintrc.json`. These need no type information:

```json
{
  "rules": {
    "typescript/consistent-type-assertions": ["error", {
      "assertionStyle": "as",
      "objectLiteralTypeAssertions": "never",
      "arrayLiteralTypeAssertions": "never"
    }],
    "typescript/no-non-null-assertion": "error",
    "typescript/no-restricted-types": ["error", {
      "types": { "InviteUser": "Use User from src/api/user-schema.ts." }
    }]
  }
}
```

`assertionStyle: "never"` bans all assertions; propose it only for code that already has almost none.

Type-aware rules catch redundant checks and assertions directly: `typescript/no-unnecessary-type-assertion`, `typescript/no-unnecessary-condition`, `typescript/no-unsafe-type-assertion`, and `typescript/no-redundant-type-constituents`. They need the `oxlint-tsgolint` dependency and `--type-aware` (or `options.typeAware: true`), so ask before adding them. Expect many existing violations from `no-unnecessary-condition`, and report the count before proposing it as an error.

Biome: `noNonNullAssertion` and `noRestrictedTypes`.

Docs: https://oxc.rs/docs/guide/usage/linter/rules, https://oxc.rs/docs/guide/usage/linter/type-aware
