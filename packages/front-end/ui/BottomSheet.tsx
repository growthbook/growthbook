import { CSSProperties, ReactNode, useEffect, useRef, useState } from "react";
import { Dialog, VisuallyHidden } from "@radix-ui/themes";
import styles from "./BottomSheet.module.scss";

// How far an on-screen keyboard covers the bottom of the window, and how much
// of it is left, so a sheet can sit above the keyboard rather than under it.
function useVisibleViewport(active: boolean) {
  const [viewport, setViewport] = useState<{
    inset: number;
    height: number;
  } | null>(null);
  useEffect(() => {
    const vv = window.visualViewport;
    if (!active || !vv) return;
    const place = () =>
      setViewport({
        inset: Math.max(
          0,
          Math.round(window.innerHeight - vv.height - vv.offsetTop),
        ),
        height: Math.round(vv.height),
      });
    place();
    vv.addEventListener("resize", place);
    vv.addEventListener("scroll", place);
    return () => {
      vv.removeEventListener("resize", place);
      vv.removeEventListener("scroll", place);
      setViewport(null);
    };
  }, [active]);
  return viewport;
}

// A dialog across the bottom of a phone's screen, over a dimmed page. It rises
// with the on-screen keyboard.
export default function BottomSheet({
  open,
  onOpenChange,
  title,
  trigger,
  children,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  // Names the sheet for screen readers; a visible heading goes in children.
  title: string;
  trigger?: ReactNode;
  children: ReactNode;
}) {
  const viewport = useVisibleViewport(open);
  const sheet = useRef<HTMLDivElement>(null);
  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      {/* Opened here rather than by Dialog.Trigger: @/ui/Button prevents
          the default its handler checks. */}
      {trigger && (
        <span className={styles.trigger} onClick={() => onOpenChange(true)}>
          {trigger}
        </span>
      )}
      <Dialog.Content
        className={styles.sheet}
        aria-describedby={undefined}
        ref={sheet}
        // The sheet itself, not a field whose keyboard would cover it, nor a
        // button wearing a focus ring. Without scrolling: focused mid-slide,
        // the sheet would jump into place.
        onOpenAutoFocus={(e) => {
          e.preventDefault();
          sheet.current?.focus({ preventScroll: true });
        }}
        style={
          viewport
            ? ({
                "--sheet-keyboard-inset": `${viewport.inset}px`,
                "--sheet-viewport-height": `${viewport.height}px`,
              } as CSSProperties)
            : undefined
        }
      >
        <VisuallyHidden>
          <Dialog.Title>{title}</Dialog.Title>
        </VisuallyHidden>
        {children}
      </Dialog.Content>
    </Dialog.Root>
  );
}
