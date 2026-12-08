import { forwardRef, ReactNode } from "react";
import { Box, BoxProps } from "@radix-ui/themes";

type Padding = BoxProps["p"];

// Radix's `px`/`py` rules beat its `p` rules in the cascade, so a caller's `p`
// has to replace the default `px`/`py` rather than sit beside them.
function axisPadding(p: Padding, fallback: string): Padding {
  if (p === undefined) return fallback;
  if (typeof p === "string") return p;
  return { initial: fallback, ...p };
}

export default forwardRef<
  HTMLDivElement,
  {
    children: ReactNode;
    noBackground?: boolean;
    className?: string;
  } & BoxProps
>(function Frame(
  { children, noBackground, className, p, ...containerProps },
  ref,
) {
  return (
    <Box
      ref={ref}
      mb="4"
      py={axisPadding(p, "5")}
      px={axisPadding(p, "6")}
      className={`appbox ${noBackground ? "nobg" : ""} ${
        className ? className : ""
      }`}
      {...containerProps}
    >
      {children}
    </Box>
  );
});
