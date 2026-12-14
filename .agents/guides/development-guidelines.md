# Development Guidelines

## General Rules

- Follow the Testing section of the root `AGENTS.md` when deciding whether and how to test a change
- Follow existing patterns in the codebase
- When in doubt, search for similar existing code and follow that pattern
- Use existing ESLint rules - they're comprehensive and enforced in CI
- Do not use `//eslint-disable-next-line` comments to fix type issues

## Comments

Keep comments sparse — only write ones that are necessary.

- Do NOT narrate what the code does (e.g. `// loop over items`, `// GET /configs — ...`, `// Create the modal`). The code and signatures already say this.
- Only comment what the code can't convey: non-obvious intent, a subtle ordering requirement, or a rule set outside our code (a vendor, warehouse, browser or protocol quirk).
- A comment that explains or justifies confusing code of ours is a signal to change the code: rename, extract, type or refactor. If that is out of scope, note the follow-up in the PR and leave one line at most.
- Don't record change history (`previously`, `no longer`, `fix for`); that belongs in the commit or PR.
- Prefer one short line over a multi-line block. Cut rationale down to the load-bearing sentence.
- Don't add header/banner comments summarizing a component or function; let the name and types speak.

```typescript
// ❌ BAD — narrates the obvious, over-explains
// GET /configs/:id/references — features, constants, and configs that
// reference this config via `@const:key`. Scoped to the project + globals.
router.get("/:id/references", ...)

// ❌ BAD — history and a justification instead of a fix
// This pre-check used to demand nothing because the scoped list is empty for
// a base Config; the engine backstopped it, so we now check both here.

// ✅ GOOD — only the non-obvious caveat survives
// Spans both collections: configs and constants share the @const: namespace.
router.get("/:id/references", ...)
```

## Code Quality

- TypeScript: Use strict types. Never use `any`. If you don't know the type, use `unknown`.
- If data is coming from an untrusted source (like the request body or JSON.parse), it should start out as `unknown` until you validate it (usually with zod).
- Remove unused variables, params and imports. Do not prefix them with `_` to silence the lint rule.
- Console logging: Avoid `console.log` in production code (ESLint warns). On the back-end, you can import from `util/logger` instead.

## Common Patterns

### Zod Validation

```typescript
import { z } from "zod";

const mySchema = z.object({
  name: z.string(),
  count: z.number().int().positive(),
});

type MyType = z.infer<typeof mySchema>;
```

### Type Definitions

- Shared types go in `packages/shared/types/*.d.ts`
- Use `.d.ts` files for type-only definitions
- Export types with `export type` or `export interface`
- Only declare types/interfaces from scratch when there is no Zod schema. When there is a corresponding Zod schema, use that as the source of truth and infer the type.

### Environment Variables

- Back-end: Define in `packages/back-end/src/util/secrets.ts`
- Front-end: Define in `packages/front-end/pages/api/init.ts` and `packages/front-end/services/env.ts`
- Use environment-specific `.env.local` files for local overrides
- DO NOT reference `process.env` directly outside of the files above.
- Standalone CLIs (such as `packages/dbt`) read their environment in their entry point only, never in library code.

## Code Quality Commands

- **Format**: `pnpm pretty` (writes), `pnpm pretty:check` (verifies)
- **Lint**: `pnpm lint` (auto-fixes lint issues), `pnpm lint:ci` (verifies)
- **Docs frontmatter**: `node scripts/check-docs-frontmatter.mjs`
- **Type check**: `pnpm type-check` (all packages)
- **Everything CI runs**: `pnpm ci`

## Key Principles

1. **Respect package boundaries** - front-end, back-end, and shared have strict import restrictions
2. **Use design system components** - don't import Radix UI directly in front-end
3. **Follow existing patterns** - search the codebase for similar code
4. **Use pnpm** - this is a pnpm workspace
5. **TypeScript strict mode** - use proper types, avoid `any`
6. **Check commercial features** - use `hasCommercialFeature()` for premium functionality
7. **Router pattern for APIs** - organize by resource with dedicated router files
8. **Leverage the BaseModel** - when adding a new model, default to using the BaseModel except for rare cases
9. **Use permissionsUtil** - when checking permissions, leverage the permissionsUtil class and it's included helpers

These rules ensure consistency and maintainability across the GrowthBook codebase.
