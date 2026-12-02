import React, { useCallback, useEffect, useRef, useState } from "react";
import clsx from "clsx";
import { Box, Flex, IconButton, VisuallyHidden } from "@radix-ui/themes";
import {
  PiChartLine,
  PiChartLineUp,
  PiCornersInBold,
  PiCornersOutBold,
  PiFlag,
  PiFlask,
  PiXBold,
} from "react-icons/pi";
import Tooltip from "@/ui/Tooltip";
import Text from "@/ui/Text";
import Heading from "@/ui/Heading";
import { useUser } from "@/services/UserContext";
import { GHOST_TEXT_CLASS } from "@/enterprise/components/AIChat/Composer/extensions/ghostText";
import { useIsomorphicLayoutEffect } from "@/hooks/useIsomorphicLayoutEffect";
import {
  prefersReducedMotion,
  visibleFocusables,
} from "@/components/Layout/dom";
import { useSidebarOpen } from "@/components/Layout/SidebarOpenProvider";
import {
  removeRootProperty,
  ROOT_CLASS,
  ROOT_PROPERTY,
  setRootClass,
  setRootProperty,
} from "@/components/Layout/rootState";
import AgentChatHistory from "./AgentChatHistory";
import AgentConversation, {
  AgentComposer,
  StarterPromptGrid,
  type AgentConversationLook,
  type StarterPrompt,
} from "./AgentConversation";
import {
  AGENT_DOCK_MOTION_MS,
  AGENT_PANEL_PORTAL_Z_INDEX,
  AGENT_PANEL_Z_INDEX,
  useAgentPanel,
} from "./AgentPanelContext";
import styles from "./AgentPanel.module.scss";
import AgentPanelResizeHandle from "./AgentPanelResizeHandle";
import {
  PANEL_DEFAULT_WIDTH,
  panelWidthCss,
  parseSavedPanelWidth,
} from "./agentPanelWidth";
import AiAssistantLimitCallout, {
  LIMIT_CALLOUT_ID,
} from "./AiAssistantLimitCallout";
import { useAgentConversation } from "./useAgentConversation";
import { useAiAssistantLimit } from "./useAiAssistantLimit";

// A loading conversation stays hidden this long at most, then its loading
// state shows.
const SWITCH_HOLD_MS = 300;

const STARTER_PROMPTS: StarterPrompt[] = [
  {
    prompt: "Help me analyze my product metrics",
    Icon: PiChartLine,
  },
  {
    prompt: "Help me check on my recent experiments",
    Icon: PiChartLineUp,
  },
  { prompt: "Help me create a Feature Flag", Icon: PiFlag },
  { prompt: "Help me create an experiment", Icon: PiFlask },
];
const STARTER_PROMPT_TEXTS = STARTER_PROMPTS.map((p) => p.prompt);

const CONVERSATION_LOOK: AgentConversationLook = {
  soft: true,
  proseClassName: styles.prose,
  tableFrameClassName: styles.tableFrame,
  truncateChartTitles: true,
};

interface AgentPanelProps {
  open: boolean;
  /** When true, the panel renders at a wider width to give the chat more focus. */
  expanded?: boolean;
  onClose: () => void;
  onToggleExpanded?: () => void;
}

// Past the AI Assistant button's fade back in, however slow the frames.
const FOCUS_RETURN_MAX_MS = 1000;
/**
 * Marks a table's scrolling frame with which edges have more to scroll
 * (data-more-left, data-more-right), for the fade (AgentPanel.module.scss).
 */
function markTableFrameEdges(tableFrame: HTMLElement) {
  if (!/auto|scroll/.test(getComputedStyle(tableFrame).overflowX)) return;
  const { scrollLeft, clientWidth, scrollWidth } = tableFrame;
  tableFrame.toggleAttribute("data-more-left", scrollLeft > 1);
  tableFrame.toggleAttribute(
    "data-more-right",
    scrollLeft + clientWidth < scrollWidth - 1,
  );
}

