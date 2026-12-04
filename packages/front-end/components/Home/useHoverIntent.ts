import { FocusEvent, PointerEvent, useEffect, useRef, useState } from "react";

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
      onPointerDown: () => {
        if (!open) clear();
      },
    },
  };
}
