import React, { forwardRef, useEffect, useRef, useState } from "react";
import * as RadixPopover from "@radix-ui/react-popover";
import clsx from "clsx";
import { IconButton } from "@radix-ui/themes";
import type { MarginProps } from "@radix-ui/themes/dist/esm/props/margin.props.js";
import { PiX } from "react-icons/pi";
import { RadixTheme } from "@/services/RadixTheme";
import Button from "./Button";
import ScrollArea from "./ScrollArea";
import styles from "./Popover.module.scss";

type AllowedChildren = string | React.ReactNode;

// Radix's default arrow height
const ARROW_HEIGHT = 5;

type ControlledPopoverProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  defaultOpen?: never;
};

type UncontrolledPopoverProps = {
  open?: never;
  onOpenChange?: never;
  defaultOpen?: boolean;
};

type PopoverProps = (ControlledPopoverProps | UncontrolledPopoverProps) & {
  trigger: React.ReactNode;
  triggerAsChild?: boolean;
  /** Positions the popover against this element. The trigger still opens it. */
  anchor?: React.ReactNode;
  content: AllowedChildren;
  side?: "top" | "right" | "bottom" | "left";
  align?: "start" | "center" | "end";
  sideOffset?: number;
  /** Shift along the alignment axis, for anchors whose edge is not their box. */
  alignOffset?: number;
  showCloseButton?: boolean;
  showArrow?: boolean;
  disableDismiss?: boolean;
  anchorOnly?: boolean;
  /** With anchorOnly: "block" makes the anchor fill its row, e.g. a list item. */
  anchorDisplay?: "inline-flex" | "block";
  contentStyle?: React.CSSProperties;
  contentClassName?: string;
  /** No padding: the content sets its own spacing, e.g. a list edge to edge. */
  flush?: boolean;
  /** Fixed width in px, narrowed to fit a small screen. */
  width?: number;
  /** Past this height, or the room on screen, the content scrolls. */
  maxHeight?: number | string;
  /** Called when focus moves outside — call e.preventDefault() to keep the popover open. */
  onFocusOutside?: React.ComponentProps<
    typeof RadixPopover.Content
  >["onFocusOutside"];
  /** Called on outside interactions — call e.preventDefault() to keep the popover open. */
  onInteractOutside?: React.ComponentProps<
    typeof RadixPopover.Content
  >["onInteractOutside"];
  /** Called when the content mounts and would auto-focus — call e.preventDefault() to keep focus on the anchor (e.g. a combobox input). */
  onOpenAutoFocus?: React.ComponentProps<
    typeof RadixPopover.Content
  >["onOpenAutoFocus"];
  // e.preventDefault() leaves focus where it went (e.g. a modal it opened)
  // instead of returning it to the trigger.
  onCloseAutoFocus?: React.ComponentProps<
    typeof RadixPopover.Content
  >["onCloseAutoFocus"];
  /** Called on Escape. Call e.preventDefault() to keep the popover open. */
  onEscapeKeyDown?: React.ComponentProps<
    typeof RadixPopover.Content
  >["onEscapeKeyDown"];
  // False pins the popover to `side` instead of flipping it when space runs out.
  avoidCollisions?: boolean;
  // Open on hover of the trigger (and stay open while hovering the content)
  // instead of on click. The content does not steal focus — suitable for
  // read-only previews, including inside menus.
  openOnHover?: boolean;
  // With openOnHover: ms the pointer rests on the trigger before it opens.
  hoverDelay?: number;
  // With openOnHover: ms it stays open after the pointer leaves.
  hoverCloseDelay?: number;
  // With openOnHover: keyboard focus (:focus-visible) in the trigger opens it
  // too, and it stays open until both the pointer and focus have left.
  openOnFocusVisible?: boolean;
  // With openOnHover, for an anchor that acts on click (e.g. a row link): only
  // a resting mouse opens it. A touch, or a click before hoverDelay runs out,
  // doesn't, and a click on the anchor doesn't close it.
  restingPointerOnly?: boolean;
} & MarginProps;

// Hover cards and tooltips on select options and values wait this long, so
// moving through a list doesn't flash one per row.
export const OPTION_HOVER_DELAY_MS = 500;

