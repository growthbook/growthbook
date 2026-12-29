import { useCallback, useEffect, useLayoutEffect, useRef } from "react";

const DURATION_MS = 180;

type Box = { width: number; height: number };

// Eases an element from its last size to its new one whenever `key` changes.
// A null key never animates. Returns a ref callback for the element.
export default function useResizeAnimation<T extends HTMLElement>(
  key: string | null,
) {
  const elRef = useRef<T | null>(null);
  const settled = useRef<Box | null>(null);
  const animation = useRef<Animation | null>(null);
  const observer = useRef<ResizeObserver | null>(null);

  // Composed refs detach and reattach on every render, so only a new element
  // starts over.
  const ref = useCallback((el: T | null) => {
    if (!el || el === elRef.current) return;
    elRef.current = el;
    observer.current?.disconnect();
    animation.current = null;
    settled.current = null;
    // Tracks the size between key changes, e.g. after an error shows.
    const ro = new ResizeObserver(() => {
      if (animation.current) return;
      settled.current = { width: el.offsetWidth, height: el.offsetHeight };
    });
    ro.observe(el);
    observer.current = ro;
  }, []);

  useEffect(() => () => observer.current?.disconnect(), []);

  useLayoutEffect(() => {
    const el = elRef.current;
    if (!el || key === null) return;
    // Mid-animation, start from where it is now.
    const from: Box | null = animation.current
      ? { width: el.offsetWidth, height: el.offsetHeight }
      : settled.current;
    animation.current?.cancel();
    animation.current = null;
    const to = { width: el.offsetWidth, height: el.offsetHeight };
    settled.current = to;
    if (
      !from ||
      (from.width === to.width && from.height === to.height) ||
      window.matchMedia("(prefers-reduced-motion: reduce)").matches
    ) {
      return;
    }
    const a = el.animate(
      // Lifts the new max size, which would clamp a shrink at its end size.
      [
        {
          width: `${from.width}px`,
          height: `${from.height}px`,
          maxWidth: "none",
          maxHeight: "none",
        },
        {
          width: `${to.width}px`,
          height: `${to.height}px`,
          maxWidth: "none",
          maxHeight: "none",
        },
      ],
      { duration: DURATION_MS, easing: "ease-in-out" },
    );
    animation.current = a;
    a.onfinish = () => {
      if (animation.current === a) animation.current = null;
    };
  }, [key]);

  return ref;
}
