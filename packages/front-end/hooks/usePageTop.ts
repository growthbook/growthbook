import { RefObject, useLayoutEffect, useState } from "react";

// Where an element starts on the page, kept current as anything above it
// changes size.
export default function usePageTop(ref: RefObject<HTMLElement | null>) {
  const [top, setTop] = useState(0);
  // Before paint, so a first frame sized from it isn't drawn wrong.
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const measure = () =>
      setTop(el.getBoundingClientRect().top + window.scrollY);
    measure();
    // Moved by whatever above it changes size: what comes before it, and
    // before each of its ancestors. A page held a screen tall wouldn't
    // change size with them.
    const observer = new ResizeObserver(measure);
    for (let node: Element | null = el; node && node !== document.body; ) {
      for (let s = node.previousElementSibling; s; s = s.previousElementSibling)
        observer.observe(s);
      node = node.parentElement;
    }
    observer.observe(document.body);
    window.addEventListener("resize", measure);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", measure);
    };
  }, [ref]);
  return top;
}
