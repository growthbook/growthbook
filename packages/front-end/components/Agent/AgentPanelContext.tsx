import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
} from "react";
import { useRouter } from "next/router";
import { useUser } from "@/services/UserContext";
import { useAISettings } from "@/hooks/useOrgSettings";
import useMediaQuery from "@/hooks/useMediaQuery";
import { useIsomorphicLayoutEffect } from "@/hooks/useIsomorphicLayoutEffect";
import { useNewAppShell } from "@/components/Layout/newAppShellContext";
import { AGENT_PANEL_OVERLAY_QUERY } from "@/components/Layout/constants";
import { ROOT_CLASS, useRootClassLayout } from "@/components/Layout/rootState";
import track from "@/services/track";

/**
 * The new shell's panel. "opening": open, for the one commit before its DOM
 * mounts, so html.agent-dock-motion lands before the panel's forced read.
 * "closing": its slide out (AGENT_DOCK_MOTION_MS) after open goes false. The
 * panel has DOM in "open" and "closing", and none in "opening". The old
 * shell's panel only ever sees "closed" and "opening".
 */
type AgentPanelPresence = "closed" | "opening" | "open" | "closing";

interface AgentPanelContextValue {
  /** Whether the agent UI should be available to the current user/org. */
  available: boolean;
  open: boolean;
  expanded: boolean;
  presence: AgentPanelPresence;
  /**
   * The new shell, and the window is wide enough for the panel to sit beside
   * the page rather than over it. Always false in the old shell.
   */
  docked: boolean;
  openPanel: () => void;
  closePanel: () => void;
  // Closes it to make room for the page's own panel; what the page queued goes out on the next open.
  closeForPage: () => void;
  togglePanel: () => void;
  toggleExpanded: () => void;
  /** A page's own assistant, which the AI Assistant button drives instead. */
  pageAssistant: PageAssistant | null;
  setPageAssistant: (assistant: PageAssistant | null) => void;
  // Takes the AI Assistant off a page that has its own input.
  setHidden: (hidden: boolean) => void;
  // Messages a page handed over, sent in order, one reply at a time.
  pageMessages: string[];
  // Opens the panel and sends the message once no reply is in progress.
  sendFromPage: (text: string) => void;
  pageMessageSent: () => void;
  // Counts the dashboard writes the assistant has made, for the page showing that dashboard.
  dashboardWrites: number;
  noteDashboardWrite: () => void;
}

type PageAssistant = {
  open: boolean;
  setOpen: (open: boolean) => void;
  // What the AI Assistant button is called while it drives this assistant; null hides the button.
  label: string | null;
};

const AgentPanelContext = createContext<AgentPanelContextValue | null>(null);

/**
 * Above the header (1010) and its notices (1015), below the command palette
 * and modals (1050 and up), which open over it.
 */
export const AGENT_PANEL_Z_INDEX = 1020;
// The panel's slide, as --agent-dock-duration (global.scss).
export const AGENT_DOCK_MOTION_MS = 220;
export const AGENT_PANEL_PORTAL_Z_INDEX = AGENT_PANEL_Z_INDEX + 1;

/**
 * Holds the open / expanded state for the site-wide agent panel so that
 * the trigger (rendered inside the TopNav) and the panel itself (mounted
 * at the app shell) stay in sync. State lives in plain React state: it
 * survives in-tab client-side navigation (the provider is mounted in
 * _app.tsx, which is not remounted on route changes) but intentionally
 * resets on a full page reload, so a refresh always starts with the panel
 * closed.
 */
