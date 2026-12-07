import { useSyncExternalStore } from "react";
import { hasRootClass, ROOT_CLASS } from "./rootState";

// --header-height in global.scss, rule for rule. Keep the two in sync.
const LEGACY_HEADER_HEIGHT_PX = 56;
const HEADER_HEIGHT_PX = 44;

// Module scope: a new function each render makes React resubscribe and
// re-read the snapshot after every commit.
function subscribe() {
  return () => {};
}

// Every table reads this on every render, so it asks for no computed style.
export function readHeaderHeight(): number {
  return hasRootClass(ROOT_CLASS.shell)
    ? HEADER_HEIGHT_PX
    : LEGACY_HEADER_HEIGHT_PX;
}

export function useHeaderHeight(): number {
  return useSyncExternalStore(
    subscribe,
    readHeaderHeight,
    () => LEGACY_HEADER_HEIGHT_PX,
  );
}
