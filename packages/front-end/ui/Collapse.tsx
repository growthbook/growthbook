import clsx from "clsx";
import { CSSProperties, ReactNode, TransitionEvent, useState } from "react";
import { PiCaretDown, PiCaretRight } from "react-icons/pi";
import styles from "./Collapse.module.scss";

/** Content that slides open and shut; mounted on first open, untabbable shut. */
export default function Collapse({
  open,
  duration,
  children,
}: {
  open: boolean;
  // In ms; 200 by default.
  duration?: number;
  children: ReactNode;
}) {
  const [opened, setOpened] = useState(open);
  const [settled, setSettled] = useState(open);
  const [wasOpen, setWasOpen] = useState(open);
  if (open !== wasOpen) {
    setWasOpen(open);
    // A 0ms transition never runs, so no transitionend will settle it.
    setSettled(open && duration === 0);
    if (open) setOpened(true);
  }
  const onTransitionEnd = (e: TransitionEvent<HTMLDivElement>) => {
    if (e.target !== e.currentTarget) return;
    if (e.propertyName === "grid-template-rows" && open) setSettled(true);
  };
  return (
    <div
      className={clsx(styles.collapse, !open && styles.closed)}
      style={
        duration === undefined
          ? undefined
          : ({ "--collapse-duration": `${duration}ms` } as CSSProperties)
      }
      onTransitionEnd={onTransitionEnd}
    >
      <div className={clsx(styles.inner, open && settled && styles.unclipped)}>
        {opened ? children : null}
      </div>
    </div>
  );
}

/** The row that opens and shuts a Collapse, tinted on hover. */
export function CollapseTrigger({
  open,
  onOpenChange,
  caret = "end",
  action,
  flush = false,
  fill = false,
  children,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Before the label, right after it, or at the row's end. */
  caret?: "start" | "after" | "end";
  /** Follows the toggle without toggling, or ends the row if the caret doesn't. */
  action?: ReactNode;
  /** Keeps the hover tint to the row's own height, for text right under it. */
  flush?: boolean;
  /** Pads itself and tints edge to edge, as a strip across a list or card. */
  fill?: boolean;
  children: ReactNode;
}) {
  const icon = (
    <span className={clsx(styles.caret, caret === "end" && styles.atEnd)}>
      {open ? <PiCaretDown /> : <PiCaretRight />}
    </span>
  );
  return (
    <div
      className={clsx(
        styles.trigger,
        flush && styles.flush,
        fill && styles.fill,
      )}
    >
      <button
        type="button"
        className={styles.toggle}
        aria-expanded={open}
        onClick={() => onOpenChange(!open)}
      >
        {caret === "start" ? icon : null}
        {children}
        {caret === "after" ? icon : null}
      </button>
      {action ? (
        <span className={clsx(styles.action, caret !== "end" && styles.atEnd)}>
          {action}
        </span>
      ) : null}
      {caret === "end" ? icon : null}
    </div>
  );
}
