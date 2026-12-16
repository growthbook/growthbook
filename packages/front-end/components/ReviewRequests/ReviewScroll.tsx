import {
  ReactNode,
  RefObject,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import clsx from "clsx";
import { Box, Flex, IconButton, Separator } from "@radix-ui/themes";
import {
  PiCaretDown,
  PiCaretLeft,
  PiCaretRight,
  PiCaretRightBold,
  PiChatCircle,
  PiCheckBold,
  PiCheckFatFill,
  PiChatsCircle,
  PiPlus,
  PiTrash,
} from "react-icons/pi";
import { formatShortAgo } from "shared/dates";
import { isInReviewCycle } from "shared/enterprise";
import { reviewAnchorSchema, type ReviewAnchor } from "shared/validators";
import { useAuth } from "@/services/auth";
import { useUser } from "@/services/UserContext";
import CommentComposer from "@/components/Comments/CommentComposer";
import UserAvatar from "@/components/Avatar/UserAvatar";
import { revisionStatusIcon } from "@/components/Reviews/RevisionStatusBadge";
import { ReviewerVerdictIcon } from "@/components/Reviews/ReviewPeople";
import type {
  ReviewComment,
  ReviewRequestView,
} from "@/components/Notifications/types";
import Avatar from "@/ui/Avatar";
import ScrollArea from "@/ui/ScrollArea";
import Badge from "@/ui/Badge";
import Button from "@/ui/Button";
import SegmentedControl from "@/ui/SegmentedControl";
import Heading from "@/ui/Heading";
import BottomSheet from "@/ui/BottomSheet";
import Link from "@/ui/Link";
import Text from "@/ui/Text";
import Tooltip from "@/ui/Tooltip";
import { Popover } from "@/ui/Popover";
import { DropdownMenu, DropdownMenuItem } from "@/ui/DropdownMenu";
import useMediaQuery from "@/hooks/useMediaQuery";
import { SMALL_PHONE_QUERY } from "@/components/Layout/constants";
import ReviewerList from "./ReviewerList";
import ReviewPublishPanel from "./ReviewPublishPanel";
import { anchorLabel, CommentThread, type OwnComments } from "./ReviewRail";
import type { Reacting } from "./Reactions";
import { anchorCovers } from "./diffAnchors";
import { changeElement, commentDomId, flashComment } from "./highlight";
import type { ReviewEndpoints } from "./useReviewTarget";
import {
  anchorFieldLabel,
  commentsIn,
  commentThreads,
  isVerdictLine,
  reviewTodoSummary,
  threadHas,
  type ReviewHistory,
  type ThreadItem,
} from "./utils";
import {
  CommentCount,
  CommentPlusIcon,
  CommentBubble,
  DockSlot,
  ReviewSectionState,
  sameSpot,
  type SectionState,
} from "./ChangeCards";
import styles from "./ReviewScroll.module.scss";
import RetractVerdictMenu from "./RetractVerdictMenu";

const SUMMARY = "summary";
// On a phone, the revision's heading is a page of its own, before the changes.
const OVERVIEW = "overview";
const INTERACTIVE =
  'a, button, input, textarea, select, label, [role="button"], [role="menuitem"], [contenteditable="true"]';

const ACTIVE = ["draft", "pending-review", "approved", "changes-requested"];
// Where a verdict can be taken back: once it has moved the draft's status.
const RETRACTABLE = ["approved", "changes-requested"];

type Section = {
  key: string;
  label: string;
  anchor: ReviewAnchor | null;
  el: HTMLElement;
};
type CommentItem = Extract<ThreadItem, { kind: "comment" }>;
type Placed = { item: CommentItem; section: string; el: HTMLElement };
type Draft = {
  anchor: ReviewAnchor | null;
  section: string;
  requestChanges: boolean;
  // The thread it was started under, which holds still above it.
  under?: string;
};
type Mode = "full" | "mid" | "phone";
export type RibbonTools = {
  // The Summary's publish controls in a popover on the trigger, the bypass
  // checked when asked.
  publishPopover: (trigger: ReactNode, bypass: boolean) => ReactNode;
  // Opens them where you are, after an approval that asked to publish.
  continueToPublish: () => void;
  // Your standing verdict's menu, to edit or retract it from the bar.
  verdictMenu: ReactNode;
};
export type ReviewPopover = (
  trigger: ReactNode,
  opts?: {
    decisionOnOpen?: "approve" | "request-changes";
    side?: "top" | "bottom";
    // An approval that asks to publish continues here.
    onPublish?: () => void;
  },
) => ReactNode;

function sectionLabel(key: string): string {
  if (key.startsWith("env:")) return key.slice(4);
  if (key.startsWith("field:")) {
    return anchorFieldLabel({ type: "field", field: key.slice(6) });
  }
  if (key.startsWith("path:")) {
    return anchorFieldLabel({ type: "path", path: key.slice(5) });
  }
  return key;
}

function sectionAnchor(key: string): ReviewAnchor | null {
  if (key.startsWith("field:")) return { type: "field", field: key.slice(6) };
  if (key.startsWith("path:")) return { type: "path", path: key.slice(5) };
  return null;
}

function parseAnchor(raw: string | undefined): ReviewAnchor | null {
  if (!raw) return null;
  try {
    const parsed = reviewAnchorSchema.safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

// Calls `leave` once none of `els` is in view, after one has been.
function onceOutOfView(els: Element[], leave: () => void): () => void {
  const shown = new Map<Element, boolean>();
  let seen = false;
  const observer = new IntersectionObserver((entries) => {
    entries.forEach((e) => shown.set(e.target, e.isIntersecting));
    if ([...shown.values()].some(Boolean)) seen = true;
    else if (seen) leave();
  });
  els.forEach((el) => observer.observe(el));
  return () => observer.disconnect();
}

// Calls `leave` on a press outside `inside`. Menus opened from it draw outside
// it but still count as in it. The scrollbar's press lands on the root.
function onPressOutside(
  inside: (target: Element) => boolean,
  leave: () => void,
): () => void {
  const onDown = ({ target }: PointerEvent) => {
    if (!(target instanceof Element)) return;
    if (target === document.documentElement || inside(target)) return;
    if (target.closest("[data-radix-popper-content-wrapper]")) return;
    leave();
  };
  // Before the press redraws what it landed on.
  document.addEventListener("pointerdown", onDown, true);
  return () => document.removeEventListener("pointerdown", onDown, true);
}

function prefersReducedMotion(): boolean {
  return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

function scrollParent(el: HTMLElement): HTMLElement | null {
  for (let at = el.parentElement; at; at = at.parentElement) {
    const { overflowY } = getComputedStyle(at);
    if (
      (overflowY === "auto" || overflowY === "scroll") &&
      at.scrollHeight > at.clientHeight
    ) {
      return at;
    }
  }
  return null;
}

// The changes as the page draws them, in page order: the sections the cards
// mark, else each top-level block a reviewer reads as one change. Unchanged
// environments opened for context aren't changes.
function useReviewSections(root: RefObject<HTMLElement | null>): Section[] {
  const [sections, setSections] = useState<Section[]>([]);
  useEffect(() => {
    const el = root.current;
    if (!el) return;
    let frame = 0;
    const read = () => {
      frame = 0;
      const marked = [
        ...el.querySelectorAll<HTMLElement>("[data-review-section]"),
      ];
      const found = marked.length
        ? marked
        : [...el.querySelectorAll<HTMLElement>("[data-review-target]")].filter(
            (t) => {
              const outer = t.parentElement?.closest("[data-review-target]");
              return (
                (!outer || !el.contains(outer)) &&
                !t.closest("[data-review-unchanged]") &&
                t.getClientRects().length > 0
              );
            },
          );
      const next = found.map((t): Section => {
        const key = t.dataset.reviewSection ?? t.dataset.reviewTarget ?? "";
        return {
          key,
          label: t.dataset.reviewLabel ?? sectionLabel(key),
          anchor: parseAnchor(t.dataset.reviewAnchor) ?? sectionAnchor(key),
          el: t,
        };
      });
      setSections((prev) =>
        prev.length === next.length &&
        prev.every((s, i) => s.el === next[i].el && s.label === next[i].label)
          ? prev
          : next,
      );
    };
    const schedule = () => {
      if (!frame) frame = requestAnimationFrame(read);
    };
    read();
    const observer = new MutationObserver(schedule);
    observer.observe(el, {
      childList: true,
      subtree: true,
      attributeFilter: ["data-review-label"],
    });
    return () => {
      observer.disconnect();
      cancelAnimationFrame(frame);
    };
  }, [root]);
  return sections;
}

export const PHONE_QUERY = "(max-width: 767px)";

// The phone's layout goes by the window, as the app's own does, so a panel
// docking or floating beside the review never takes its comments away. Wider,
// the outline goes first, when the review's own width can't hold it.
function useMode(root: RefObject<HTMLElement | null>): Mode {
  const phone = useMediaQuery(PHONE_QUERY);
  const [wide, setWide] = useState(true);
  useEffect(() => {
    const el = root.current;
    if (!el) return;
    const observer = new ResizeObserver(([entry]) => {
      setWide(entry.contentRect.width >= 1060);
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, [root]);
  return phone ? "phone" : wide ? "full" : "mid";
}

// "Rule 2", as the outline numbers it, for a thread on a rule.
function ruleNo(
  sections: Section[],
  key: string,
  anchor: ReviewAnchor | null,
): string | null {
  if (anchor?.type !== "rule") return null;
  const label = sections.find((s) => s.key === key)?.label;
  return label?.match(/^Rule \d+/)?.[0] ?? null;
}

function placeOf(
  c: ReviewComment,
  sections: Section[],
): { section: string; el: HTMLElement } | null {
  const anchor = c.anchor;
  if (!anchor || anchor.type === "comment" || c.anchorMissing) return null;
  const el =
    changeElement(anchor) ??
    (anchor.type === "rule"
      ? document.querySelector<HTMLElement>(
          `[data-review-target="${CSS.escape(`env:${anchor.env}`)}"]`,
        )
      : null);
  if (!el) return null;
  const section = sections.find((s) => s.el === el || s.el.contains(el));
  return section ? { section: section.key, el } : null;
}

// A change in the outline: changes requested on it, else comments on it,
// else a dot.
function SectionGlyph({
  commented,
  flagged,
  current,
}: {
  commented: boolean;
  flagged: boolean;
  current: boolean;
}) {
  if (flagged) {
    return (
      <span
        className={clsx(styles.glyph, styles.glyphChanges)}
        aria-label="Changes requested"
      >
        {revisionStatusIcon("changes-requested")}
      </span>
    );
  }
  if (commented) {
    return (
      <span
        className={clsx(styles.glyph, current && styles.glyphCurrent)}
        aria-label="Has comments"
      >
        <PiChatCircle size={14} />
      </span>
    );
  }
  return (
    <span className={styles.glyph}>
      <span className={clsx(styles.dot, current && styles.dotCurrent)} />
    </span>
  );
}

function isVerdictOf(
  c: ReviewComment,
  v: ReviewRequestView["verdicts"][number],
) {
  return (
    c.author?.id === v.userId &&
    c.decision ===
      (v.decision === "approved" ? "approve" : "request-changes") &&
    !c.resolved
  );
}

// What a thread is about, e.g. "Rule 2: Experiment".
function threadLabel(
  c: ReviewComment,
  changes: ReviewRequestView["changes"],
  rule: string | null,
): string | null {
  const about = anchorLabel(c, changes);
  return about && rule ? `${rule}: ${about}` : about;
}

// A thread in one line: who, what about, how it starts, how many.
function ThreadLine({
  placed: { item },
  label,
  open = false,
  byline = false,
}: {
  placed: Placed;
  label: string | null;
  open?: boolean;
  byline?: boolean;
}) {
  const c = item.comment;
  return (
    <>
      {!open &&
        (c.deleted ? (
          <Avatar size="sm" variant="soft" color="gray">
            <PiTrash />
          </Avatar>
        ) : (
          <UserAvatar name={c.author?.name ?? ""} size="sm" variant="soft" />
        ))}
      {label && <span className={styles.threadAnchor}>{label}</span>}
      <span
        className={clsx(
          styles.threadSnippet,
          open && styles.threadSnippetHidden,
        )}
      >
        {byline && label && <span className={styles.threadSep}>–</span>}
        {c.deleted ? "Comment deleted" : c.text}
      </span>
      {!open &&
        c.decision === "request-changes" &&
        !c.resolved &&
        !item.withdrawn &&
        !item.superseded && (
          <span className={clsx(styles.glyph, styles.glyphChanges)}>
            {revisionStatusIcon("changes-requested")}
          </span>
        )}
      {!open && (
        <span className={styles.threadCount}>
          <CommentCount count={commentsIn([item])} />
        </span>
      )}
    </>
  );
}

// What a thread's verdict came to, at the top of its card.
function VerdictState({
  comment: c,
  withdrawn,
  superseded,
  stale,
  onResolve = null,
}: {
  comment: ReviewComment;
  withdrawn: boolean;
  superseded: boolean;
  stale: boolean;
  // Its author can mark the change request addressed from its icon.
  onResolve?: (() => void) | null;
}) {
  const approved = c.decision === "approve";
  const done = withdrawn || c.resolved || superseded;
  const label = withdrawn
    ? "Retracted"
    : c.resolved
      ? "Change request resolved"
      : stale
        ? approved
          ? "Approved an earlier version"
          : "Requested changes on an earlier version"
        : superseded
          ? "Superseded by a later review"
          : approved
            ? "Approved"
            : "Changes requested";
  const icon = (
    <span className={styles.verdictIcon}>
      {revisionStatusIcon(approved ? "approved" : "changes-requested")}
    </span>
  );
  const className = clsx(
    styles.verdictState,
    done
      ? styles.verdictDone
      : approved
        ? styles.verdictApproved
        : styles.verdictChanges,
  );
  if (onResolve && !done) {
    return (
      <button
        type="button"
        className={clsx(className, styles.verdictResolve)}
        onClick={onResolve}
      >
        <span className={styles.verdictResolveLabel}>Resolve</span>
        <span className={styles.verdictResolveNow}>{icon}</span>
        <span className={styles.verdictResolveThen}>
          <PiCheckBold />
        </span>
      </button>
    );
  }
  // Just the icon, its wording on hover, so a long label keeps the line.
  return (
    <Tooltip content={label}>
      <span className={className} aria-label={label}>
        {icon}
      </span>
    </Tooltip>
  );
}

const openLabel = (count: number) =>
  count === 1 ? "Open comment" : `Open ${count} comments`;

// One comment thread beside the line it's about: one line until it's opened
// or its change is the one under review.
function RailThread({
  placed,
  view,
  own,
  open,
  active = false,
  rule,
  onOpen,
  onReply,
  canReply,
  reacting,
  onNewThread = null,
}: {
  placed: Placed;
  view: ReviewRequestView;
  own: OwnComments;
  open: boolean;
  active?: boolean;
  rule: string | null;
  reacting: Reacting | null;
  onOpen: () => void;
  onReply: (parentId: string, text: string) => Promise<void>;
  canReply: boolean;
  // Starts another thread where this one is.
  onNewThread?: (() => void) | null;
}) {
  const { item } = placed;
  const c = item.comment;
  const label = threadLabel(c, view.changes, rule);
  // Open, the header names what the thread is about. Its verdict, and what
  // you can do about it, sit there too, or on the author's line without one.
  const headless = open && !label;
  const verdict =
    c.decision !== "comment" ? (
      <VerdictState
        comment={c}
        withdrawn={item.withdrawn}
        superseded={item.superseded}
        stale={item.stale}
        onResolve={
          own.canResolve(c) && !item.withdrawn && !item.superseded
            ? () => own.onResolve(c.id)
            : null
        }
      />
    ) : null;
  // A standing verdict carries its color: red for changes, green for
  // approval. Open with replies, only its comment does, so they aren't part
  // of it.
  const standing = !c.resolved && !item.withdrawn && !item.superseded;
  const changes = standing && c.decision === "request-changes";
  const approval = standing && c.decision === "approve";
  const layered = (changes || approval) && open && item.replies.length > 0;
  return (
    <div
      className={clsx(
        styles.thread,
        open && styles.threadOpen,
        active && styles.threadActive,
        changes && styles.threadChanges,
        approval && styles.threadApproved,
        headless && styles.threadHeadless,
        layered && styles.threadLayered,
      )}
      data-thread
    >
      {/* Opens on its own while you're on its change; a click opens it now. */}
      {!headless &&
        (open ? (
          <div className={clsx(styles.threadHead, styles.threadHeadOpen)}>
            <ThreadLine placed={placed} label={label} open />
            {verdict}
          </div>
        ) : (
          <button
            type="button"
            className={styles.threadHead}
            aria-expanded={false}
            onClick={onOpen}
          >
            <ThreadLine placed={placed} label={label} />
          </button>
        ))}
      <div className={clsx(styles.reveal, open && styles.revealOpen)}>
        <div>
          <div className={styles.threadBody}>
            <CommentThread
              item={item}
              canReply={canReply}
              onReply={onReply}
              own={own}
              reacting={reacting}
              aside={headless ? verdict : null}
              after={
                onNewThread && (
                  <div className={styles.newThread}>
                    <Link
                      size="sm"
                      weight="medium"
                      onClick={(e) => {
                        // Not a click on the card, which goes to its line.
                        e.stopPropagation();
                        onNewThread();
                      }}
                    >
                      <Flex as="span" align="center" gap="1">
                        <PiPlus />
                        New comment
                      </Flex>
                    </Link>
                  </div>
                )
              }
            />
          </div>
        </div>
      </div>
    </div>
  );
}

function DraftCard({
  draft,
  view,
  placed,
  rule,
  bare = false,
  canRequestChanges,
  onMode,
  onCancel,
  onPost,
}: {
  draft: Draft;
  canRequestChanges: boolean;
  onMode: (requestChanges: boolean) => void;
  view: ReviewRequestView;
  rule: string | null;
  // Inside the sheet, which is its frame already.
  bare?: boolean;
  // Focus waits until the card sits beside its line, so focusing it doesn't
  // scroll the page to where it was first drawn.
  placed: boolean;
  onCancel: () => void;
  onPost: (text: string) => Promise<void>;
}) {
  const box = useRef<HTMLDivElement>(null);
  // Left untouched, it closes when you click elsewhere.
  const written = useRef(false);
  useEffect(() => {
    if (bare) return;
    return onPressOutside(
      (target) => written.current || !!box.current?.contains(target),
      onCancel,
    );
  }, [bare, onCancel]);
  useEffect(() => {
    if (!placed) return;
    box.current
      ?.querySelector<HTMLElement>("[contenteditable='true'], textarea")
      ?.focus({ preventScroll: true });
  }, [placed]);
  const label = threadLabel(
    {
      id: "draft",
      author: null,
      text: "",
      dateCreated: "",
      anchor: draft.anchor,
      decision: "comment",
      resolved: false,
      anchorMissing: false,
      deleted: false,
    },
    view.changes,
    rule,
  );
  return (
    <div
      ref={box}
      className={
        bare
          ? undefined
          : clsx(
              styles.thread,
              styles.threadOpen,
              styles.threadActive,
              styles.railItemNew,
              styles.draft,
            )
      }
    >
      {label && <div className={styles.draftLabel}>{label}</div>}
      {canRequestChanges && (
        <div
          className={styles.draftMode}
          data-mode={draft.requestChanges ? "changes" : "comment"}
        >
          <SegmentedControl
            size="normal"
            aria-label="Kind of comment"
            value={draft.requestChanges ? "changes" : "comment"}
            setValue={(v) => onMode(v === "changes")}
            options={[
              {
                value: "changes",
                label: (
                  <>
                    {revisionStatusIcon("changes-requested")}
                    Request changes
                  </>
                ),
              },
              {
                value: "comment",
                label: (
                  <>
                    <PiChatCircle />
                    Comment
                  </>
                ),
              },
            ]}
          />
        </div>
      )}
      <CommentComposer
        mentions
        compact
        cta={draft.requestChanges ? "Request changes" : "Comment"}
        placeholder={
          draft.requestChanges ? "What needs to change…" : "Leave a comment…"
        }
        onCancel={onCancel}
        onSubmit={onPost}
        onChange={(text) => {
          written.current = text.trim().length > 0;
        }}
      />
    </div>
  );
}

// Lays the rail's cards beside what they're about. The one in focus sits
// level with its line; the rest give way above and below it.
function useRailLayout({
  rail,
  ids,
  anchors,
  focusId,
  focusTop,
}: {
  rail: RefObject<HTMLDivElement | null>;
  ids: string[];
  anchors: Map<string, HTMLElement>;
  focusId: string | null;
  // Where the one in focus sits, when not level with its line.
  focusTop: number | null;
}) {
  const cards = useRef(new Map<string, HTMLDivElement>());
  const [layout, setLayout] = useState<{
    tops: Record<string, number>;
    height: number;
    ready: boolean;
  }>({ tops: {}, height: 0, ready: false });
  const state = useRef({ ids, anchors, focusId, focusTop });

  const relayout = useCallback(() => {
    const el = rail.current;
    if (!el) return;
    const { ids, anchors, focusId, focusTop } = state.current;
    const base = el.getBoundingClientRect().top;
    const GAP = 8;
    const rows = ids
      .map((id) => {
        const anchor = anchors.get(id);
        const line = anchor ? anchor.getBoundingClientRect().top - base : 0;
        return {
          id,
          line,
          // In line order still, wherever the one in focus is held.
          want: id === focusId && focusTop !== null ? focusTop : line,
          h: cards.current.get(id)?.offsetHeight ?? 0,
        };
      })
      .sort((a, b) => a.line - b.line);
    const tops: number[] = rows.map((r) => r.want);
    const pivot = Math.max(
      0,
      rows.findIndex((r) => r.id === focusId),
    );
    for (let i = pivot + 1; i < rows.length; i++) {
      tops[i] = Math.max(rows[i].want, tops[i - 1] + rows[i - 1].h + GAP);
    }
    for (let i = pivot - 1; i >= 0; i--) {
      tops[i] = Math.min(rows[i].want, tops[i + 1] - rows[i].h - GAP);
    }
    // Nothing above the first line anything is anchored to, so what sits
    // over the heading stays clear: those that would be give way downward,
    // and only as far as they must.
    const first = Math.max(0, rows[0]?.line ?? 0);
    for (let i = 0; i < rows.length; i++) {
      const floor = i ? tops[i - 1] + rows[i - 1].h + GAP : first;
      if (tops[i] < floor) tops[i] = floor;
    }
    const next = {
      tops: Object.fromEntries(rows.map((r, i) => [r.id, Math.round(tops[i])])),
      height: rows.length
        ? Math.round(tops[rows.length - 1] + rows[rows.length - 1].h)
        : 0,
      ready: true,
    };
    setLayout((prev) =>
      prev.ready &&
      prev.height === next.height &&
      rows.every((r) => prev.tops[r.id] === next.tops[r.id]) &&
      Object.keys(prev.tops).length === rows.length
        ? prev
        : next,
    );
  }, [rail]);

  const observer = useRef<ResizeObserver | null>(null);
  useEffect(() => {
    let frame = 0;
    const schedule = () => {
      if (!frame) {
        frame = requestAnimationFrame(() => {
          frame = 0;
          relayout();
        });
      }
    };
    observer.current = new ResizeObserver(schedule);
    const grid = rail.current?.parentElement;
    if (grid) observer.current.observe(grid);
    cards.current.forEach((c) => observer.current?.observe(c));
    window.addEventListener("resize", schedule);
    return () => {
      observer.current?.disconnect();
      observer.current = null;
      window.removeEventListener("resize", schedule);
      cancelAnimationFrame(frame);
    };
  }, [rail, relayout]);

  const idKey = ids.join("|");
  useLayoutEffect(() => {
    state.current = { ids, anchors, focusId, focusTop };
    // The rail comes and goes with its comments; watch its grid while it's here.
    const grid = rail.current?.parentElement;
    if (grid) observer.current?.observe(grid);
    relayout();
    // ids is new each render; its key says when it changed.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [relayout, idKey, focusId, focusTop, anchors]);

  const cardRef = useCallback(
    (id: string) => (node: HTMLDivElement | null) => {
      const prev = cards.current.get(id);
      if (prev && prev !== node) observer.current?.unobserve(prev);
      if (node) {
        cards.current.set(id, node);
        observer.current?.observe(node);
      } else {
        cards.current.delete(id);
      }
    },
    [],
  );
  return { layout, cardRef };
}

// The publish panel's to-do rows as a checklist, with how many are met.
function PublishChecklist({ children }: { children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const [counts, setCounts] = useState({ met: 0, total: 0 });
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    let frame = 0;
    const read = () => {
      frame = 0;
      const rows = [...el.querySelectorAll<HTMLElement>("[data-publish-todo]")];
      const met = rows.filter((r) => r.dataset.met === "1").length;
      // Checks sort done, then cautions, then owed, above the controls: the
      // wrappers around them step aside (see .publishCard) so CSS can order
      // them. The last one is ruled off from the controls.
      const checks = [
        ...el.querySelectorAll<HTMLElement>(
          "[data-publish-todo], [data-publish-check]",
        ),
      ];
      el.querySelectorAll("[data-check-path], [data-last-check]").forEach(
        (n) => {
          n.removeAttribute("data-check-path");
          n.removeAttribute("data-last-check");
        },
      );
      checks.forEach((check) => {
        for (let p = check.parentElement; p && p !== el; p = p.parentElement) {
          p.setAttribute("data-check-path", "");
        }
      });
      const rank = (c: HTMLElement) =>
        c.dataset.met === "1" || c.dataset.publishCheck === "done"
          ? 1
          : c.dataset.publishCheck === "caution"
            ? 2
            : 3;
      const last = checks.reduce<HTMLElement | null>(
        (prev, c) => (!prev || rank(c) >= rank(prev) ? c : prev),
        null,
      );
      const controls = [...el.querySelectorAll("button, input")].some(
        (c) => !checks.some((k) => k.contains(c)),
      );
      if (last && controls) last.setAttribute("data-last-check", "");
      setCounts((prev) =>
        prev.met === met && prev.total === rows.length
          ? prev
          : { met, total: rows.length },
      );
    };
    const schedule = () => {
      if (!frame) frame = requestAnimationFrame(read);
    };
    schedule();
    const observer = new MutationObserver(schedule);
    observer.observe(el, {
      childList: true,
      subtree: true,
      attributeFilter: ["data-met"],
    });
    return () => {
      observer.disconnect();
      cancelAnimationFrame(frame);
    };
  }, []);
  return (
    <div ref={ref} className={clsx(styles.card, styles.publishCard)}>
      <Flex align="center" gap="3" wrap="wrap" className={styles.cardHead}>
        <Heading as="h4" size="sm" mb="0">
          Publish
        </Heading>
        {counts.total > 0 && (
          <Text size="md" color="text-low" ml="auto">
            {counts.met} of {counts.total} checks met
          </Text>
        )}
      </Flex>
      {children}
    </div>
  );
}

// Opens the review form with Approve chosen, wherever it's offered.
// Filled only until you've given a verdict.
function approveButton(short = false, outline = false) {
  return (
    <Button
      variant={outline ? "outline" : "solid"}
      color="green"
      icon={revisionStatusIcon("approved")}
      className={short ? undefined : styles.approveButton}
    >
      {short ? "Approve" : "Approve…"}
    </Button>
  );
}

// Your standing verdict, with a menu to edit or take it back.
function ChosenVerdict({
  verdict,
  onRetract,
  onEdit,
  short,
  side,
}: {
  verdict: "approved" | "changes-requested";
  onRetract: () => Promise<void>;
  onEdit?: () => void;
  short?: boolean;
  side?: "top" | "bottom";
}) {
  const approved = verdict === "approved";
  const color = approved ? "green" : "red";
  const label = approved
    ? "Approved"
    : short
      ? "Requested"
      : "Changes requested";
  return (
    <DropdownMenu
      variant="soft"
      menuSide={side}
      menuPlacement="end"
      trigger={
        <Button
          size="md"
          variant="outline"
          color={color}
          className={styles.chosenVerdict}
          icon={revisionStatusIcon(verdict)}
        >
          <Flex as="span" align="center" gap="1">
            {label}
            <PiCaretDown aria-hidden />
          </Flex>
          <span className={styles.chosenMark} aria-hidden>
            <PiCheckFatFill />
          </span>
        </Button>
      }
    >
      {onEdit && (
        <DropdownMenuItem onClick={onEdit}>Edit my review</DropdownMenuItem>
      )}
      <DropdownMenuItem keepOpenWhileLoading onClick={onRetract}>
        {approved ? "Retract approval" : "Retract change request"}
      </DropdownMenuItem>
    </DropdownMenu>
  );
}

// Request changes and Approve. The one you chose wears a check and opens a
// menu to edit or take it back.
function ReviewDecisions({
  myVerdict,
  reviewPopover,
  onRetract,
  onEdit,
  short,
  side,
}: {
  myVerdict: string | null;
  reviewPopover: ReviewPopover;
  onRetract: () => Promise<void>;
  onEdit?: () => void;
  short?: boolean;
  side?: "top" | "bottom";
}) {
  const chosen = (verdict: "approved" | "changes-requested") => (
    <ChosenVerdict
      verdict={verdict}
      onRetract={onRetract}
      onEdit={onEdit}
      short={short}
      side={side}
    />
  );
  return (
    <>
      {myVerdict === "changes-requested"
        ? chosen("changes-requested")
        : reviewPopover(
            <Button
              size="md"
              variant="outline"
              color="red"
              icon={revisionStatusIcon("changes-requested")}
            >
              {short ? "Request" : "Request changes…"}
            </Button>,
            { decisionOnOpen: "request-changes", side },
          )}
      {myVerdict === "approved"
        ? chosen("approved")
        : reviewPopover(approveButton(short, myVerdict !== null), {
            decisionOnOpen: "approve",
            side,
          })}
    </>
  );
}

// Hands a host's render prop a callback that touches refs only when called.
function Slot<A>({
  render,
  with: arg,
}: {
  render: (arg: A) => ReactNode;
  with: A;
}) {
  return <>{render(arg)}</>;
}

export default function ReviewScroll({
  view,
  endpoints,
  refresh,
  history,
  stickyTop,
  heading,
  ribbonActions,
  copyAs,
  versions,
  notices,
  changes,
  reviewPopover,
  canReview,
  publishBlockedReason,
  linkedComment,
  about,
  notice,
}: {
  view: ReviewRequestView;
  endpoints: ReviewEndpoints;
  refresh: () => Promise<void>;
  history: ReviewHistory;
  stickyTop?: number;
  // Given whether to name who else wrote it, which the outline does when
  // shown, and the way to comment on the revision as a whole, to place.
  heading: (people: boolean, comment: ReactNode) => ReactNode;
  ribbonActions: (tools: RibbonTools) => ReactNode;
  // Copies the changes; beside their label, not on the ribbon.
  copyAs?: ReactNode;
  // The versions compared, e.g. "v1 → v3", across from the changes' label.
  versions?: string | null;
  notices: ReactNode;
  // The changes, given what a card's comment button should open.
  changes: (
    onComment: (anchor: ReviewAnchor, threads?: string[]) => void,
  ) => ReactNode;
  reviewPopover: ReviewPopover;
  canReview: boolean;
  publishBlockedReason?: string;
  linkedComment: string | null;
  // The revision in brief, atop the outline.
  about?: ReactNode;
  // What's asked of you, across the top of the heading's box, above what
  // the comments beside the heading line up with.
  notice?: ReactNode;
}) {
  const { apiCall } = useAuth();
  const { userId } = useUser();
  const layoutRef = useRef<HTMLDivElement>(null);
  const ribbonRef = useRef<HTMLDivElement>(null);
  const changesRef = useRef<HTMLDivElement>(null);
  const summaryRef = useRef<HTMLDivElement>(null);
  const railRef = useRef<HTMLDivElement>(null);
  const [headingEl, setHeadingEl] = useState<HTMLDivElement | null>(null);
  // Where the pinned header and the action bar end.
  const pinProbe = useRef<HTMLDivElement>(null);
  const sections = useReviewSections(changesRef);
  const mode = useMode(layoutRef);
  const inline = mode === "phone";
  // The page you start on: the overview on a phone, else the first change.
  const firstPage = inline ? OVERVIEW : (sections[0]?.key ?? SUMMARY);
  // Open for review. A closed revision only shows its changes: no actions or
  // bar to page through them, and no page marked as the one under review.
  const active = ACTIVE.includes(view.status);

  const [current, setCurrent] = useState<string>(SUMMARY);
  // Still up at the heading, before the first change has scrolled into place.
  const [atHeading, setAtHeading] = useState(true);
  // A jump's own smooth scroll doesn't move the current change on the way.
  const lock = useRef(false);
  const lockTimer = useRef(0);
  const [ribbonH, setRibbonH] = useState(0);
  // The bar's actions end where the revision's content does.
  const [actionsEnd, setActionsEnd] = useState<number | null>(null);
  // The comment column's header sits in the bar, right above the column.
  const railColRef = useRef<HTMLDivElement>(null);
  const [railBox, setRailBox] = useState<{ end: number; width: number } | null>(
    null,
  );
  useEffect(() => {
    const el = ribbonRef.current;
    const col = railColRef.current;
    if (!el || !headingEl || !col) return;
    const observer = new ResizeObserver(() => {
      const bar = el.getBoundingClientRect();
      const rail = col.getBoundingClientRect();
      setRibbonH(el.offsetHeight);
      setActionsEnd(bar.right - headingEl.getBoundingClientRect().right);
      setRailBox({ end: bar.right - rail.right, width: rail.width });
    });
    observer.observe(el);
    observer.observe(headingEl);
    observer.observe(col);
    return () => observer.disconnect();
  }, [headingEl]);

  // The change under review: the last one whose top has passed a line a
  // third of the way down the visible page.
  useEffect(() => {
    const update = () => {
      if (lock.current) return;
      const pin = pinProbe.current?.getBoundingClientRect().top ?? 0;
      const line = pin + (window.innerHeight - pin) * 0.3;
      const scroller = changesRef.current
        ? scrollParent(changesRef.current)
        : null;
      const atBottom = scroller
        ? scroller.scrollTop + scroller.clientHeight >=
          scroller.scrollHeight - 4
        : window.innerHeight + window.scrollY >=
          document.documentElement.scrollHeight - 4;
      let next = firstPage;
      let reached = false;
      sections.forEach((s) => {
        if (s.el.getBoundingClientRect().top <= line) {
          next = s.key;
          reached = true;
        }
      });
      setAtHeading(!reached);
      // Wider, the Summary is never the page under review: past the changes,
      // or at the bottom, the last one is. On a phone it's a page of its own.
      const last = sections[sections.length - 1];
      const summaryTop = summaryRef.current?.getBoundingClientRect().top;
      if (inline) {
        if (
          (summaryTop !== undefined && summaryTop <= line) ||
          (atBottom && window.scrollY > 0)
        ) {
          next = SUMMARY;
        }
      } else if (last && atBottom && window.scrollY > 0) {
        next = last.key;
      }
      setCurrent(next);
    };
    update();
    window.addEventListener("scroll", update, { capture: true, passive: true });
    window.addEventListener("resize", update);
    return () => {
      window.removeEventListener("scroll", update, { capture: true });
      window.removeEventListener("resize", update);
    };
  }, [sections, inline, firstPage]);

  // Pointing at another page stands it in for the current one, its actions
  // and all, until the pointer leaves; using it makes it current. Picking a
  // page holds this off until the pointer itself moves, so the page a scroll
  // ends under doesn't take over. On a phone, the bar carries the comment
  // sheet, so it stays put.
  const [sheetOpen, setSheetOpen] = useState(!!linkedComment);
  const contentRef = useRef<HTMLDivElement>(null);
  const [preview, setPreview] = useState<string | null>(null);
  const pointer = useRef({ x: 0, y: 0 });
  const previewHeldAt = useRef<{ x: number; y: number } | null>(null);
  const holdPreview = () => {
    previewHeldAt.current = { ...pointer.current };
    setPreview(null);
  };
  useEffect(() => {
    const el = contentRef.current;
    if (!el || mode === "phone" || !active) {
      setPreview(null);
      return;
    }
    const pageOf = (t: EventTarget | null) => {
      if (!(t instanceof Node) || !el.contains(t)) return null;
      return sections.find((s) => s.el.contains(t))?.key ?? null;
    };
    const over = (e: PointerEvent) => {
      if (e.pointerType !== "mouse" || previewHeldAt.current) return;
      setPreview(pageOf(e.target));
    };
    const move = (e: PointerEvent) => {
      pointer.current = { x: e.clientX, y: e.clientY };
      const held = previewHeldAt.current;
      if (!held || e.pointerType !== "mouse") return;
      if (Math.hypot(e.clientX - held.x, e.clientY - held.y) < 4) return;
      previewHeldAt.current = null;
      setPreview(pageOf(e.target));
    };
    const leave = () => {
      previewHeldAt.current = null;
      setPreview(null);
    };
    el.addEventListener("pointerover", over);
    el.addEventListener("pointerleave", leave);
    window.addEventListener("pointermove", move, { passive: true });
    return () => {
      el.removeEventListener("pointerover", over);
      el.removeEventListener("pointerleave", leave);
      window.removeEventListener("pointermove", move);
    };
  }, [sections, mode, active]);
  const shown = preview ?? current;
  // At the summary its own conversation takes comments.
  const sheetShown = inline && sheetOpen && current !== SUMMARY;
  const commitShown = () => {
    if (shown === current) return;
    lockScroll();
    setCurrent(shown);
  };

  // A page's actions sit below it. The phone's bar (null) is pinned to the
  // window instead.
  const [dockSlot, setDockSlot] = useState<HTMLElement | null | undefined>();
  useLayoutEffect(() => {
    const page =
      mode === "phone"
        ? null
        : shown === SUMMARY
          ? summaryRef.current
          : sections.find((s) => s.key === shown)?.el;
    setDockSlot(
      page?.querySelector<HTMLElement>(":scope > [data-review-dock-slot]") ??
        null,
    );
  }, [sections, shown, mode]);

  const order = [
    ...(inline ? [OVERVIEW] : []),
    ...sections.map((s) => s.key),
    SUMMARY,
  ];
  const index = order.indexOf(shown);

  const lockScroll = () => {
    holdPreview();
    lock.current = true;
    window.clearTimeout(lockTimer.current);
    lockTimer.current = window.setTimeout(() => {
      lock.current = false;
    }, 900);
  };
  // After an approval that asked to publish, the publish controls open from
  // the bar, or as a sheet on a phone.
  const [publishStep, setPublishStep] = useState(false);
  const continueToPublish = () => setPublishStep(true);
  const publishingPopover: ReviewPopover = (trigger, opts) =>
    reviewPopover(trigger, { ...opts, onPublish: continueToPublish });
  const publishChecklist = (
    panel: { bypassAsked?: number; publishPlaceholder?: boolean } = {},
  ) => (
    <PublishChecklist>
      <ReviewPublishPanel
        view={view}
        refreshView={refresh}
        reviewTodo={reviewTodoSummary(view)}
        publishBlockedReason={publishBlockedReason}
        {...panel}
      />
    </PublishChecklist>
  );
  // The Summary's publish controls, from the action bar.
  const [publishOpen, setPublishOpen] = useState(false);
  const smallPhone = useMediaQuery(SMALL_PHONE_QUERY);
  const publishPopover = (trigger: ReactNode, bypass: boolean) =>
    smallPhone ? (
      <BottomSheet
        open={publishOpen}
        onOpenChange={setPublishOpen}
        title="Publish"
        trigger={trigger}
      >
        <div className={styles.publishSheet}>
          {publishChecklist({ bypassAsked: bypass ? 1 : 0 })}
        </div>
      </BottomSheet>
    ) : (
      <Popover
        open={publishOpen}
        onOpenChange={setPublishOpen}
        side="bottom"
        align="end"
        showArrow={false}
        maxHeight="70vh"
        contentClassName={styles.publishPopover}
        contentStyle={{ padding: 0 }}
        trigger={trigger}
        content={publishChecklist({ bypassAsked: bypass ? 1 : 0 })}
      />
    );

  const go = (key: string) => {
    const el =
      key === SUMMARY
        ? summaryRef.current
        : key === OVERVIEW
          ? headingEl
          : sections.find((s) => s.key === key)?.el;
    if (!el) return;
    lockScroll();
    setCurrent(
      key === SUMMARY && !inline
        ? (sections[sections.length - 1]?.key ?? SUMMARY)
        : key,
    );
    scrollToEl(el);
  };
  const scrollToEl = (el: HTMLElement, buffer = 16) => {
    const pin = pinProbe.current?.getBoundingClientRect().top ?? 0;
    const delta = el.getBoundingClientRect().top - pin - buffer;
    if (Math.abs(delta) < 2) return;
    const scroller = scrollParent(el);
    const behavior = prefersReducedMotion() ? "auto" : "smooth";
    if (scroller) scroller.scrollBy({ top: delta, behavior });
    else window.scrollBy({ top: delta, behavior });
  };

  // Comments: beside their change if it's on the page, otherwise with the
  // conversation in the summary.
  const threads = useMemo(
    () => commentThreads({ view, history }),
    [view, history],
  );
  // General comments, and any whose line isn't on the page, sit level with
  // the revision's heading. A verdict is a thread even with nothing said, so
  // it can take replies; a retracted one with nothing said isn't.
  const placed = useMemo(() => {
    return threads.flatMap((item): Placed[] => {
      if (item.kind !== "comment") return [];
      const at = placeOf(item.comment, sections);
      if (at) return [{ item, ...at }];
      const c = item.comment;
      const shown =
        !!c.text ||
        c.deleted ||
        (c.decision !== "comment" && !item.withdrawn && !isVerdictLine(c));
      return shown && headingEl
        ? [{ item, section: firstPage, el: headingEl }]
        : [];
    });
  }, [threads, sections, headingEl, firstPage]);

  // Yours, while it stands: the dock shows it instead of offering it again.
  const myVerdict =
    view.verdicts.find((v) => v.userId === userId && !v.stale)?.decision ??
    null;
  const requesters = new Set(
    view.verdicts
      .filter((v) => !v.stale && v.decision === "changes-requested")
      .map((v) => v.userId),
  );
  // General threads sit at the heading; they aren't about any one change.
  const flagged = new Set(
    placed
      .filter(
        (p) =>
          p.el !== headingEl &&
          p.item.comment.decision === "request-changes" &&
          !p.item.comment.resolved &&
          !p.item.superseded &&
          requesters.has(p.item.comment.author?.id ?? ""),
      )
      .map((p) => p.section),
  );
  const commented = new Set(
    placed.filter((p) => p.el !== headingEl).map((p) => p.section),
  );

  // Threads open on their change. One you click stays open until you move
  // on to another change.
  const [openOverride, setOpenOverride] = useState<Record<string, true>>({});
  // The thread you're working in. It stays open, whatever page you're on,
  // until you press elsewhere, or its icon (else its line) has been in view
  // and leaves it.
  const [activeThread, setActiveThread] = useState<string | null>(null);
  const [hoveredThread, setHoveredThread] = useState<string | null>(null);
  useEffect(() => {
    if (!activeThread) return;
    const el =
      document.querySelector(
        `[data-comment-ids~="${CSS.escape(activeThread)}"]`,
      ) ?? placed.find((p) => p.item.comment.id === activeThread)?.el;
    if (!el) return;
    return onceOutOfView([el], () => setActiveThread(null));
  }, [activeThread, placed]);
  // General threads, at the heading, close once the changes scroll into place,
  // making room for those beside them. Opening one opens them all in their
  // place, closing the change's, until both the heading and the one opened
  // are out of view. The one opened holds still, in view, as the rest open
  // around it.
  const [generalFocus, setGeneralFocus] = useState<{
    id: string;
    top: number;
  } | null>(null);
  const generalShown = generalFocus !== null;
  useEffect(() => {
    if (!generalFocus || !headingEl) return;
    const card = document
      .getElementById(commentDomId(generalFocus.id))
      ?.closest("[data-rail-card]");
    return onceOutOfView([headingEl, ...(card ? [card] : [])], () =>
      setGeneralFocus(null),
    );
  }, [generalFocus, headingEl]);
  const inThread = activeThread !== null || generalShown;
  useEffect(() => {
    // A phone's threads are in its sheet, which closes on its own.
    if (!inThread || inline) return;
    return onPressOutside(
      (target) => {
        const rail = railRef.current;
        return (
          (target !== rail && !!rail?.contains(target)) ||
          // The icon of a line with threads moves you to one of them.
          !!target.closest("[data-comment-ids]")
        );
      },
      () => {
        setActiveThread(null);
        setGeneralFocus(null);
      },
    );
  }, [inThread, inline]);
  const [openedAt, setOpenedAt] = useState(current);
  if (openedAt !== current) {
    setOpenedAt(current);
    setOpenOverride({});
  }
  const isGeneral = (p: Placed) => p.el === headingEl && !inline;
  // A thread you're working in keeps its change's threads open around it,
  // and the page you've scrolled to closed, while its icon's in view.
  const working = placed.find((p) => p.item.comment.id === activeThread);
  const openSection =
    working && !isGeneral(working) ? working.section : current;
  const isOpen = (p: Placed) =>
    !!openOverride[p.item.comment.id] ||
    p.item.comment.id === activeThread ||
    (isGeneral(p)
      ? atHeading || generalShown
      : p.section === openSection && !generalShown) ||
    (!!linkedComment && threadHas(p.item, linkedComment));
  const openThread = (p: Placed) => {
    if (isGeneral(p)) {
      const id = p.item.comment.id;
      const railTop = railRef.current?.getBoundingClientRect().top ?? 0;
      const pin = pinProbe.current?.getBoundingClientRect().top ?? 0;
      setGeneralFocus({
        id,
        top: Math.max(layout.tops[id] ?? 0, pin - railTop + 8),
      });
      setOpenOverride({});
      return;
    }
    setGeneralFocus(null);
    setOpenOverride((o) => ({ ...o, [p.item.comment.id]: true }));
  };
  const [draft, setDraft] = useState<Draft | null>(null);
  const [allOpen, setAllOpen] = useState(false);
  const commentCount = commentsIn(placed.map((p) => p.item));

  const canRequestChanges = canReview && view.permissions.canRequestChanges;
  const post = async (
    text: string,
    anchor: ReviewAnchor | null,
    requestChanges = false,
  ) => {
    await apiCall(endpoints.commentUrl, {
      method: "POST",
      body: endpoints.commentBody(
        text,
        anchor,
        requestChanges && canRequestChanges,
      ),
    });
    await refresh();
  };
  // A verdict of yours can take words later, even if it had none.
  const mine = (c: ReviewComment) =>
    view.permissions.canComment &&
    (!!c.text || c.decision !== "comment") &&
    !isVerdictLine(c) &&
    c.author?.id === userId;
  const [editRequest, setEditRequest] = useState<{
    id: string;
    at: number;
  } | null>(null);
  const own: OwnComments = {
    canEdit: mine,
    canDelete: mine,
    onEdit: async (id, text) => {
      await apiCall(endpoints.ownCommentUrl(id), {
        method: "PUT",
        body: JSON.stringify({ comment: text }),
      });
      await refresh();
    },
    onDelete: async (id) => {
      await apiCall(endpoints.ownCommentUrl(id), { method: "DELETE" });
      await refresh();
    },
    canResolve: (c) =>
      c.author?.id === userId &&
      c.decision === "request-changes" &&
      !c.resolved &&
      !isVerdictLine(c) &&
      isInReviewCycle(view.status),
    onResolve: async (id) => {
      await apiCall(endpoints.resolveUrl(id), { method: "POST" });
      await refresh();
    },
    stands: (c) =>
      c.author?.id === userId &&
      c.decision !== "comment" &&
      !c.resolved &&
      !isVerdictLine(c) &&
      view.verdicts.some((v) => v.userId === userId && !v.stale),
    canRetract: RETRACTABLE.includes(view.status),
    onRetract: retractVerdict,
    editRequest,
  };
  async function retractVerdict() {
    await apiCall(`${endpoints.base}/undo-review`, { method: "POST" });
    await refresh();
  }
  const reply = (parentId: string, text: string) =>
    post(text, { type: "comment", id: parentId });
  const reacting: Reacting | null = view.permissions.canComment
    ? {
        userId: userId ?? null,
        onAdd: (id, char) =>
          post(char, { type: "comment", id, reaction: true }),
        onRemove: own.onDelete,
      }
    : null;

  // A deep link opens its thread, wherever it is, and brings it into view.
  const placedCount = placed.length;
  useEffect(() => {
    if (!linkedComment) return;
    const timer = window.setTimeout(() => flashComment(linkedComment), 450);
    return () => window.clearTimeout(timer);
  }, [linkedComment, placedCount]);

  const draftEl = draft
    ? ((draft.anchor ? changeElement(draft.anchor) : headingEl) ??
      sections.find((s) => s.key === draft.section)?.el ??
      null)
    : null;
  // Narrow, a thread whose line has its own comment icon needs no marker.
  const [bubbled, setBubbled] = useState<Set<string>>(new Set());
  useLayoutEffect(() => {
    const icons = inline
      ? [
          ...(contentRef.current?.querySelectorAll<HTMLElement>(
            "[data-comment-on]",
          ) ?? []),
        ]
      : [];
    const spots = icons.flatMap(
      (el) => parseAnchor(el.dataset.commentOn) ?? [],
    );
    // Icons that name the threads they show, as the raw diff's lines do.
    const shown = new Set(
      icons.flatMap((el) => el.dataset.commentIds?.split(" ") ?? []),
    );
    const ids = placed
      .filter((p) => {
        const at = p.item.comment.anchor;
        return (
          shown.has(p.item.comment.id) ||
          (!!at && spots.some((spot) => anchorCovers(spot, at)))
        );
      })
      .map((p) => p.item.comment.id);
    setBubbled((prev) =>
      ids.length === prev.size && ids.every((id) => prev.has(id))
        ? prev
        : new Set(ids),
    );
  }, [placed, sections, inline]);
  const unbubbled = inline
    ? placed.filter((p) => !bubbled.has(p.item.comment.id))
    : placed;
  // Narrow, threads on the same spot share one marker, with their count.
  // The revision's own threads have theirs beside its Comment button.
  const general = inline ? unbubbled.filter((p) => p.el === headingEl) : [];
  const marked = inline
    ? unbubbled.filter(
        (p, i) =>
          p.el !== headingEl && unbubbled.findIndex((q) => q.el === p.el) === i,
      )
    : unbubbled;
  const sharing = (p: Placed) => unbubbled.filter((q) => q.el === p.el);
  const markerCount = (p: Placed) => commentsIn(sharing(p).map((q) => q.item));
  const markerFilled = (p: Placed) =>
    sharing(p).some(({ item: { comment: c } }) =>
      [activeThread, hoveredThread].includes(c.id),
    );
  const generalCount = general[0] ? markerCount(general[0]) : 0;
  const railIds = [
    ...marked.map((p) => p.item.comment.id),
    // Narrow, a draft is written in the sheet.
    ...(draft && draftEl && !inline ? ["draft"] : []),
  ];
  // Level with the icon that shows the thread, else with its line.
  const railAnchors = useMemo(() => {
    const m = new Map<string, HTMLElement>(
      placed.map((p) => [
        p.item.comment.id,
        document.querySelector<HTMLElement>(
          `[data-comment-ids~="${CSS.escape(p.item.comment.id)}"]`,
        ) ?? p.el,
      ]),
    );
    if (draftEl) m.set("draft", draftEl);
    return m;
  }, [placed, draftEl]);
  const focusId =
    draft && draftEl
      ? draft.under && placed.some((p) => p.item.comment.id === draft.under)
        ? draft.under
        : "draft"
      : (generalFocus?.id ??
        working?.item.comment.id ??
        placed.find((p) => openOverride[p.item.comment.id])?.item.comment.id ??
        placed.find((p) => p.section === current && isGeneral(p) === atHeading)
          ?.item.comment.id ??
        placed.find((p) => p.section === current)?.item.comment.id ??
        null);
  const { layout, cardRef } = useRailLayout({
    rail: railRef,
    ids: railIds,
    anchors: railAnchors,
    focusId,
    focusTop: generalFocus?.id === focusId ? generalFocus.top : null,
  });
  // A card takes its place before it may glide, so it appears at its line
  // rather than sliding down from the rail's top.
  const [settled, setSettled] = useState<ReadonlySet<string>>(new Set());
  useEffect(() => {
    const ids = Object.keys(layout.tops);
    if (ids.length === settled.size && ids.every((id) => settled.has(id)))
      return;
    const frame = requestAnimationFrame(() => setSettled(new Set(ids)));
    return () => cancelAnimationFrame(frame);
  }, [layout.tops, settled]);
  const railItemClass = (id: string) =>
    clsx(
      styles.railItem,
      layout.tops[id] === undefined && styles.railItemUnplaced,
      !settled.has(id) && styles.railItemFresh,
    );
  const railItemStyle = (id: string) => ({
    transform: `translateY(${layout.tops[id] ?? 0}px)`,
  });

  const here = placed.filter((p) => p.section === shown);
  // At the Summary the verdicts share the phone's bar.
  const crowded = shown === SUMMARY && canReview;
  // Commenting is a reviewer's main move. For anyone else it's an icon in the
  // phone's bar, and off it at the Summary, which takes no comments itself.
  const quietComment = crowded || !canReview;
  const barComment =
    here.length > 0 ||
    (view.permissions.canComment && (canReview || shown !== SUMMARY));
  const reviewing = canReview && view.publish.requiresReview;
  // Each verdict that stands, with the thread it was given in, if any.
  const decisions = view.verdicts
    .filter((v) => !v.stale)
    .map((v) => ({
      verdict: v,
      thread: placed.find((p) => isVerdictOf(p.item.comment, v)),
    }));

  // Which change is under review. On a phone, the page you're on. Wider,
  // only while you're at it: pointing at it, or in its comments.
  const engaged =
    mode === "phone"
      ? shown
      : (preview ?? draft?.section ?? working?.section ?? null);
  useEffect(() => {
    // The Summary isn't a page you select.
    sections.forEach((s) =>
      s.el.setAttribute("data-review-dim", s.key === engaged ? "0" : "1"),
    );
  }, [sections, engaged]);
  // The page you're on, where a touch screen offers its lines for comment.
  useEffect(() => {
    sections.forEach((s) =>
      s.el.toggleAttribute("data-review-current", s.key === shown),
    );
  }, [sections, shown]);
  // Working in a thread makes its change the current one; a general thread,
  // at the heading, isn't about any one change.
  const focusThread = (p: Placed) => {
    setActiveThread(p.item.comment.id);
    if (p.section === current || isGeneral(p)) return;
    lockScroll();
    setCurrent(p.section);
  };
  // Brings the line a thread is about to the top, with room above it.
  const revealThread = (p: Placed) => {
    // General threads open where they are, wherever the page is.
    if (isGeneral(p)) {
      openThread(p);
      return;
    }
    lockScroll();
    scrollToEl(p.el, 56);
  };
  const jumpToThread = (p: Placed) => {
    openThread(p);
    focusThread(p);
    revealThread(p);
    if (inline) setSheetOpen(true);
  };
  // Your standing verdict's own comment, opened to edit in its thread.
  const myVerdictThread = decisions.find(
    (d) => d.verdict.userId === userId,
  )?.thread;
  const editMyReview =
    myVerdictThread && own.canEdit(myVerdictThread.item.comment)
      ? () => {
          jumpToThread(myVerdictThread);
          setEditRequest((r) => ({
            id: myVerdictThread.item.comment.id,
            at: (r?.at ?? 0) + 1,
          }));
        }
      : undefined;
  // As they sit down the page: the revision's own first, then by change.
  const pageOrder = [...placed].sort((a, b) =>
    a.el === b.el
      ? 0
      : a.el.compareDocumentPosition(b.el) & Node.DOCUMENT_POSITION_FOLLOWING
        ? -1
        : 1,
  );
  // A comment on the revision as a whole, beside its heading.
  const commentOnRevision = (requestChanges = false) => {
    // On a phone it's written in the overview's sheet.
    if (inline) {
      setSheetOpen(true);
      if (current !== OVERVIEW) go(OVERVIEW);
    }
    if (!view.permissions.canComment) return;
    setDraft({
      anchor: null,
      section: firstPage,
      requestChanges,
    });
  };
  const startComment = (requestChanges = false) => {
    // From the summary, one on the revision as a whole, at its top.
    if (current === SUMMARY || current === OVERVIEW) {
      commentOnRevision(requestChanges);
      if (!inline) {
        window.scrollTo({
          top: 0,
          behavior: prefersReducedMotion() ? "auto" : "smooth",
        });
      }
      return;
    }
    if (inline) setSheetOpen(true);
    if (!view.permissions.canComment) return;
    const key = current;
    setDraft({
      anchor: sections.find((s) => s.key === key)?.anchor ?? null,
      section: key,
      requestChanges,
    });
  };

  // A new thread on the line, beside it. From the line's icon, the page goes
  // to the line; from beside a thread on it, it's already in view.
  const startThread = (anchor: ReviewAnchor, under?: string) => {
    const at = changeElement(anchor);
    const section = sections.find(
      (s) => !!at && (s.el === at || s.el.contains(at)),
    );
    setDraft({
      anchor,
      section: section?.key ?? current,
      requestChanges: false,
      under,
    });
    if (section) {
      lockScroll();
      setCurrent(section.key);
    }
    if (at && !under) scrollToEl(at, 56);
    if (inline) setSheetOpen(true);
  };
  // The icon on a line with comments opens them, its own thread first, else
  // one inside it; on one without, it starts one.
  const commentOn = (anchor: ReviewAnchor, threads?: string[]) => {
    const thread = (test: (at: ReviewAnchor) => boolean) =>
      pageOrder.find(
        (p) => !!p.item.comment.anchor && test(p.item.comment.anchor),
      );
    const existing = threads
      ? pageOrder.find((p) => threads.includes(p.item.comment.id))
      : (thread((at) => sameSpot(at, anchor)) ??
        thread((at) => anchorCovers(anchor, at)));
    if (!existing) {
      startThread(anchor);
    } else if (inline) {
      jumpToThread(existing);
    } else {
      openThread(existing);
      focusThread(existing);
    }
  };
  // Another thread where this one is: on its line, or on the revision.
  const newThreadBeside = (p: Placed) => {
    const anchor = p.item.comment.anchor;
    if (isGeneral(p) || !anchor || anchor.type === "comment") {
      commentOnRevision(false);
    } else {
      startThread(anchor, p.item.comment.id);
    }
  };

  // A click on a page you're not on makes it current and goes to it. One on
  // a control, or the end of a text selection, makes it current where it is.
  const selectPage = (e: React.MouseEvent) => {
    const t = e.target;
    if (!active || !(t instanceof Element)) return;
    const key = sections.find((s) => s.el.contains(t))?.key;
    if (!key || key === current) return;
    // Off the phone, a page isn't somewhere to go: it's already in view.
    if (
      mode !== "phone" ||
      t.closest(INTERACTIVE) ||
      window.getSelection()?.toString()
    ) {
      lockScroll();
      setCurrent(key);
    } else {
      go(key);
    }
  };
  const setDraftMode = (requestChanges: boolean) =>
    setDraft((d) => d && { ...d, requestChanges });
  const draftCard = (d: Draft, ready: boolean, bare = false) => (
    <DraftCard
      bare={bare}
      draft={d}
      view={view}
      rule={ruleNo(sections, d.section, d.anchor)}
      placed={ready}
      canRequestChanges={canRequestChanges}
      onMode={setDraftMode}
      onCancel={() => setDraft(null)}
      onPost={async (text) => {
        await post(text, d.anchor, d.requestChanges);
        setDraft(null);
      }}
    />
  );
  const closeSheet = () => {
    setSheetOpen(false);
    setDraft(null);
    setActiveThread(null);
  };
  const toggleComments = () => {
    if (sheetShown) closeSheet();
    else startComment();
  };
  const placeDock = (dock: ReactNode) =>
    dockSlot ? createPortal(dock, dockSlot) : dock;

  const sectionState: SectionState = {
    index: (key) => sections.findIndex((s) => s.key === key),
    total: sections.length,
    flagged: (key) => flagged.has(key),
    pending: draft?.anchor ?? null,
    active: working?.item.comment.anchor ?? null,
    home: (id) =>
      placed.find((p) => p.item.comment.id === id && p.el !== headingEl)?.el ??
      null,
    activeId: activeThread,
    hoveredId: hoveredThread,
  };

  const changeCount = sections.length;

  const outlineItem = (s: Section, i: number) => (
    <button
      key={`${s.key}:${i}`}
      type="button"
      className={clsx(
        styles.outlineItem,
        current === s.key && styles.outlineItemCurrent,
      )}
      onClick={() => go(s.key)}
    >
      <SectionGlyph
        commented={commented.has(s.key)}
        flagged={flagged.has(s.key)}
        current={current === s.key}
      />
      <span className={styles.outlineLabel}>{s.label}</span>
    </button>
  );

  const pagerLabel =
    shown === SUMMARY || changeCount === 0 ? (
      <>Summary</>
    ) : changeCount === 1 ? (
      <>
        <b>1</b> change
      </>
    ) : (
      <>
        <span className={styles.pagerWord}>Change </span>
        <b>{sections.findIndex((s) => s.key === shown) + 1}</b> of {changeCount}
      </>
    );

  const sectionThreads = (list: Placed[]) =>
    list.map((p) => (
      <RailThread
        key={p.item.comment.id}
        placed={p}
        view={view}
        own={own}
        open={isOpen(p)}
        rule={ruleNo(sections, p.section, p.item.comment.anchor)}
        canReply={view.permissions.canComment}
        onReply={reply}
        onOpen={() => openThread(p)}
        reacting={reacting}
      />
    ));

  const verdictMenu =
    myVerdict === "approved" || myVerdict === "changes-requested" ? (
      <ChosenVerdict
        verdict={myVerdict}
        onRetract={retractVerdict}
        onEdit={editMyReview}
        short={inline}
      />
    ) : null;

  const publishSteps = publishChecklist();

  // On a phone, comments open in a sheet above the bar.
  const commentSheet = inline && (
    <div className={clsx(styles.sheetSlot, sheetShown && styles.sheetSlotOpen)}>
      <div>
        <div className={styles.sheet}>
          <Flex align="center" mb="2">
            <Text weight="semibold">
              {shown === SUMMARY || shown === OVERVIEW
                ? "Comments"
                : `Comments on ${
                    sections.find((s) => s.key === shown)?.label ??
                    "this change"
                  }`}
            </Text>
            <Box ml="auto">
              <Button variant="ghost" size="sm" onClick={closeSheet}>
                Close
              </Button>
            </Box>
          </Flex>
          <Flex direction="column" gap="2">
            {shown === SUMMARY ? null : (
              <>
                {sectionThreads(here)}
                {here.length === 0 && !draft && (
                  <Text size="sm" color="text-low">
                    {shown === OVERVIEW
                      ? "No comments yet."
                      : "No comments on this change yet."}
                  </Text>
                )}
              </>
            )}
            {draft &&
              draft.section === shown &&
              draftCard(draft, sheetShown, true)}
            {!draft && shown !== SUMMARY && view.permissions.canComment && (
              <Box>
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => startComment()}
                >
                  Add comment
                </Button>
              </Box>
            )}
          </Flex>
        </div>
      </div>
    </div>
  );
  return (
    <div
      ref={layoutRef}
      className={clsx(
        styles.layout,
        mode === "phone" && styles.phone,
        mode === "mid" && styles.noOutline,
      )}
      style={
        {
          "--review-sticky-top":
            stickyTop === undefined ? "var(--tabs-bottom)" : `${stickyTop}px`,
          ...(actionsEnd !== null && {
            "--review-actions-end": `${actionsEnd}px`,
          }),
          "--review-ribbon-h": `${ribbonH}px`,
        } as React.CSSProperties
      }
    >
      <div ref={pinProbe} className={styles.pinProbe} aria-hidden />
      <div ref={ribbonRef} className={styles.ribbon}>
        <Popover
          open={publishStep && active && !inline}
          onOpenChange={setPublishStep}
          anchorOnly
          side="bottom"
          align="end"
          showArrow={false}
          maxHeight="70vh"
          contentClassName={styles.publishPopover}
          contentStyle={{ padding: 0 }}
          trigger={
            <div className={styles.ribbonActions}>
              <Slot
                render={ribbonActions}
                with={{
                  publishPopover,
                  continueToPublish,
                  verdictMenu,
                }}
              />
            </div>
          }
          content={publishSteps}
        />
        {inline && (
          <BottomSheet
            open={publishStep && active}
            onOpenChange={setPublishStep}
            title="Publish"
          >
            <Flex align="center" gap="3" mb="3">
              <Box flexGrow="1">
                <Heading as="h5" size="sm" mb="0">
                  Publish
                </Heading>
              </Box>
              <Button onClick={() => setPublishStep(false)}>Done</Button>
            </Flex>
            {publishSteps}
          </BottomSheet>
        )}
        {/* Wide, over the comment column; narrow, after the actions. */}
        {(inline || railBox) && (
          <div
            className={clsx(
              styles.ribbonComments,
              inline && styles.ribbonCommentsInline,
            )}
            style={
              !inline && railBox
                ? { right: railBox.end, width: railBox.width }
                : undefined
            }
          >
            <Popover
              open={allOpen}
              onOpenChange={setAllOpen}
              side="bottom"
              align="end"
              showArrow={false}
              maxHeight={420}
              contentClassName={styles.allComments}
              trigger={
                <span className={styles.allCommentsTrigger}>
                  {inline ? (
                    <Tooltip content="All comments">
                      <IconButton
                        type="button"
                        size="2"
                        variant="ghost"
                        color="gray"
                        aria-label="All comments"
                        style={{ margin: 0 }}
                      >
                        <PiChatsCircle size={18} />
                      </IconButton>
                    </Tooltip>
                  ) : (
                    <Button
                      variant="ghost"
                      color="gray"
                      size="sm"
                      icon={<PiChatsCircle size={16} />}
                    >
                      {commentCount}{" "}
                      {commentCount === 1 ? "comment" : "comments"}
                    </Button>
                  )}
                </span>
              }
              content={
                pageOrder.length ? (
                  pageOrder.map((p) => (
                    <button
                      key={p.item.comment.id}
                      type="button"
                      className={styles.threadHead}
                      onClick={() => {
                        setAllOpen(false);
                        jumpToThread(p);
                      }}
                    >
                      <ThreadLine
                        placed={p}
                        label={p.item.comment.author?.name || null}
                        byline
                      />
                    </button>
                  ))
                ) : (
                  <Text as="div" size="sm" color="text-low">
                    No comments yet
                  </Text>
                )
              }
            />
          </div>
        )}
      </div>

      {mode === "full" && (
        <nav className={styles.outline} aria-label="Changes">
          <ScrollArea className={styles.about}>
            <div className={styles.aboutBody}>
              {about}
              <ReviewerList view={view} mutate={refresh} compact />
            </div>
          </ScrollArea>
          <div className={styles.outlineHead}>Changes</div>
          <ScrollArea className={styles.outlineScroll}>
            <div className={styles.outlineList}>
              {sections.map(outlineItem)}
              <Separator size="4" my="2" />
              <button
                type="button"
                className={clsx(
                  styles.outlineItem,
                  current === SUMMARY && styles.outlineItemCurrent,
                )}
                onClick={() => go(SUMMARY)}
              >
                <SectionGlyph
                  commented={false}
                  flagged={false}
                  current={current === SUMMARY}
                />
                <span className={styles.outlineLabel}>Summary</span>
              </button>
            </div>
          </ScrollArea>
        </nav>
      )}

      <div className={clsx(styles.main, inline && styles.mainRibbon)}>
        <div
          ref={contentRef}
          className={clsx(
            styles.content,
            !active && styles.noDock,
            active && mode !== "phone" && styles.pageActionRoom,
          )}
        >
          {notice && <div className={styles.headingNotice}>{notice}</div>}
          <div ref={setHeadingEl} className={styles.heading}>
            <div className={styles.headingMain}>
              {heading(
                mode !== "full",
                view.permissions.canComment || general.length > 0 ? (
                  <Flex align="center" gap="4">
                    {view.permissions.canComment && (
                      <Button
                        variant="outline"
                        size="md"
                        icon={<CommentPlusIcon />}
                        onClick={() => commentOnRevision()}
                      >
                        Comment…
                      </Button>
                    )}
                    {general.length > 0 && (
                      <span className={styles.generalBubble}>
                        <CommentBubble
                          shown
                          count={generalCount}
                          filled={markerFilled(general[0])}
                          aria-label={openLabel(generalCount)}
                          onClick={() => jumpToThread(general[0])}
                        />
                      </span>
                    )}
                  </Flex>
                ) : null,
              )}
            </div>
          </div>
          {decisions.length > 0 && (
            <Flex direction="column" gap="2" className={styles.general}>
              {decisions.map(({ verdict: v, thread }) => {
                const changes = v.decision === "changes-requested";
                const icon = (
                  <ReviewerVerdictIcon
                    status={v.decision}
                    name={v.name}
                    timestamp={v.dateCreated ?? undefined}
                  />
                );
                const text = (
                  <>
                    {/* One line of text, so it all sits on one baseline;
                        what they said follows, cut short. */}
                    <span className={styles.decisionLine}>
                      <span className={styles.decisionWho}>
                        <Text size="sm" whiteSpace="nowrap">
                          <Text
                            size="inherit"
                            weight="medium"
                            color="text-high"
                          >
                            {v.name}
                          </Text>{" "}
                          {changes ? "requested changes" : "approved"}
                          {v.dateCreated && (
                            <Text size="inherit" color="text-low">
                              {" "}
                              · {formatShortAgo(new Date(v.dateCreated))}
                            </Text>
                          )}
                        </Text>
                      </span>
                      {thread?.item.comment.text && (
                        <span className={styles.decisionComment}>
                          <Text size="sm" whiteSpace="nowrap">
                            {"\u00a0· "}
                            {thread.item.comment.text}
                          </Text>
                        </span>
                      )}
                    </span>
                    {thread && (
                      <PiCaretRightBold className={styles.decisionCaret} />
                    )}
                  </>
                );
                if (v.userId === userId && RETRACTABLE.includes(view.status)) {
                  return (
                    <div key={v.userId} className={styles.decisionBox}>
                      <Flex align="center" gap="2">
                        <RetractVerdictMenu
                          approved={!changes}
                          onRetract={retractVerdict}
                          onEdit={editMyReview}
                        >
                          {icon}
                        </RetractVerdictMenu>
                        {thread ? (
                          <button
                            type="button"
                            className={styles.decisionJump}
                            onClick={() => jumpToThread(thread)}
                          >
                            {text}
                          </button>
                        ) : (
                          text
                        )}
                      </Flex>
                    </div>
                  );
                }
                const row = (
                  <Flex align="center" gap="2">
                    {icon}
                    {text}
                  </Flex>
                );
                return thread ? (
                  <button
                    key={v.userId}
                    type="button"
                    className={styles.decisionBox}
                    onClick={() => jumpToThread(thread)}
                  >
                    {row}
                  </button>
                ) : (
                  <div key={v.userId} className={styles.decisionBox}>
                    {row}
                  </div>
                );
              })}
            </Flex>
          )}
          <div className={styles.groupHead}>
            <Heading as="h2" size="lg" mb="0">
              Changes
            </Heading>
            {sections.length > 0 && (
              <Badge
                label={String(sections.length)}
                color="gray"
                variant="soft"
                radius="full"
                size="sm"
              />
            )}
            {(versions || copyAs) && (
              <div className={styles.groupActions}>
                {versions && (
                  <span className={styles.groupVersions}>
                    <Text size="md" color="text-low">
                      <span className={styles.groupVersionsWord}>
                        Revision{" "}
                      </span>
                      {versions}
                    </Text>
                  </span>
                )}
                {copyAs}
              </div>
            )}
          </div>
          {/* The first change's own room above it is the gap. */}
          <Separator size="4" />
          {notices}
          <div ref={changesRef} className={styles.changes} onClick={selectPage}>
            <ReviewSectionState.Provider value={sectionState}>
              <Slot render={changes} with={commentOn} />
            </ReviewSectionState.Provider>
          </div>

          <div ref={summaryRef} className={styles.summary}>
            <div className={styles.sectionHead}>
              <Heading as="h3" size="md" mb="0">
                Summary
              </Heading>
            </div>
            <Flex direction="column" gap="4">
              {/* On a phone the bar carries the verdicts. With no review
                  needed, only for someone asked for one or who gave one. */}
              {canReview &&
                !(inline && active) &&
                (view.publish.requiresReview ||
                  !!myVerdict ||
                  view.reviewers.some(
                    (r) => r.type === "user" && r.userId === userId,
                  )) && (
                  <div className={styles.card}>
                    <Heading as="h4" size="sm" mb="1">
                      Your review
                    </Heading>
                    <Flex align="center" justify="between" gap="3" wrap="wrap">
                      <Flex
                        align="center"
                        gap="2"
                        className={styles.reviewStatus}
                      >
                        {(myVerdict === "approved" ||
                          myVerdict === "changes-requested") && (
                          <ReviewerVerdictIcon status={myVerdict} name="You" />
                        )}
                        <Text color="text-low">
                          {myVerdict === "approved"
                            ? "You approved this draft"
                            : myVerdict === "changes-requested"
                              ? "You requested changes to this draft"
                              : "Approve this draft, or request changes before it publishes"}
                        </Text>
                      </Flex>
                      <div className={styles.decisions}>
                        <ReviewDecisions
                          myVerdict={myVerdict}
                          reviewPopover={publishingPopover}
                          onRetract={retractVerdict}
                          onEdit={editMyReview}
                        />
                      </div>
                    </Flex>
                  </div>
                )}
              {active &&
                publishChecklist({
                  publishPlaceholder: !canReview,
                })}
            </Flex>
            <DockSlot />
          </div>

          {active &&
            mode !== "phone" &&
            dockSlot &&
            shown !== SUMMARY &&
            placeDock(
              // Just the page's own actions, shown while it's hovered.
              <div
                className={styles.pageActions}
                onPointerDown={commitShown}
                onFocus={commitShown}
              >
                {canRequestChanges && (
                  <Button
                    variant="outline"
                    color="red"
                    size="md"
                    icon={revisionStatusIcon("changes-requested")}
                    onClick={() => startComment(true)}
                  >
                    Request changes
                  </Button>
                )}
                {view.permissions.canComment && (
                  <Button
                    variant="outline"
                    size="md"
                    icon={<CommentPlusIcon />}
                    onClick={() => startComment()}
                  >
                    Comment…
                  </Button>
                )}
              </div>,
            )}
          {active &&
            mode === "phone" &&
            dockSlot !== undefined &&
            placeDock(
              <div
                className={styles.dockWrap}
                onPointerDown={commitShown}
                onFocus={commitShown}
              >
                {commentSheet}
                {shown === OVERVIEW ? (
                  // Before the changes: how many there are, and the way in.
                  <div className={styles.dock}>
                    <Text>
                      <Text weight="semibold">{changeCount}</Text>{" "}
                      {changeCount === 1 ? "change" : "changes"}
                      {reviewing ? " to review" : ""}
                    </Text>
                    <span className={styles.dockSpacer} />
                    <Button
                      // With no review to give, reading the changes is optional.
                      variant={reviewing ? undefined : "outline"}
                      size="md"
                      icon={<PiCaretRight />}
                      iconPosition="right"
                      onClick={() => go(order[index + 1])}
                    >
                      {reviewing ? "Start review" : "See changes"}
                    </Button>
                  </div>
                ) : (
                  <div
                    className={clsx(styles.dock, crowded && styles.dockCrowded)}
                  >
                    <Button
                      variant="outline"
                      size="md"
                      aria-label="Previous"
                      className={styles.dockPrevious}
                      disabled={index <= 0}
                      onClick={() => go(order[Math.max(0, index - 1)])}
                    >
                      <PiCaretLeft aria-hidden />
                    </Button>
                    <DropdownMenu
                      variant="soft"
                      menuSide="top"
                      menuPlacement="start"
                      trigger={
                        <button type="button" className={styles.pagerMenu}>
                          <span key={shown} className={styles.pagerLabelChange}>
                            {pagerLabel}
                          </span>
                          <PiCaretDown aria-hidden />
                        </button>
                      }
                    >
                      <DropdownMenuItem onClick={() => go(OVERVIEW)}>
                        <Flex align="center" gap="2">
                          <SectionGlyph
                            commented={false}
                            flagged={false}
                            current={false}
                          />
                          Overview
                        </Flex>
                      </DropdownMenuItem>
                      {sections.map((s, i) => (
                        <DropdownMenuItem
                          key={`${s.key}:${i}`}
                          onClick={() => go(s.key)}
                        >
                          <Flex align="center" gap="2">
                            <SectionGlyph
                              commented={commented.has(s.key)}
                              flagged={flagged.has(s.key)}
                              current={shown === s.key}
                            />
                            {s.label}
                          </Flex>
                        </DropdownMenuItem>
                      ))}
                      <DropdownMenuItem onClick={() => go(SUMMARY)}>
                        <Flex align="center" gap="2">
                          <SectionGlyph
                            commented={false}
                            flagged={false}
                            current={shown === SUMMARY}
                          />
                          Summary
                        </Flex>
                      </DropdownMenuItem>
                    </DropdownMenu>
                    <span className={styles.dockSpacer} />
                    {/* A draft picks comment or change request itself. */}
                    {barComment && (
                      <Button
                        size="md"
                        variant="outline"
                        aria-label="Comment"
                        className={clsx(
                          styles.dockComment,
                          quietComment && styles.dockIcon,
                        )}
                        icon={
                          <CommentCount
                            count={commentsIn(here.map((p) => p.item))}
                            adds={here.length === 0}
                          />
                        }
                        onClick={toggleComments}
                      >
                        <span className={styles.dockCommentWord}>Comment</span>
                      </Button>
                    )}
                    {shown !== SUMMARY ? (
                      <Button
                        size="md"
                        icon={<PiCaretRight />}
                        iconPosition="right"
                        onClick={() =>
                          go(order[Math.min(order.length - 1, index + 1)])
                        }
                      >
                        {order[index + 1] !== SUMMARY
                          ? "Next"
                          : canReview
                            ? "Finish review"
                            : "Summary"}
                      </Button>
                    ) : canReview ? (
                      <ReviewDecisions
                        myVerdict={myVerdict}
                        reviewPopover={publishingPopover}
                        onRetract={retractVerdict}
                        onEdit={editMyReview}
                        short
                        side="top"
                      />
                    ) : null}
                  </div>
                )}
              </div>,
            )}
        </div>

        {/* Narrow, over the content's edge: a marker per thread whose line
            has no comment icon of its own. */}
        <div ref={railColRef} className={styles.railColumn}>
          <div
            ref={railRef}
            className={styles.rail}
            data-ready={layout.ready ? "" : undefined}
            style={{ height: layout.height }}
          >
            {marked.map((p) => {
              const id = p.item.comment.id;
              if (inline) {
                const count = markerCount(p);
                return (
                  <div
                    key={id}
                    ref={cardRef(id)}
                    className={clsx(railItemClass(id), styles.railMarker)}
                    style={railItemStyle(id)}
                  >
                    <CommentBubble
                      shown
                      count={count}
                      filled={markerFilled(p)}
                      aria-label={openLabel(count)}
                      onClick={() => jumpToThread(p)}
                    />
                  </div>
                );
              }
              return (
                <div
                  key={id}
                  ref={cardRef(id)}
                  className={railItemClass(id)}
                  data-rail-card
                  style={railItemStyle(id)}
                  onPointerEnter={() => setHoveredThread(id)}
                  onPointerLeave={() =>
                    setHoveredThread((h) => (h === id ? null : h))
                  }
                  onPointerDown={() => focusThread(p)}
                  onFocus={() => focusThread(p)}
                  onClick={(e) => {
                    // Not while writing in it or selecting its text.
                    if (
                      e.target instanceof Element &&
                      e.target.closest("[contenteditable='true'], textarea")
                    ) {
                      return;
                    }
                    if (window.getSelection()?.isCollapsed === false) return;
                    revealThread(p);
                  }}
                >
                  <RailThread
                    placed={p}
                    view={view}
                    own={own}
                    open={isOpen(p)}
                    active={activeThread === id && isOpen(p)}
                    rule={ruleNo(sections, p.section, p.item.comment.anchor)}
                    canReply={view.permissions.canComment}
                    onReply={reply}
                    onOpen={() => openThread(p)}
                    reacting={reacting}
                    onNewThread={
                      activeThread === id &&
                      isOpen(p) &&
                      !draft &&
                      p.item.comment.decision !== "approve" &&
                      view.permissions.canComment
                        ? () => newThreadBeside(p)
                        : null
                    }
                  />
                </div>
              );
            })}
            {draft && draftEl && !inline && (
              <div
                ref={cardRef("draft")}
                className={railItemClass("draft")}
                style={railItemStyle("draft")}
              >
                {draftCard(draft, layout.tops.draft !== undefined)}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
