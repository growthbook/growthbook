# Design System Authoring

Rules for adding or changing a component in `packages/front-end/ui/`. To use the components in a page or feature, read [ui-components.md](ui-components.md).

## Add or change a component

- A new component lives in `packages/front-end/ui/` and follows the patterns of the components already there.
- Every new component, prop, variant, or state gets a case in its `.stories.tsx` file. `packages/front-end/pages/design-system/index.tsx` imports the stories of a new component.
- A change to a default changes every caller. Check the callers, or make the new behavior opt-in.
- When a caller needs something a component cannot do, add a prop or variant. Do not fork the component, and do not let callers restyle it from outside.
- A piece that `@/ui/` components share but callers must not use goes in an `internal/` folder, such as `ui/Modal/internal/ModalBase.tsx`. `no-restricted-imports` blocks `@/ui/**/internal/*` outside `ui/`.
- When a component wraps a Radix primitive, add the primitive to the `@radix-ui/themes` entry of `no-restricted-imports` in `eslint.config.mjs`, so no new code imports it directly. Record the existing direct imports in `eslint-suppressions.json`, so they can migrate later.

## Size props

Every `@/ui/` size prop uses one t-shirt ladder, defined in `ui/sizes.ts`. Never Radix numbers (`size="2"`) and never words (`size="medium"`).

```typescript
import { radixSize, Size } from "@/ui/sizes";

// declare the subset this component supports
size?: Size<"sm" | "md">;

// map it once, at the Radix passthrough
<RadixCallout.Root size={radixSize(size)} />
```

`sm`/`md`/`lg`/`xl` are Radix `1`/`2`/`3`/`4`. `xs` and `2xl` are names with no shared meaning; a component that offers one maps it itself.

Rules:

- Support a **subset**, never a renaming. Adding a step to a component is a one-word change. Changing what a step _means_ is an edit to `RADIX_SIZE` and moves every component at once.
- Don't add a step to `TshirtSize` to serve one component.
- One deliberate exception: `SegmentedControl`'s `normal`, between `sm` and `md`, is `sm`'s type with breathing room for a control that stands on its own. Its comment says why.
- When a Radix primitive lacks the step you mapped to, `radixSize`'s return type makes the passthrough fail to compile. That is the guard working. Narrow the subset or handle that one step locally with a comment saying why. Never cast.

`Heading` and `Modal` keep their own maps, both documented in the files. The design-system page has a Size cohesion section showing every step and every gap.
