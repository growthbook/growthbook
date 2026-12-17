import { useParentSize } from "@visx/responsive";
import clsx from "clsx";
import type { ReactNode } from "react";
import styles from "./ChartSize.module.scss";

export default function ChartSize({
  children,
  className,
  debounceTime = 0,
  layout = "fill",
}: {
  children: (size: { width: number; height: number }) => ReactNode;
  className?: string;
  debounceTime?: number;
  layout?: "fill" | "content";
}) {
  // Visx ParentSize takes children out of flow and clips overflowing labels and tooltips.
  const { parentRef, width, height } = useParentSize({ debounceTime });

  return (
    <div ref={parentRef} className={clsx(styles[layout], className)}>
      {children({ width, height })}
    </div>
  );
}
