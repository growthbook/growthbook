import type { DOMMutation } from "./types/growthbook";

export type DOMMutationLoopInfo = {
  selector: string;
  attribute: string;
  changes: number;
  windowMs: number;
};

export type DOMMutationLoopGuardOptions = {
  /** DOM changes allowed inside the window before the mutation is treated as a loop. */
  maxChanges?: number;
  /** Length of the sliding window, in milliseconds. */
  windowMs?: number;
  /** Called once, right before the looping mutation is reverted. */
  onLoopDetected?: (info: DOMMutationLoopInfo) => void;
};

const DEFAULT_MAX_CHANGES = 25;
const DEFAULT_WINDOW_MS = 1000;

type Guard = {
  mutation: DOMMutation;
  observerInit: MutationObserverInit;
  observer: MutationObserver;
  elements: Set<Element>;
  maxChanges: number;
  windowMs: number;
  changes: number;
  windowStart: number;
  stopped: boolean;
  onLoopDetected?: (info: DOMMutationLoopInfo) => void;
  revert: () => void;
};

const guards: Set<Guard> = new Set();
let documentObserver: MutationObserver | null = null;

// Reproduces the observer setup dom-mutator uses for each mutation kind, so the
// guard only counts changes that dom-mutator would react to.
function getObserverInit(mutation: DOMMutation): MutationObserverInit | null {
  // dom-mutator already throttles position mutations to one re-apply per second
  if (mutation.attribute === "position") return null;
  if (mutation.attribute === "html") {
    return {
      childList: true,
      subtree: true,
      attributes: true,
      characterData: true,
    };
  }
  return { attributes: true, attributeFilter: [mutation.attribute] };
}

function getMatchingElements(selector: string): Element[] {
  try {
    return Array.from(document.querySelectorAll(selector));
  } catch {
    return [];
  }
}

// dom-mutator keeps mutating elements that are added to the DOM later, so the
// guard has to watch those too. A single shared observer keeps that cheap.
function syncElements(guard: Guard) {
  guard.elements.forEach((el) => {
    if (!el.isConnected) guard.elements.delete(el);
  });
  getMatchingElements(guard.mutation.selector).forEach((el) => {
    if (guard.elements.has(el)) return;
    guard.elements.add(el);
    guard.observer.observe(el, guard.observerInit);
  });
}

function syncAllGuards() {
  guards.forEach(syncElements);
}

function watchNewElements() {
  if (documentObserver || !document.documentElement) return;
  documentObserver = new MutationObserver(() => {
    if (!guards.size) return;
    syncAllGuards();
  });
  documentObserver.observe(document.documentElement, {
    childList: true,
    subtree: true,
  });
}

function stopWatchingNewElementsIfUnused() {
  if (guards.size || !documentObserver) return;
  documentObserver.disconnect();
  documentObserver = null;
}

/**
 * Watches the elements targeted by a DOM mutation and stops re-applying it when
 * the page keeps reverting it, which would otherwise loop forever on nodes that
 * a client-side framework re-renders (React, Vue, ...).
 *
 * dom-mutator re-applies a mutation whenever the observed value diverges from
 * the desired one. That is how changes survive occasional re-renders, but when
 * the framework reverts on every render the two fight and saturate the main
 * thread. This guard counts those changes per mutation and reverts the mutation
 * once it crosses the threshold.
 *
 * Returns a cleanup function that stops watching the elements.
 */
export function guardDOMMutationLoop(
  mutation: DOMMutation,
  revert: () => void,
  options: DOMMutationLoopGuardOptions = {},
): () => void {
  const noop = () => {};

  if (
    typeof window === "undefined" ||
    typeof document === "undefined" ||
    typeof MutationObserver === "undefined"
  ) {
    return noop;
  }

  const observerInit = getObserverInit(mutation);
  if (!observerInit) return noop;

  const elements = getMatchingElements(mutation.selector);
  if (!elements.length) return noop;

  const guard: Guard = {
    mutation,
    observerInit,
    elements: new Set(elements),
    maxChanges: options.maxChanges ?? DEFAULT_MAX_CHANGES,
    windowMs: options.windowMs ?? DEFAULT_WINDOW_MS,
    changes: 0,
    windowStart: Date.now(),
    stopped: false,
    onLoopDetected: options.onLoopDetected,
    revert,
    observer: new MutationObserver((records) => {
      if (guard.stopped) return;

      const now = Date.now();
      if (now - guard.windowStart > guard.windowMs) {
        guard.changes = 0;
        guard.windowStart = now;
      }
      guard.changes += records.length;
      if (guard.changes <= guard.maxChanges) return;

      stopGuard(guard);
      try {
        guard.onLoopDetected?.({
          selector: mutation.selector,
          attribute: mutation.attribute,
          changes: guard.changes,
          windowMs: guard.windowMs,
        });
      } catch {
        // A broken callback should not prevent the loop from being broken
      }
      revert();
    }),
  };

  guard.elements.forEach((el) => guard.observer.observe(el, observerInit));

  guards.add(guard);
  watchNewElements();

  return () => stopGuard(guard);
}

function stopGuard(guard: Guard) {
  if (guard.stopped) return;
  guard.stopped = true;
  guard.observer.disconnect();
  guard.elements.clear();
  guards.delete(guard);
  stopWatchingNewElementsIfUnused();
}
