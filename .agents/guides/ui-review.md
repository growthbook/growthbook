# UI Review

What to check when you review a change that creates or updates UI in `packages/front-end`. Use it to review a pull request, and to review your own change before you open one.

This file lists the checks. The rules behind them live in the guides that each check links to, so builders and reviewers read the same text. When a rule changes, change it in the guide, not here.

## Before you review

- Review the changed `.tsx` and `.scss` files, plus the components they render. `git diff --name-only main...HEAD` lists them. Use the PR base when it is not `main`.
- Read the three guides the checks point to: [design-principles.md](design-principles.md), [frontend/react-patterns.md](frontend/react-patterns.md), and [ui-copy-style.md](ui-copy-style.md).
- The design system lives in `packages/front-end/ui/`. Before you judge how a component is used, read its `.stories.tsx` file to learn the intended props and variants. Most components have one.
- Feature and page components live in `packages/front-end/components/`. A new component there that looks shared is a signal to check for reuse.
- Judge the changed lines. Legacy code that the change does not touch is out of scope.

## What to check

Check each item against the diff.

- **Component usage.** Each interactive or structural element uses the right `@/ui/` component and variant. Look for raw HTML controls, legacy components, and hand-rolled equivalents. See [UI Component Hierarchy](frontend/react-patterns.md#ui-component-hierarchy) and [Replace Legacy Patterns with `@/ui/`](frontend/react-patterns.md#replace-legacy-patterns-with-ui).
- **Pattern reuse.** The change does not copy a component, or recreate one that already exists in `ui/` or `components/`. Name the original when you find one. When a copied component is generic, recommend a move to `ui/`. See [Existing GrowthBook Components](frontend/react-patterns.md#3-existing-growthbook-components---tertiary) and [Build New Components](frontend/react-patterns.md#4-build-new-components---last-resort).
- **Design system overrides.** The change does not restyle a `@/ui/` component from outside, and a new prop or variant has a story. See [Work with `@/ui/` Components, Not Around Them](frontend/react-patterns.md#work-with-ui-components-not-around-them).
- **Layout and styling.** Layout uses Radix Themes primitives and tokens. The change adds no Bootstrap class and no inline layout style. See [Layout and Styling](frontend/react-patterns.md#layout-and-styling) and [Avoid Bootstrap](frontend/react-patterns.md#avoid-bootstrap).
- **Icons.** Each new icon comes from an allowed set. See [Icons](frontend/react-patterns.md#icons).
- **Checkbox or Switch.** Each boolean control uses the component that matches when its value takes effect. See [Choose the plainest control](design-principles.md#choose-the-plainest-control).
- **Variations.** A variation name or number renders through the shared component. See the variation row in [Replace Legacy Patterns with `@/ui/`](frontend/react-patterns.md#replace-legacy-patterns-with-ui).
- **Accessibility.** Every control works from the keyboard and has an accessible name. See [Accessibility](frontend/react-patterns.md#accessibility) and [Accessible by default](design-principles.md#8-accessible-by-default).
- **States and feedback.** Loading, empty, error, disabled, and permission-denied states exist and explain themselves. See [States and Feedback](frontend/react-patterns.md#states-and-feedback) and [Plan every state](design-principles.md#9-plan-every-state).
- **Consequences.** A destructive or production-changing action shows what it affects and asks for confirmation. See [Make the consequence visible before the action](design-principles.md#2-make-the-consequence-visible-before-the-action).
- **Copy.** Casing, named resources, and phrasing follow [ui-copy-style.md](ui-copy-style.md).
- **Design intent.** For a new screen or flow, check hierarchy, density, and disclosure against [design-principles.md](design-principles.md), including its [efficiency budgets](design-principles.md#efficiency-budgets).
