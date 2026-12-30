import { useLayoutEffect, useState } from "react";

/** Whether the element given to the returned ref is narrower than `minWidth`. */
export default function useNarrowerThan(minWidth: number) {
  const [element, setElement] = useState<HTMLElement | null>(null);
  const [narrow, setNarrow] = useState(false);
  useLayoutEffect(() => {
    if (!element) return;
    const update = () =>
      setNarrow(element.getBoundingClientRect().width < minWidth);
    update();
    const observer = new ResizeObserver(update);
    observer.observe(element);
    return () => observer.disconnect();
  }, [element, minWidth]);
  return [setElement, narrow] as const;
}
