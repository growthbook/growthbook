import { cloneElement, isValidElement, ReactNode, useRef } from "react";
import { Dialog, VisuallyHidden } from "@radix-ui/themes";
import useVisibleViewport from "@/hooks/useVisibleViewport";
import Button from "@/ui/Button";
import styles from "./BottomSheet.module.scss";

// A dialog across the bottom of a phone's screen, over a dimmed page. It rises
// with the on-screen keyboard. side="left" makes it a panel down the left edge
// instead, for a list that would sit beside the page on a wider screen.
export default function BottomSheet({
  open,
  onOpenChange,
  title,
  trigger,
  side = "bottom",
  children,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  // Names the sheet for screen readers; a visible heading goes in children.
  title: string;
  trigger?: ReactNode;
  side?: "bottom" | "left";
  children: ReactNode;
}) {
  const viewport = useVisibleViewport(open);
  const sheet = useRef<HTMLDivElement>(null);
  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      {/* @/ui/Button prevents the default by default, which would stop the
          trigger opening the sheet. */}
      {isValidElement(trigger) ? (
        <Dialog.Trigger>
          {trigger.type === Button
            ? cloneElement(trigger, { preventDefault: false } as Record<
                string,
                unknown
              >)
            : trigger}
        </Dialog.Trigger>
      ) : null}
      <Dialog.Content
        className={
          side === "left" ? `${styles.sheet} ${styles.left}` : styles.sheet
        }
        aria-describedby={undefined}
        ref={sheet}
        // The sheet itself, not a field whose keyboard would cover it, nor a
        // button wearing a focus ring. Without scrolling: focused mid-slide,
        // the sheet would jump into place.
        onOpenAutoFocus={(e) => {
          e.preventDefault();
          sheet.current?.focus({ preventScroll: true });
        }}
        style={viewport}
      >
        <VisuallyHidden>
          <Dialog.Title>{title}</Dialog.Title>
        </VisuallyHidden>
        {children}
      </Dialog.Content>
    </Dialog.Root>
  );
}
