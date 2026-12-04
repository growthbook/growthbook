import { FocusEvent, PointerEvent, useEffect, useRef, useState } from "react";

// Opens after the pointer rests for `openMs`, or after the same delay on
// keyboard focus, and closes `closeMs` after both have left. Spread
// `triggerProps` on both the trigger and the popover content, so moving between
// them keeps it open. Touch and mouse-click focus never open it: a tap just follows the link.
export function useHoverIntent(
  openMs = 300,
  closeMs = 150,
): {
  open: boolean;
  setOpen: (open: boolean) => void;
  triggerProps: {
    onPointerEnter: (e: PointerEvent) => void;
    onPointerLeave: (e: PointerEvent) => void;
    onFocus: (e: FocusEvent) => void;
    onBlur: () => void;
    onPointerDown: () => void;
  };
} {
  const [open, setOpen] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  // Hover and keyboard focus are tracked apart: it stays open while either is on.
  const active = useRef({ hover: false, focus: false });
  const clear = () => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
  };
  const set = (source: "hover" | "focus", on: boolean) => {
    active.current[source] = on;
    const want = active.current.hover || active.current.focus;
    clear();
    if (want !== open) {
      timer.current = setTimeout(() => setOpen(want), want ? openMs : closeMs);
    }
  };
  useEffect(() => clear, []);

  return {
    open,
    setOpen: (next) => {
      clear();
      if (!next) active.current = { hover: false, focus: false };
      setOpen(next);
    },
    triggerProps: {
      onPointerEnter: (e) => {
        if (e.pointerType !== "touch") set("hover", true);
      },
      onPointerLeave: (e) => {
        if (e.pointerType !== "touch") set("hover", false);
      },
      onFocus: (e) => {
        if (e.target.matches(":focus-visible")) set("focus", true);
      },
      onBlur: () => set("focus", false),
      // A click navigates away, so a pending open is dropped.
      onPointerDown: () => {
        if (!open) clear();
      },
    },
  };
}
