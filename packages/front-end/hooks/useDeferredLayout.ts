import { RefObject, useEffect } from "react";

const OFFSCREEN_MARGIN = 2100;
const OBSERVER_OPTIONS = {
  rootMargin: `${OFFSCREEN_MARGIN}px`,
  // scrollMargin extends the buffer through nested scrolling containers.
  scrollMargin: `${OFFSCREEN_MARGIN}px`,
};
let observer: IntersectionObserver | null = null;
const watched = new WeakSet<Element>();

function updateLayout(entries: IntersectionObserverEntry[]) {
  for (const { target, isIntersecting, boundingClientRect } of entries) {
    if (!watched.has(target)) continue;
    if (isIntersecting || !boundingClientRect.height) {
      target.removeAttribute("data-deferred-layout");
    } else {
      target.setAttribute(
        "data-deferred-layout",
        String(boundingClientRect.height),
      );
    }
  }
}

// Synchronous overflow measurements would force layout before ResizeObserver runs.
export function isLayoutDeferred(element: HTMLElement) {
  return !!element.closest("[data-deferred-layout]");
}

// IntersectionObserver can run after the first paint of a reordered table.
export function restoreVisibleRowGroups(container: HTMLElement) {
  if (isLayoutDeferred(container)) return;
  const deferred = container.querySelectorAll("tbody[data-deferred-layout]");
  const visible = Array.from(deferred).filter((group) => {
    const { top, bottom } = group.getBoundingClientRect();
    return (
      bottom > -OFFSCREEN_MARGIN && top < window.innerHeight + OFFSCREEN_MARGIN
    );
  });
  for (const group of visible) group.removeAttribute("data-deferred-layout");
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

    observer ??= new IntersectionObserver(updateLayout, OBSERVER_OPTIONS);
    watched.add(element);
    observer.observe(element);
    return () => {
      observer?.unobserve(element);
      watched.delete(element);
      delete element.dataset.deferredLayout;
    };
  }, [ref, enabled, sizeKey]);
}
