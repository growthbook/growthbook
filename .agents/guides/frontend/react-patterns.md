# Frontend React & TypeScript Patterns

This guide covers which code to write. For the intent behind the UI rules (hierarchy, density, states, accessibility), read [design-principles.md](../design-principles.md). To review a UI change, including your own, use [ui-review.md](../ui-review.md).

## Component Structure

- Use **functional components** with TypeScript
- Define props interfaces inline or as separate types
- Use explicit return types for complex functions

### Example Component Structure

```typescript
import { useUser } from "@/services/UserContext";
import Text from "@/ui/Text";
import TextField from "@/ui/TextField";

export default function MyComponent({
  value,
  onChange,
  disabled = false,
}: {
  value: string;
  onChange: (value: string) => void;
  disabled?: boolean;
}) {
  const { organization, hasCommercialFeature } = useUser();
  const hasFeature = hasCommercialFeature("feature-name");

  // Component logic here

  return (
    <>
      {hasFeature && <Text>Premium content</Text>}
      <TextField
        label="Name"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        disabled={disabled}
      />
    </>
  );
}
```

## Commercial Features

- Check feature availability with `hasCommercialFeature("feature-name")`
- Wrap premium features with `<PremiumTooltip commercialFeature="feature-name">`
- Feature flags are defined in `packages/shared/src/enterprise/license-consts.ts`

## Common Hooks

- `useUser()` - Access user context, organization, permissions
- `useEnvironments()` - Get available environments
- `useDefinitions()` - Access metrics, features, segments
- `useAuth()` - Authentication state

Context providers are in `packages/front-end/services/`

## UI Copy & Casing

When writing user-facing strings (labels, headings, buttons, placeholders, body copy), follow the casing rules in [ui-copy-style.md](../ui-copy-style.md) — the repo-wide copy guide, which also covers back-end and API messages. In short: Title Case for `<Heading>` elements, sentence case for everything else, and always-Title-Case for named resources (GrowthBook, Visual Editor, North Star, Bandit, Data Source, Fact Metric, Feature Flag, Saved Group, SDK Connection) even mid-sentence. The fixed scope label "All Projects" is also Title Case, but bare "project" is a lowercase common noun.

## UI Component Hierarchy

When building UI, follow this priority order for component selection:

### 1. Design System Components (`@/ui/`) - PREFERRED

Always check the design system first. These components are purpose-built for GrowthBook and provide consistent styling and behavior:

```typescript
// ✅ Preferred - use design system components
// Most are default exports
import Button from "@/ui/Button";
import Badge from "@/ui/Badge";
import Checkbox from "@/ui/Checkbox";
import Switch from "@/ui/Switch";
import Callout from "@/ui/Callout";
import Link from "@/ui/Link";
import Text from "@/ui/Text";
import Heading from "@/ui/Heading";
import TextField from "@/ui/TextField";
import HelperText from "@/ui/HelperText";
import Tooltip from "@/ui/Tooltip";
import RadioGroup from "@/ui/RadioGroup";
import RadioCards from "@/ui/RadioCards";
import Avatar from "@/ui/Avatar";
import DataList from "@/ui/DataList";
import Table, { TableHeader, TableBody, TableRow, TableCell } from "@/ui/Table";

// These four have named exports only
import { Select, SelectItem } from "@/ui/Select";
import { Tabs, TabsList, TabsTrigger, TabsContent } from "@/ui/Tabs";
import { DropdownMenu, DropdownMenuItem } from "@/ui/DropdownMenu";
import { Popover } from "@/ui/Popover";
```

The full set is the `packages/front-end/ui/` directory. It changes often, so list the directory instead of trusting a list here. The `/design-system` page (`packages/front-end/pages/design-system/index.tsx`) renders each component's stories.

