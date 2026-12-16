import { RefObject, useEffect } from "react";

const OFFSCREEN_MARGIN = "2100px";

// Synchronous overflow measurements would force layout before ResizeObserver runs.
export function isLayoutDeferred(element: HTMLElement) {
  return !!element.closest("[data-deferred-layout]");
}

export function useDeferredLayout(
  ref: RefObject<HTMLElement>,
  enabled: boolean,
  sizeKey: number | string,
) {
  useEffect(() => {
    const element = ref.current;
    if (
      !enabled ||
      !element ||
      typeof IntersectionObserver === "undefined" ||
      !("scrollMargin" in IntersectionObserver.prototype) ||
      !CSS.supports("content-visibility", "auto") ||
      !CSS.supports("height", "attr(data-deferred-layout px)")
    )
      return;

    const restore = () => {
      delete element.dataset.deferredLayout;
    };
    // scrollMargin extends the buffer through nested scrolling containers.
    const options = {
      rootMargin: OFFSCREEN_MARGIN,
      scrollMargin: OFFSCREEN_MARGIN,
    };
    const observer = new IntersectionObserver((entries) => {
      const { isIntersecting, boundingClientRect } =
        entries[entries.length - 1];
      if (isIntersecting || !boundingClientRect.height) {
        restore();
        return;
      }
      element.dataset.deferredLayout = String(boundingClientRect.height);
    }, options);
    observer.observe(element);
    return () => {
      observer.disconnect();
      restore();
    };
  }, [ref, enabled, sizeKey]);
}
