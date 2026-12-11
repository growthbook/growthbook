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

// A hairline with a grip in its middle, as in the product analytics explorer.
function GripResizeHandle({
  direction,
}: {
  direction: "horizontal" | "vertical";
}) {
  const line = (
    <Box
      flexGrow="1"
      className={styles["grip-line"]}
      style={direction === "horizontal" ? { width: 1 } : { height: 1 }}
    />
  );
  return (
    <LibResizeHandle className={styles["grip-handle"]}>
      {line}
      <PiDotsSix
        size={16}
        className={styles["grip-icon"]}
        style={direction === "horizontal" ? { rotate: "90deg" } : undefined}
      />
      {line}
    </LibResizeHandle>
  );
}

export { Panel, PanelGroup, PanelResizeHandle, GripResizeHandle };
