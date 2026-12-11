import { forwardRef, ReactNode } from "react";
import clsx from "clsx";
import { Box, BoxProps } from "@radix-ui/themes";
import styles from "./Frame.module.scss";

type Padding = BoxProps["p"];

const BREAKPOINTS = ["initial", "xs", "sm", "md", "lg", "xl"] as const;

// Radix's `px`/`py` rules beat its `p` rules in the cascade, so a caller's `p`
// has to replace the default `px`/`py` rather than sit beside them.
function paddingFromP(p: Padding, fallback: string): Padding {
  if (p === undefined) return fallback;
  if (typeof p === "string") return p;
  return { initial: fallback, ...p };
}

// A responsive `px`/`py` only names some breakpoints. Below the first one it
// names, the padding still comes from `p` or the default.
function axisPadding(p: Padding, axis: Padding, fallback: string): Padding {
  const base = paddingFromP(p, fallback);
  if (axis === undefined) return base;
  if (typeof axis === "string") return axis;

  const baseByBreakpoint = typeof base === "string" ? { initial: base } : base;
  const merged: Exclude<Padding, string | undefined> = {};
  for (const breakpoint of BREAKPOINTS) {
    if (axis[breakpoint] !== undefined) break;
    merged[breakpoint] = baseByBreakpoint?.[breakpoint];
  }
  return { ...merged, ...axis };
}

export default forwardRef<
  HTMLDivElement,
  {
    children: ReactNode;
    noBackground?: boolean;
    // On a phone, the card spans the window, with no sides of its own.
    flushOnPhone?: boolean;
    className?: string;
  } & BoxProps
>(function Frame(
  {
    children,
    noBackground,
    flushOnPhone = false,
    className,
    p,
    px,
    py,
    ...containerProps
  },
  ref,
) {
  return (
    <Box
      ref={ref}
      mb="4"
      py={axisPadding(p, py, "5")}
      px={axisPadding(p, px, "6")}
      className={clsx(
        "appbox",
        noBackground && "nobg",
        flushOnPhone && styles.flushOnPhone,
        className,
      )}
      {...containerProps}
    >
      {children}
    </Box>
  );
});