function AgentIntro({
  expanded,
  limitReached,
  onPick,
}: {
  expanded: boolean;
  limitReached: boolean;
  onPick: (prompt: string) => void;
}) {
  return (
    <Flex
      direction="column"
      gap="5"
      style={{
        alignSelf: "flex-start",
        width: expanded ? "100%" : "min(640px, 100%)",
      }}
      className={styles.intro}
    >
      <Flex direction="column" gap="3">
        <Text size="md" weight="semibold">
          Hey there! 👋
        </Text>
        <Text size="md" color="text-mid">
          I&apos;m your AI Assistant. I have access to your experiments, Feature
          Flags, metrics, and database schemas.
          <span style={{ display: "block", marginTop: "var(--space-2)" }}>
            Let me know what you&apos;d like to build or explore today!
          </span>
        </Text>
      </Flex>
      {limitReached ? null : (
        <Flex direction="column" gap="2">
          <Heading as="h3" size="xs">
            Suggestions
          </Heading>
          <StarterPromptGrid
            prompts={STARTER_PROMPTS}
            columns={expanded ? "2" : "1"}
            onPick={onPick}
          />
        </Flex>
      )}
    </Flex>
  );
}

// ---------------------------------------------------------------------------
// Component
// ---------------------------------------------------------------------------

/**
 * The new shell's AI Assistant panel: docked beside the page, over it below
 * 1024px. What it shows is AgentConversation; this is its placement and motion.
 */
