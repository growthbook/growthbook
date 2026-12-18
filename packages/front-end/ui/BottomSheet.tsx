import { cloneElement, isValidElement, ReactNode, useRef } from "react";
import clsx from "clsx";
import { Dialog, VisuallyHidden } from "@radix-ui/themes";
import useVisibleViewport from "@/hooks/useVisibleViewport";
import Button, { Props as ButtonProps } from "@/ui/Button";
import ScrollArea from "@/ui/ScrollArea";
import styles from "./BottomSheet.module.scss";

// A dialog across the bottom of a phone's screen, over a dimmed page. It rises
// with the on-screen keyboard. side="left" makes it a panel down the left edge
// instead, for a list that would sit beside the page on a wider screen. tall
// takes all but a strip of the screen, for writing.
export default function BottomSheet({
  open,
  onOpenChange,
  title,
  trigger,
  side = "bottom",
  tall = false,
  header,
  footer,
  children,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  // Names the sheet for screen readers; a visible heading goes in children.
  title: string;
  trigger?: ReactNode;
  side?: "bottom" | "left";
  tall?: boolean;
  // Stays put while the children scroll under it.
  header?: ReactNode;
  // Likewise, below them. Only beside a header.
  footer?: ReactNode;
  children: ReactNode;
}) {
  const viewport = useVisibleViewport(open);
  const sheet = useRef<HTMLDivElement>(null);
  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      {/* @/ui/Button prevents the default by default, which would stop the
          trigger opening the sheet. */}
      {isValidElement<ButtonProps>(trigger) ? (
        <Dialog.Trigger>
          {trigger.type === Button
            ? cloneElement(trigger, { preventDefault: false })
            : trigger}
        </Dialog.Trigger>
      ) : null}
      <Dialog.Content
        className={clsx(
          styles.sheet,
          side === "left" && styles.left,
          tall && styles.tall,
          header && styles.headed,
        )}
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
        {header ? (
          <>
            <div className={styles.header}>{header}</div>
            <ScrollArea className={styles.body}>
              <div
                className={clsx(styles.bodyContent, footer && styles.footed)}
              >
                {children}
              </div>
            </ScrollArea>
            {footer && <div className={styles.footer}>{footer}</div>}
          </>
        ) : (
          children
        )}
      </Dialog.Content>
    </Dialog.Root>
  );
}
