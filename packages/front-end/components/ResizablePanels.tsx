import { HTMLAttributes, useState } from "react";
import clsx from "clsx";
import { Box } from "@radix-ui/themes";
import { PiDotsSix } from "react-icons/pi";
import {
  Panel,
  PanelGroup,
  PanelResizeHandle as LibResizeHandle,
  PanelResizeHandleProps as LibResizeHandleProps,
} from "react-resizable-panels";
import styles from "./ResizablePanels.module.scss";

function PanelResizeHandle({
  children,
  className,
  ...props
}: LibResizeHandleProps) {
  return (
    <LibResizeHandle
      className={clsx(styles["resize-handle"], className)}
      {...props}
    >
      {children || <PiDotsSix className={styles["resize-handle-icon"]} />}
    </LibResizeHandle>
  );
}

type Direction = "horizontal" | "vertical";

// `pill` backs the grip with a solid surface, for a handle that crosses one.
type GripProps = { direction: Direction; pill?: boolean };

function GripMarks({ direction, pill }: GripProps) {
  const line = (
    <Box
      flexGrow="1"
      className={styles["grip-line"]}
      style={direction === "horizontal" ? { width: 1 } : { height: 1 }}
    />
  );
  const icon = (
    <PiDotsSix
      size={20}
      className={styles["grip-icon"]}
      style={direction === "horizontal" ? { rotate: "90deg" } : undefined}
    />
  );
  return (
    <>
      {line}
      {pill ? (
        <span className={styles["grip-pill"]} data-direction={direction}>
          {icon}
        </span>
      ) : (
        icon
      )}
      {line}
    </>
  );
}

// A hairline with a grip in its middle, as in the product analytics explorer.
function GripResizeHandle({ direction, pill }: GripProps) {
  return (
    <LibResizeHandle
      className={clsx(styles["grip-handle"], pill && styles["with-pill"])}
    >
      <GripMarks direction={direction} pill={pill} />
    </LibResizeHandle>
  );
}

const NUDGE_PIXELS = 16;

// GripResizeHandle for a pane sized in pixels, which a PanelGroup can't hold.
// `direction` is the way the panes are laid out, as on PanelGroup.
function GripDragHandle({
  direction,
  pill,
  onDrag,
  onNudge,
  className,
  ...separator
}: GripProps & {
  // The pointer's viewport position along the drag axis.
  onDrag: (position: number) => void;
  onNudge: (pixels: number) => void;
  className?: string;
} & Pick<
    HTMLAttributes<HTMLDivElement>,
    "aria-label" | "aria-valuenow" | "aria-valuemin" | "aria-valuetext"
  >) {
  const [dragging, setDragging] = useState(false);
  const horizontal = direction === "horizontal";
  const back = horizontal ? "ArrowLeft" : "ArrowUp";
  const forward = horizontal ? "ArrowRight" : "ArrowDown";
  return (
    <div
      role="separator"
      tabIndex={0}
      aria-orientation={horizontal ? "vertical" : "horizontal"}
      className={clsx(
        styles["grip-handle"],
        styles["grip-drag-handle"],
        pill && styles["with-pill"],
        className,
      )}
      data-direction={direction}
      data-resize-handle-state={dragging ? "drag" : undefined}
      onPointerDown={(e) => {
        e.currentTarget.setPointerCapture(e.pointerId);
        setDragging(true);
      }}
      onPointerMove={(e) => {
        if (dragging) onDrag(horizontal ? e.clientX : e.clientY);
      }}
      onPointerUp={() => setDragging(false)}
      onPointerCancel={() => setDragging(false)}
      onKeyDown={(e) => {
        if (e.key !== back && e.key !== forward) return;
        e.preventDefault();
        onNudge(e.key === back ? -NUDGE_PIXELS : NUDGE_PIXELS);
      }}
      {...separator}
    >
      <GripMarks direction={direction} pill={pill} />
    </div>
  );
}

export {
  Panel,
  PanelGroup,
  PanelResizeHandle,
  GripResizeHandle,
  GripDragHandle,
};
