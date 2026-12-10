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
