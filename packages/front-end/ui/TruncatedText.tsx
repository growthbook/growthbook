import { CSSProperties, ReactNode, useRef } from "react";
import { Text as RadixText } from "@radix-ui/themes";
import { useIsOverflowingAxis } from "@/hooks/useIsOverflowing";
import { radixSize } from "@/ui/sizes";
import { radixWeightMap, TextColors, TextSizes, TextWeights } from "@/ui/Text";
import Tooltip from "@/ui/Tooltip";
import { Popover } from "@/ui/Popover";

/**
 * Text cut off with an ellipsis where it runs out of room, with all of it in a
 * tooltip once it is. Focusable then, so a keyboard can open it too. Styled
 * as `Text` is, on Radix's own so the tooltip can hold it.
 */
export default function TruncatedText({
  text,
  maxWidth,
  maxLines = 1,
  size = "inherit",
  weight = "regular",
  color,
  mono = false,
  className,
  style,
  popover,
  focusable = true,
}: {
  text: string;
  /** Inline, up to this width; without it, as wide as its container. */
  maxWidth?: number | string;
  /** Wraps onto this many lines before it's cut off. */
  maxLines?: number;
  size?: TextSizes;
  weight?: TextWeights;
  color?: TextColors;
  /** For identifiers, keys, and other machine-facing strings. */
  mono?: boolean;
  className?: string;
  /** Merged over the truncation styles. */
  style?: CSSProperties;
  /** Shown on hover or Enter once cut off, in place of the tooltip. */
  popover?: ReactNode;
  /** Off inside a button or link, which is already the tab stop. */
  focusable?: boolean;
}) {
  const ref = useRef<HTMLSpanElement>(null);
  const wraps = maxLines > 1;
  const truncated = useIsOverflowingAxis(ref, wraps ? "y" : "x", true, text);
  const line = (
    <RadixText
      ref={ref}
      as="span"
      truncate={!wraps}
      size={size === "inherit" ? undefined : radixSize(size)}
      weight={radixWeightMap[weight]}
      tabIndex={truncated && focusable ? 0 : undefined}
      // The popover opens on hover or a click; these keys click it.
      onKeyDown={
        popover && truncated
          ? (e) => {
              if (e.key !== "Enter" && e.key !== " ") return;
              e.preventDefault();
              e.currentTarget.click();
            }
          : undefined
      }
      className={className}
      style={{
        ...(wraps
          ? {
              display:
                maxWidth === undefined ? "-webkit-box" : "-webkit-inline-box",
              WebkitBoxOrient: "vertical",
              WebkitLineClamp: maxLines,
              overflow: "hidden",
              overflowWrap: "anywhere",
            }
          : { display: maxWidth === undefined ? "block" : "inline-block" }),
        maxWidth,
        minWidth: 0,
        verticalAlign: "bottom",
        color: color && `var(--color-${color})`,
        fontFamily: mono ? "var(--code-font-family)" : undefined,
        ...style,
      }}
    >
      {text}
    </RadixText>
  );
  if (popover && truncated) {
    return (
      <Popover
        openOnHover
        side="bottom"
        align="start"
        trigger={line}
        content={popover}
      />
    );
  }
  return (
    <Tooltip content={text} enabled={truncated}>
      {line}
    </Tooltip>
  );
}
