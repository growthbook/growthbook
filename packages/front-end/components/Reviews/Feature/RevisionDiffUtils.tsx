import React, { useEffect, useMemo, useRef, useState } from "react";
import { FaAngleDown, FaAngleRight } from "react-icons/fa";
import {
  PiCheckBold,
  PiArrowsLeftRightBold,
  PiWarningBold,
  PiCopy,
  PiChatCircleTextFill,
} from "react-icons/pi";
import { Box, Flex, Grid } from "@radix-ui/themes";
import { datetime, getValidDate } from "shared/dates";
import { DRAFT_REVISION_STATUSES } from "shared/util";
import { FeatureInterface } from "shared/types/feature";
import {
  FeatureRevisionInterface,
  RevisionLog,
} from "shared/types/feature-revision";
import {
  RampScheduleInterface,
  RevisionRampDetachAction,
} from "shared/validators";
import LazyDiffViewer from "@/components/AuditHistoryExplorer/LazyDiffViewer";
import RampUpdateBody, {
  rampChange,
  rampConfigSides,
} from "@/components/Features/RampUpdateBody";
import ScrollArea from "@/ui/ScrollArea";
import { DiffLineRef } from "@/components/AuditHistoryExplorer/VirtualizedDiff";
import { isLongCode } from "@/components/SyntaxHighlighting/VirtualizedCode";
import Text from "@/ui/Text";
import Button from "@/ui/Button";
import SplitButton from "@/ui/SplitButton";
import Heading from "@/ui/Heading";
import Badge from "@/ui/Badge";
import Callout from "@/ui/Callout";
import HelperText from "@/ui/HelperText";
import EventUser from "@/components/Avatar/EventUser";
import RevisionDescription from "@/components/Reviews/RevisionDescription";
import Tooltip from "@/components/Tooltip/Tooltip";
import CommentComposer from "@/components/Comments/CommentComposer";
import Link from "@/ui/Link";
import { useAuth } from "@/services/auth";
import useApi from "@/hooks/useApi";
import { useLocalStorage } from "@/hooks/useLocalStorage";
import { useCopyToClipboard } from "@/hooks/useCopyToClipboard";
import { diffText } from "@/components/Reviews/diffText";
import RevisionStatusBadge from "@/components/Reviews/RevisionStatusBadge";
import RevisionLabel, {
  revisionLabelText,
} from "@/components/Reviews/RevisionLabel";
import OverflowText from "@/components/Experiment/TabbedPage/OverflowText";
import {
  COMPACT_DIFF_STYLES,
  dedupeDiffBadges,
} from "@/components/AuditHistoryExplorer/CompareAuditEventsUtils";
import type { DiffBadge } from "@/components/AuditHistoryExplorer/types";
import {
  logBadgeColor,
  CreatedRampScheduleBody,
  RampActionLabel,
  formatSimpleWindow,
} from "@/components/Features/FeatureDiffRenders";
import {
  ENVIRONMENT_TOGGLES_KEY,
  legacyEnvironmentRefs,
  type FeatureRevisionDiff,
} from "@/hooks/useFeatureRevisionDiff";
import CoAuthors from "@/components/Reviews/Feature/CoAuthors";
import { Popover } from "@/ui/Popover";
import {
  AnchoredComment,
  DiffCommentRef,
  DiffRefSnapshot,
  DIFF_FORMAT_EVENT,
  DIFF_SECTION_EXPAND_EVENT,
  buildDiffSnapshotEntries,
  captureDiffRefSnapshot,
  diffRefId,
  formatDiffRef,
  requestReviewSubTab,
  scrollToRevisionLogEntry,
} from "@/components/Reviews/diffCommentRefs";

// How a contextual diff is rendered: "formatted" = the human-readable section
// renders; "json" = the per-section left/right JSON diff; "raw" = a single,
// non-sectional left/right JSON diff of the entire before/after shape. Shared
// across all diff surfaces (ReviewAndPublish, CompareRevisionsModal,
// CompareAuditEvents) so the choice is external to each individual diff and
// persists as one user preference.
export type DiffFormat = "formatted" | "json" | "raw";

// Persisted, app-wide diff-format preference. All diff surfaces read/write the
// same key so toggling on one screen carries over to the others.
export function useDiffFormat(): [DiffFormat, (v: DiffFormat) => void] {
  const [value, setValue] = useLocalStorage<DiffFormat>(
    "diff:view-format",
    "formatted",
  );
  // Diff-ref widgets in the timeline force JSON mode from outside any
  // DiffContent instance (see requestDiffFormat); pick up that broadcast.
  useEffect(() => {
    const handler = (e: Event) => {
      const v = (e as CustomEvent).detail;
      if (v === "formatted" || v === "json" || v === "raw") setValue(v);
    };
    window.addEventListener(DIFF_FORMAT_EVENT, handler);
    return () => window.removeEventListener(DIFF_FORMAT_EVENT, handler);
  }, [setValue]);
  const normalized: DiffFormat =
    value === "json" ? "json" : value === "raw" ? "raw" : "formatted";
  return [normalized, setValue];
}

// Stringify a whole before/after shape for the non-sectional "Raw JSON" view.
export function stringifyForRawDiff(value: unknown): string {
  if (value === undefined || value === null) return "";
  try {
    return JSON.stringify(value, null, 2);
  } catch {
    return String(value);
  }
}

// Segmented toggle that drives the diff format. Render it directly under the
// "Summary of changes" badges. "Formatted changes" shows human-readable
// renders, "JSON diffs" shows per-section JSON diffs, and "Full JSON" shows a
// single diff of the entire before/after shape.
const DIFF_FORMAT_LABELS: Record<DiffFormat, string> = {
  formatted: "Formatted changes",
  json: "JSON diffs",
  raw: "Full JSON",
};

export function DiffFormatToggle({
  value,
  setValue,
  showRaw = true,
  options,
  mt,
  mb,
}: {
  value: DiffFormat;
  setValue: (v: DiffFormat) => void;
  // Hide the "Full JSON" segment on surfaces that can't supply a whole-shape diff.
  showRaw?: boolean;
  // Restrict which formats this surface offers (defaults to all three). The
  // toggle hides itself entirely when fewer than two remain.
  options?: DiffFormat[];
  mt?: "0" | "1" | "2" | "3" | "4";
  mb?: "0" | "1" | "2" | "3" | "4";
}) {
  const segment = (target: DiffFormat) => (
    <Button
      key={target}
      size="md"
      variant={value === target ? "solid" : "outline"}
      onClick={() => setValue(target)}
    >
      {DIFF_FORMAT_LABELS[target]}
    </Button>
  );

  const visible = (options ?? ["formatted", "json", "raw"]).filter(
    (f) => f !== "raw" || showRaw,
  );
  if (visible.length < 2) return null;

  return (
    <Box mt={mt} mb={mb}>
      <SplitButton variant="outline" className="diff-format-toggle">
        {visible.map(segment)}
      </SplitButton>
    </Box>
  );
}

