import { useEffect, useRef, useState } from "react";

// Touch screens have no hover, so a tap just follows the link.
const noHover = () => window.matchMedia("(hover: none)").matches;

// Opens after the pointer rests for `openMs` (or at once on keyboard focus) and
// closes `closeMs` after it leaves. Spread `triggerProps` on both the trigger
// and the popover content, so moving between them keeps it open.
export function useHoverIntent(
  openMs = 300,
  closeMs = 150,
): {
  open: boolean;
  setOpen: (open: boolean) => void;
  triggerProps: {
    onPointerEnter: () => void;
    onPointerLeave: () => void;
    onFocus: () => void;
    onBlur: () => void;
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
      onPointerEnter: () => {
        if (noHover()) return;
        if (open) clear();
        else later(true, openMs);
      },
      onPointerLeave: () => {
        if (!noHover()) later(false, closeMs);
      },
      onFocus: () => {
        if (noHover()) return;
        clear();
        setOpen(true);
      },
      onBlur: () => later(false, closeMs),
    },
  };
}
