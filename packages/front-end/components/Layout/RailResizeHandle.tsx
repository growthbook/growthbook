import { forwardRef, HTMLAttributes } from "react";
import clsx from "clsx";
import styles from "./RailResizeHandle.module.scss";

// A rail's draggable edge, as a separator the keyboard can focus and resize.
const RailResizeHandle = forwardRef<
  HTMLDivElement,
  {
    label: string;
    min: number;
    max: number;
    value: number;
    dragging: boolean;
    // On the rail's right edge, for one that sits left of the content.
    onRight?: boolean;
  } & HTMLAttributes<HTMLDivElement>
>(function RailResizeHandle(
  { label, min, max, value, dragging, onRight = false, className, ...props },
  ref,
) {
  return (
    <div
      ref={ref}
      role="separator"
      aria-orientation="vertical"
      aria-label={label}
      aria-valuemin={min}
      // Not finite before the rail's room is measured.
      aria-valuemax={Number.isFinite(max) ? max : undefined}
      aria-valuenow={value}
      tabIndex={0}
      className={clsx(
        styles.handle,
        onRight && styles.onRight,
        dragging && styles.dragging,
        className,
      )}
      {...props}
    />
  );
});

export default RailResizeHandle;