export function Popover({
  trigger,
  triggerAsChild = true,
  anchor,
  content,
  side = "bottom",
  align = "center",
  sideOffset,
  alignOffset,
  showCloseButton = false,
  showArrow = true,
  disableDismiss = false,
  anchorOnly = false,
  anchorDisplay = "inline-flex",
  contentStyle,
  contentClassName,
  flush = false,
  width,
  maxHeight,
  onFocusOutside,
  onInteractOutside,
  onOpenAutoFocus,
  onCloseAutoFocus,
  onEscapeKeyDown,
  openOnHover = false,
  hoverDelay = 0,
  hoverCloseDelay = 120,
  openOnFocusVisible = false,
  restingPointerOnly = false,
  avoidCollisions,
  ...props
}: PopoverProps) {
  const {
    open: controlledOpen,
    onOpenChange: controlledOnOpenChange,
    defaultOpen,
    ...marginProps
  } = props as {
    open?: boolean;
    onOpenChange?: (open: boolean) => void;
    defaultOpen?: boolean;
  };

  // Hover-trigger handling: manage open state internally and keep the popover
  // open while the pointer is over either the trigger or the content, or
  // (openOnFocusVisible) keyboard focus is in the trigger. A short close delay
  // bridges the gap between trigger and content.
  const [hoverOpen, setHoverOpen] = useState(false);
  const hoverTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const engaged = useRef({ pointer: false, focus: false });
  const cancelTimer = () => {
    if (hoverTimer.current) clearTimeout(hoverTimer.current);
    hoverTimer.current = null;
  };
  useEffect(() => cancelTimer, []);
  const engage = (source: "pointer" | "focus", on: boolean) => {
    engaged.current[source] = on;
    const want = engaged.current.pointer || engaged.current.focus;
    cancelTimer();
    if (want === hoverOpen) return;
    if (want && !hoverDelay) setHoverOpen(true);
    else
      hoverTimer.current = setTimeout(
        () => setHoverOpen(want),
        want ? hoverDelay : hoverCloseDelay,
      );
  };
  const setOpenFromRadix = (open: boolean) => {
    cancelTimer();
    if (!open) engaged.current = { pointer: false, focus: false };
    setHoverOpen(open);
  };
  const pointerHandlers = !openOnHover
    ? {}
    : restingPointerOnly
      ? {
          onPointerEnter: (e: React.PointerEvent) => {
            if (e.pointerType !== "touch") engage("pointer", true);
          },
          onPointerLeave: (e: React.PointerEvent) => {
            if (e.pointerType !== "touch") engage("pointer", false);
          },
        }
      : {
          onMouseEnter: () => engage("pointer", true),
          onMouseLeave: () => engage("pointer", false),
        };
  const triggerHandlers = {
    ...pointerHandlers,
    ...(openOnHover && restingPointerOnly
      ? {
          onPointerDown: () => {
            if (!hoverOpen) cancelTimer();
          },
        }
      : {}),
    ...(openOnHover && openOnFocusVisible
      ? {
          onFocus: (e: React.FocusEvent) => {
            if (e.target.matches(":focus-visible")) engage("focus", true);
          },
          onBlur: () => engage("focus", false),
        }
      : {}),
  };

  // Sizes the strip that bridges the gap to the trigger (.HoverBridge). Radix
  // starts the open animation once it has placed the popover. Content that
  // scrolls would clip the strip, so it gets none.
  const triggerNode = useRef<HTMLElement | null>(null);
  const setTriggerNode = (node: HTMLElement | null) => {
    triggerNode.current = node;
  };
  const fitBridge = (e: React.AnimationEvent<HTMLDivElement>) => {
    const content = e.currentTarget;
    const trigger = triggerNode.current;
    if (e.target !== content || !trigger) return;
    if (getComputedStyle(content).overflowY !== "visible") return;
    const t = trigger.getBoundingClientRect();
    const c = content.getBoundingClientRect();
    // Above or below, it spans the whole edge so any path from the trigger
    // lands on it. Beside (menus), only the trigger, clear of other options.
    const [start, end] = ["top", "bottom"].includes(content.dataset.side ?? "")
      ? [Math.min(t.left - c.left, 0), Math.max(t.right - c.left, c.width)]
      : [t.top - c.top, t.bottom - c.top];
    const gap = (sideOffset ?? 0) + (showArrow ? ARROW_HEIGHT : 0);
    content.style.setProperty("--hover-bridge", `${gap}px`);
    content.style.setProperty("--hover-bridge-start", `${start}px`);
    content.style.setProperty("--hover-bridge-length", `${end - start}px`);
  };

  const rootProps = openOnHover
    ? { open: hoverOpen, onOpenChange: setOpenFromRadix }
    : {
        open: controlledOpen,
        onOpenChange: controlledOnOpenChange,
        defaultOpen,
      };

  // A scrolling popover scrolls inside its padding, so the box itself never
  // overflows: that would clip its arrow and show a bar for the arrow alone.
  const { padding = flush ? 0 : "15px 20px", ...boxStyle } = contentStyle ?? {};
  const scrolls = maxHeight !== undefined;
  const appliedContentStyle = {
    padding: scrolls ? 0 : padding,
    ...(width === undefined
      ? {}
      : { width: `min(${width}px, calc(100vw - 32px))` }),
    ...boxStyle,
  };
  const body = scrolls ? (
    <ScrollArea
      style={{
        maxHeight: `min(${typeof maxHeight === "number" ? `${maxHeight}px` : maxHeight}, var(--radix-popover-content-available-height))`,
      }}
    >
      <div style={{ padding }}>{content}</div>
    </ScrollArea>
  ) : (
    content
  );

  // Override the @/ui/Button default of preventDefault=true so it doesn't
  // interfere with Radix Popover's open/close handling. Only applies to that
  // component — passing the prop to a DOM element triggers a React warning.
  const clonedTrigger =
    React.isValidElement(trigger) && trigger.type === Button
      ? React.cloneElement(trigger, { preventDefault: false } as Record<
          string,
          unknown
        >)
      : trigger;

  return (
    <RadixPopover.Root {...marginProps} {...rootProps}>
      {anchor ? (
        <RadixPopover.Anchor asChild>{anchor}</RadixPopover.Anchor>
      ) : null}
      {anchorOnly ? (
        <RadixPopover.Anchor
          ref={setTriggerNode}
          asChild={triggerAsChild}
          className={clsx(
            styles.UnstyledTrigger,
            anchorDisplay === "block" && styles.Block,
          )}
          {...triggerHandlers}
        >
          {clonedTrigger}
        </RadixPopover.Anchor>
      ) : (
        <RadixPopover.Trigger
          ref={setTriggerNode}
          asChild={triggerAsChild}
          {...triggerHandlers}
        >
          {clonedTrigger}
        </RadixPopover.Trigger>
      )}
      <RadixPopover.Portal>
        {/* Wrapper div required to avoid React warning about invalid DOM nesting when RadixTheme renders a fragment */}
        <div>
          <RadixTheme>
            <RadixPopover.Content
              side={side}
              align={align}
              sideOffset={sideOffset}
              alignOffset={alignOffset}
              avoidCollisions={avoidCollisions}
              className={clsx(
                styles.Content,
                openOnHover && styles.HoverBridge,
                contentClassName,
              )}
              style={appliedContentStyle}
              {...pointerHandlers}
              onAnimationStart={openOnHover ? fitBridge : undefined}
              onOpenAutoFocus={
                openOnHover ? (e) => e.preventDefault() : onOpenAutoFocus
              }
              onCloseAutoFocus={onCloseAutoFocus}
              onEscapeKeyDown={
                disableDismiss ? (e) => e.preventDefault() : onEscapeKeyDown
              }
              onPointerDownOutside={
                disableDismiss
                  ? (e) => e.preventDefault()
                  : openOnHover && restingPointerOnly
                    ? (e) => {
                        const target = e.target;
                        if (
                          target instanceof Node &&
                          triggerNode.current?.contains(target)
                        )
                          e.preventDefault();
                      }
                    : undefined
              }
              onInteractOutside={
                disableDismiss ? (e) => e.preventDefault() : onInteractOutside
              }
              onFocusOutside={
                openOnHover && openOnFocusVisible
                  ? (e) => {
                      onFocusOutside?.(e);
                      // Closing follows the trigger's blur and pointer leave.
                      e.preventDefault();
                    }
                  : onFocusOutside
              }
            >
              {showCloseButton && (
                <RadixPopover.Close
                  asChild
                  style={{
                    position: "absolute",
                    top: 8,
                    right: 8,
                  }}
                >
                  <IconButton
                    variant="ghost"
                    color="gray"
                    size="1"
                    radius="full"
                  >
                    <PiX />
                  </IconButton>
                </RadixPopover.Close>
              )}
              {body}
              {showArrow && <RadixPopover.Arrow className={styles.Arrow} />}
            </RadixPopover.Content>
          </RadixTheme>
        </div>
      </RadixPopover.Portal>
    </RadixPopover.Root>
  );
}

/**
 * A styled popover container without Radix positioning.
 * Use this when you need popover styling but handle positioning yourself
 */
export const PopoverContent = forwardRef<
  HTMLDivElement,
  { children: React.ReactNode }
>(function PopoverContent({ children }, ref) {
  return (
    <div ref={ref} className={styles.Content}>
      {children}
    </div>
  );
});
