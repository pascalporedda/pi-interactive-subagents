# CSS domain rules

Design tokens, shared classes, and components are the owners of visual rules.

## Use the token, not its value

Bad: raw values that copy existing tokens, plus a duplicate property and selector.

```css
.invite-button {
  color: #1d4ed8;
  padding: 8px;
  color: #1d4ed8;
}

.invite-button {
  border-radius: 4px;
}
```

Good: tokens, one block, and the existing class reused where it fits.

```css
.invite-button {
  color: var(--color-primary);
  padding: var(--space-2);
  border-radius: 4px;
}
```

Before writing a new class, search for an existing class or component with the same declarations. Prefer applying it over copying its declarations.