export default function AgentPanel({
  open,
  expanded = false,
  onClose,
  onToggleExpanded,
}: AgentPanelProps) {
  // At the limit, past conversations stay readable; nothing new can be sent.
  const limit = useAiAssistantLimit();
  const { userId } = useUser();

  const { docked, presence } = useAgentPanel();
  const overlay = !docked;
  // Kept mounted while it slides out ("closing").
  const rendered = presence === "open" || presence === "closing";
  const { open: drawerOpen } = useSidebarOpen();
  const panelRef = useRef<HTMLDivElement>(null);

  // The panel has no DOM while closed, so the conversation's scroll listeners
  // start once it's open and rendered.
  const conversation = useAgentConversation({
    open,
    scrollEnabled: open && rendered,
    limit,
  });
  const {
    conversationId,
    isLoadingConversation,
    scrollContainerRef,
    handleScroll,
    handleNewChat,
    handleSelectConversation,
  } = conversation;

  // Docked, its width is yours to drag (AgentPanelResizeHandle), saved for
  // you; the browser keeps it within agentPanelWidth.ts's limits.
  const panelWidthKey = userId ? `gb-agent-panel-width:${userId}` : null;
  const [panelWidth, setPanelWidth] = useState(PANEL_DEFAULT_WIDTH);
  useIsomorphicLayoutEffect(() => {
    if (!panelWidthKey) return;
    let saved: string | null = null;
    try {
      saved = window.localStorage.getItem(panelWidthKey);
    } catch (e) {
      // Storage blocked: the default width.
    }
    setPanelWidth(parseSavedPanelWidth(saved) ?? PANEL_DEFAULT_WIDTH);
  }, [panelWidthKey]);
  const commitPanelWidth = useCallback(
    (width: number) => {
      setPanelWidth(width);
      try {
        if (panelWidthKey) {
          window.localStorage.setItem(panelWidthKey, String(width));
        }
      } catch (e) {
        // Storage blocked: the width still holds for this page view.
      }
    },
    [panelWidthKey],
  );

  // While dragging, straight onto the page and the panel: no re-render.
  const previewPanelWidth = useCallback((width: number) => {
    const css = panelWidthCss(width);
    setRootProperty(ROOT_PROPERTY.agentRailWidth, css);
    panelRef.current?.style.setProperty("--agent-panel-width", css);
  }, []);

  // Checked on scroll, on resize, and as replies stream in.
  const [fadeTop, setFadeTop] = useState(false);
  const [fadeBottom, setFadeBottom] = useState(false);
  const checkFades = useCallback(() => {
    const el = scrollContainerRef.current;
    if (!el) return;
    setFadeTop(el.scrollTop > 1);
    setFadeBottom(el.scrollTop + el.clientHeight < el.scrollHeight - 1);
  }, [scrollContainerRef]);

  // Otherwise it mounts off-screen and starts sliding before the first paint:
  // the read below makes the browser take in the off-screen position first,
  // which waiting a frame doesn't guarantee on a busy page (the slide is then
  // skipped). html.agent-dock-motion is on by then (AgentPanelContext), so
  // what moves on its own timing (the side nav) picks it up.
  const [shown, setShown] = useState(false);
  useIsomorphicLayoutEffect(() => {
    if (!open) setShown(false);
  }, [open]);
  useIsomorphicLayoutEffect(() => {
    if (!open || !rendered || shown) return;
    panelRef.current?.getBoundingClientRect();
    setShown(true);
  }, [open, rendered, shown]);
  const reduceMotion = prefersReducedMotion();

  useEffect(() => {
    const el = scrollContainerRef.current;
    if (!rendered || !el) return;
    let frame = 0;
    const schedule = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(checkFades);
    };
    schedule();
    const resize = new ResizeObserver(schedule);
    resize.observe(el);
    const mutations = new MutationObserver(schedule);
    mutations.observe(el, {
      childList: true,
      subtree: true,
      characterData: true,
    });
    return () => {
      cancelAnimationFrame(frame);
      resize.disconnect();
      mutations.disconnect();
    };
  }, [rendered, checkFades, scrollContainerRef]);

  // Switching conversations: the next one fades in once it's loaded, already
  // at its end rather than scrolling through it.
  const conversationRef = useRef<HTMLDivElement>(null);
  const switchRef = useRef<{
    from: string;
    needsLoad: boolean;
    loadSeen: boolean;
  } | null>(null);
  const [switchHolding, setSwitchHolding] = useState(false);
  const beginSwitch = useCallback(
    (needsLoad: boolean) => {
      if (reduceMotion) return;
      switchRef.current = { from: conversationId, needsLoad, loadSeen: false };
      setSwitchHolding(true);
    },
    [conversationId, reduceMotion],
  );
  const stopRevealPin = useRef<(() => void) | null>(null);
  useEffect(() => () => stopRevealPin.current?.(), []);
  const revealConversation = useCallback(() => {
    setSwitchHolding(false);
    stopRevealPin.current?.();
    const scroller = scrollContainerRef.current;
    const el = conversationRef.current;
    if (!scroller || !el) return;
    el.animate(
      [
        { opacity: 0, transform: "translateY(6px)" },
        { opacity: 1, transform: "none" },
      ],
      {
        duration: AGENT_DOCK_MOTION_MS,
        easing: getComputedStyle(el)
          .getPropertyValue("--agent-dock-easing")
          .trim(),
      },
    );
    // Charts settle their height after mounting, so hold the end meanwhile.
    // Until you scroll, or another reveal or the panel closing takes over.
    const end = performance.now() + AGENT_DOCK_MOTION_MS;
    const userEvents = ["wheel", "touchstart", "pointerdown", "keydown"];
    let frame = 0;
    const stop = () => {
      cancelAnimationFrame(frame);
      userEvents.forEach((type) => scroller.removeEventListener(type, stop));
      if (stopRevealPin.current === stop) stopRevealPin.current = null;
    };
    const pin = () => {
      scroller.scrollTop = scroller.scrollHeight;
      if (performance.now() < end) frame = requestAnimationFrame(pin);
      else stop();
    };
    userEvents.forEach((type) =>
      scroller.addEventListener(type, stop, { passive: true }),
    );
    stopRevealPin.current = stop;
    pin();
  }, [scrollContainerRef]);
  useIsomorphicLayoutEffect(() => {
    const pending = switchRef.current;
    if (!pending || conversationId === pending.from) return;
    if (isLoadingConversation) {
      pending.loadSeen = true;
      return;
    }
    if (pending.needsLoad && !pending.loadSeen) return;
    switchRef.current = null;
    revealConversation();
  }, [conversationId, isLoadingConversation, revealConversation]);
  useEffect(() => {
    if (!switchHolding) return;
    const timer = window.setTimeout(() => {
      if (!switchRef.current) return;
      // Shows the loading state; the conversation fades in again on arrival.
      switchRef.current.needsLoad = false;
      revealConversation();
    }, SWITCH_HOLD_MS);
    return () => window.clearTimeout(timer);
  }, [switchHolding, revealConversation]);
  const handleNewChatWithReveal = useCallback(() => {
    beginSwitch(false);
    handleNewChat();
  }, [beginSwitch, handleNewChat]);
  const handleSelectConversationWithReveal = useCallback(
    (id: string) => {
      if (id !== conversationId) beginSwitch(true);
      handleSelectConversation(id);
    },
    [conversationId, beginSwitch, handleSelectConversation],
  );

  // html.agent-dock-full styles what sits beside the panel (the header's
  // AI Assistant button fades out).
  // Set as the slide starts (shown), so everything moves together.
  const dockedShown = docked && shown;
  useIsomorphicLayoutEffect(() => {
    if (!dockedShown) return;
    setRootProperty(ROOT_PROPERTY.agentRailWidth, panelWidthCss(panelWidth));
    setRootClass(ROOT_CLASS.agentDockFull, true);
    return () => {
      removeRootProperty(ROOT_PROPERTY.agentRailWidth);
      setRootClass(ROOT_CLASS.agentDockFull, false);
    };
  }, [dockedShown, panelWidth]);

  // Where there's no message box (at the daily limit), focus goes to the
  // panel itself.
  const returnFocusRef = useRef<HTMLElement | null>(null);
  useEffect(() => {
    if (open) {
      const active = document.activeElement;
      returnFocusRef.current =
        active instanceof HTMLElement && active !== document.body
          ? active
          : null;
      const timer = window.setTimeout(() => {
        const panelEl = panelRef.current;
        if (panelEl && !panelEl.contains(document.activeElement)) {
          panelEl.focus({ preventScroll: true });
        }
      }, 50);
      return () => window.clearTimeout(timer);
    }
    const panelEl = panelRef.current;
    const active = document.activeElement;
    const focusWasInPanel =
      !!panelEl && (panelEl.contains(active) || active === document.body);
    const target =
      returnFocusRef.current && returnFocusRef.current.isConnected
        ? returnFocusRef.current
        : document.querySelector<HTMLElement>("[data-ai-assistant-trigger]");
    if (!focusWasInPanel || !target) return;
    // The button stays hidden for the start of its fade back in
    // (AiAssistantButton.module.scss), and focus() does nothing until it shows,
    // so try each frame until focus lands, unless it has moved on meanwhile.
    const deadline = Date.now() + FOCUS_RETURN_MAX_MS;
    let frame = 0;
    const tryFocus = () => {
      const now = document.activeElement;
      const stillAway =
        !now || now === document.body || !!panelEl?.contains(now);
      if (!stillAway || Date.now() > deadline) return;
      target.focus({ preventScroll: true });
      if (document.activeElement !== target) {
        frame = requestAnimationFrame(tryFocus);
      }
    };
    tryFocus();
    return () => cancelAnimationFrame(frame);
  }, [open]);

  // Not while the side nav's drawer is open over it (it keeps its own), nor
  // once focus has left the panel.
  useEffect(() => {
    if (!overlay || !open || drawerOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== "Tab" || e.defaultPrevented) return;
      const panelEl = panelRef.current;
      const active = document.activeElement;
      if (!panelEl || !active || !panelEl.contains(active)) return;
      const items = visibleFocusables(panelEl);
      if (!items.length) return;
      const first = items[0];
      const last = items[items.length - 1];
      if (e.shiftKey && (active === first || active === panelEl)) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && active === last) {
        e.preventDefault();
        first.focus();
      }
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [overlay, open, drawerOpen]);

  // The editor claims every Esc (ProseMirror), so whether the message box
  // owns it is decided before it sees the key: only an open suggestion or
  // ghost text does. A draft stays when the panel closes.
  const composerOwnsEscRef = useRef(false);
  const handlePanelKeyDownCapture = useCallback(
    (event: React.KeyboardEvent<HTMLDivElement>) => {
      if (event.key !== "Escape") return;
      const editor = (event.target as HTMLElement).closest<HTMLElement>(
        "[contenteditable='true']",
      );
      composerOwnsEscRef.current =
        !!editor &&
        (editor.getAttribute("aria-expanded") === "true" ||
          !!editor.querySelector(`.${GHOST_TEXT_CLASS}`));
    },
    [],
  );
  const handlePanelKeyDown = useCallback(
    (event: React.KeyboardEvent<HTMLDivElement>) => {
      if (event.key !== "Escape") return;
      const target = event.target as HTMLElement;
      // From a portaled menu or popover (React bubbles it here): theirs.
      if (!panelRef.current?.contains(target)) return;
      const fromComposer = !!target.closest("[contenteditable='true']");
      if (fromComposer ? composerOwnsEscRef.current : event.defaultPrevented) {
        return;
      }
      event.preventDefault();
      onClose();
    },
    [onClose],
  );

  // Tables in answers scroll sideways in their frames (AgentPanel.module.scss);
  // a frame's cut-off edge fades while there's more that way.
  useEffect(() => {
    const panel = panelRef.current;
    if (!panel) return;
    let frame = 0;
    // Only the tables that changed: an answer streams a token at a time.
    const pending = new Set<HTMLTableElement>();
    const update = () => {
      frame = 0;
      pending.forEach((table) => {
        const tableFrame = table.parentElement;
        if (tableFrame) markTableFrameEdges(tableFrame);
      });
      pending.clear();
    };
    const schedule = () => {
      if (!frame) frame = requestAnimationFrame(update);
    };
    const scheduleAll = () => {
      panel.querySelectorAll("table").forEach((table) => pending.add(table));
      schedule();
    };
    const onMutations = (records: MutationRecord[]) => {
      for (const record of records) {
        const changed =
          record.target instanceof Element
            ? record.target.closest("table")
            : null;
        if (changed) pending.add(changed);
        record.addedNodes.forEach((node) => {
          if (!(node instanceof Element)) return;
          if (node instanceof HTMLTableElement) pending.add(node);
          node.querySelectorAll("table").forEach((table) => pending.add(table));
        });
      }
      if (pending.size) schedule();
    };
    // Scroll doesn't bubble: caught on the way down.
    const onScroll = (e: Event) => {
      if (
        e.target instanceof HTMLElement &&
        e.target.querySelector(":scope > table")
      ) {
        markTableFrameEdges(e.target);
      }
    };
    scheduleAll();
    panel.addEventListener("scroll", onScroll, true);
    const resize = new ResizeObserver(scheduleAll);
    resize.observe(panel);
    // New and streaming answers.
    const mutations = new MutationObserver(onMutations);
    mutations.observe(panel, { childList: true, subtree: true });
    return () => {
      cancelAnimationFrame(frame);
      panel.removeEventListener("scroll", onScroll, true);
      resize.disconnect();
      mutations.disconnect();
    };
    // The panel's element only exists while it's rendered.
  }, [rendered]);

  if (!rendered) return null;

  // In the app's own layer (the root theme's stacking context), not portaled
  // to body: above the header, and below #portal-root, so the command
  // palette and modals open over it.
  return (
    <Box
      ref={panelRef}
      // Docked, part of the page's chrome, so a complementary region; as an
      // overlay, a dialog.
      role={docked ? "complementary" : "dialog"}
      aria-label="GrowthBook AI assistant"
      // Focusable, so focus can move into it where there's no message box.
      tabIndex={-1}
      onKeyDownCapture={handlePanelKeyDownCapture}
      onKeyDown={handlePanelKeyDown}
      // Hidden from screen readers while it slides out.
      aria-hidden={open ? undefined : true}
      className={clsx(
        styles.panel,
        docked ? styles.docked : styles.overlay,
        expanded && styles.expanded,
      )}
      style={{
        ...({
          // Translucent, so a touch lighter than the panel in dark mode.
          "--ai-artifact-bg": "var(--slate-a2)",
          "--ai-artifact-border": "var(--slate-a4)",
          "--ai-artifact-inner-bg": "var(--color-panel-solid)",
          "--ai-artifact-strip-outline": "inset 0 0 0 1px var(--gray-a3)",
          "--agent-panel-width": panelWidthCss(panelWidth),
        } as React.CSSProperties),
        zIndex: AGENT_PANEL_Z_INDEX,
        transform: shown ? "translateX(0)" : "translateX(100%)",
        pointerEvents: open ? undefined : "none",
        // In step with the page making room (--agent-dock-*, global.scss).
        transition: reduceMotion
          ? "none"
          : "width var(--agent-dock-duration) var(--agent-dock-easing), transform var(--agent-dock-duration) var(--agent-dock-easing)",
      }}
    >
      {docked && open && !expanded ? (
        <AgentPanelResizeHandle
          panelRef={panelRef}
          width={panelWidth}
          onPreview={previewPanelWidth}
          onCommit={commitPanelWidth}
          onExpand={() => onToggleExpanded?.()}
        />
      ) : null}
      {/* The "AI Assistant" title stays for screen readers. */}
      <Flex
        align="center"
        justify="between"
        // The title truncates short of the buttons (AgentChatHistory).
        gap="3"
        px="5"
        style={{ minHeight: 44, paddingTop: 8, paddingBottom: 4 }}
      >
        <Flex align="center" minWidth="0">
          <VisuallyHidden asChild>
            <h2>AI Assistant</h2>
          </VisuallyHidden>
          <AgentChatHistory
            activeConversationId={conversationId}
            onSelect={handleSelectConversationWithReveal}
            onNewChat={handleNewChatWithReveal}
            newChatDisabled={limit.limitReached}
          />
        </Flex>
        <Flex align="center" gap="3" flexShrink="0">
          {onToggleExpanded && (
            <Tooltip
              content={expanded ? "Collapse" : "Expand"}
              side="bottom"
              style={{ zIndex: AGENT_PANEL_PORTAL_Z_INDEX }}
            >
              <IconButton
                variant="ghost"
                color="gray"
                size="2"
                style={{ color: "var(--slate-12)" }}
                onMouseDown={(event) => event.preventDefault()}
                onClick={onToggleExpanded}
                aria-label={
                  expanded ? "Collapse agent panel" : "Expand agent panel"
                }
              >
                {expanded ? (
                  <PiCornersInBold size={16} />
                ) : (
                  <PiCornersOutBold size={16} />
                )}
              </IconButton>
            </Tooltip>
          )}
          <Tooltip
            content="Close"
            side="bottom"
            style={{ zIndex: AGENT_PANEL_PORTAL_Z_INDEX }}
          >
            <IconButton
              variant="ghost"
              color="gray"
              size="2"
              style={{ color: "var(--slate-12)" }}
              onClick={onClose}
              aria-label="Close agent panel"
            >
              <PiXBold size={16} />
            </IconButton>
          </Tooltip>
        </Flex>
      </Flex>

      {/* Messages */}
      {/* 6px below the header, so scrolled messages stop short of it. */}
      <Box
        ref={scrollContainerRef}
        onScroll={() => {
          handleScroll();
          checkFades();
        }}
        className={clsx(
          styles.messages,
          fadeTop && styles.fadeTop,
          fadeBottom && styles.fadeBottom,
        )}
        style={{
          flex: 1,
          overflowY: "auto",
          marginTop: 6,
          padding: "14px 24px 20px",
        }}
      >
        <Flex
          ref={conversationRef}
          direction="column"
          gap="3"
          className={styles.column}
          style={switchHolding ? { opacity: 0 } : undefined}
        >
          <AgentConversation
            conversation={conversation}
            intro={
              <AgentIntro
                expanded={expanded}
                limitReached={limit.limitReached}
                onPick={conversation.handleStarterPrompt}
              />
            }
            look={CONVERSATION_LOOK}
            portalZIndex={AGENT_PANEL_PORTAL_Z_INDEX}
          />
        </Flex>
      </Box>

      {/* At the limit the message box stays, disabled and explained by the
        callout above it; Stop still works while an answer streams in. */}
      <Box className={styles.composerColumn}>
        {limit.limitReached ? (
          <Box px="5" pb="2">
            <AiAssistantLimitCallout
              id={LIMIT_CALLOUT_ID}
              resetsAt={limit.resetsAt}
            />
          </Box>
        ) : null}
        <AgentComposer
          conversation={conversation}
          quickSuggestions={STARTER_PROMPT_TEXTS}
          seamless
        />
      </Box>
    </Box>
  );
}
