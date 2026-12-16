import { ReactElement, startTransition, useEffect, useState } from "react";
import { flushSync } from "react-dom";

export const LARGE_TABLE_ROWS = 100;
const INITIAL_ROWS = 12;
const ROWS_PER_BATCH = 48;

export function ProgressiveRows({
  enabled,
  children,
  rowCount = children.length,
}: {
  enabled: boolean;
  children: ReactElement[];
  rowCount?: number;
}) {
  const progressive =
    enabled && rowCount >= LARGE_TABLE_ROWS && typeof window !== "undefined";
  // A dimension group must mount together because its name spans all of its values.
  const rowsPerGroup = Math.max(1, rowCount / Math.max(children.length, 1));
  const initial = progressive
    ? Math.max(1, Math.floor(INITIAL_ROWS / rowsPerGroup))
    : children.length;
  const batchSize = Math.max(1, Math.floor(ROWS_PER_BATCH / rowsPerGroup));
  const [mounted, setMounted] = useState(
    () => new Set(children.slice(0, initial).map((child) => child.key)),
  );
  const visible = children.filter(
    (child, i) => i < initial || mounted.has(child.key),
  );

  // Keep existing rows (and focus) through reorders, but forget filtered-out keys.
  const visibleKeys = new Set(visible.map((child) => child.key));
  if (
    mounted.size !== visibleKeys.size ||
    visible.some((child) => !mounted.has(child.key))
  ) {
    setMounted(visibleKeys);
  }

  const complete = visible.length === children.length;
  useEffect(() => {
    if (complete) return;
    const renderAll = () =>
      flushSync(() => setMounted(new Set(children.map((child) => child.key))));
    window.addEventListener("beforeprint", renderAll);
    const timer = window.setTimeout(() => {
      const next = new Set(mounted);
      for (const child of children) {
        next.add(child.key);
        if (next.size >= mounted.size + batchSize) break;
      }
      startTransition(() => setMounted(next));
    }, 0);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener("beforeprint", renderAll);
    };
  }, [children, complete, mounted, batchSize]);

  return <>{visible}</>;
}
