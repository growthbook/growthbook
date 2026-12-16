import { RefObject, useEffect, useState } from "react";
import { isLayoutDeferred } from "./useDeferredLayout";

/** Whether an element's content runs taller than `maxHeight`, as it resizes. */
export default function useIsOverflowing(
  ref: RefObject<HTMLElement>,
  maxHeight: number,
): boolean {
  const [overflows, setOverflows] = useState(false);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const check = () => setOverflows(el.scrollHeight > maxHeight + 1);
    check();
    const observer = new ResizeObserver(check);
    observer.observe(el);
    return () => observer.disconnect();
  }, [ref, maxHeight]);
  return overflows;
}

/**
 * Whether an element's content runs past it: wider on `x`, taller on `y`. The
 * table inside is watched too, and `content` re-checks text that changes.
 */
export function useIsOverflowingAxis(
  ref: RefObject<HTMLElement>,
  axis: "x" | "y",
  enabled = true,
  content?: unknown,
): boolean {
  const [overflows, setOverflows] = useState(false);
  useEffect(() => {
    if (!enabled) return;
    // The element can be replaced, e.g. wrapped by a tooltip once it
    // overflows, so each check measures and watches whichever is current.
    let watched: HTMLElement | null = null;
    const observer = new ResizeObserver(() => check());
    const check = () => {
      const el = ref.current;
      if (!el) return;
      if (el !== watched) {
        observer.disconnect();
        observer.observe(el);
        const table = el.querySelector("table");
        if (table) observer.observe(table);
        watched = el;
      }
      setOverflows(
        axis === "x"
          ? el.scrollWidth > el.clientWidth + 1
          : el.scrollHeight > el.clientHeight + 1,
      );
    };
    if (ref.current && isLayoutDeferred(ref.current)) {
      observer.observe(ref.current);
    } else {
      check();
    }
    return () => observer.disconnect();
  }, [ref, axis, enabled, content]);
  return overflows;
}

export function useIsOverflowingX(
  ref: RefObject<HTMLElement>,
  enabled = true,
  content?: unknown,
): boolean {
  return useIsOverflowingAxis(ref, "x", enabled, content);
}
