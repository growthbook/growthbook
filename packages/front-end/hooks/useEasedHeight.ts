import { useEffect, useLayoutEffect, useRef } from "react";

// Eases an element's height from what it was to what it is each time `trigger`
// changes, so swapping its content for something taller or shorter doesn't
// jump. A resize by any other cause is left alone.
export default function useEasedHeight<T extends HTMLElement>(
  trigger: unknown,
) {
  const ref = useRef<T>(null);
  const lastHeight = useRef<number | null>(null);
  const mounted = useRef(false);

  useLayoutEffect(() => {
    const el = ref.current;
    const from = lastHeight.current;
    if (!mounted.current) {
      mounted.current = true;
      return;
    }
    if (!el || from === null) return;
    const to = el.offsetHeight;
    if (
      from === to ||
      window.matchMedia("(prefers-reduced-motion: reduce)").matches
    ) {
      return;
    }
    // A set height keeps a child's bottom margin from collapsing through, which
    // would pull what's below up for as long as this runs. Hold the gap the
    // element leaves under it at rest instead.
    const blockParent = ["block", "flow-root"].includes(
      getComputedStyle(el.parentElement ?? el).display,
    );
    let marginBottom: string | undefined;
    if (blockParent) {
      const probe = document.createElement("div");
      el.after(probe);
      marginBottom = `${probe.getBoundingClientRect().top - el.getBoundingClientRect().bottom}px`;
      probe.remove();
    }
    // Clipped just outside its edges, so a focus ring drawn around what's
    // inside stays whole.
    const frame = { marginBottom, overflow: "clip", overflowClipMargin: "2px" };
    el.animate(
      [
        { ...frame, height: `${from}px` },
        { ...frame, height: `${to}px` },
      ],
      { duration: 150, easing: "ease-out" },
    );
  }, [trigger]);

  // Reports after layout, so the swap above still reads the height before it.
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const observer = new ResizeObserver(() => {
      lastHeight.current = el.offsetHeight;
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  return ref;
}
