import { CSSProperties, forwardRef, ReactElement } from "react";
import { Badge as RadixBadge } from "@radix-ui/themes";
import { MarginProps } from "@radix-ui/themes/dist/esm/props/margin.props.js";
import { RadixColor } from "@/ui/HelperText";
import { radixSize, Size as SharedSize } from "@/ui/sizes";

type Props = {
  label: string | ReactElement;
  title?: string;
  color?: RadixColor;
  variant?: "solid" | "soft" | "outline";
  radius?: "none" | "small" | "medium" | "large" | "full";
  size?: Size;
  // Its label is a number, tight enough that two digits stay in a circle.
  count?: boolean;
  style?: CSSProperties;
  className?: string;
  tabIndex?: number;
} & MarginProps;

export type Size = SharedSize<"xs" | "sm" | "md" | "lg">;

// xs has no Radix step of its own. It is Radix "1" plus the overrides below,
// which is why it cannot go through the shared radixSize map.
const xsStyle: CSSProperties = {
  fontSize: "10px",
  lineHeight: "12px",
  paddingInline: "4px",
  paddingBlock: "2px",
  minWidth: "16px",
};

// Each size's height: a round badge is at least as wide, so a short label such
// as a count sits in a circle rather than a squeezed pill.
const ROUND_MIN_WIDTH: Record<Size, string> = {
  xs: "16px",
  sm: "20px",
  md: "24px",
  lg: "28px",
};

export default forwardRef<HTMLDivElement, Props>(function Badge(
  { label, title, size = "sm", count = false, style, ...props }: Props,
  ref,
) {
  const resolvedSize = size === "xs" ? "1" : radixSize(size);
  const round: CSSProperties =
    props.radius === "full"
      ? { minWidth: ROUND_MIN_WIDTH[size], justifyContent: "center" }
      : {};
  const tight: CSSProperties = count ? { paddingInline: "2px" } : {};
  // Center the badge against adjacent text when rendered inline (e.g. next to a
  // tab label). No-op for flex/grid children, which ignore vertical-align.
  const resolvedStyle: CSSProperties =
    size === "xs"
      ? { verticalAlign: "middle", ...xsStyle, ...round, ...tight, ...style }
      : { verticalAlign: "middle", ...round, ...tight, ...style };

  return (
    <RadixBadge
      ref={ref}
      title={title}
      size={resolvedSize}
      style={resolvedStyle}
      {...props}
    >
      {label}
    </RadixBadge>
  );
});
