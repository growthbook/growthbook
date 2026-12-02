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
  /** Transitions off while a saved collapsed sidebar is restored. */
  sidebarRestore: "app-sidebar-restore",
  /** Transitions off briefly while crossing the drawer breakpoint. */
  breakpointSwitch: "app-breakpoint-switch",
  /** The sidebar is open as a drawer: the page behind doesn't scroll. */
  drawerOpen: "app-drawer-open",
  /** The AI panel is docked and shown beside the page. */
  agentDockFull: "agent-dock-full",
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
