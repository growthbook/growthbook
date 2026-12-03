# Agent Guides

This directory is the canonical home for detailed repository guidance shared by every coding agent. Keep the guidance tool-neutral; provider-specific configuration should contain only the metadata or pointer needed to attach the relevant guide.

- `project-overview.md` — monorepo architecture and package ownership
- `development-guidelines.md` — project-wide coding conventions and validation commands
- `package-boundaries.md` — enforced import and dependency restrictions
- `permissions.md` — permission and commercial-feature patterns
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
- `backend/` — API, model, and legacy-model migration patterns
