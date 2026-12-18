import { FocusEvent, useEffect, useRef, useState } from "react";

/** How long the pointer can be between the trigger and the card. */
const CLOSE_DELAY_MS = 120;

/**
 * Open state for a read-only card that opens on hover and on keyboard focus,
 * and stays open while the pointer is over the trigger or the card. For a
 * Popover with `open`/`onOpenChange`; its hover mode doesn't open on focus.
 */
export default function useHoverCard(
  openDelay: number,
  {
    stayOpen = false,
  }: {
    /** Ignore the pointer and focus leaving, such as while a click pins it */
    stayOpen?: boolean;
  } = {},
) {
  const [open, setOpen] = useState(false);
  // Keyboard focus keeps it open until focus leaves, whatever the pointer does
  const keyboardFocus = useRef(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const clear = () => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
  };
  useEffect(() => clear, []);
  const openSoon = () => {
    clear();
    if (!open) timer.current = setTimeout(() => setOpen(true), openDelay);
  };
  const closeSoon = () => {
    clear();
    if (stayOpen || keyboardFocus.current) return;
    timer.current = setTimeout(() => setOpen(false), CLOSE_DELAY_MS);
  };
  return {
    open,
    setOpen,
    triggerProps: {
      onMouseEnter: openSoon,
      onMouseLeave: closeSoon,
      onFocus: (e: FocusEvent<HTMLElement>) => {
        // A click focuses too; only keyboard focus opens it
        if (!e.currentTarget.matches(":focus-visible")) return;
        keyboardFocus.current = true;
        clear();
        setOpen(true);
      },
      onBlur: () => {
        keyboardFocus.current = false;
        closeSoon();
      },
    },
    cardProps: { onMouseEnter: clear, onMouseLeave: closeSoon },
  };
}
