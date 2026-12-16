import React, { memo, useCallback, useLayoutEffect, useRef } from "react";
import { Text } from "@radix-ui/themes";
import { useHoverTooltip } from "@/hooks/useHoverTooltip";

/**
 * Check if an element is interactive (links, buttons, etc.)
 * Used to prevent drilldown actions when interacting with these elements.
 */
export function isInteractiveElement(target: HTMLElement): boolean {
  return !!(
    target.closest("a") ||
    target.closest("button") ||
    target.closest("[role='button']")
  );
}

interface DrilldownTooltipHandlers {
  onMouseMove: (e: React.MouseEvent) => void;
  onMouseLeave: () => void;
  onClick: () => void;
}

interface DrilldownTooltipProps {
  enabled: boolean;
  children: (handlers: DrilldownTooltipHandlers) => React.ReactNode;
}

const DrilldownTable = memo(function DrilldownTable({
  children,
  ...handlers
}: Pick<DrilldownTooltipProps, "children"> & DrilldownTooltipHandlers) {
  return <>{children(handlers)}</>;
});

export function DrilldownTooltip({ enabled, children }: DrilldownTooltipProps) {
  const { triggerProps, close, renderTooltip } = useHoverTooltip({
    delayMs: 1500,
    enabled,
    positioning: "cursor",
  });

  const triggers = useRef(triggerProps);
  useLayoutEffect(() => {
    triggers.current = triggerProps;
  }, [triggerProps]);

  const onMouseMove = useCallback(
    (event: React.MouseEvent) => {
      if (isInteractiveElement(event.target as HTMLElement)) {
        close();
        return;
      }
      triggers.current.onMouseEnter(event);
      triggers.current.onMouseMove(event);
    },
    [close],
  );

  return (
    <>
      <DrilldownTable
        onMouseMove={onMouseMove}
        onMouseLeave={close}
        onClick={close}
      >
        {children}
      </DrilldownTable>
      {renderTooltip(
        <div className="rt-TooltipContent">
          <Text as="p" className="rt-TooltipText" size="1">
            Click anywhere in a row to
            <br />
            open the Metric Drilldown.
          </Text>
        </div>,
      )}
    </>
  );
}