To choose between `Checkbox` and `Switch`, follow [Choose the plainest control](../design-principles.md#choose-the-plainest-control).

#### Size props

Every `@/ui/` size prop uses one t-shirt ladder, defined in `ui/sizes.ts`. Never Radix numbers (`size="2"`) and never words (`size="medium"`).

```typescript
import { radixSize, Size } from "@/ui/sizes";

// declare the subset this component supports
size?: Size<"sm" | "md">;

// map it once, at the Radix passthrough
<RadixCallout.Root size={radixSize(size)} />
```

`sm`/`md`/`lg`/`xl` are Radix `1`/`2`/`3`/`4`. `xs` and `2xl` are names with no shared meaning; a component that offers one maps it itself.

Three rules:

- Support a **subset**, never a renaming. Adding a step to a component is a one-word change. Changing what a step _means_ is an edit to `RADIX_SIZE` and moves every component at once.
- Don't add a step to `TshirtSize` to serve one component.
- One deliberate exception: `SegmentedControl`'s `normal`, between `sm` and `md`, is `sm`'s type with breathing room for a control that stands on its own. Its comment says why.
- When a Radix primitive lacks the step you mapped to, `radixSize`'s return type makes the passthrough fail to compile. That is the guard working. Narrow the subset or handle that one step locally with a comment saying why. Never cast.

`Heading` and `Modal` keep their own maps, both documented in the files. The design-system page has a Size cohesion section showing every step and every gap.

### 2. Radix Themes - SECONDARY

If a component doesn't exist in `@/ui/`, check Radix Themes. Use for layout primitives and components not yet wrapped in our design system:

```typescript
// ✅ OK when no @/ui/ equivalent exists
import { Flex, Box, Grid } from "@radix-ui/themes";
```

ESLint (`no-restricted-imports`) rejects a Radix import of any component that `@/ui/` wraps, including `Text` and `Heading`. It also rejects the legacy `@/components/Modal`.

### 3. Existing GrowthBook Components - TERTIARY

Check `packages/front-end/components/` for domain-specific components that may already exist.

- Before you write a component, search `packages/front-end/components` for one that renders the same thing. Status badges, expiry cells, code blocks, avatars, and empty states mostly exist.
- When you are about to copy a block of JSX or UI logic a second time, extract it.
- Render the same kind of value the same way everywhere it appears: dates, booleans, statuses, identifiers.

### 4. Build New Components - LAST RESORT

If none of the above work, build a new component.

**Before building inline or one-off components, ask yourself:** Could this be useful elsewhere in the codebase? If the component is generic and reusable (not domain-specific), propose adding it to `@/ui/` instead of building it inline.

**When to suggest a new `@/ui/` component:**

- The pattern is generic (not tied to a specific feature/domain)
- Similar UI patterns exist elsewhere in the codebase
- The component wraps a Radix primitive with GrowthBook-specific styling
- You're about to duplicate similar markup/logic in multiple places

**Ask the user before creating:** "This looks like a reusable pattern. Should I create a new `@/ui/ComponentName` component that can be used across the codebase?"

New `@/ui/` components should:

- Live in `packages/front-end/ui/`
- Include a `.stories.tsx` file, imported by `packages/front-end/pages/design-system/index.tsx`
- Follow existing component patterns in that folder

## Replace Legacy Patterns with `@/ui/`

New and rewritten code uses the `@/ui/` component. Leave legacy code that you are not otherwise changing.

| Instead of                                                           | Use                                                                            |
| -------------------------------------------------------------------- | ------------------------------------------------------------------------------ |
| A raw `<input>`, `<button>`, or `<select>`                           | The `@/ui/` control (`TextField`, `Button`, `Select`)                          |
| `@/components/Forms/Field`                                           | `@/ui/TextField` (`label`, `helpText`, `error`, `markRequired`)                |
| `@/components/Tooltip/Tooltip`                                       | `@/ui/Tooltip` (`content`, `enabled`)                                          |
| A native `title` attribute, or a hand-rolled ellipsis with a tooltip | `@/ui/TruncatedText`                                                           |
| A raw `<a>`, `next/link`, or a `<button>` styled as a link           | `@/ui/Link` (`external` for off-site links)                                    |
| `<span>`, `<p>`, or `<h3>` with font styles                          | `@/ui/Text` and `@/ui/Heading`                                                 |
| A hand-rolled banner or colored box                                  | `@/ui/Callout`, with its `action` slot for the button                          |
| Red or muted text for an error, warning, or status                   | `@/ui/HelperText` with `status`                                                |
| A hand-rolled show and hide toggle                                   | `@/ui/Collapse`, or `@/ui/ExpandableBlock` for "show more"                     |
| A label with an info icon next to it                                 | `@/ui/LabelWithHelp`                                                           |
| A hand-rolled kebab button                                           | `MoreMenuTrigger` from `@/ui/DropdownMenu`                                     |
| A variation number and name rendered by hand                         | `@/ui/VariationLabel`, or `@/ui/VariationNumber` when you need only the number |
| Two or three buttons that act as a mode toggle                       | `@/ui/SegmentedControl`                                                        |
| A hand-styled pill, or a Bootstrap `badge`                           | `@/ui/Badge`                                                                   |
| A hand-rolled confirm step                                           | `@/ui/ConfirmDialog`, or the `confirmation` prop on `DropdownMenuItem`         |
| A hand-rolled modal, or the legacy `@/components/Modal`              | `ModalStandard` from `@/ui/Modal/Patterns/ModalStandard`                       |

Render identifiers, keys, and other machine-facing strings with `<Text mono>`. Truncate user-provided names with `TruncatedText`.

## Work with `@/ui/` Components, Not Around Them

- Do not restyle a `@/ui/` component from outside. Do not use an inline `style`, a `className` override, a nested selector, or `!important` to change its size, color, padding, or internals. Use its props (`size`, `color`, `variant`).
- When a prop is missing, add the prop or variant to the component. Do not fork the component or patch it locally.
- Every new `@/ui/` component, prop, or state gets a case in its `.stories.tsx` file.
- A change to a `@/ui/` default changes every caller. Check the callers, or make the new behavior opt-in.
- Pass an icon through the component's slot (the `icon` prop on `Button` and `Callout`), not as a hand-placed child.

## Icons

- Use Phosphor icons from `react-icons/pi` (`Pi*`). GrowthBook's own product icons (`GB*`, from `@/components/Icons`) are also fine.
- Do not add Font Awesome (`react-icons/fa`), Bootstrap (`react-icons/bs`), or any other icon set. When you edit a line that renders one, replace it.
- Use the same icon for the same meaning everywhere. `PiInfo` is for help content only.

## Layout and Styling

- Lay out with `Flex`, `Box`, and `Grid` from `@radix-ui/themes` and their props (`gap`, `p`, `m`, `justify`, `align`).
- Keep spacing on the Radix space scale (`gap="2"`, `mb="3"`). Do not use raw pixel values for spacing.
- Space stacked children with `gap` on the container, not with a margin on each child.
- Use color tokens (`var(--color-text-low)`, `var(--gray-a6)`, `var(--red-11)`). Do not use hex values.
- Keep a pixel value that must match another one, such as a sticky offset equal to a header height, in one shared constant.
- Use inline `style` only for what props and tokens cannot express, such as a computed width. Do not write layout or spacing as inline `style`.

One exception is accepted. When a legacy shared component takes only a `className` (a page shell, or the `bodyClassName` of `PagedModal`), you can match its siblings. Say so in the PR description.

## Accessibility

[Design principle 8](../design-principles.md#8-accessible-by-default) sets the requirement. These are the ways our code most often fails it.

- **A tooltip or popover trigger must take keyboard focus.** A bare `<span>` or icon cannot. Use a real `<button type="button">`, or give the trigger `tabIndex={0}` and an `aria-label`. `LabelWithHelp` and `TruncatedText` already do so.
- A natively `disabled` control takes no focus and fires no hover event. Put the tooltip on a wrapper, or show the reason as visible text.
- Keep row actions visible. Do not reveal them only on hover.
- Give an icon-only button an `aria-label`. A button that repeats per row names its row ("Delete Checkout experiment", not "Delete").
- Associate each label with its input. Use the component's `label` prop, not a sibling text node.
- A disclosure toggle sets `aria-expanded`. `Collapse` sets it for you.
- Never remove the focus outline (`outline: none`, `all: unset`) without a replacement.
- A section title is a `@/ui/Heading`, not bold text.
- A clickable row or card contains a real link or button. An `onClick` on a `<div>` does not work from the keyboard.

## States and Feedback

[Design principle 9](../design-principles.md#9-plan-every-state) says which states to design. These rules say how to build them.

- **A disabled or blocked action says why, and what to do next.** Disable the control with a reason before you hide it. Link to the place where the user can fix the problem.
- Check a blocking condition before the user fills in a form, not on save. Do not offer an option that the server will reject.
- An async `Button` `onClick` that can fail gets `setError`, or a `try/catch` that renders the error. With neither, a rejected promise fails silently.
- Show an error as an error, next to the action that caused it: `<Callout status="error">` or `<HelperText status="error">`. Never use muted text. Clear a stale error when the user retries.
- A failed fetch is not "no data". Render the error state, not the empty state.
- A filtered list with no results says which filter excluded them, and offers a way to clear it.
- Warn before you discard unsaved input. Closing a modal, following a link, and a change that resets dependent fields all count.

## Avoid Bootstrap

**Bootstrap classes are legacy and should NOT be used in new code.** The codebase is migrating away from Bootstrap toward our design system.

### ❌ DON'T - Bootstrap Classes

```tsx
// ❌ Bad - Bootstrap utility classes
<div className="d-flex justify-content-between align-items-center">
<div className="mb-3 mt-2">
<div className="btn btn-primary">
<span className="badge bg-success">
<div className="container-fluid">
<div className="row">
<div className="col-md-6">
```

### ✅ DO - Design System & Radix Themes

```tsx
// ✅ Good - Radix Themes layout primitives
<Flex justify="between" align="center">
<Box mb="3" mt="2">

// ✅ Good - Design system components
<Button variant="solid">Click me</Button>
<Badge color="green">Active</Badge>

// ✅ Good - CSS Modules for what props and tokens cannot express
<div className={styles.container}>

// ❌ Bad - layout or spacing as inline style
<div style={{ display: "flex", gap: "8px" }}>
```

### Common Bootstrap → Design System Migrations

| Bootstrap Class              | Replacement                               |
| ---------------------------- | ----------------------------------------- |
| `btn btn-primary`            | `<Button>` from `@/ui/Button`             |
| `btn btn-outline-*`          | `<Button variant="outline">`              |
| `badge bg-*`                 | `<Badge>` from `@/ui/Badge`               |
| `form-check` / `form-switch` | `<Checkbox>` or `<Switch>` from `@/ui/`   |
| `nav nav-tabs`               | `<Tabs>` from `@/ui/Tabs`                 |
| `table`                      | `<Table>` from `@/ui/Table`               |
| `alert alert-*`              | `<Callout>` from `@/ui/Callout`           |
| `dropdown`                   | `<DropdownMenu>` from `@/ui/DropdownMenu` |
| `d-flex`                     | `<Flex>` from `@radix-ui/themes`          |
| `d-none` / `d-block`         | Conditional rendering or CSS              |
| `mb-*` / `mt-*` / `mx-*`     | `<Box mb="3">` or style props             |
| `row` / `col-*`              | `<Grid>` from `@radix-ui/themes`          |
| `text-center` / `text-end`   | `<Text align="center">` or CSS            |

### When You Encounter Bootstrap

If you're modifying code that uses Bootstrap:

1. **Small changes**: OK to leave existing Bootstrap, but don't add more
2. **New features**: Use design system components exclusively
3. **Refactoring**: Migrate Bootstrap to design system when touching that code
