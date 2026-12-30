# Repository Agent Instructions

This file provides guidance to all coding agents working in this repository.

## Build & Development Commands

```bash
# Install dependencies
pnpm install

# Initial setup (builds shared deps + stats engine)
pnpm setup

# Development (starts back-end, front-end, and shared in watch mode)
pnpm dev              # Full dev with stats engine activated
pnpm dev:apps         # Without stats engine
pnpm dev:back-end     # Back-end only

# Building
pnpm build:deps       # Build shared packages (sdk-js, sdk-react, shared)
pnpm build:app        # Build back-end + front-end
pnpm build            # Full build (deps + app)

# Code quality
pnpm lint             # ESLint with auto-fix
pnpm type-check       # TypeScript check all packages
pnpm pretty           # Prettier formatting (writes)
pnpm pretty:check     # Prettier check only
node scripts/check-docs-frontmatter.mjs  # Validate docs frontmatter

# Single-package type-check
pnpm --filter front-end type-check
pnpm --filter back-end type-check
pnpm --filter shared type-check

# OpenAPI spec generation
pnpm --filter back-end generate-openapi  # Regenerate spec from Zod validators
pnpm doc-gen                             # Regenerate event webhook docs from shared event schemas

# Testing
pnpm test             # All packages
pnpm --filter front-end test    # Front-end only (Vitest)
pnpm --filter back-end test     # Back-end only (Jest)
pnpm --filter shared test       # Shared only (Jest)

# Run a single test file
pnpm --filter back-end test path/to/test.ts
```

**Requirements:** Node.js 24+, pnpm 10.33.4, Python 3.9+ with Poetry (for stats engine), Docker (for MongoDB).

## Architecture

### Monorepo Structure (pnpm workspaces)

- **`packages/front-end`** — Next.js 16 app (pages router), Vitest for tests, port 3000
- **`packages/back-end`** — Express API server, Jest for tests, MongoDB via Mongoose, port 3100
- **`packages/shared`** — Types, Zod validators, utilities shared between front-end and back-end
- **`packages/sdk-js`** — Published as `@growthbook/growthbook`, zero-dependency JS SDK
- **`packages/sdk-react`** — Published as `@growthbook/growthbook-react`, zero-dependency React SDK
- **`packages/stats`** — Python (Poetry) statistical engine for A/B testing

The `enterprise/` directories (`packages/front-end/enterprise/`, `packages/back-end/src/enterprise/`, `packages/shared/src/enterprise/`) hold non-open-source code and do not take outside contributions.

### Import Boundaries (ESLint-enforced)

| Package   | Can import from           |
| --------- | ------------------------- |
| front-end | shared, sdk-js, sdk-react |
| back-end  | shared, sdk-js            |
| shared    | sdk-js                    |
| sdk-js    | nothing (zero deps)       |
| sdk-react | sdk-js only (zero deps)   |

**Additional restrictions:**

- Front-end: Use `@/ui/` wrappers instead of direct Radix UI imports.
- Front-end: Use `router.push()` instead of `window.history.pushState/replaceState`.
- Back-end: Use `import { fetch } from "back-end/src/util/http.util"` instead of `node-fetch`.
- Shared: Do not use `.default()` on Zod schemas; use `defaultValues` in the BaseModel config instead.

### Back-end: Two API Types

1. **Internal API** (for front-end app): Controllers in `src/controllers/` + routers in `src/routers/`, session cookie auth, wrapped with `wrapController()`.
2. **External REST API** (for customers): Handlers in `src/api/`, mounted at `/api/v2/` and `/api/v1/` (prefer v2 when both exist), API key Bearer auth, uses `createApiRequestHandler()`.

New routers go in `src/routers/`, not in `src/app.ts` (legacy pattern).

### Back-end: BaseModel Pattern

New data models use `MakeModelClass()` in `src/models/`. Define a Zod schema in shared, configure collection name and ID prefix, extend with permission methods (`canRead`, `canCreate`, `canUpdate`, `canDelete`). Register on `RequestContext` in `src/services/context.ts` for access via `context.models.myResources`.

### Front-end: Data Fetching

- **Read:** `useApi<T>("/endpoint")` — SWR-based hook with org-scoped caching.
- **Write:** `apiCall("/endpoint", { method: "POST", body: JSON.stringify(data) })` from `useAuth()`.
- **Cache refresh:** Call `mutate()` from `useApi` after mutations, or `mutateDefinitions()` for global state.

### Front-end: UI Component Hierarchy

1. **`@/ui/`** (design system) — preferred.
2. **`@radix-ui/themes`** — when `@/ui/` has no equivalent.
3. **`components/`** — existing domain-specific components.
4. Bootstrap is legacy — do not use it in new code.

### Permission System

Three tiers: global (`manageTeam`, `manageBilling`), project-scoped (`manageFeatures`, `createMetrics`), and environment-scoped (`publishFeatures`, `runExperiments`).

- **Front-end:** `usePermissionsUtil()` hook with methods such as `canCreateFeature({ project })`.
- **Back-end:** `context.permissions.canUpdateFeature(existing, updated)` from `getContextFromReq(req)`.
- **Commercial features:** `hasCommercialFeature("feature-name")` (front-end from `useUser()`), `context.hasPremiumFeature("feature-name")` (back-end).

## Code Conventions

