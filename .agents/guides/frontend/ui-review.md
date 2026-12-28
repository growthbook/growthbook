# UI Review

What to check when you review a change that creates or updates UI in `packages/front-end`.

This file lists the checks. The rules behind them live in the guides that each check links to, so builders and reviewers read the same text. When a rule changes, change it in the guide, not here.

## Before you review

- Review the changed `.tsx` and `.scss` files, plus the components they render. `git diff --name-only main...HEAD` lists them. Use the PR base when it is not `main`.
- Read the three guides the checks point to: [design-principles.md](design-principles.md), [ui-components.md](ui-components.md), and [ui-copy-style.md](../ui-copy-style.md). When the change touches `packages/front-end/ui/`, also read [design-system-authoring.md](design-system-authoring.md).
- The design system lives in `packages/front-end/ui/`. Before you judge how a component is used, read its `.stories.tsx` file to learn the intended props and variants. Most components have one.
- Feature and page components live in `packages/front-end/components/`. A new component there that looks shared is a signal to check for reuse.
- Judge the changed lines. Legacy code that the change does not touch is out of scope.

## What to check

Check each item against the diff. Each one is a concrete rule: the change either follows it or it does not.

- **Component usage.** Each interactive or structural element uses the right `@/ui/` component and variant. Look for raw HTML controls, legacy components, and hand-rolled equivalents. A legacy component that matches the rest of a legacy page is not a finding. See [UI Component Hierarchy](ui-components.md#ui-component-hierarchy) and [Replace Legacy Patterns with `@/ui/`](ui-components.md#replace-legacy-patterns-with-ui).
- **Pattern reuse.** The change does not copy a component, or recreate one that already exists in `ui/` or `components/`. Name the original when you find one. When a copied component is generic, recommend a move to `ui/`. See [Existing GrowthBook Components](ui-components.md#3-existing-growthbook-components---tertiary) and [Build New Components](ui-components.md#4-build-new-components---last-resort).
- **Design system overrides.** The change does not restyle a `@/ui/` component from outside, and a new prop or variant has a story. See [Work with `@/ui/` Components, Not Around Them](ui-components.md#work-with-ui-components-not-around-them) and [Add or change a component](design-system-authoring.md#add-or-change-a-component).
- **Layout and styling.** Layout uses Radix Themes primitives and tokens. The change adds no Bootstrap class and no inline layout style. See [Layout and Styling](ui-components.md#layout-and-styling).
- **Icons.** Each new icon comes from an allowed set. See [Icons](ui-components.md#icons).
- **Checkbox or Switch.** Each boolean control uses the component that matches when its value takes effect. See [Choose the plainest control](design-principles.md#choose-the-plainest-control).
- **Variations.** A variation name or number renders through the shared component. See the variation row in [Replace Legacy Patterns with `@/ui/`](ui-components.md#replace-legacy-patterns-with-ui).
- **Accessibility.** Every control a task depends on works from the keyboard, and every control has an accessible name. Do not report a missing keyboard equivalent for a control that only adjusts layout, such as a panel or column resize handle. See [Accessibility](ui-components.md#accessibility) and [Accessible by default](design-principles.md#8-accessible-by-default).
- **States and feedback.** Loading, empty, error, disabled, and permission-denied states exist and explain themselves. See [States and Feedback](ui-components.md#states-and-feedback) and [Plan every state](design-principles.md#9-plan-every-state).
- **Consequences.** A destructive or production-changing action shows what it affects and asks for confirmation. See [Make the consequence visible before the action](design-principles.md#2-make-the-consequence-visible-before-the-action).
- **Copy.** Casing, named resources, and phrasing follow [ui-copy-style.md](../ui-copy-style.md).
- **Narrow screens.** The change works on a phone and in a narrow window. It uses the shared narrow-screen behavior of the components it touches. Nothing important appears only on hover, and the wide layout is unchanged. See [narrow-screens.md](narrow-screens.md).

## What to consider

These items are judgment calls, not pass-or-fail checks. Apply them to a new or redesigned screen or flow.

- **Design intent.** Compare hierarchy, density, and disclosure with [design-principles.md](design-principles.md). Suggest a change where the design works against a principle.
- **Efficiency.** The [efficiency targets](design-principles.md#efficiency-targets) are goals, and a design can miss one for a good reason. Count the clicks to the common task, the primary actions, the required fields, and the nesting depth. Where a count is over its target, look for a change that reduces it and still makes sense, and suggest it. When you find none, do not report the miss.
- **Timing.** Do not report a timing target, such as time to the key answer or feedback speed, unless you measured it in the running app.
