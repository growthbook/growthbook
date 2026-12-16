import { RefObject, useEffect, useState } from "react";
import { isLayoutDeferred } from "./useDeferredLayout";

const listeners = new WeakMap<Element, Set<() => void>>();
let observer: ResizeObserver | null = null;

function observeSize(element: Element, check: () => void) {
  observer ??= new ResizeObserver((entries) => {
    const checks = new Set<() => void>();
    for (const { target } of entries) {
      listeners.get(target)?.forEach((listener) => checks.add(listener));
    }
    checks.forEach((listener) => listener());
  });
  const checks = listeners.get(element) ?? new Set<() => void>();
  if (!checks.size) {
    listeners.set(element, checks);
    observer.observe(element);
  }
  checks.add(check);
  return () => {
    checks.delete(check);
    if (!checks.size) {
      listeners.delete(element);
      observer?.unobserve(element);
    }
  };
}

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
    let unwatch: (() => void) | undefined;
    const watch = (el: HTMLElement) => {
      unwatch?.();
      watched = el;
      const stopElement = observeSize(el, check);
      const table = el.querySelector("table");
      const stopTable = table && observeSize(table, check);
      unwatch = () => {
        stopElement();
        stopTable?.();
      };
    };
    const check = () => {
      const el = ref.current;
      if (!el) return;
      if (el !== watched) watch(el);
      setOverflows(
        axis === "x"
          ? el.scrollWidth > el.clientWidth + 1
          : el.scrollHeight > el.clientHeight + 1,
      );
    };
    if (ref.current && isLayoutDeferred(ref.current)) {
      watch(ref.current);
    } else {
      check();
    }
    return () => unwatch?.();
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
