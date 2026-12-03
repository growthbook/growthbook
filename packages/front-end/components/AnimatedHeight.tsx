import { ReactNode, useLayoutEffect, useRef } from "react";

// Eases to its content's height whenever that changes, so what surrounds it
// resizes smoothly instead of jumping.
export default function AnimatedHeight({ children }: { children: ReactNode }) {
  const outer = useRef<HTMLDivElement>(null);
  const inner = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    const box = outer.current;
    const content = inner.current;
    if (!box || !content) return;
    let height = content.offsetHeight;
    const observer = new ResizeObserver(() => {
      const next = content.offsetHeight;
      if (next === height) return;
      const reduceMotion = window.matchMedia(
        "(prefers-reduced-motion: reduce)",
      ).matches;
      // A scrolling parent doesn't resize, and easing would undo its scroll to
      // a newly focused field.
      let scroller = box.parentElement;
      while (
        scroller &&
        !(
          scroller.scrollHeight > scroller.clientHeight &&
          /auto|scroll/.test(getComputedStyle(scroller).overflowY)
        )
      ) {
        scroller = scroller.parentElement;
      }
      if (!reduceMotion && !scroller) {
        // Clipped only while it moves, so focus rings show at rest.
        box.animate(
          { height: [`${height}px`, `${next}px`], overflow: ["clip", "clip"] },
          { duration: 200, easing: "ease" },
        );
      }
      height = next;
    });
    observer.observe(content);
    return () => observer.disconnect();
  }, []);

  return (
    <div ref={outer}>
      {/* A flow root, so the children's margins count toward its height. */}
      <div ref={inner} style={{ display: "flow-root" }}>
        {children}
      </div>
    </div>
  );
}
