import { HTMLAttributes, useRef, useState } from "react";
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
// A press that moves less than this is a click.
const DRAG_THRESHOLD = 4;

// GripResizeHandle for a pane sized in pixels, which a PanelGroup can't hold.
function GripDragHandle({
  direction,
  pill,
  onDrag,
  onNudge,
  onPress,
  className,
  ...separator
}: GripProps & {
  // The pointer's viewport position along the drag axis.
  onDrag: (position: number) => void;
  onNudge: (pixels: number) => void;
  // A click or Enter, for resizing without a drag.
  onPress: () => void;
  className?: string;
} & Pick<
    HTMLAttributes<HTMLDivElement>,
    "aria-label" | "aria-valuenow" | "aria-valuemin" | "aria-valuetext"
  >) {
  const pressedAt = useRef<number | null>(null);
  const [dragging, setDragging] = useState(false);
  const release = () => {
    pressedAt.current = null;
    setDragging(false);
  };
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
        pressedAt.current = horizontal ? e.clientX : e.clientY;
      }}
      onPointerMove={(e) => {
        if (pressedAt.current === null) return;
        const position = horizontal ? e.clientX : e.clientY;
        const moved = Math.abs(position - pressedAt.current);
        if (!dragging && moved < DRAG_THRESHOLD) return;
        setDragging(true);
        onDrag(position);
      }}
      onPointerUp={() => {
        if (pressedAt.current !== null && !dragging) onPress();
        release();
      }}
      onPointerCancel={release}
      onKeyDown={(e) => {
        if (e.key === "Enter") onPress();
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
