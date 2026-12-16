import { useSyncExternalStore } from "react";
import { hasRootClass, ROOT_CLASS } from "./rootState";

// --header-height in global.scss, rule for rule. Keep the two in sync.
const STANDALONE_HEADER_HEIGHT_PX = 56;
const HEADER_HEIGHT_PX = 44;

// Nothing to listen for: it changes only with the shell's class, which each
// render reads again.
function subscribe() {
  return () => {};
}

// Every table reads this on every render, so it asks for no computed style.
export function readHeaderHeight(): number {
  return hasRootClass(ROOT_CLASS.shell)
    ? HEADER_HEIGHT_PX
    : STANDALONE_HEADER_HEIGHT_PX;
}

export function useHeaderHeight(): number {
  return useSyncExternalStore(
    subscribe,
    readHeaderHeight,
    () => STANDALONE_HEADER_HEIGHT_PX,
  );
}
