import { FocusEvent, PointerEvent, useEffect, useRef, useState } from "react";

// Opens after the pointer rests for `openMs`, or after the same delay on
// keyboard focus, and closes `closeMs` after it leaves. Spread `triggerProps` on
// both the trigger and the popover content, so moving between them keeps it
// open. Touch and mouse-click focus never open it: a tap just follows the link.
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
  const clear = () => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
  };
  const later = (next: boolean, ms: number) => {
    clear();
    timer.current = setTimeout(() => setOpen(next), ms);
  };
  useEffect(() => clear, []);

  return {
    open,
    setOpen: (next) => {
      clear();
      setOpen(next);
    },
    triggerProps: {
      onPointerEnter: (e) => {
        if (e.pointerType === "touch") return;
        if (open) clear();
        else later(true, openMs);
      },
      onPointerLeave: (e) => {
        if (e.pointerType !== "touch") later(false, closeMs);
      },
      onFocus: (e) => {
        if (!e.target.matches(":focus-visible")) return;
        if (open) clear();
        else later(true, openMs);
      },
      onBlur: () => later(false, closeMs),
      // A click navigates away, so a pending open is dropped.
      onPointerDown: () => {
        if (!open) clear();
      },
    },
  };
}