export function AgentPanelProvider({
  children,
}: {
  children: React.ReactNode;
}) {
  const { hasCommercialFeature } = useUser();
  const { aiEnabled } = useAISettings();
  const [hidden, setHiddenState] = useState(false);
  const available =
    hasCommercialFeature("ai-suggestions") && aiEnabled && !hidden;
  const [pageAssistant, setPageAssistant] = useState<PageAssistant | null>(
    null,
  );

  const [open, setOpen] = useState(false);
  const [expanded, setExpanded] = useState(false);
  // Mirror for open/close handlers so tracking stays outside setState updaters.
  const openRef = useRef(open);
  openRef.current = open;

  const openPanel = useCallback(() => {
    if (pageAssistant) return pageAssistant.setOpen(true);
    if (!openRef.current) {
      track("AI Assistant Panel Opened");
    }
    setOpen(true);
  }, [pageAssistant]);

  const closePanel = useCallback(() => {
    if (pageAssistant) return pageAssistant.setOpen(false);
    if (openRef.current) {
      track("AI Assistant Panel Closed");
    }
    setOpen(false);
  }, [pageAssistant]);

  const togglePanel = useCallback(() => {
    if (pageAssistant) return pageAssistant.setOpen(!pageAssistant.open);
    track(
      openRef.current
        ? "AI Assistant Panel Closed"
        : "AI Assistant Panel Opened",
    );
    setOpen((prev) => !prev);
  }, [pageAssistant]);

  // Landing on such a page with this panel open swaps it for the page's.
  const hasPageAssistant = !!pageAssistant;
  useEffect(() => {
    if (!hasPageAssistant || !openRef.current) return;
    setOpen(false);
    pageAssistant?.setOpen(true);
    // Runs on arrival only, not each time the page's assistant opens or closes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hasPageAssistant]);

  const setHidden = useCallback((next: boolean) => {
    setHiddenState(next);
    if (next) setOpen(false);
  }, []);

  const [pageMessages, setPageMessages] = useState<string[]>([]);
  const sendFromPage = useCallback(
    (text: string) => {
      openPanel();
      setPageMessages((queue) => [...queue, text]);
    },
    [openPanel],
  );
  const pageMessageSent = useCallback(
    () => setPageMessages((queue) => queue.slice(1)),
    [],
  );
  // A message still queued when the panel is closed by hand must not go out on a later open.
  const [queueKept, setQueueKept] = useState(false);
  const closeForPage = useCallback(() => {
    setQueueKept(true);
    closePanel();
  }, [closePanel]);
  if (open && queueKept) setQueueKept(false);
  if (!open && !queueKept && pageMessages.length) setPageMessages([]);
  // A question about one page's block must not go out on another page.
  const page = useRouter().asPath.split(/[?#]/)[0];
  const [queuedOn, setQueuedOn] = useState(page);
  if (queuedOn !== page) {
    setQueuedOn(page);
    if (pageMessages.length) setPageMessages([]);
  }

  const [dashboardWrites, setDashboardWrites] = useState(0);
  const noteDashboardWrite = useCallback(
    () => setDashboardWrites((n) => n + 1),
    [],
  );

  const toggleExpanded = useCallback(() => {
    setExpanded((prev) => !prev);
  }, []);

  // Everything below is the new shell's, and does nothing in the old one: no
  // state change, no timer, no write to <html>.
  const newShell = useNewAppShell() === true;
  const overlay = useMediaQuery(
    newShell ? AGENT_PANEL_OVERLAY_QUERY : "not all",
  );
  const docked = newShell && available && !overlay;
  const [rendered, setRendered] = useState(false);
  useIsomorphicLayoutEffect(() => {
    if (!newShell) return;
    if (open) {
      setRendered(true);
      return;
    }
    const timer = window.setTimeout(
      () => setRendered(false),
      AGENT_DOCK_MOTION_MS,
    );
    return () => window.clearTimeout(timer);
  }, [newShell, open]);
  const presence: AgentPanelPresence = rendered
    ? open
      ? "open"
      : "closing"
    : open
      ? "opening"
      : "closed";
  // On for the whole slide in and out, so what moves on its own timing (the
  // side nav, the page) follows the panel's. Written here, not by the panel,
  // which renders nothing while closed.
  const dockMotion = docked && presence !== "closed";
  useRootClassLayout(ROOT_CLASS.agentDockMotion, dockMotion);

  return (
    <AgentPanelContext.Provider
      value={{
        available,
        open,
        expanded,
        presence,
        docked,
        openPanel,
        closePanel,
        closeForPage,
        togglePanel,
        toggleExpanded,
        pageAssistant,
        setPageAssistant,
        setHidden,
        pageMessages,
        sendFromPage,
        pageMessageSent,
        dashboardWrites,
        noteDashboardWrite,
      }}
    >
      {children}
    </AgentPanelContext.Provider>
  );
}

/**
 * The panel (or a page's own assistant) is docked and shown beside the page, from the moment it starts
 * sliding in until it starts sliding out: what the page's own layout reads
 * to make room for it. Always false in the old shell.
 */
export function useAgentPanelBesidePage(): boolean {
  const { docked, presence, pageAssistant } = useAgentPanel();
  return docked && (presence === "open" || !!pageAssistant?.open);
}

export function useAgentPanel(): AgentPanelContextValue {
  const ctx = useContext(AgentPanelContext);
  if (!ctx) {
    throw new Error("useAgentPanel must be used within an AgentPanelProvider");
  }
  return ctx;
}

// Points the AI Assistant button at the calling page's own assistant.
export function usePageAssistant(
  enabled: boolean,
  open: boolean,
  setOpen: (open: boolean) => void,
  label: string | null,
) {
  const { setPageAssistant } = useAgentPanel();
  useEffect(() => {
    if (enabled) setPageAssistant({ open, setOpen, label });
  }, [enabled, open, setOpen, label, setPageAssistant]);
  useEffect(() => {
    if (!enabled) return;
    return () => setPageAssistant(null);
  }, [enabled, setPageAssistant]);
}

// Hides the AI Assistant button and panel while the calling page is mounted.
export function useHideAgentPanel() {
  const { setHidden } = useAgentPanel();
  useEffect(() => {
    setHidden(true);
    return () => setHidden(false);
  }, [setHidden]);
}
