import {
  createContext,
  KeyboardEvent,
  PointerEvent as ReactPointerEvent,
  ReactNode,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { flushSync } from "react-dom";
import { Box, Flex, IconButton } from "@radix-ui/themes";
import { PiSidebarSimple, PiSidebarSimpleFill, PiXBold } from "react-icons/pi";
import usePageTop from "@/hooks/usePageTop";
import {
  NARROW_LAYOUT_BREAKPOINT_PX,
  PHONE_QUERY,
} from "@/components/Layout/constants";
import useMediaQuery from "@/hooks/useMediaQuery";
import Tooltip, { TooltipContainerContext } from "@/ui/Tooltip";
import RailResizeHandle from "@/components/Layout/RailResizeHandle";
import { keyPanelWidth } from "@/components/Agent/agentPanelWidth";
import { AGENT_DOCK_MOTION_MS as SLIDE_MS } from "@/components/Agent/AgentPanelContext";
import styles from "./CollapsiblePanelLayout.module.scss";

export const PANEL_WIDTH_PX = 360;
// How far the details toggle reaches past its row's end, as the page menu does.
export const DETAILS_TOGGLE_OVERHANG_PX = 16;
const MIN_PANEL_WIDTH_PX = 280;
// Over the top nav and the page's footer.
const SHEET_Z_INDEX = 1050;
// Leaves a strip of the dimmed page beside it to tap.
const SHEET_WIDTH = "min(440px, 100vw - 56px)";
const MAX_PANEL_SHARE = 2 / 3;
// The narrowest the content takes beside a docked panel without overlapping or
// cutting off (the experiment page's linked changes and Hypothesis), unless a
// page needs more. Less room than this beside it, the panel floats instead.
const MIN_CONTENT_WIDTH_PX = 540;
// Drag this far past the minimum width to close the panel instead.
const COLLAPSE_DELTA_PX = 60;
// How long the layout's width holds still before it counts as settled.
const SETTLE_MS = 100;
// keyPanelWidth reads a right panel's handle; a left panel's arrows mirror it.
const MIRRORED_KEYS: Record<string, string> = {
  ArrowLeft: "ArrowRight",
  ArrowRight: "ArrowLeft",
};

// True while the panel slides open or shut, narrowing or widening the content
// beside it each frame. What reflows in steps (a grid counting its columns)
// can hold still until it's done, and lay out once.
export const PanelSlidingContext = createContext(false);

// The room a left panel leaves its content once settled, 0 until measured. A
// panel nested beside it sizes against this, so it decides to float only once.
const SettledRoomContext = createContext<number | null>(null);

// Closes the panel while it's a phone's sheet; null otherwise.
const SheetCloseContext = createContext<(() => void) | null>(null);
export const useSheetClose = () => useContext(SheetCloseContext);

export interface Props {
  children: ReactNode;
  panel: ReactNode;
  // Sticks to the bottom of the content column; a floating panel ends above it.
  footer?: ReactNode;
  open: boolean;
  // CSS length the panel sticks to, below any fixed page header, e.g.
  // "var(--tabs-bottom)".
  top?: string;
  // Fixed so the panel does not stretch on wide screens.
  width?: number;
  minWidth?: number;
  // Two thirds of the layout unless given.
  maxWidth?: number;
  onWidthChange: (width: number) => void;
  // Double-clicking the panel's edge.
  onWidthReset?: () => void;
  // A drag well past the minimum width closes the panel.
  collapsible?: boolean;
  onCollapse: () => void;
  onFloatChange?: (floats: boolean) => void;
  // Takes no input in the content, while the footer stays usable.
  busy?: boolean;
  side?: "left" | "right";
  // The room the content needs beside a docked panel; with less, it floats.
  minContentWidth?: number;
  // The widest window that floats the panel whatever the room beside it.
  narrowBreakpointPx?: number;
}

// A side panel that sticks beside the content at full screen height. Wide, it
// docks and the content reflows; narrow, or with too little room beside it, it
// floats so the content keeps its width.
export default function CollapsiblePanelLayout({
  children,
  panel,
  footer = null,
  open,
  top = "0px",
  width = PANEL_WIDTH_PX,
  minWidth = MIN_PANEL_WIDTH_PX,
  maxWidth,
  onWidthChange,
  onWidthReset,
  collapsible = true,
  onCollapse,
  onFloatChange,
  busy = false,
  side = "right",
  minContentWidth = MIN_CONTENT_WIDTH_PX,
  narrowBreakpointPx = NARROW_LAYOUT_BREAKPOINT_PX,
}: Props) {
  const left = side === "left";
  const narrowWindow = useMediaQuery(`(max-width: ${narrowBreakpointPx}px)`);
  // A sheet on a phone or phablet; a tablet keeps the overlaid panel.
  const sheet = useMediaQuery(`${PHONE_QUERY} and (hover: none)`);
  const [sheetBox, setSheetBox] = useState<HTMLDivElement | null>(null);
  const reducedMotion = useMediaQuery("(prefers-reduced-motion: reduce)");
  const [dragWidth, setDragWidth] = useState<number | null>(null);
  // Focusing the handle can scroll the page, which closes a tooltip.
  const [handleFocused, setHandleFocused] = useState(false);
  const layout = useRef<HTMLDivElement>(null);
  const footerBox = useRef<HTMLDivElement>(null);
  const contentBox = useRef<HTMLDivElement>(null);
  const [layoutWidth, setLayoutWidth] = useState(0);
  // True while something around the layout moves its width: the side nav or
  // the AI Assistant sliding, a window being dragged.
  const [widthMoving, setWidthMoving] = useState(false);
  const [footerHeight, setFooterHeight] = useState(0);
  // Before paint, so a panel that floats never shows docked first.
  useLayoutEffect(() => {
    const el = layout.current;
    const footerEl = footerBox.current;
    if (!el || !footerEl) return;
    let lastWidth = el.getBoundingClientRect().width;
    let settle: ReturnType<typeof setTimeout> | undefined;
    setLayoutWidth(lastWidth);
    setFooterHeight(footerEl.getBoundingClientRect().height);
    const observer = new ResizeObserver((entries) => {
      // Before paint too, so the content is never drawn squeezed for a frame.
      flushSync(() => {
        for (const entry of entries) {
          if (entry.target !== el) {
            setFooterHeight(entry.contentRect.height);
            continue;
          }
          const width = entry.contentRect.width;
          if (width === lastWidth) continue;
          lastWidth = width;
          // While it moves, the room only shrinks: a panel gives way at
          // once, and one with room to come back waits for it to settle.
          setLayoutWidth((held) => (held ? Math.min(held, width) : width));
          setWidthMoving(true);
          clearTimeout(settle);
          settle = setTimeout(() => {
            setWidthMoving(false);
            setLayoutWidth(lastWidth);
          }, SETTLE_MS);
        }
      });
    });
    observer.observe(el);
    observer.observe(footerEl);
    return () => {
      observer.disconnect();
      clearTimeout(settle);
    };
  }, []);
  // Where the layout starts on the page, so it can reach the screen's bottom
  // and no further.
  const layoutTop = usePageTop(layout);
  const [previewCollapsed, setPreviewCollapsed] = useState(false);
  const settledRoom = useContext(SettledRoomContext);
  const room = !left && settledRoom !== null ? settledRoom : layoutWidth;
  // Clamped at render rather than stored, so widening the window restores the
  // dragged width. Docked, it also leaves the content minContentWidth, so
  // dragging it wider never flips it to floating.
  const minPanelWidth = narrowWindow ? MIN_PANEL_WIDTH_PX : minWidth;
  const maxShare = Math.round(room * MAX_PANEL_SHARE);
  const maxPanelWidth = room
    ? Math.max(
        minPanelWidth,
        narrowWindow
          ? maxShare
          : Math.min(maxWidth ?? maxShare, room - minContentWidth),
      )
    : Infinity;
  const panelWidth = Math.max(
    minPanelWidth,
    Math.min(dragWidth ?? width, maxPanelWidth),
  );
  // Without a drag in progress, which commits its width only on release.
  const panelWidthAtRest = Math.max(
    minPanelWidth,
    Math.min(width, maxPanelWidth),
  );
  const collapseBelow = collapsible
    ? minPanelWidth - COLLAPSE_DELTA_PX
    : -Infinity;
  // Floats on a narrow window, or when even the narrowest panel would squeeze
  // the content. The layout's own width holds still as the panel docks or
  // floats, so it can't flip back and forth.
  const overlay =
    narrowWindow || (room > 0 && room - panelWidth < minContentWidth);
  const measured = narrowWindow || room > 0;
  useLayoutEffect(() => {
    if (measured) onFloatChange?.(overlay);
  }, [measured, overlay, onFloatChange]);
  // Floating, the panel ends where the footer starts, so the footer stays whole.
  const footerClearance = overlay && !sheet ? footerHeight : 0;

  const startDrag = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();
    // Keeps the resize cursor and the handle's line wherever the pointer goes.
    e.currentTarget.setPointerCapture(e.pointerId);
    setDragWidth(panelWidth);
    const startX = e.clientX;
    const startWidth = panelWidth;
    let rawDrag = panelWidth;

    const clamp = (value: number) =>
      Math.round(Math.min(maxPanelWidth, Math.max(minPanelWidth, value)));

    const onMove = (move: PointerEvent) => {
      rawDrag =
        startWidth + (left ? move.clientX - startX : startX - move.clientX);
      setDragWidth(clamp(rawDrag));
      // Preview the collapse; nothing is committed until release.
      setPreviewCollapsed(rawDrag < collapseBelow);
    };
    const end = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", end);
      setDragWidth(null);
      setPreviewCollapsed(false);
    };
    const onUp = () => {
      end();
      // A press without a move saves nothing: the width shown may be less
      // than the saved one, on a window too small for it.
      if (rawDrag === startWidth) return;
      if (rawDrag < collapseBelow) {
        onCollapse();
        return;
      }
      onWidthChange(clamp(rawDrag));
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", end);
  };

  const resizeByKey = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key === "Escape") setHandleFocused(false);
    if (e.key === "Enter" && onWidthReset) {
      e.preventDefault();
      onWidthReset();
      return;
    }
    const next = keyPanelWidth(
      panelWidth,
      (left && MIRRORED_KEYS[e.key]) || e.key,
      e.shiftKey,
      maxPanelWidth,
      minPanelWidth,
    );
    // Not finite: End before the layout is measured.
    if (next === null || !Number.isFinite(next)) return;
    e.preventDefault();
    onWidthChange(next);
  };

  // Never branch around `children`: moving it to a different position in the
  // tree would remount the whole page on every toggle, refetching its data.
  const showPanel = open && !previewCollapsed;

  // Stays mounted until the closing slide has run.
  const [mounted, setMounted] = useState(showPanel);
  // React drops the blur from a focused handle as it unmounts.
  if (handleFocused && (!mounted || sheet)) setHandleFocused(false);
  const [expanded, setExpanded] = useState(showPanel);
  useEffect(() => {
    if (showPanel) {
      setMounted(true);
      return;
    }
    setExpanded(false);
    const timer = setTimeout(() => setMounted(false), SLIDE_MS);
    return () => clearTimeout(timer);
  }, [showPanel]);

  const [slidingFor, setSlidingFor] = useState(showPanel);
  const [sliding, setSliding] = useState(false);
  if (slidingFor !== showPanel) {
    setSlidingFor(showPanel);
    setSliding(true);
  }
  useEffect(() => {
    if (!sliding) return;
    // An open waits two frames before it starts.
    const timer = setTimeout(() => setSliding(false), SLIDE_MS + 50);
    return () => clearTimeout(timer);
  }, [sliding, showPanel]);

  // Two frames: the browser must paint the zero width before it can animate
  // from it.
  useEffect(() => {
    if (!mounted || !showPanel) return;
    let inner = 0;
    const outer = requestAnimationFrame(() => {
      inner = requestAnimationFrame(() => setExpanded(true));
    });
    return () => {
      cancelAnimationFrame(outer);
      cancelAnimationFrame(inner);
    };
  }, [mounted, showPanel]);

  // Only the toggle animates; a drag tracks the pointer, and a panel that
  // gives way to what's moving around it doesn't slide against it.
  const resizing = dragWidth !== null || widthMoving;
  // Nor before the first paint: a panel that floats on load closes at once.
  const [painted, setPainted] = useState(false);
  useEffect(() => {
    const frame = requestAnimationFrame(() => setPainted(true));
    return () => cancelAnimationFrame(frame);
  }, []);

  // A close starts sliding with the render that closes it, so the content
  // beside it never holds still at the old width; an open waits for the zero
  // width to paint.
  const shown = expanded && showPanel;
  const currentWidth = shown ? panelWidth : 0;
  const docked = shown && !overlay;

  const sheetOpen = sheet && showPanel;
  // An open sheet is modal: the page behind it takes no focus or clicks.
  useEffect(() => {
    if (contentBox.current) contentBox.current.inert = busy || sheetOpen;
    if (footerBox.current) footerBox.current.inert = sheetOpen;
  }, [busy, sheetOpen]);
  // Focus moves into the sheet, and back to where it was once it closes.
  useEffect(() => {
    if (!sheetOpen || !sheetBox) return;
    const before = document.activeElement;
    sheetBox.focus({ preventScroll: true });
    return () => {
      if (before instanceof HTMLElement && before.isConnected) {
        before.focus({ preventScroll: true });
      }
    };
  }, [sheetOpen, sheetBox]);
  useEffect(() => {
    if (!sheetOpen) return;
    const root = document.documentElement;
    const { overflow, scrollbarGutter } = root.style;
    // The gutter keeps the page from widening, and reflowing, under the sheet.
    root.style.overflow = "hidden";
    root.style.scrollbarGutter = "stable";
    // Unless a popover inside the sheet took the key to close itself.
    const onKeyDown = (e: globalThis.KeyboardEvent) => {
      if (e.key === "Escape" && !e.defaultPrevented) onCollapse();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => {
      root.style.overflow = overflow;
      root.style.scrollbarGutter = scrollbarGutter;
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [sheetOpen, onCollapse]);

  // Overlaid, the panel gives back its space and floats over the content.
  const overlaid = sheet
    ? {
        top: 0,
        bottom: 0,
        [side]: 0,
        zIndex: SHEET_Z_INDEX,
      }
    : overlay
      ? {
          // Tracks the animated width so the outer edge stays put mid-slide.
          ...(left
            ? { marginRight: -currentWidth }
            : { marginLeft: -currentWidth }),
          // Keeps the content column reaching the bottom of the screen, where
          // the footer sits under the shortened panel.
          marginBottom: footerClearance,
          zIndex: 1002,
          // The pinned header's shadow, facing the content. The negative spread
          // keeps it from bleeding above the panel.
          boxShadow: left
            ? "1px 0 2px -1px var(--lift-shadow-near), 4px 0 4px -2px var(--lift-shadow-far)"
            : "-1px 0 2px -1px var(--lift-shadow-near), -4px 0 4px -2px var(--lift-shadow-far)",
        }
      : {};
  // Matches the tab row's underline.
  const edge = shown ? "1px solid var(--gray-a5)" : "none";

  const panelBox = mounted ? (
    <Box
      ref={sheet ? setSheetBox : undefined}
      role={sheetOpen ? "dialog" : undefined}
      aria-modal={sheetOpen || undefined}
      aria-label={sheetOpen ? (left ? "Side panel" : "Details") : undefined}
      tabIndex={sheetOpen ? -1 : undefined}
      position={sheet ? "fixed" : "sticky"}
      flexShrink="0"
      width={sheet && shown ? SHEET_WIDTH : `${currentWidth}px`}
      style={{
        top,
        // As tall as the content beside it, up to its stuck height. Taller
        // before it sticks, its end would run past the window's and make
        // the page scroll. Its own contents don't size it.
        alignSelf: "stretch",
        contain: "size",
        maxHeight: sheet
          ? undefined
          : `calc(100vh - ${top} - ${footerClearance}px)`,
        background: "var(--color-panel-solid)",
        outline: sheet ? "none" : undefined,
        ...(left ? { borderRight: edge } : { borderLeft: edge }),
        transition:
          resizing || !painted || reducedMotion
            ? "none"
            : `width ${SLIDE_MS}ms var(--agent-dock-easing), ${left ? "margin-right" : "margin-left"} ${SLIDE_MS}ms var(--agent-dock-easing)`,
        ...overlaid,
      }}
    >
      {sheet ? null : (
        <Tooltip
          content="Drag to resize. Double-click or press Enter to reset."
          side={left ? "right" : "left"}
          enabled={!!onWidthReset}
          // Disabling it mid-drag would remount the handle.
          open={dragWidth === null ? handleFocused || undefined : false}
          touchReveal={false}
        >
          <RailResizeHandle
            label={`Resize ${side} panel`}
            min={minPanelWidth}
            max={maxPanelWidth}
            value={panelWidth}
            dragging={dragWidth !== null}
            onRight={left}
            onKeyDown={resizeByKey}
            onFocus={(e) =>
              setHandleFocused(e.currentTarget.matches(":focus-visible"))
            }
            onBlur={() => setHandleFocused(false)}
            onPointerDown={startDrag}
            onDoubleClick={onWidthReset}
          />
        </Tooltip>
      )}
      {/* Clips the contents mid-slide, pinned to the panel's inner edge so
          they slide off the page's. The handle sits outside to straddle the
          border. Clip, not hidden, so what's inside can still stick. */}
      <Flex
        height="100%"
        justify={left ? "end" : "start"}
        style={{ overflow: "clip" }}
      >
        {/* Holds its width mid-slide so the contents don't reflow. A
            full-height column: the panel lays out and scrolls its own. */}
        <Flex
          direction="column"
          height="100%"
          flexShrink="0"
          style={{ width: sheet ? SHEET_WIDTH : `${panelWidth}px` }}
        >
          <SheetCloseContext.Provider value={sheet ? onCollapse : null}>
            {/* Its tooltips paint over it, not under. */}
            <TooltipContainerContext.Provider value={sheet ? sheetBox : null}>
              {panel}
            </TooltipContainerContext.Provider>
          </SheetCloseContext.Provider>
        </Flex>
      </Flex>
    </Box>
  ) : null;

  return (
    <Flex
      align="start"
      width="100%"
      ref={layout}
      // For what's laid out around it: whether the panel takes room beside
      // the content.
      data-panel-docked={docked && !left ? "" : undefined}
      data-left-panel-docked={docked && left ? "" : undefined}
      // The drag handle straddles the panel's edge, which reaches the window's
      // while it slides; clip, not hidden, so nothing inside stops sticking.
      // To the bottom of the screen, so the footer starts there even under
      // short content.
      style={{ overflowX: "clip", minHeight: `calc(100vh - ${layoutTop}px)` }}
    >
      {left ? panelBox : null}
      {/* As tall as the layout. */}
      <Flex
        direction="column"
        flexGrow="1"
        style={{ minWidth: 0, alignSelf: "stretch" }}
      >
        <Box ref={contentBox} flexGrow="1" aria-busy={busy}>
          <PanelSlidingContext.Provider value={sliding}>
            <SettledRoomContext.Provider
              value={
                left
                  ? layoutWidth &&
                    layoutWidth - (open && !overlay ? panelWidthAtRest : 0)
                  : settledRoom
              }
            >
              {children}
            </SettledRoomContext.Provider>
          </PanelSlidingContext.Provider>
        </Box>
        <div ref={footerBox} className={styles.footer}>
          {footer}
        </div>
      </Flex>
      {left ? null : panelBox}
      {mounted && sheet ? (
        <div
          aria-hidden
          className={styles.backdrop}
          data-shown={shown ? "" : undefined}
          style={reducedMotion ? { transition: "none" } : undefined}
          onClick={onCollapse}
        />
      ) : null}
    </Flex>
  );
}

// Opens and closes the panel, from the tab bar beside it.
export function DetailsPanelToggle({
  open,
  setOpen,
  side = "right",
  name = "details",
  className,
}: {
  open: boolean;
  setOpen: (open: boolean) => void;
  side?: "left" | "right";
  name?: string;
  className?: string;
}) {
  const left = side === "left";
  const label = `${open ? "Hide" : "Show"} ${name}`;
  const Icon = open ? PiSidebarSimpleFill : PiSidebarSimple;
  return (
    <Tooltip content={label}>
      <IconButton
        type="button"
        size="3"
        variant="ghost"
        color="gray"
        className={className}
        style={{
          // Past the row's end by as much as the page menu above it, so the
          // two share a centre.
          margin: 0,
          marginLeft: left ? -DETAILS_TOGGLE_OVERHANG_PX : "var(--space-2)",
          marginRight: left ? "var(--space-2)" : -DETAILS_TOGGLE_OVERHANG_PX,
        }}
        aria-label={label}
        onClick={() => setOpen(!open)}
      >
        {/* The small bar on the panel's side. */}
        <Icon
          size={18}
          style={left ? undefined : { transform: "scaleX(-1)" }}
        />
      </IconButton>
    </Tooltip>
  );
}

// The sheet's close button, as the AI Assistant's, at the end of its top row.
export function SheetCloseButton() {
  const close = useSheetClose();
  if (!close) return null;
  return (
    <Tooltip content="Close" side="bottom">
      <IconButton
        type="button"
        variant="ghost"
        color="gray"
        size="2"
        // Past the row's end, as the details toggle.
        style={{
          color: "var(--slate-12)",
          margin: 0,
          marginRight: -DETAILS_TOGGLE_OVERHANG_PX,
        }}
        onClick={close}
        aria-label="Close panel"
      >
        <PiXBold size={16} />
      </IconButton>
    </Tooltip>
  );
}
