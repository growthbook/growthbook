import { useSyncExternalStore } from "react";
import { NARROW_LAYOUT_BREAKPOINT_PX } from "./constants";
import { hasRootClass, ROOT_CLASS } from "./rootState";

// --header-height in global.scss, rule for rule. Keep the two in sync.
const LEGACY_HEADER_HEIGHT_PX = 56;
const HEADER_HEIGHT_PX = 44;
const TWO_ROW_HEADER_HEIGHT_PX = 80;

const MENU_TOGGLE_ID = "main-menu-toggle";
const NARROW_QUERY = `(max-width: ${NARROW_LAYOUT_BREAKPOINT_PX}px)`;

// Module scope: a new function each render makes React resubscribe and
// re-read the snapshot after every commit.
function subscribe(listener: () => void) {
  const query = window.matchMedia(NARROW_QUERY);
  query.addEventListener("change", listener);
  return () => query.removeEventListener("change", listener);
}

// Every table reads this on every render, so it asks for no computed style.
export function readHeaderHeight(): number {
  if (!hasRootClass(ROOT_CLASS.shell)) {
    return LEGACY_HEADER_HEIGHT_PX;
  }
  const twoRows =
    window.matchMedia(NARROW_QUERY).matches &&
    document.getElementById(MENU_TOGGLE_ID) !== null;
  return twoRows ? TWO_ROW_HEADER_HEIGHT_PX : HEADER_HEIGHT_PX;
}

/** Taller below 1180px on pages with the sidebar (two rows). */
export function useHeaderHeight(): number {
  return useSyncExternalStore(
    subscribe,
    readHeaderHeight,
    () => LEGACY_HEADER_HEIGHT_PX,
  );
}
