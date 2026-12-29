import { ReactElement, ReactNode } from "react";
import { HoverCard as RadixHoverCard } from "@radix-ui/themes";

// A read-only preview that opens on hover or keyboard focus, stays open while
// the pointer moves onto it, and ignores touch. Use Popover for anything
// clickable or that needs focus inside.
export default function HoverCard({
  trigger,
  content,
  side = "bottom",
  align = "start",
  sideOffset = 4,
  width,
  openDelay = 300,
  closeDelay = 150,
}: {
  // One element that takes a ref. Its own focus and pointer events open the card.
  trigger: ReactElement;
  content: ReactNode;
  side?: "top" | "right" | "bottom" | "left";
  align?: "start" | "center" | "end";
  sideOffset?: number;
  width?: number;
  openDelay?: number;
  closeDelay?: number;
}): ReactElement {
  return (
    <RadixHoverCard.Root openDelay={openDelay} closeDelay={closeDelay}>
      <RadixHoverCard.Trigger>{trigger}</RadixHoverCard.Trigger>
      <RadixHoverCard.Content
        size="1"
        side={side}
        align={align}
        sideOffset={sideOffset}
        width={width === undefined ? undefined : `${width}px`}
      >
        {content}
      </RadixHoverCard.Content>
    </RadixHoverCard.Root>
  );
}