- **TypeScript strict mode** — never use `any`; use `unknown` for untrusted data and validate it with Zod.
- **Environment variables** — only reference `process.env` in `back-end/src/util/secrets.ts` or `front-end/pages/api/init.ts`. Standalone CLIs (such as `packages/dbt`) read theirs in their entry point only.
- **Logging** — back-end uses `import { logger } from "util/logger"`, not `console.log`.
- **Zod as source of truth** — infer types from schemas (`z.infer<typeof mySchema>`); do not duplicate type definitions.
- **ESLint suppression** — never suppress lint errors by prefixing variables, params, or imports with `_`; remove unused code. Do not use `eslint-disable` comments to get around a type error.
- **Comments** — code should read without them. Comment only what the code cannot say: why it must be this way, or a rule set outside our code (vendor, warehouse, browser, protocol). No narration, no function or component summaries, no change history (`previously`, `no longer`, `fix for`). Keep the ones that remain to one short line.
- **A comment is not a fix** — when a comment would explain or justify confusing code of ours, rename, extract, type or refactor instead. If that is out of scope, say so in the PR and leave one line at most. A comment that keeps two places in sync or guards an invariant belongs in a shared constant, a type or a test.
- **Stale comments** — when you change code, fix or delete the comments it makes wrong.
- **Nullish comparisons** — use strict `===`/`!==`, never loose `==`/`!=`. When both `null` and `undefined` mean absent, normalize first: `(x ?? null) !== null`. Use `null`, not `undefined`, as the explicit “no value” sentinel in state and APIs when possible.

## Domain Rules

Existing code breaks each of these somewhere, so do not copy a neighbouring line that does. The guide named in each rule has the detail.

- **Copy** — sentence case, except `<Heading>`. Named GrowthBook resources are Title Case everywhere, including mid-sentence and in back-end error messages: Project, Data Source, Saved Group, Feature Flag, SDK Connection, Fact Metric, Config, Constant ("Select one or more Projects", not "projects"). Common nouns (experiment, metric, segment, environment) stay lowercase. Full glossary: `.agents/guides/ui-copy-style.md`.
- **Front-end UI** — icons come from Phosphor (`react-icons/pi`) or `@/components/Icons`; never add `react-icons/fa` or `react-icons/bs`, even in a file that already imports them. No Bootstrap utility classes (`d-flex`, `mb-2`, `ml-1`); use `Flex`/`Box` props. Colours are tokens (`var(--red-11)`), never hex. See `.agents/guides/frontend/ui-components.md`.
- **Front-end REST resources** — `useApi()`/`apiCall()` are for the internal API only. A resource served only by the public REST API (interleavings, populations, contextual bandits) is read with `useRestApi()` and written with `useRestApiCall()` from `@/services/restApi`, passing an endpoint object from `shared/api-endpoints`. See `.agents/guides/frontend/data-fetching.md`.
- **Warehouse column names** — engines fold identifier case differently, so never compare a configured column name to a returned one with `===` or `includes`. Use `columnNamesMatch` or `getColumnByName` from `back-end/src/util/sql`, passing `integration.columnNamesAreCaseSensitive`. See `.agents/guides/backend/warehouse-column-casing.md`.
- **REST API on a BaseModel** — add query or body fields through `crudValidatorOverrides` in the model's spec file. An overridden `handleApi*` returns through `resolveOwnerEmail(s)`. Every write declares `confirmation: [...]`. See `.agents/guides/backend/api-patterns.md`.

## Testing

- **Any layer may be tested.** Test a change at the lowest level where its behaviour is visible: pure logic as a unit test, database and permission behaviour through the model and API suites (`test/models`, `test/api` with `setupApp()`), UI only when a component holds consequential state.
- **A new test must fail without the change it accompanies** and catch a regression that types, schemas and existing tests would miss. Run it against the old code to confirm. Do not write tests that restate the diff.
- **No new test is fine** when types, schemas or existing tests already cover the change. Say so in one line in the PR description.
- **Assert what the code must not do only when that is the requirement** (permissions, validation, data isolation) or when reproducing a fixed bug. Do not add tests that old behaviour is gone after a refactor.
- **Use the in-memory MongoDB the test setup provides and `test/factories`** rather than mocking our own modules. Mock only external services.
- **Add cases to the nearest existing test file** before creating a new one.
- **Never weaken or delete a failing test to make it pass.**

## Detailed Guidance

The detailed reference material lives under `.agents/guides/`. Read the relevant guide before changing that area:

- Permissions: `.agents/guides/permissions.md`
- Flag-family authority (Feature Flags, Configs, Constants, Saved Groups): `.agents/guides/flag-family-authority.md`
- How revisions become live state (both engines, landing, recovery): `.agents/guides/revisions-architecture.md`
- Custom hooks on an entity (contract, checklist for a new entity): `.agents/guides/custom-hooks.md`
- Front-end UI components, styling, icons, accessibility, states: `.agents/guides/frontend/ui-components.md`
- Phones and narrow windows (breakpoints, tables, modals, panels, touch): `.agents/guides/frontend/narrow-screens.md`
- Design principles (designing or reviewing screens, flows, components): `.agents/guides/frontend/design-principles.md`
- UI review checklist (reviewing a UI change): `.agents/guides/frontend/ui-review.md`
- Design system authoring (changing `packages/front-end/ui/`): `.agents/guides/frontend/design-system-authoring.md`
- UI and API message copy: `.agents/guides/ui-copy-style.md`
- Front-end data fetching: `.agents/guides/frontend/data-fetching.md`
- Back-end APIs: `.agents/guides/backend/api-patterns.md`
- Back-end models: `.agents/guides/backend/model-patterns.md`
- Legacy model migrations: `.agents/guides/backend/legacy-model-migration-patterns.md`
- Warehouse column-name casing (engine folding vs GrowthBook matching): `.agents/guides/backend/warehouse-column-casing.md`
- Docs (Mintlify MDX): `.agents/guides/docs.md`
- Backport (patch) releases: `.agents/guides/backport-releases.md`