// Height-capped wrapper with a fade-out and a "Show more"/"Show less" toggle
// (same affordance as the Notes panel). Only collapses when the content
// actually overflows; a ResizeObserver re-checks as content reflows.
export function CollapsedSection({
  maxHeight,
  children,
}: {
  maxHeight: number;
  children: React.ReactNode;
}) {
  const [expanded, setExpanded] = useState(false);
  const [overflowing, setOverflowing] = useState(false);
  const contentRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = contentRef.current;
    if (!el) return;
    const check = () => setOverflowing(el.scrollHeight > maxHeight + 1);
    check();
    const ro = new ResizeObserver(check);
    ro.observe(el);
    return () => ro.disconnect();
  }, [maxHeight]);

  return (
    <>
      <Box
        style={
          !expanded && overflowing
            ? { position: "relative", maxHeight, overflow: "hidden" }
            : { position: "relative" }
        }
      >
        <Box ref={contentRef}>{children}</Box>
        {!expanded && overflowing && (
          <Box
            style={{
              position: "absolute",
              bottom: 0,
              left: 0,
              right: 0,
              height: 64,
              background:
                "linear-gradient(transparent, var(--color-panel-solid))",
              pointerEvents: "none",
            }}
          />
        )}
      </Box>
      {overflowing && (
        <Box mt="2">
          <Link onClick={() => setExpanded((v) => !v)}>
            {expanded ? "Show less" : "Show more"}
          </Link>
        </Box>
      )}
    </>
  );
}

export function CopyDiffButton({
  variant = "outline",
  size = "md",
  ...diff
}: Parameters<typeof diffText>[0] & {
  variant?: "outline" | "ghost";
  size?: "sm" | "md";
}) {
  const { performCopy, copySuccess, copySupported } = useCopyToClipboard({
    timeout: 2000,
  });
  if (!copySupported) return null;
  return (
    <Button
      variant={variant}
      size={size}
      icon={copySuccess ? <PiCheckBold /> : <PiCopy />}
      onClick={() => performCopy(diffText(diff))}
    >
      {/* Both labels share one cell, so the button keeps the wider one's width. */}
      <Grid align="center">
        {["Copy diff", "Copied"].map((label) => (
          <span
            key={label}
            style={{
              gridArea: "1 / 1",
              visibility:
                (label === "Copied") === copySuccess ? "visible" : "hidden",
            }}
          >
            {label}
          </span>
        ))}
      </Grid>
    </Button>
  );
}

// Collapsible side-by-side diff for a single changed field. Extracted from
// DraftModal so it can be shared across all revision/diff surfaces (the
// unified ReviewAndPublish surface, audit history, revision compare, etc.)
// without depending on a specific modal.
// Wiring for gutter comments on JSON diffs. Threaded from the surface that
// owns the revision log (ReviewAndPublish) down through DiffContent into each
// ExpandableDiff. `onSubmitNew` is optional so read-only surfaces still
// render existing comment markers without the write affordance.
export type DiffCommentsProps = {
  // refId ("rules:R12") → most recent comment referencing that spot.
  anchors: Map<string, AnchoredComment>;
  // Present when the viewer may add new comments (active draft + permission).
  // Receives the full markdown body (diff-ref block already embedded).
  onSubmitNew?: (text: string) => Promise<void>;
};

// A spot's comment, made under its ref or the legacy one it replaced.
function anchorAt(
  { anchors }: DiffCommentsProps,
  refId: string,
  legacyId: string | undefined,
): AnchoredComment | undefined {
  return anchors.get(refId) ?? (legacyId ? anchors.get(legacyId) : undefined);
}

