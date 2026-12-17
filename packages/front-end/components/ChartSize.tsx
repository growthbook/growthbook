import { useParentSize } from "@visx/responsive";
import type { CSSProperties, ReactNode } from "react";

export default function ChartSize({
  children,
  className,
  debounceTime = 0,
  style = { width: "100%", height: "100%" },
}: {
  children: (size: { width: number; height: number }) => ReactNode;
  className?: string;
  debounceTime?: number;
  style?: CSSProperties;
}) {
  // Visx ParentSize takes children out of flow and clips overflowing labels and tooltips.
  const { parentRef, width, height } = useParentSize({ debounceTime });

  return (
    <div ref={parentRef} className={className} style={style}>
      {children({ width, height })}
    </div>
  );
}
