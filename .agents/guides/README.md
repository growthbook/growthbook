# Agent Guides

This directory is the canonical home for detailed repository guidance shared by every coding agent. Keep the guidance tool-neutral; provider-specific configuration should contain only the metadata or pointer needed to attach the relevant guide.

- `permissions.md` — permission and commercial-feature patterns
- `flag-family-authority.md` — which project, verb, environment footprint and state each Feature Flag, Config, Constant and Saved Group check asks about
- `revisions-architecture.md` — how revisions become live state in both engines: landing, recovery, authority
- `ui-copy-style.md` — casing and phrasing for all user-facing copy (front-end UI and back-end/API messages)
- `custom-hooks.md` — the contract an entity's validation hook follows, and the checklist for adding one
- `docs.md` — Mintlify MDX frontmatter (quote YAML values that contain a colon)
- `backport-releases.md` — patch releases: choosing, cherry-picking and landing `main` commits on a `release/X.Y` branch, then tagging
- `frontend/` — front-end guides:
  - `ui-components.md` — which components, icons, layout, accessibility, and state patterns to write
  - `design-principles.md` — broad principles for designing and reviewing screens, flows, and components
  - `ui-review.md` — what to check when reviewing a UI change, with links to the rules
  - `design-system-authoring.md` — adding or changing a component in `packages/front-end/ui/`
  - `data-fetching.md` — `useApi`, `apiCall`, cache refresh, and error handling
  - `narrow-screens.md` — phones and narrow windows: breakpoints, tables, modals, panels, touch
- `backend/` — back-end guides:
  - `api-patterns.md` — internal controllers and routers, the external REST API, OpenAPI specs
  - `model-patterns.md` — `MakeModelClass()` configuration, hooks, and the definitions-version invariant
  - `legacy-model-migration-patterns.md` — moving a Mongoose model to `BaseModel`
  - `warehouse-column-casing.md` — how each engine folds column-name case and how GrowthBook matches names