// One interactive spot in the comment overlay. A spot with an existing
// comment renders a persistent marker that jumps to the comment in the
// revision timeline; an empty spot renders a hover-revealed affordance that
// opens a popover composer pre-seeded with the visible diff-ref block
// (reference + before/after snapshot) so the reference lives in the comment
// text itself rather than hidden metadata, and survives even if the diff
// later changes shape. The icon overlays the diff's own line-number gutter
// (zero-width host cell, absolutely positioned button) so the table layout
// doesn't shift. Composer open state is controlled by the parent
// ExpandableDiff so clicks anywhere on the gutter cell (via
// onLineNumberClick) toggle the same popover.
function DiffCommentCell({
  refObj,
  getSnapshot,
  anchored,
  comments,
  open,
  onOpenChange,
}: {
  refObj: DiffCommentRef;
  // Read only when the composer opens; one is rendered per gutter cell
  getSnapshot: () => DiffRefSnapshot;
  anchored: AnchoredComment | undefined;
  comments: DiffCommentsProps;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  if (anchored) {
    return (
      <button
        type="button"
        className="gb-diff-comment-trigger has-comment"
        title="Go to comment"
        onClick={(e) => {
          // Keep the click off the gutter cell's onLineNumberClick (which
          // would also jump) so the scroll only fires once.
          e.stopPropagation();
          if (anchored.logId) scrollToRevisionLogEntry(anchored.logId);
        }}
      >
        <PiChatCircleTextFill />
      </button>
    );
  }

  return (
    <Popover
      open={open}
      onOpenChange={onOpenChange}
      side="right"
      align="start"
      content={
        open && (
          <Box style={{ width: 560 }}>
            <CommentComposer
              placeholder="Comment on this line…"
              mentions
              initialValue={`${formatDiffRef(refObj, getSnapshot())}\n\n`}
              // The quoted lines take the first rows, so the text needs room below.
              height="lg"
              maxHeight="xl"
              autofocus
              autofocusAtEnd
              onCancel={() => onOpenChange(false)}
              onSubmit={async (text) => {
                await comments.onSubmitNew?.(text);
                onOpenChange(false);
              }}
            />
          </Box>
        )
      }
      trigger={
        <button
          type="button"
          className={`gb-diff-comment-trigger${open ? " is-open" : ""}`}
          title="Add a comment"
          // Radix's trigger handles the toggle; just keep the click from
          // bubbling to the gutter cell, whose onLineNumberClick would
          // re-toggle and cancel it out.
          onClick={(e) => e.stopPropagation()}
        >
          <PiChatCircleTextFill />
        </button>
      }
    />
  );
}

export function CompactInlineDiff({
  a,
  b,
  leftTitle,
  rightTitle,
}: {
  a: string;
  b: string;
  leftTitle?: string;
  rightTitle?: string;
}) {
  if (a === b) return null;
  return (
    <LazyDiffViewer
      oldValue={a}
      newValue={b}
      leftTitle={leftTitle}
      rightTitle={rightTitle}
      styles={COMPACT_DIFF_STYLES}
    />
  );
}

type GutterLine = {
  lineNumber?: number;
  prefix: string;
  additionalLineNumber?: number;
  additionalPrefix?: string;
};

// The line a gutter cell is beside. One column puts an unchanged line's
// after-side number second, and an added line's there alone.
function gutterLine(
  data: GutterLine,
): { side: "L" | "R"; line: number } | null {
  if (data.additionalPrefix === "R" && data.additionalLineNumber) {
    return { side: "R", line: data.additionalLineNumber };
  }
  const line = data.lineNumber || data.additionalLineNumber;
  if (!line) return null;
  return { side: data.prefix === "L" ? "L" : "R", line };
}

// A click anywhere on a line, gutter included, acts on the line's own cell
// (the side clicked, in two columns). Selecting text isn't a click.
function onLineRowClick(e: React.MouseEvent) {
  const target = e.target as HTMLElement;
  if (target.closest("button, a") || window.getSelection()?.toString()) return;
  const row = target.closest<HTMLElement>("tr, [data-diff-row]");
  if (!row) return;
  const cells = Array.from(row.children);
  const spots = cells.filter((c) =>
    c.matches(".gb-diff-line-cell, .gb-diff-comment-cell"),
  );
  const at = cells.findIndex((c) => c.contains(target));
  const spot = spots.length > 1 && at >= cells.length / 2 ? spots[1] : spots[0];
  spot?.querySelector("button")?.click();
}

export function ExpandableDiff({
  title,
  a,
  b,
  defaultOpen = false,
  styles,
  leftTitle,
  rightTitle,
  anchorKey,
  comments,
  headerAction,
  headless = false,
  splitView = true,
  lineCell,
  alwaysShowLines,
}: {
  title: string;
  a: string;
  b: string;
  defaultOpen?: boolean;
  // Off: before and after in one column, for a narrow window.
  splitView?: boolean;
  styles?: object;
  leftTitle?: string | React.ReactElement;
  rightTitle?: string | React.ReactElement;
  // Semantic section key for diff comment references. Gutter comments are
  // enabled only when both anchorKey and comments are provided.
  anchorKey?: string;
  comments?: DiffCommentsProps;
  // Beside the title; clicking it does not fold the section.
  headerAction?: React.ReactNode;
  // Always open, under its section's heading instead of a header of its own.
  headless?: boolean;
  // Content for each line, laid out by the caller over the diff's box (which
  // is its positioned parent). Not with anchorKey and comments. Must be
  // stable across renders: the diff re-renders when it changes.
  lineCell?: (side: "L" | "R", line: number) => React.ReactNode;
  // Lines kept out of folded runs, as "L-3" / "R-12".
  alwaysShowLines?: string[];
}) {
  const [toggled, setOpen] = useState(defaultOpen);
  const open = headless || toggled;
  // refId of the spot whose comment popover is open. Lifted here so both the
  // overlay icon (Radix trigger) and clicks anywhere on the line-number
  // gutter (onLineNumberClick) drive the same popover.
  const [openAnchorId, setOpenAnchorId] = useState<string | null>(null);

  const commentsEnabled = !!anchorKey && !!comments;
  // Comments made when each environment's toggle was its own section.
  const legacyRefs = useMemo(
    () =>
      anchorKey === ENVIRONMENT_TOGGLES_KEY
        ? legacyEnvironmentRefs(a, b)
        : null,
    [anchorKey, a, b],
  );
  const legacyIdByRefId = useMemo(
    () =>
      new Map(
        Array.from(legacyRefs ?? [], ([legacyId, ref]) => [
          diffRefId(ref),
          legacyId,
        ]),
      ),
    [legacyRefs],
  );

  // A timeline reference to a line in this section opens it past the size
  // gate, and brings that line into view when only some rows are rendered
  const [expandedFor, setExpandedFor] = useState<[string, string] | null>(null);
  const [revealLine, setRevealLine] = useState<DiffLineRef | null>(null);
  useEffect(() => {
    if (!anchorKey) return;
    const onExpand = (e: Event) => {
      const ref = (e as CustomEvent<DiffCommentRef>).detail;
      const target =
        ref.sectionKey === anchorKey ? ref : legacyRefs?.get(diffRefId(ref));
      if (!target) return;
      setExpandedFor([a, b]);
      setOpen(true);
      setRevealLine({ side: target.side, line: target.line });
    };
    window.addEventListener(DIFF_SECTION_EXPAND_EVENT, onExpand);
    return () =>
      window.removeEventListener(DIFF_SECTION_EXPAND_EVENT, onExpand);
  }, [anchorKey, a, b, legacyRefs]);

  // Line diff of the section, computed once; per-line snapshots (the
  // before/after window embedded in a composed comment's diff-ref block) are
  // cheap slices of this.
  const snapshotEntries = useMemo(
    () => (commentsEnabled ? buildDiffSnapshotEntries(a, b) : []),
    [a, b, commentsEnabled],
  );

  // Style overrides for ReactDiffViewer. When comments are enabled we add a
  // small right-padding to the line-number gutters so the digits don't
  // crowd the icon column that follows (the renderGutter cell). Width on
  // the host cell itself goes through SCSS — see .gb-diff-comment-cell.
  const diffStyles = useMemo(() => {
    const baseStyles = (styles as Record<string, Record<string, unknown>>) ?? {
      contentText: { wordBreak: "break-all" },
    };
    return commentsEnabled
      ? {
          ...baseStyles,
          gutter: { ...(baseStyles.gutter ?? {}), paddingRight: 8 },
          emptyGutter: { ...(baseStyles.emptyGutter ?? {}), paddingRight: 8 },
        }
      : baseStyles;
  }, [styles, commentsEnabled]);

  // A spot is interactive when it either has an existing comment or the
  // viewer can start a new one. The host cell is zero-width (the icon
  // overlays the adjacent line-number gutter) so the table layout is
  // identical with or without comments enabled. The data-diff-ref attribute
  // is the scroll target for timeline diff-ref widgets (scrollToDiffRef).
  const commentCell = useMemo(
    () =>
      commentsEnabled
        ? (side: "L" | "R", line: number) => {
            const refObj: DiffCommentRef = {
              sectionKey: anchorKey,
              side,
              line,
            };
            const refId = line ? diffRefId(refObj) : null;
            const legacyId = refId ? legacyIdByRefId.get(refId) : undefined;
            const anchored = refId
              ? anchorAt(comments, refId, legacyId)
              : undefined;
            const interactive =
              !!refId && (!!anchored || !!comments.onSubmitNew);
            return {
              refId,
              legacyId,
              content: interactive ? (
                <DiffCommentCell
                  refObj={refObj}
                  getSnapshot={() =>
                    captureDiffRefSnapshot(snapshotEntries, side, line)
                  }
                  anchored={anchored}
                  comments={comments}
                  open={openAnchorId === refId}
                  onOpenChange={(o) => setOpenAnchorId(o ? refId : null)}
                />
              ) : null,
            };
          }
        : undefined,
    [
      commentsEnabled,
      anchorKey,
      comments,
      openAnchorId,
      snapshotEntries,
      legacyIdByRefId,
    ],
  );
  const renderGutter = useMemo(
    () =>
      lineCell && !commentCell
        ? (data: GutterLine) => {
            const at = gutterLine(data);
            return (
              <td className="gb-diff-line-cell">
                {at ? lineCell(at.side, at.line) : null}
              </td>
            );
          }
        : commentCell
          ? (data: { lineNumber: number; prefix: string }) => {
              const { refId, legacyId, content } = commentCell(
                data.prefix === "L" ? "L" : "R",
                data.lineNumber,
              );
              return (
                <td
                  className="gb-diff-comment-cell"
                  data-diff-ref={refId ?? undefined}
                >
                  {legacyId ? <span data-diff-ref={legacyId} /> : null}
                  {content}
                </td>
              );
            }
          : undefined,
    [commentCell, lineCell],
  );
  // The same cell for long sections, which render only the rows in view
  const renderLineCell = useMemo(
    () =>
      lineCell && !commentCell
        ? lineCell
        : commentCell
          ? (side: "L" | "R", line: number) => {
              const { refId, legacyId, content } = commentCell(side, line);
              return (
                <div
                  data-diff-ref={refId ?? undefined}
                  style={{ position: "absolute", inset: 0 }}
                >
                  {legacyId ? <span data-diff-ref={legacyId} /> : null}
                  {content}
                </div>
              );
            }
          : undefined,
    [commentCell, lineCell],
  );
  const scrollRef = useRef<HTMLDivElement>(null);

  // Whole-gutter clicks: the library wires onLineNumberClick onto the entire
  // line-number <td>, so clicking anywhere in the gutter acts like clicking
  // the overlay icon — jump to an existing comment, or toggle the composer.
  const onLineNumberClick = useMemo(
    () =>
      commentsEnabled
        ? (lineId: string) => {
            const m = /^([LR])-(\d+)$/.exec(lineId);
            if (!m) return;
            const refObj: DiffCommentRef = {
              sectionKey: anchorKey,
              side: m[1] as "L" | "R",
              line: parseInt(m[2], 10),
            };
            const refId = diffRefId(refObj);
            const anchored = anchorAt(
              comments,
              refId,
              legacyIdByRefId.get(refId),
            );
            if (anchored) {
              if (anchored.logId) scrollToRevisionLogEntry(anchored.logId);
              return;
            }
            if (!comments.onSubmitNew) return;
            setOpenAnchorId((prev) => (prev === refId ? null : refId));
          }
        : undefined,
    [commentsEnabled, anchorKey, comments, legacyIdByRefId],
  );

  if (a === b) return null;

  // Long values render only the rows in view, so they scroll in their box.
  // Shorter ones show in full.
  const long = isLongCode(a) || isLongCode(b);
  const body = (
    <Box
      p="3"
      className={
        lineCell
          ? `gb-diff-line-cells${splitView ? " gb-diff-split" : ""}`
          : undefined
      }
      onClick={lineCell && !commentCell ? onLineRowClick : undefined}
    >
      <LazyDiffViewer
        oldValue={a}
        newValue={b}
        alwaysShow={expandedFor?.[0] === a && expandedFor?.[1] === b}
        styles={diffStyles}
        splitView={splitView}
        alwaysShowLines={alwaysShowLines}
        leftTitle={leftTitle}
        rightTitle={rightTitle}
        renderGutter={renderGutter}
        onLineClick={onLineNumberClick}
        scrollRef={long ? scrollRef : undefined}
        renderLineCell={renderLineCell}
        revealLine={revealLine}
      />
    </Box>
  );

  return (
    <Box
      className={`diff-wrapper appbox bg-light${
        commentsEnabled ? " gb-diff-commentable" : ""
      }`}
    >
      {!headless && (
        <Flex
          align="center"
          px="3"
          py="3"
          style={{
            cursor: "pointer",
            borderBottom: open ? "1px solid var(--gray-5)" : undefined,
          }}
          onClick={(e) => {
            e.preventDefault();
            setOpen(!open);
          }}
        >
          {/* On the left, clear of anything placed at the card's right edge,
            such as comment markers. */}
          <Flex align="center" mr="2">
            {open ? <FaAngleDown /> : <FaAngleRight />}
          </Flex>
          <Text mr="2">Changed:</Text>
          <Text weight="semibold">{title}</Text>
          {headerAction && (
            <Flex align="center" ml="auto" onClick={(e) => e.stopPropagation()}>
              {headerAction}
            </Flex>
          )}
        </Flex>
      )}
      {open &&
        (long ? (
          <ScrollArea ref={scrollRef} style={{ maxHeight: "70vh" }}>
            {body}
          </ScrollArea>
        ) : (
          body
        ))}
    </Box>
  );
}

// Builds the supplementary diff entries for ramp-schedule activity attached to
// a draft: ramps that activate on publish plus queued create/update/detach
// actions. Previously duplicated verbatim between DraftModal and
// RequestReviewModal — centralized here so the unified surface has one copy.
export function buildRampDiffs({
  feature,
  revision,
  rampSchedules,
  firstRuleNumber,
  revertDetaches = [],
}: {
  feature: FeatureInterface;
  revision: FeatureRevisionInterface;
  rampSchedules?: RampScheduleInterface[];
  // 2 when a holdout takes the first place in the rules list.
  firstRuleNumber: number;
  // Ramps a revert draft removes because its target predates them.
  revertDetaches?: RevisionRampDetachAction[];
}): FeatureRevisionDiff[] {
  // Ramps that this revision's publication will move into the start lifecycle.
  const activatingRamps = (rampSchedules ?? []).filter(
    (r) =>
      r.status === "pending" &&
      r.targets.some(
        (t) =>
          t.entityId === feature.id &&
          t.activatingRevisionVersion === revision.version,
      ),
  );

  const draftRules = Array.isArray(revision.rules) ? revision.rules : [];
  const draftRuleIndexById = new Map<string, number>(
    draftRules.map((r, i) => [r.id, i + firstRuleNumber]),
  );
  const ruleRef = (ruleId: string): string => {
    const idx = draftRuleIndexById.get(ruleId);
    return idx ? `Rule #${idx}` : `Rule ${ruleId}`;
  };

  const rampDiffs: FeatureRevisionDiff[] = [
    ...activatingRamps.map((ramp) => {
      const rampConfig = {
        name: ramp.name,
        targets: ramp.targets,
        startDate: ramp.startDate,
        steps: ramp.steps,
        cutoffDate: ramp.cutoffDate,
      };
      const isSimple = ramp.steps.length === 0;
      const kindLabel = isSimple ? "Schedule" : "Ramp Schedule";
      const endAt = ramp.cutoffDate ?? undefined;
      const detail = isSimple
        ? (formatSimpleWindow(ramp.startDate, endAt) ?? "starts on publish")
        : `${ramp.steps.length} step${ramp.steps.length !== 1 ? "s" : ""}${
            ramp.startDate ? "" : " · starts on publish"
          }`;
      return {
        key: `rampSchedule.${ramp.id}`,
        title: `${kindLabel} – ${ramp.name}`,
        titleSuffix: <RampActionLabel action="activate" />,
        a: "",
        b: JSON.stringify(rampConfig, null, 2),
        customRender: detail ? (
          <p className="mb-0 text-muted">{detail}.</p>
        ) : null,
        badges: [
          {
            label: `Start ${isSimple ? "schedule" : "ramp"}: ${ramp.name}`,
            action: isSimple ? "start schedule" : "start ramp",
          },
        ],
      } as FeatureRevisionDiff;
    }),
    ...[...(revision.rampActions ?? []), ...revertDetaches]
      .filter((action) => {
        const ruleId = (action as { ruleId?: string }).ruleId;
        if (!ruleId) return true;
        return (revision.rules ?? []).some((r) => r.id === ruleId);
      })
      .map((action) => {
        const change = rampChange(action, rampSchedules ?? [], feature.id);
        if (action.mode === "create") {
          const targetIdx = draftRuleIndexById.get(action.ruleId);
          // A draft from before templates were written out takes its steps
          // from one at publish.
          const isSimple = action.steps.length === 0 && !action.templateId;
          const kindLabel = isSimple ? "Schedule" : "Ramp Schedule";
          const displayName = action.name ?? "schedule";
          return {
            key: `rampAction.${action.ruleId}`,
            title: `${kindLabel} – ${displayName}`,
            ...rampConfigSides(change),
            rampChange: change,
            customRender: (
              <CreatedRampScheduleBody
                action={action}
                targetRuleIndices={targetIdx ? [targetIdx] : []}
              />
            ),
            titleSuffix: <RampActionLabel action="create" />,
            badges: [
              {
                label: action.name
                  ? `Create ${isSimple ? "schedule" : "ramp"}: ${action.name}`
                  : `Create ${isSimple ? "schedule" : "ramp schedule"}`,
                action: isSimple ? "create schedule" : "create ramp",
              },
            ],
          } as FeatureRevisionDiff;
        } else if (action.mode === "update") {
          const isSimpleUpdate = !(change.after ?? action).steps.length;
          const kindLabelUpdate = isSimpleUpdate ? "Schedule" : "Ramp Schedule";
          const displayName = change.after?.name ?? action.name ?? "schedule";
          return {
            key: `rampAction.${action.rampScheduleId}`,
            title: `${kindLabelUpdate} – ${displayName}`,
            titleSuffix: <RampActionLabel action="update" />,
            ...rampConfigSides(change),
            rampChange: change,
            customRender: (
              <RampUpdateBody
                change={change}
                ruleLabel={ruleRef(action.ruleId)}
              />
            ),
            badges: [
              {
                label: isSimpleUpdate
                  ? "Update schedule"
                  : "Update ramp schedule",
                action: "update ramp",
              },
            ],
          } as FeatureRevisionDiff;
        } else if (action.mode === "detach") {
          const targetSchedule = change.before;
          const isSimple =
            !!targetSchedule && targetSchedule.steps.length === 0;
          const kindLabel = isSimple ? "Schedule" : "Ramp Schedule";
          const kindNoun = isSimple ? "schedule" : "ramp schedule";
          const scheduleName = targetSchedule?.name;
          return {
            key: `rampAction.${action.rampScheduleId}`,
            title: scheduleName ? `${kindLabel} – ${scheduleName}` : kindLabel,
            titleSuffix: <RampActionLabel action="remove" />,
            ...rampConfigSides(change),
            rampChange: change,
            customRender: (
              <p className="mb-0 text-muted">
                {ruleRef(action.ruleId)} will be removed from this {kindNoun}
                {change.before && !change.after && ", which is then deleted"}.
              </p>
            ),
            badges: [
              {
                label: `Remove from ${kindNoun}`,
                action: isSimple ? "remove schedule" : "remove ramp",
              },
            ],
          } as FeatureRevisionDiff;
        }
        return null as unknown as FeatureRevisionDiff;
      })
      .filter(Boolean),
  ];
  // Ramp schedules / actions are separate top-level entities, not fields of the
  // feature revision — flag them so the "Raw JSON" view renders one diff each.
  return rampDiffs.map((d) => ({ ...d, supplemental: true }));
}

// Side-by-side "what is merging" header: revision A (left) ↔ revision B (right),
// each with its label, status badge, base-version note, author/co-authors, and
// timestamp. Shared by CompareRevisionsModal (preview/step headers) and the
// ReviewAndPublish surface (the live ↔ draft merge summary at the top).
export function RevisionCompareLabel({
  versionA,
  versionB,
  revA,
  revB,
  liveVersion,
  revAFailed = false,
  revBFailed = false,
  logsA,
  logsB,
  mb,
  mt,
}: {
  versionA: number;
  versionB: number;
  revA: FeatureRevisionInterface | null;
  revB: FeatureRevisionInterface | null;
  liveVersion: number;
  revAFailed?: boolean;
  revBFailed?: boolean;
  logsA?: RevisionLog[];
  logsB?: RevisionLog[];
  mb?: "1" | "2" | "3" | "4";
  mt?: "1" | "2" | "3" | "4";
}) {
  return (
    <Flex align="start" gap="4" wrap="nowrap" mb={mb} mt={mt}>
      <Flex direction="column">
        <Flex align="center" gap="4">
          <Flex align="center" gap="1">
            {revAFailed && (
              <Tooltip usePortal body="Could not load revision">
                <PiWarningBold
                  style={{ color: "var(--red-9)", flexShrink: 0 }}
                />
              </Tooltip>
            )}
            <Text weight="semibold" size="lg">
              <OverflowText
                maxWidth={250}
                title={revisionLabelText(versionA, revA?.title)}
              >
                <RevisionLabel
                  version={versionA}
                  title={revA?.title}
                  minWidth={0}
                  numberSize="inherit"
                />
              </OverflowText>
            </Text>
          </Flex>
          <RevisionStatusBadge revision={revA} liveVersion={liveVersion} />
        </Flex>
        {revA &&
          revA.baseVersion !== 0 &&
          (() => {
            return DRAFT_REVISION_STATUSES.includes(revA.status) &&
              revA.baseVersion !== liveVersion ? (
              <HelperText status="info" size="sm">
                based on: Revision {revA.baseVersion}
              </HelperText>
            ) : (
              <Text as="div" size="sm" color="text-low">
                based on: Revision {revA.baseVersion}
              </Text>
            );
          })()}
        {revA && (
          <Box mt="2">
            <EventUser
              user={revA.createdBy}
              display="avatar-name-email"
              size="sm"
            />
            <CoAuthors rev={revA} logs={logsA} />
          </Box>
        )}
        {revA && (
          <Text as="div" mt="2">
            {datetime(
              (revA.status === "published" ? revA.datePublished : null) ??
                revA.dateUpdated,
            )}
          </Text>
        )}
      </Flex>
      <PiArrowsLeftRightBold
        size={16}
        style={{ flexShrink: 0, marginTop: "var(--space-4)" }}
      />
      <Flex direction="column">
        <Flex align="center" gap="4">
          <Flex align="center" gap="1">
            {revBFailed && (
              <Tooltip usePortal body="Could not load revision">
                <PiWarningBold
                  style={{ color: "var(--red-9)", flexShrink: 0 }}
                />
              </Tooltip>
            )}
            <Text weight="semibold" size="lg">
              <OverflowText
                maxWidth={250}
                title={revisionLabelText(versionB, revB?.title)}
              >
                <RevisionLabel
                  version={versionB}
                  title={revB?.title}
                  minWidth={0}
                  numberSize="inherit"
                />
              </OverflowText>
            </Text>
          </Flex>
          <RevisionStatusBadge revision={revB} liveVersion={liveVersion} />
        </Flex>
        {revB &&
          revB.baseVersion !== 0 &&
          (() => {
            return DRAFT_REVISION_STATUSES.includes(revB.status) &&
              revB.baseVersion !== liveVersion ? (
              <HelperText status="info" size="sm">
                based on: Revision {revB.baseVersion}
              </HelperText>
            ) : (
              <Text as="div" size="sm" color="text-low">
                based on: Revision {revB.baseVersion}
              </Text>
            );
          })()}
        {revB && (
          <Box mt="2">
            <EventUser
              user={revB.createdBy}
              display="avatar-name-email"
              size="sm"
            />
            <CoAuthors rev={revB} logs={logsB} />
          </Box>
        )}
        {revB && (
          <Text as="div" mt="2">
            {datetime(
              (revB.status === "published" ? revB.datePublished : null) ??
                revB.dateUpdated,
            )}
          </Text>
        )}
      </Flex>
    </Flex>
  );
}

function badgesFromDiffs(diffs: FeatureRevisionDiff[]): DiffBadge[] {
  const all = diffs.flatMap((d) => d.badges ?? []);

  // For env-toggle badges, keep only the last occurrence to show the net result
  const envTogglePrefix = "toggle environment ";
  const envFinal = new Map<string, DiffBadge>();
  const nonEnvBadges: DiffBadge[] = [];
  for (const b of all) {
    if (b.action.startsWith(envTogglePrefix)) {
      const envId = b.action.slice(envTogglePrefix.length);
      envFinal.set(envId, b); // overwrite → last write wins
    } else {
      nonEnvBadges.push(b);
    }
  }

  return dedupeDiffBadges([...nonEnvBadges, ...envFinal.values()]);
}

function RevisionCommentItem({
  featureId,
  version,
  revisionComment,
  title,
  showLabel,
  isDraft,
  canEdit,
  onSaved,
}: {
  featureId: string;
  version: number;
  revisionComment?: string | null;
  title?: string | null;
  // When comparing multiple revisions, label which revision the notes belong to.
  showLabel?: boolean;
  // Mirrors the overview page gating: isDraft = active draft status,
  // canEdit = canEditFeatureDrafts permission.
  isDraft?: boolean;
  canEdit?: boolean;
  onSaved?: () => void;
}) {
  const { apiCall } = useAuth();
  const { data, mutate } = useApi<{ log: RevisionLog[] }>(
    `/feature/${featureId}/${version}/log`,
  );

  const logEntry = useMemo(() => {
    if (!data?.log) return null;
    const sorted = [...data.log].sort(
      (a, b) =>
        getValidDate(b.timestamp).getTime() -
        getValidDate(a.timestamp).getTime(),
    );
    for (const entry of sorted) {
      if (entry.action === "edit comment") {
        try {
          const c = JSON.parse(entry.value)?.comment;
          if (c)
            return {
              comment: c as string,
              user: entry.user,
              timestamp: entry.timestamp,
            };
        } catch {
          // ignore
        }
      }
    }
    return null;
  }, [data]);

  const comment = revisionComment ?? logEntry?.comment ?? "";

  // Thin wrapper: the shared RevisionDescription owns the card/heading/pencil +
  // markdown body + Show-more/less + the inline CommentComposer edit. This
  // component keeps the feature-specific bits — the log fetch (for editor
  // attribution + a comment fallback) and the feature comment endpoint.
  return (
    <RevisionDescription
      description={comment}
      canEdit={!!isDraft && !!canEdit}
      onEdit={async (next) => {
        await apiCall(`/feature/${featureId}/${version}/comment`, {
          method: "PUT",
          body: JSON.stringify({ comment: next }),
        });
        await mutate();
        onSaved?.();
      }}
      editorMeta={
        logEntry?.user ? (
          <>
            <EventUser
              user={logEntry.user}
              display="avatar-name-email"
              size="sm"
              wrap={true}
            />
            {logEntry?.timestamp && (
              <Text size="sm" color="text-low">
                {" · "}
                {datetime(logEntry.timestamp)}
              </Text>
            )}
          </>
        ) : undefined
      }
      label={
        showLabel ? (
          <Text size="sm" color="text-mid">
            <OverflowText
              maxWidth={200}
              title={revisionLabelText(version, title)}
            >
              <RevisionLabel version={version} title={title} />
            </OverflowText>
          </Text>
        ) : undefined
      }
    />
  );
}

export function RevisionCommentSection({
  featureId,
  versions,
  isDraft,
  canEdit,
  onSaved,
}: {
  featureId: string;
  versions: Array<{
    version: number;
    revisionComment?: string | null;
    title?: string | null;
  }>;
  // Mirrors the overview page gating: isDraft = active draft status,
  // canEdit = canEditFeatureDrafts permission.
  isDraft?: boolean;
  canEdit?: boolean;
  onSaved?: () => void;
}) {
  if (versions.length === 0) return null;
  // No wrapper margins: items that resolve to no comment render nothing, so an
  // empty section must not reserve vertical space (keeps "Summary of changes"
  // flush with the top of the surrounding layout). Rendered items carry their
  // own bottom margin.
  return (
    <Flex direction="column">
      {versions.map(({ version, revisionComment, title }) => (
        <RevisionCommentItem
          key={version}
          featureId={featureId}
          version={version}
          revisionComment={revisionComment}
          title={title}
          showLabel={versions.length > 1}
          isDraft={isDraft}
          canEdit={canEdit}
          onSaved={onSaved}
        />
      ))}
    </Flex>
  );
}

// Section-title humanizer shared by the formatted render.
export function formatSectionTitle(title: string): string {
  if (title === "Default Value") return "Default value";
  if (title.startsWith("Rules - ")) {
    const env = title.slice("Rules - ".length);
    return `${env.charAt(0).toUpperCase() + env.slice(1)} rules`;
  }
  return title;
}

// Minimal section shape the formatted render needs. Both the feature
// (FeatureRevisionDiff) and the generic (DiffItem-derived) flows produce this,
// so FormattedChanges is entity-agnostic and shared across both surfaces.
export type FormattedChangeItem = {
  // Empty when the surface already names the section: no heading is drawn.
  title: string;
  a: string;
  b: string;
  customRender?: React.ReactNode;
  titleSuffix?: React.ReactNode;
};

// The human-readable "Formatted changes" view: one card per changed section
// using its rich customRender, falling back to a JSON diff when a section has
// no human render.
// `jsonFallback={false}` (the review Conversation tab) swaps that fallback for a
// link to the Changes tab, keeping this view strictly human-readable.
export function FormattedChanges({
  diffs,
  jsonFallback = true,
}: {
  diffs: FormattedChangeItem[];
  jsonFallback?: boolean;
}) {
  return (
    <Flex direction="column" gap="0">
      {diffs.map((d) =>
        d.customRender || !jsonFallback ? (
          <Box key={d.title} p="3" my="3" className="rounded bg-light">
            {(d.title || d.titleSuffix) && (
              <Flex align="center" gap="2" mb="2" wrap="wrap">
                {d.title && (
                  <Heading as="h6" size="sm" color="text-mid" mb="0">
                    {formatSectionTitle(d.title)}
                  </Heading>
                )}
                {d.titleSuffix}
              </Flex>
            )}
            {d.customRender ?? (
              <Text size="md" as="div" color="text-low">
                This section changed.{" "}
                <Link onClick={() => requestReviewSubTab("changes")}>
                  View the diff on the Changes tab
                </Link>
                .
              </Text>
            )}
          </Box>
        ) : (
          // No human-readable render for this section — fall back to the JSON
          // diff so nothing is hidden in formatted mode.
          <Box key={d.title} my="3">
            <ExpandableDiff
              title={d.title}
              a={d.a}
              b={d.b}
              defaultOpen
              styles={COMPACT_DIFF_STYLES}
            />
          </Box>
        ),
      )}
    </Flex>
  );
}

// Renders the change-set for a revision comparison: per-revision notes, a
// summary (badges + custom renders), an optional merge caveat, and the full
// list of expandable field diffs. Shared by CompareRevisionsModal and the
// ReviewAndPublish surface so both render changes identically.
export function DiffContent({
  diffs,
  commentVersions,
  feature,
  outOfOrderWarning,
  raw,
  isDraftNotes,
  canEditNotes,
  onNotesSaved,
  variant = "plain",
  diffComments,
  formats,
  collapsedMaxHeight,
  showSummaryHeader = true,
  showCopyDiff = true,
  jsonFallback = true,
}: {
  diffs: FeatureRevisionDiff[];
  // Revision notes to render above the diff. Omit when the surface renders
  // notes elsewhere (e.g. ReviewAndPublish's Conversation tab).
  commentVersions?: Array<{
    version: number;
    revisionComment?: string | null;
    title?: string | null;
  }>;
  feature: FeatureInterface;
  outOfOrderWarning: boolean;
  // Whole before/after shapes for the "Raw JSON" view (rendered as one blob,
  // titled `title`). Supplemental diffs (those flagged `supplemental`) render as
  // their own per-entity diffs alongside it. When omitted, "Raw JSON" falls back
  // to the per-section JSON diffs.
  raw?: { before: unknown; after: unknown; title?: string };
  // Mirrors the overview page gating for the notes edit pencil:
  // isDraftNotes = active draft status, canEditNotes = canEditFeatureDrafts.
  isDraftNotes?: boolean;
  canEditNotes?: boolean;
  onNotesSaved?: () => void;
  // "card" renders inside an unpadded appbox: the heading + badges become a
  // header section with a full-width divider below (same pattern as the
  // Notes box header), and the diff views get their own padded body.
  variant?: "plain" | "card";
  // When provided, the JSON diff views grow a comment gutter: existing
  // anchored comments render as markers, and (when permitted) clicking a
  // line opens a composer pre-seeded with a visible ref token. Surfaces
  // without a revision log (e.g. audit comparisons) simply omit this.
  diffComments?: DiffCommentsProps;
  // Restrict which view formats this surface offers (defaults to all three).
  // The shared format preference is clamped into this list without being
  // written back, so e.g. a Conversation tab showing only "formatted" doesn't
  // clobber the preference used by JSON-capable surfaces.
  formats?: DiffFormat[];
  // Cap the rendered changes at this height with a Show more toggle (used by
  // the review Conversation tab; mirrors the Notes panel affordance).
  collapsedMaxHeight?: number;
  // Hide the "Summary of changes" heading + change badges and go straight to
  // the diff body (used by the review Changes tab, where the Conversation tab
  // already provides the summary).
  showSummaryHeader?: boolean;
  // Hide the "Copy diff" button (used by the review Conversation tab, which
  // is a read-along surface; exports live on the Changes tab).
  showCopyDiff?: boolean;
  // When false, formatted sections without a human render link to the Changes
  // tab instead of falling back to a JSON diff (see FormattedChanges).
  jsonFallback?: boolean;
}) {
  const [format, setFormat] = useDiffFormat();
  const allowedFormats: DiffFormat[] = formats ?? ["formatted", "json", "raw"];
  // Clamp the shared preference into this surface's allowed formats, and
  // fall back from "raw" when whole-shape data wasn't supplied.
  let effectiveFormat: DiffFormat = allowedFormats.includes(format)
    ? format
    : allowedFormats.includes("json")
      ? "json"
      : allowedFormats[0];
  if (effectiveFormat === "raw" && !raw) {
    effectiveFormat = allowedFormats.includes("json")
      ? "json"
      : allowedFormats[0];
  }
  const diffsWithChanges = diffs.filter((d) => d.a !== d.b);
  const diffFallbackBadges = badgesFromDiffs(diffsWithChanges);

  return (
    <>
      {commentVersions && (
        <RevisionCommentSection
          featureId={feature.id}
          versions={commentVersions}
          isDraft={isDraftNotes}
          canEdit={canEditNotes}
          onSaved={onNotesSaved}
        />
      )}

      {diffsWithChanges.length === 0 ? (
        <Box p={variant === "card" ? "4" : "0"}>
          <Text color="text-low">No changes between these revisions.</Text>
        </Box>
      ) : (
        <Box>
          {showSummaryHeader && (
            <Box
              px={variant === "card" ? "4" : "0"}
              py={variant === "card" ? "3" : "0"}
              style={
                variant === "card"
                  ? { borderBottom: "1px solid var(--gray-a4)" }
                  : undefined
              }
            >
              <Heading
                as="h4"
                size="md"
                color="text-mid"
                mt="0"
                mb={
                  diffFallbackBadges.length > 0 || variant === "plain"
                    ? "2"
                    : "0"
                }
              >
                Summary of changes
              </Heading>

              {diffFallbackBadges.length > 0 && (
                <Flex wrap="wrap" gap="2" mb={variant === "card" ? "0" : "5"}>
                  {diffFallbackBadges.map(({ label, action }) => (
                    <Badge
                      key={label}
                      color={logBadgeColor(action)}
                      variant="soft"
                      label={label}
                    />
                  ))}
                </Flex>
              )}
            </Box>
          )}

          <Box p={variant === "card" ? "4" : "0"}>
            {/* The toggle hides itself with <2 visible formats; skip the whole
                row (and its margin) when neither it nor Copy diff will render. */}
            {(allowedFormats.filter((f) => f !== "raw" || !!raw).length >= 2 ||
              showCopyDiff) && (
              <Flex align="center" justify="between" gap="2" wrap="wrap" mb="3">
                <DiffFormatToggle
                  value={effectiveFormat}
                  setValue={setFormat}
                  showRaw={!!raw}
                  options={allowedFormats}
                />
                {showCopyDiff && (
                  <Box ml="auto">
                    <CopyDiffButton
                      entityName={feature.id}
                      entityNoun="Feature Flag"
                      diffs={diffsWithChanges}
                    />
                  </Box>
                )}
              </Flex>
            )}

            {outOfOrderWarning && (
              <Callout status="info" size="sm" mb="4">
                A draft in this comparison is based on an older version than
                what is currently live. When you publish, it will be merged with
                the live version, so the result may differ from the diff shown
                here.
              </Callout>
            )}

            {(() => {
              const view =
                effectiveFormat === "formatted" ? (
                  <FormattedChanges
                    diffs={diffsWithChanges}
                    jsonFallback={jsonFallback}
                  />
                ) : effectiveFormat === "raw" && raw ? (
                  // One raw diff per top-level entity: the whole feature revision as a
                  // single blob, plus a separate diff for each supplemental entity
                  // (ramp schedules / ramp actions).
                  <Flex direction="column" gap="4">
                    {stringifyForRawDiff(raw.before) !==
                      stringifyForRawDiff(raw.after) && (
                      <ExpandableDiff
                        title={raw.title ?? "Feature revision"}
                        a={stringifyForRawDiff(raw.before)}
                        b={stringifyForRawDiff(raw.after)}
                        defaultOpen
                        styles={COMPACT_DIFF_STYLES}
                        anchorKey="raw"
                        comments={diffComments}
                      />
                    )}
                    {diffsWithChanges
                      .filter((d) => d.supplemental)
                      .map((d) => (
                        <ExpandableDiff
                          key={d.title}
                          title={d.title}
                          a={d.a}
                          b={d.b}
                          defaultOpen
                          styles={COMPACT_DIFF_STYLES}
                          anchorKey={d.key}
                          comments={diffComments}
                        />
                      ))}
                  </Flex>
                ) : (
                  <Flex direction="column" gap="4">
                    {diffsWithChanges.map((d) => (
                      <ExpandableDiff
                        key={d.title}
                        title={d.title}
                        a={d.a}
                        b={d.b}
                        defaultOpen
                        styles={COMPACT_DIFF_STYLES}
                        anchorKey={d.key}
                        comments={diffComments}
                      />
                    ))}
                  </Flex>
                );
              return collapsedMaxHeight ? (
                <CollapsedSection maxHeight={collapsedMaxHeight}>
                  {view}
                </CollapsedSection>
              ) : (
                view
              );
            })()}
          </Box>
        </Box>
      )}
    </>
  );
}
