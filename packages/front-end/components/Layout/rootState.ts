import { useInsertionEffect } from "react";
import { useIsomorphicLayoutEffect } from "@/hooks/useIsomorphicLayoutEffect";

/**
 * The only shell file that writes to <html>: the layout state the shell
 * publishes as classes (selected in styles/global.scss and the shell's own
 * modules) and the custom property the docked AI panel sets. Feature
 * stylesheets don't select on these; they take a module class or a custom
 * property from the component.
 */
export const ROOT_CLASS = {
  /** The new app shell renders; sets its sizes in global.scss. */
  shell: "app-shell-new",
  /** Sets --sidebar-width (global.scss). */
  sidebarCollapsed: "app-sidebar-collapsed",
  /** The page's side padding follows the sidebar's width while it moves. */
  sidebarMotion: "app-sidebar-motion",
  /**
   * Every transition off, so a layout switch doesn't slide: restoring a saved
   * collapsed sidebar, and crossing the drawer breakpoint.
   */
  motionOff: "app-motion-off",
  /** The sidebar is open as a drawer: the page behind doesn't scroll. */
  drawerOpen: "app-drawer-open",
  /** What moves with the docked panel moves on its timing. */
  agentDockMotion: "agent-dock-motion",
  /** The panel's resize handle is being dragged. */
  agentDockResizing: "agent-dock-resizing",
  /** The docked panel leaves Settings too little room: the narrow layout. */
  settingsNarrow: "settings-narrow",
} as const;

export type RootClass = (typeof ROOT_CLASS)[keyof typeof ROOT_CLASS];

export const ROOT_PROPERTY = {
  /** The width the docked AI panel takes, for the page beside it to leave. */
  agentRailWidth: "--agent-rail-width",
  /** The tallest bar pinned under the header (pageTopOffset.ts). */
  pinnedBarHeight: "--pinned-bar-height",
} as const;

export type RootProperty = (typeof ROOT_PROPERTY)[keyof typeof ROOT_PROPERTY];

/** For writes in event handlers, timers and effects that do more than hold a class. */
export function setRootClass(name: RootClass, on: boolean): void {
  document.documentElement.classList.toggle(name, on);
}

const holds = new Map<RootClass, number>();

/**
 * For a class with more than one reason to be on: it stays until every hold
 * is released. Releasing twice counts once.
 */
export function holdRootClass(name: RootClass): () => void {
  holds.set(name, (holds.get(name) ?? 0) + 1);
  setRootClass(name, true);
  let released = false;
  return () => {
    if (released) return;
    released = true;
    const left = (holds.get(name) ?? 1) - 1;
    holds.set(name, left);
    if (left === 0) setRootClass(name, false);
  };
}

export function hasRootClass(name: RootClass): boolean {
  return document.documentElement.classList.contains(name);
}

export function setRootProperty(name: RootProperty, value: string): void {
  document.documentElement.style.setProperty(name, value);
}

export function removeRootProperty(name: RootProperty): void {
  document.documentElement.style.removeProperty(name);
}

/** Holds the class on <html> while `on`, set in an insertion effect: before any layout effect. */
export function useRootClassInsertion(name: RootClass, on: boolean): void {
  useInsertionEffect(() => {
    if (!on) return;
    setRootClass(name, true);
    return () => setRootClass(name, false);
  }, [name, on]);
}

/** The same, in a layout effect: before paint. */
export function useRootClassLayout(name: RootClass, on: boolean): void {
  useIsomorphicLayoutEffect(() => {
    if (!on) return;
    setRootClass(name, true);
    return () => setRootClass(name, false);
  }, [name, on]);
}
