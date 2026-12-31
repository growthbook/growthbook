import {
  ComponentPropsWithoutRef,
  forwardRef,
  ReactElement,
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
import {
  Box,
  Flex,
  IconButton,
  Separator,
  VisuallyHidden,
} from "@radix-ui/themes";
import {
  PiCaretDown,
  PiCaretDownFill,
  PiCaretLeft,
  PiCaretRight,
  PiCaretRightBold,
  PiChatCircle,
  PiChatsCircle,
  PiCheckBold,
  PiCheckFatFill,
  PiPlus,
} from "react-icons/pi";
import { formatShortAgo } from "shared/dates";
import { isInReviewCycle } from "shared/enterprise";
import {
  isActiveDraftStatus,
  reviewAnchorSchema,
  type ReviewAnchor,
} from "shared/validators";
import {
  ActivityPanelHeader,
  activityRow,
  activityTime,
} from "@/components/ActivityPanel";
import { useAuth } from "@/services/auth";
import { useUser } from "@/services/UserContext";
import { mentionsAsText } from "@/components/Markdown/mentions";
import CommentComposer from "@/components/Comments/CommentComposer";
import OptionCheck from "@/components/Forms/OptionCheck";
import { revisionStatusIcon } from "@/components/Reviews/RevisionStatusBadge";
import type { EditedReview } from "@/components/Reviews/ReviewCommentPopover";
import { ReviewerVerdictIcon } from "@/components/Reviews/ReviewPeople";
import type {
  ReviewComment,
  ReviewRequestView,
} from "@/components/Notifications/types";
import Switch from "@/ui/Switch";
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
import { useAttempt } from "@/hooks/useAttempt";
import { useLocalStorage } from "@/hooks/useLocalStorage";
import useMediaQuery from "@/hooks/useMediaQuery";
import {
  PHONE_QUERY,
  SMALL_PHONE_QUERY,
  TOUCH_PHONE_QUERY,
} from "@/components/Layout/constants";
import { prefersReducedMotion } from "@/components/Layout/dom";
import ReviewerList from "./ReviewerList";
import ReviewPublishPanel from "./ReviewPublishPanel";
import { anchorLabel, CommentThread, type OwnComments } from "./ReviewRail";
import type { Reacting } from "./Reactions";
import { anchorCovers } from "./diffAnchors";
import { changeElement, commentDomId, flashComment } from "./highlight";
import type { ReviewEndpoints } from "./useReviewTarget";
import {
  commentsIn,
  commentThreads,
  compactAge,
  isSettled,
  isVerdictLine,
  lastSaidAt,
  reviewTodoSummary,
  threadHas,
  type ReviewHistory,
  type CommentItem,
  verdictThread,
} from "./utils";
import {
  CommentCount,
  CommentPlusIcon,
  CommentBubble,
  ReviewSectionState,
  sameSpot,
  type SectionState,
} from "./ChangeCards";
import CommentContext from "./CommentContext";
import { CommentAvatar } from "./CommentParts";
import HistoryFeed from "./HistoryFeed";
import HistoryIcon from "./HistoryIcon";
import styles from "./ReviewScroll.module.scss";
import RetractVerdictMenu, {
  type ReviewFormMenu,
  VerdictMenu,
} from "./RetractVerdictMenu";

const SUMMARY = "summary";
const OVERVIEW = "overview";
const INTERACTIVE =
  'a, button, input, textarea, select, label, [role="button"], [role="menuitem"], [contenteditable="true"]';

const RETRACTABLE = ["approved", "changes-requested"];

type Section = {
  key: string;
  label: string;
  anchor: ReviewAnchor | null;
  el: HTMLElement;
};
type Placed = { item: CommentItem; section: string; el: HTMLElement };
type Draft = {
  anchor: ReviewAnchor | null;
  section: string;
  requestChanges: boolean;
  commentOnly?: boolean;
  underThread?: string;
  // Its bottom edge sits level with these page actions'.
  foot?: Element | null;
  threadsBeforeSend?: ReadonlySet<string>;
};
type Mode = "full" | "mid" | "phone";
export type RibbonTools = {
  publishPopover: (trigger: ReactNode) => ReactNode;
  verdictMenu: ReactNode;
};
export type ReviewPopover = (
  trigger: ReactNode | ((openForm: () => void) => ReactNode),
  opts?: {
    decisionOnOpen?: "approve" | "request-changes";
    edit?: EditedReview;
    side?: "top" | "bottom";
  },
) => ReactNode;

function parseAnchor(raw: string | undefined): ReviewAnchor | null {
  if (!raw) return null;
  try {
    const parsed = reviewAnchorSchema.safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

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

function onPressOutside(
  inside: (target: Element) => boolean,
  leave: () => void,
): () => void {
  const onDown = ({ target }: PointerEvent) => {
    if (!(target instanceof Element)) return;
    // A press on the scrollbar lands on the root; Radix menus portal outside.
    if (target === document.documentElement || inside(target)) return;
    if (target.closest("[data-radix-popper-content-wrapper]")) return;
    leave();
  };
  // Capture: before the press redraws what it landed on.
  document.addEventListener("pointerdown", onDown, true);
  return () => document.removeEventListener("pointerdown", onDown, true);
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

function readOnChange(
  el: HTMLElement,
  attributes: string[],
  read: () => void,
): () => void {
  let frame = 0;
  const observer = new MutationObserver(() => {
    if (frame) return;
    frame = requestAnimationFrame(() => {
      frame = 0;
      read();
    });
  });
  read();
  observer.observe(el, {
    childList: true,
    subtree: true,
    attributeFilter: attributes,
  });
  return () => {
    observer.disconnect();
    cancelAnimationFrame(frame);
  };
}

function useReviewSections(root: RefObject<HTMLElement | null>): Section[] {
  const [sections, setSections] = useState<Section[]>([]);
  useEffect(() => {
    const el = root.current;
    if (!el) return;
    return readOnChange(el, ["data-review-label"], () => {
      const next = [
        ...el.querySelectorAll<HTMLElement>("[data-review-section]"),
      ].map(
        (t): Section => ({
          key: t.dataset.reviewSection ?? "",
          label: t.dataset.reviewLabel ?? "",
          anchor: parseAnchor(t.dataset.reviewAnchor),
          el: t,
        }),
      );
      setSections((prev) =>
        prev.length === next.length &&
        prev.every((s, i) => s.el === next[i].el && s.label === next[i].label)
          ? prev
          : next,
      );
    });
  }, [root]);
  return sections;
}

// By window, not container, so a panel docked beside it never hides the comments.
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

function threadLabel(
  c: Pick<ReviewComment, "anchor" | "anchorMissing">,
  changes: ReviewRequestView["changes"],
  section: Section | undefined,
): string | null {
  const about = anchorLabel(c, changes);
  const rule =
    c.anchor?.type === "rule" && section?.label.match(/^Rule \d+/)?.[0];
  return about && rule ? `${rule}: ${about}` : about;
}

function placeOf(
  c: ReviewComment,
  sections: Section[],
): { section: string; el: HTMLElement } | null {
  const anchor = c.anchor;
  if (!anchor || anchor.type === "comment" || c.anchorMissing) return null;
  const el = changeElement(anchor);
  if (!el) return null;
  const section = sections.find((s) => s.el.contains(el));
  return section ? { section: section.key, el } : null;
}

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

function ThreadLine({
  item,
  label,
  byline = false,
}: {
  item: CommentItem;
  label: string | null;
  byline?: boolean;
}) {
  const c = item.comment;
  return (
    <>
      <CommentAvatar comment={c} />
      {label && <span className={styles.threadAnchor}>{label}</span>}
      <span className={styles.threadSnippet}>
        {byline && label && <span className={styles.threadSep}>–</span>}
        {c.deleted ? (
          "Comment deleted"
        ) : byline && !c.text ? (
          <em className={styles.threadUnsaid}>
            {c.decision === "approve" ? "Approved" : "Requested changes"} with
            no comment
          </em>
        ) : (
          mentionsAsText(c.text)
        )}
      </span>
      {byline ? (
        <>
          {c.decision !== "comment" && (
            <VerdictState
              comment={c}
              withdrawn={item.withdrawn}
              superseded={item.superseded}
              stale={item.stale}
            />
          )}
          <span className={clsx(activityTime, styles.threadAge)}>
            {compactAge(lastSaidAt(item))}
          </span>
        </>
      ) : (
        c.decision === "request-changes" &&
        !isSettled(item) && (
          <span className={clsx(styles.glyph, styles.glyphChanges)}>
            {revisionStatusIcon("changes-requested")}
          </span>
        )
      )}
      <span className={styles.threadCount}>
        <CommentCount count={commentsIn([item])} />
      </span>
    </>
  );
}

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
  return (
    <Tooltip content={label}>
      <span className={className} aria-label={label}>
        {icon}
      </span>
    </Tooltip>
  );
}

const COMMENT_SORTS = { page: "Page order", newest: "Newest first" };

type CommentSortKey = keyof typeof COMMENT_SORTS;

function CommentSort({
  sort,
  setSort,
}: {
  sort: CommentSortKey;
  setSort: (sort: CommentSortKey) => void;
}) {
  return (
    <DropdownMenu
      variant="soft"
      menuPlacement="end"
      trigger={
        <Button
          variant="ghost"
          color="gray"
          size="sm"
          icon={<PiCaretDown />}
          iconPosition="right"
          aria-label={`Sort: ${COMMENT_SORTS[sort]}`}
        >
          {COMMENT_SORTS[sort]}
        </Button>
      }
    >
      {(["page", "newest"] as const).map((key) => (
        <DropdownMenuItem key={key} onClick={() => setSort(key)}>
          <Flex align="center" gap="2">
            <OptionCheck checked={key === sort} />
            {COMMENT_SORTS[key]}
            {key === sort && <VisuallyHidden>(selected)</VisuallyHidden>}
          </Flex>
        </DropdownMenuItem>
      ))}
    </DropdownMenu>
  );
}

function sortThreads(threads: Placed[], sort: CommentSortKey): Placed[] {
  return sort === "newest"
    ? [...threads].sort(
        (a, b) =>
          new Date(lastSaidAt(b.item)).getTime() -
          new Date(lastSaidAt(a.item)).getTime(),
      )
    : threads;
}

function CommentList({
  threads,
  onPick,
}: {
  threads: Placed[];
  onPick: (p: Placed) => void;
}) {
  return (
    <>
      {threads.map((p) => (
        <button
          key={p.item.comment.id}
          type="button"
          className={activityRow}
          onClick={() => onPick(p)}
        >
          <ThreadLine
            item={p.item}
            label={p.item.comment.author?.name || null}
            byline
          />
        </button>
      ))}
      {!threads.length && (
        <Box px="4" py="2">
          <Text size="sm" color="text-low">
            No comments yet
          </Text>
        </Box>
      )}
    </>
  );
}

const ActivityButton = forwardRef<
  HTMLButtonElement,
  {
    label: string;
    icon: ReactNode;
    count?: number;
    compact?: boolean;
    tooltip?: string;
  } & Omit<ComponentPropsWithoutRef<"button">, "children">
>(function ActivityButton(
  { label, icon, count = 0, compact = false, tooltip, ...rest },
  ref,
) {
  return (
    <Tooltip content={tooltip} enabled={!!tooltip}>
      <IconButton
        {...rest}
        ref={ref}
        type="button"
        variant="ghost"
        color="gray"
        size={compact ? "1" : "2"}
        aria-label={label}
        className={styles.activityButton}
      >
        {icon}
        {count > 0 && (
          <span className={styles.activityCount} aria-hidden>
            {count > 99 ? "99+" : count}
          </span>
        )}
      </IconButton>
    </Tooltip>
  );
});

function ActivityMenu({
  sheet,
  open,
  setOpen,
  title,
  trigger,
  tools,
  children,
}: {
  sheet: boolean;
  open: boolean;
  setOpen: (open: boolean) => void;
  title: string;
  trigger: ReactElement;
  tools?: ReactNode;
  children: ReactNode;
}) {
  if (sheet) {
    return (
      <BottomSheet
        open={open}
        onOpenChange={setOpen}
        title={title}
        trigger={trigger}
        header={
          <Flex align="center" justify="between" gap="3">
            <Heading as="h5" size="sm" mb="0">
              {title}
            </Heading>
            <Flex align="center" gap="4">
              {tools}
              <Button variant="ghost" size="sm" onClick={() => setOpen(false)}>
                Close
              </Button>
            </Flex>
          </Flex>
        }
      >
        <div className={clsx(styles.activityList, styles.activitySheetList)}>
          {children}
        </div>
      </BottomSheet>
    );
  }
  return (
    <Popover
      open={open}
      onOpenChange={setOpen}
      side="bottom"
      align="end"
      showArrow={false}
      contentClassName={styles.allComments}
      contentStyle={{ padding: 0 }}
      trigger={trigger}
      content={
        <>
          <ActivityPanelHeader title={title}>{tools}</ActivityPanelHeader>
          <ScrollArea className={styles.allCommentsScroll}>
            <div className={clsx(styles.activityList, styles.allCommentsList)}>
              {children}
            </div>
          </ScrollArea>
        </>
      }
    />
  );
}

const openLabel = (count: number) =>
  count === 1 ? "Open comment" : `Open ${count} comments`;

function NewCommentLink({
  onClick,
}: {
  onClick: (e: React.MouseEvent) => void;
}) {
  return (
    <Link size="sm" weight="medium" onClick={onClick}>
      <Flex as="span" align="center" gap="1">
        <PiPlus />
        New comment
      </Flex>
    </Link>
  );
}

function RailThread({
  placed: { item },
  label,
  own,
  open,
  active = false,
  onOpen,
  onReply,
  canReply,
  reacting,
  onNewThread = null,
}: {
  placed: Placed;
  label: string | null;
  own: OwnComments;
  open: boolean;
  active?: boolean;
  reacting: Reacting | null;
  onOpen: () => void;
  onReply: (parentId: string, text: string) => Promise<void>;
  canReply: boolean;
  onNewThread?: (() => void) | null;
}) {
  const c = item.comment;
  const { attempt, error } = useAttempt();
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
            ? () => void attempt(() => own.onResolve(c.id))
            : null
        }
      />
    ) : null;
  const standing = !isSettled(item);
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
      {!headless &&
        (open ? (
          <div className={clsx(styles.threadHead, styles.threadHeadOpen)}>
            <span className={styles.threadAnchor}>{label}</span>
            <span className={styles.threadSnippet} />
            {verdict}
          </div>
        ) : (
          <button
            type="button"
            className={styles.threadHead}
            aria-expanded={false}
            data-thread-open
            onClick={onOpen}
          >
            <ThreadLine item={item} label={label} />
          </button>
        ))}
      <div className={clsx(styles.reveal, open && styles.revealOpen)}>
        <div>
          <div className={styles.threadBody}>
            <CommentThread
              item={item}
              label={label}
              canReply={canReply}
              onReply={onReply}
              own={own}
              reacting={
                reacting && {
                  userId: reacting.userId,
                  onAdd: (id, char) => attempt(() => reacting.onAdd(id, char)),
                  onRemove: (id) => attempt(() => reacting.onRemove(id)),
                }
              }
              aside={headless ? verdict : null}
              error={error}
              after={
                onNewThread && (
                  <div className={styles.newThread}>
                    <NewCommentLink
                      onClick={(e) => {
                        // The card's own click scrolls to its line.
                        e.stopPropagation();
                        onNewThread();
                      }}
                    />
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
  label,
  placed,
  phone,
  draftKey,
  canRequestChanges,
  onMode,
  onCancel,
  onPost,
}: {
  draft: Draft;
  canRequestChanges: boolean;
  onMode: (requestChanges: boolean) => void;
  label: string | null;
  phone: boolean;
  draftKey: string;
  // Focus waits for this, or it would scroll to where the card was first drawn.
  placed: boolean;
  onCancel: () => void;
  onPost: (text: string) => Promise<void>;
}) {
  const box = useRef<HTMLDivElement>(null);
  const written = useRef(false);
  useEffect(() => {
    if (phone) return;
    return onPressOutside(
      (target) => written.current || !!box.current?.contains(target),
      onCancel,
    );
  }, [phone, onCancel]);
  useEffect(() => {
    if (!placed) return;
    box.current
      ?.querySelector<HTMLElement>("[contenteditable='true'], textarea")
      ?.focus({ preventScroll: true });
    // Its button can be too near the top for the card to fit above it.
    if (draft.foot) box.current?.scrollIntoView({ block: "nearest" });
  }, [placed, draft.foot]);
  const touchPhone = useMediaQuery(TOUCH_PHONE_QUERY);
  const title = "New Comment";
  const about = (label || canRequestChanges) && (
    <Flex direction="column" gap="2" mb={phone ? "0" : "2"} flexShrink="0">
      {phone ? (
        <CommentContext label={label} anchor={draft.anchor} />
      ) : (
        label && <div className={styles.draftLabel}>{label}</div>
      )}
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
    </Flex>
  );
  const composer = (
    <CommentComposer
      mentions
      compact
      autofocus={phone}
      phoneSheet={{ title, about, draftKey }}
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
  );
  if (phone) {
    return touchPhone ? (
      composer
    ) : (
      <BottomSheet open onOpenChange={onCancel} title={title}>
        <Flex direction="column" gap="3">
          <Heading as="h5" size="sm" mb="0">
            {title}
          </Heading>
          {about}
          {composer}
        </Flex>
      </BottomSheet>
    );
  }
  return (
    <div
      ref={box}
      className={clsx(
        styles.thread,
        styles.threadOpen,
        styles.threadActive,
        styles.railItemNew,
        styles.draft,
      )}
    >
      {about}
      {composer}
    </div>
  );
}

function useRailLayout({
  rail,
  ids,
  anchors,
  focusId,
  focusTop,
  focusFoot,
}: {
  rail: RefObject<HTMLDivElement | null>;
  ids: string[];
  anchors: Map<string, HTMLElement>;
  focusId: string | null;
  focusTop: number | null;
  focusFoot: Element | null;
}) {
  const cards = useRef(new Map<string, HTMLDivElement>());
  const [layout, setLayout] = useState<{
    tops: Record<string, number>;
    height: number;
  }>({ tops: {}, height: 0 });
  const state = useRef({ ids, anchors, focusId, focusTop, focusFoot });

  const relayout = useCallback(() => {
    const el = rail.current;
    if (!el) return;
    const { ids, anchors, focusId, focusTop, focusFoot } = state.current;
    const base = el.getBoundingClientRect().top;
    const GAP = 8;
    const rows = ids
      .map((id) => {
        const anchor = anchors.get(id);
        const h = cards.current.get(id)?.offsetHeight ?? 0;
        if (id === focusId && focusFoot) {
          const foot =
            focusFoot.getBoundingClientRect().bottom -
            parseFloat(getComputedStyle(focusFoot).paddingBottom) -
            base;
          return { id, line: foot, floor: 0, want: foot - h, h };
        }
        const line = anchor ? anchor.getBoundingClientRect().top - base : 0;
        return {
          id,
          line,
          floor: line,
          want: id === focusId && focusTop !== null ? focusTop : line,
          h,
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
    // Nothing above the first anchored line, so what sits over the heading stays clear.
    const first = Math.max(0, rows[0]?.floor ?? 0);
    for (let i = 0; i < rows.length; i++) {
      const floor = i ? tops[i - 1] + rows[i - 1].h + GAP : first;
      if (tops[i] < floor) tops[i] = floor;
    }
    const next = {
      tops: Object.fromEntries(rows.map((r, i) => [r.id, Math.round(tops[i])])),
      height: rows.length
        ? Math.round(tops[rows.length - 1] + rows[rows.length - 1].h)
        : 0,
    };
    setLayout((prev) =>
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
    state.current = { ids, anchors, focusId, focusTop, focusFoot };
    // The rail comes and goes with its comments, so its grid is observed again here.
    const grid = rail.current?.parentElement;
    if (grid) observer.current?.observe(grid);
    relayout();
    // ids is new each render; its key says when it changed.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [relayout, idKey, focusId, focusTop, focusFoot, anchors]);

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

function PublishChecklist({ children }: { children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const [counts, setCounts] = useState({ met: 0, total: 0 });
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const watched = ["data-met", "data-publish-list-met", "data-check-shut"];
    return readOnChange(el, watched, () => {
      const rows = [
        ...el.querySelectorAll<HTMLElement>(
          "[data-publish-todo], [data-publish-list-met]",
        ),
      ];
      const met = rows.filter(
        (r) => (r.dataset.met ?? r.dataset.publishListMet) === "1",
      ).length;
      // The wrappers step aside (see .publishCard) so CSS can order the checks.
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
      // A shut check is closing to nothing, so it can't carry the rule.
      const last = checks
        .filter((c) => c.dataset.checkShut === undefined)
        .reduce<HTMLElement | null>(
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
    });
  }, []);
  return (
    <div ref={ref} className={clsx(styles.card, styles.publishCard)}>
      <Flex align="center" gap="3" wrap="wrap" className={styles.cardHead}>
        <Heading as="h4" size="sm" mb="0">
          Publish
        </Heading>
        {counts.total > 0 && (
          <Text size="md" color="text-low" ml="auto">
            {counts.met} of {counts.total}{" "}
            {counts.total === 1 ? "check" : "checks"} met
          </Text>
        )}
      </Flex>
      {children}
    </div>
  );
}

function ChosenVerdict({
  verdict,
  onRetract,
  onEdit,
  onSwitch,
  marked = false,
  short,
  side,
}: {
  verdict: "approved" | "changes-requested";
  onRetract: () => Promise<void>;
  onEdit?: ReviewFormMenu;
  onSwitch?: ReviewFormMenu;
  marked?: boolean;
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
    <VerdictMenu
      approved={approved}
      onRetract={onRetract}
      onEdit={onEdit}
      onSwitch={onSwitch}
      menuSide={side}
      menuPlacement="end"
      trigger={
        <Button
          variant="outline"
          color={color}
          className={clsx(styles.chosenVerdict, marked && styles.chosenMarked)}
          icon={revisionStatusIcon(verdict)}
        >
          <Flex as="span" align="center" gap="1">
            {label}
            <PiCaretDownFill size={12} aria-hidden />
          </Flex>
          {marked && (
            <span className={styles.chosenMark} aria-hidden>
              <PiCheckFatFill />
            </span>
          )}
        </Button>
      }
    />
  );
}

// The only refusal that leaves request-changes open: the self-approval rule.
const CONTRIBUTOR_APPROVAL_BLOCKED =
  "You contributed to this draft, so you can request changes but not approve it";

function ReviewDecisions({
  myVerdict,
  reviewPopover,
  onRetract,
  onEdit,
  canApprove,
  canRequestChanges,
  short,
  side,
}: {
  myVerdict: "approved" | "changes-requested" | null;
  reviewPopover: ReviewPopover;
  onRetract: () => Promise<void>;
  onEdit?: ReviewFormMenu;
  canApprove: boolean;
  canRequestChanges: boolean;
  short?: boolean;
  side?: "top" | "bottom";
}) {
  const chosen = (verdict: "approved" | "changes-requested") => (
    <ChosenVerdict
      verdict={verdict}
      onRetract={onRetract}
      onEdit={onEdit}
      marked
    />
  );
  return (
    <>
      {myVerdict === "changes-requested"
        ? chosen("changes-requested")
        : canRequestChanges &&
          reviewPopover(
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
        : !canApprove && canRequestChanges
          ? !short && (
              <Tooltip content={CONTRIBUTOR_APPROVAL_BLOCKED}>
                <Button
                  variant="outline"
                  color="green"
                  icon={revisionStatusIcon("approved")}
                  className={styles.approveButton}
                  disabled
                >
                  Approve…
                </Button>
              </Tooltip>
            )
          : canApprove &&
            reviewPopover(
              <Button
                variant={myVerdict !== null ? "outline" : "solid"}
                color="green"
                icon={revisionStatusIcon("approved")}
                className={short ? undefined : styles.approveButton}
              >
                {short ? "Approve" : "Approve…"}
              </Button>,
              { decisionOnOpen: "approve", side },
            )}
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
  formatSwitch,
  ribbonActions,
  copyDiff,
  versions,
  notices,
  changes,
  reviewPopover,
  canReview,
  publishBlockedReason,
  linkedComment,
  about,
  otherDrafts,
  notice,
}: {
  view: ReviewRequestView;
  endpoints: ReviewEndpoints;
  refresh: () => Promise<unknown>;
  history: ReviewHistory;
  stickyTop?: number;
  heading: (people: boolean, comment: ReactNode) => ReactNode;
  formatSwitch: ReactNode;
  ribbonActions: (tools: RibbonTools) => ReactNode;
  copyDiff?: ReactNode;
  versions?: string | null;
  notices: ReactNode;
  changes: (
    onComment: (anchor: ReviewAnchor, threads?: string[]) => void,
  ) => ReactNode;
  reviewPopover: ReviewPopover;
  canReview: boolean;
  publishBlockedReason?: string;
  linkedComment: string | null;
  about?: ReactNode;
  notice?: ReactNode;
  otherDrafts?: { content: ReactNode; promoted: boolean } | null;
}) {
  const { apiCall } = useAuth();
  const { userId } = useUser();
  const layoutRef = useRef<HTMLDivElement>(null);
  const ribbonRef = useRef<HTMLDivElement>(null);
  const changesRef = useRef<HTMLDivElement>(null);
  const summaryRef = useRef<HTMLDivElement>(null);
  const railRef = useRef<HTMLDivElement>(null);
  const [headingEl, setHeadingEl] = useState<HTMLDivElement | null>(null);
  const pinProbe = useRef<HTMLDivElement>(null);
  const sections = useReviewSections(changesRef);
  const mode = useMode(layoutRef);
  const inline = mode === "phone";
  const firstPage = inline ? OVERVIEW : (sections[0]?.key ?? SUMMARY);
  const active = isActiveDraftStatus(view.status);

  const [current, setCurrent] = useState<string>(SUMMARY);
  const [atHeading, setAtHeading] = useState(true);
  // A jump's own smooth scroll doesn't move the current change on the way.
  const lock = useRef(false);
  const lockTimer = useRef(0);
  const [ribbonH, setRibbonH] = useState(0);
  const [actionsEnd, setActionsEnd] = useState<number | null>(null);
  const actionsRef = useRef<HTMLDivElement>(null);
  const [actionsW, setActionsW] = useState(0);
  const [afloat, setAfloat] = useState(false);
  useEffect(() => {
    const bar = inline ? ribbonRef.current : actionsRef.current;
    if (!bar || !headingEl) return;
    const observer = new ResizeObserver(() => {
      if (!inline) {
        setActionsW(bar.offsetWidth);
        return;
      }
      setRibbonH(bar.offsetHeight);
      setActionsEnd(
        bar.getBoundingClientRect().right -
          headingEl.getBoundingClientRect().right,
      );
    });
    observer.observe(bar);
    observer.observe(headingEl);
    return () => observer.disconnect();
  }, [headingEl, inline]);
  useEffect(() => {
    const titleTop = headingEl?.firstElementChild;
    if (inline || !titleTop) return;
    const update = () => {
      const top = actionsRef.current?.getBoundingClientRect().top ?? 0;
      setAfloat(titleTop.getBoundingClientRect().top < top - 1);
    };
    update();
    window.addEventListener("scroll", update, { capture: true, passive: true });
    return () =>
      window.removeEventListener("scroll", update, { capture: true });
  }, [headingEl, inline]);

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

  const contentRef = useRef<HTMLDivElement>(null);
  const [preview, setPreview] = useState<string | null>(null);
  const pointer = useRef({ x: 0, y: 0 });
  // Held until the pointer moves, so the page a scroll ends under can't take over.
  const previewHeldAt = useRef<{ x: number; y: number } | null>(null);
  const holdPreview = () => {
    previewHeldAt.current = { ...pointer.current };
    setPreview(null);
  };
  useEffect(() => {
    const el = contentRef.current;
    if (!el || inline || !active) {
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
  }, [sections, inline, active]);
  const shown = preview ?? current;
  const commitShown = () => {
    if (shown === current) return;
    lockScroll();
    setCurrent(shown);
  };

  const dockSlot = inline
    ? null
    : sections
        .find((s) => s.key === shown)
        ?.el.querySelector(":scope > [data-review-dock-slot]");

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
  const publishChecklist = (publishPlaceholder = true) => (
    <PublishChecklist>
      <ReviewPublishPanel
        view={view}
        refreshView={refresh}
        reviewTodo={reviewTodoSummary(view)}
        publishBlockedReason={publishBlockedReason}
        publishPlaceholder={publishPlaceholder}
      />
    </PublishChecklist>
  );
  const [publishOpen, setPublishOpen] = useState(false);
  const smallPhone = useMediaQuery(SMALL_PHONE_QUERY);
  const publishPopover = (trigger: ReactNode) =>
    smallPhone ? (
      <BottomSheet
        open={publishOpen}
        onOpenChange={setPublishOpen}
        title="Publish"
        trigger={trigger}
      >
        <div className={styles.publishSheet}>{publishChecklist()}</div>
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
        content={publishChecklist()}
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
    (scroller ?? window).scrollBy({ top: delta, behavior });
  };

  const threads = useMemo(
    () => commentThreads({ view, history }),
    [view, history],
  );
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

  const myVerdict =
    view.verdicts.find((v) => v.userId === userId && !v.stale)?.decision ??
    null;
  const requesters = new Set(
    view.verdicts
      .filter((v) => !v.stale && v.decision === "changes-requested")
      .map((v) => v.userId),
  );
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

  const [openOverride, setOpenOverride] = useState<Record<string, true>>({});
  const [activeThread, setActiveThread] = useState<string | null>(null);
  const [hoveredThread, setHoveredThread] = useState<string | null>(null);
  const [justPosted, setJustPosted] = useState<{
    id: string;
    foot: Element;
  } | null>(null);
  if (justPosted && justPosted.id !== activeThread) setJustPosted(null);
  const postedFoot = justPosted?.foot ?? null;
  useEffect(() => {
    if (!activeThread) return;
    const el =
      postedFoot ??
      document.querySelector(
        `[data-comment-ids~="${CSS.escape(activeThread)}"]`,
      ) ??
      placed.find((p) => p.item.comment.id === activeThread)?.el;
    if (!el) return;
    return onceOutOfView([el], () => setActiveThread(null));
  }, [activeThread, placed, postedFoot]);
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
    // A phone's threads are in its sheet, which closes itself.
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
  // In the render it arrives in, so its card never shows anywhere else first.
  const posted = placed.find(
    ({ item: { comment: c } }) =>
      draft?.threadsBeforeSend &&
      !draft.threadsBeforeSend.has(c.id) &&
      c.author?.id === userId,
  );
  if (draft && posted) {
    setDraft(null);
    if (!inline) {
      const { id } = posted.item.comment;
      setActiveThread(id);
      if (draft.foot) setJustPosted({ id, foot: draft.foot });
    }
  }
  // Closing keeps what it showed, so nothing changes as it slides away.
  const [sheet, setSheet] = useState<{
    open: boolean;
    section: string;
    thread: string | null;
  }>({ open: false, section: OVERVIEW, thread: null });
  const openSheet = (section: string, thread: string | null = null) =>
    setSheet({ open: true, section, thread });
  const [allOpen, setAllOpen] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [showHistoryComments, setShowHistoryComments] = useLocalStorage(
    "review-history-comments",
    true,
  );
  const [commentSort, setCommentSort] = useLocalStorage<CommentSortKey>(
    "review-comments-sort",
    "page",
  );
  const historyComments = useMemo(
    () =>
      new Map([...view.comments, ...history.withdrawn].map((c) => [c.id, c])),
    [view.comments, history.withdrawn],
  );
  const historyFeed = (
    <HistoryFeed
      logs={history.logs}
      comments={historyComments}
      showComments={showHistoryComments}
      openComment={(id) => {
        const p = placed.find((q) => threadHas(q.item, id));
        return p
          ? () => {
              setHistoryOpen(false);
              jumpToThread(p, true);
            }
          : null;
      }}
    />
  );
  const commentCount = commentsIn(placed.map((p) => p.item));

  const canRequestChanges = canReview && view.permissions.canRequestChanges;
  const canApprove = canReview && view.permissions.canApprove;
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
  const mine = (c: ReviewComment) =>
    view.permissions.canComment &&
    (!!c.text || c.decision !== "comment") &&
    !isVerdictLine(c) &&
    c.author?.id === userId;
  const editComment = async (id: string, text: string) => {
    await apiCall(endpoints.ownCommentUrl(id), {
      method: "PUT",
      body: JSON.stringify({ comment: text }),
    });
    await refresh();
  };
  const own: OwnComments = {
    isMine: mine,
    onEdit: editComment,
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
  };
  async function retractVerdict() {
    await apiCall(`${endpoints.base}/undo-review`, { method: "POST" });
    await refresh();
  }
  const reply = (parentId: string, text: string) =>
    post(text, { type: "comment", id: parentId });
  // A second click before the first lands would add or remove it twice.
  const reactionsSending = useRef(new Set<string>());
  const once = async (key: string, send: () => Promise<void>) => {
    if (reactionsSending.current.has(key)) return;
    reactionsSending.current.add(key);
    try {
      await send();
    } finally {
      reactionsSending.current.delete(key);
    }
  };
  const reacting: Reacting | null = view.permissions.canComment
    ? {
        userId: userId ?? null,
        onAdd: (id, char) =>
          once(`${id}:${char}`, () =>
            post(char, { type: "comment", id, reaction: true }),
          ),
        onRemove: (id) => once(id, () => own.onDelete(id)),
      }
    : null;

  const placedCount = placed.length;
  const linked = linkedComment
    ? placed.find((p) => threadHas(p.item, linkedComment))
    : undefined;
  const linkedSection = linked?.section;
  const linkedEl = linked?.el;
  const linkedThread = linked?.item.comment.id ?? null;
  const handledLink = useRef<string | null>(null);
  useEffect(() => {
    if (!linkedComment || !linkedThread) return;
    if (handledLink.current === linkedComment) return;
    let timer = window.setTimeout(() => {
      handledLink.current = linkedComment;
      if (!inline) {
        setActiveThread(linkedThread);
        document.getElementById(commentDomId(linkedComment))?.scrollIntoView({
          behavior: prefersReducedMotion() ? "auto" : "smooth",
          block: "center",
        });
        return;
      }
      if (!linkedSection) return;
      linkedEl?.scrollIntoView({ block: "center" });
      openSheet(linkedSection, linkedThread);
      timer = window.setTimeout(() => flashComment(linkedComment), 350);
    }, 450);
    return () => window.clearTimeout(timer);
  }, [
    linkedComment,
    placedCount,
    inline,
    linkedSection,
    linkedEl,
    linkedThread,
  ]);
  useEffect(() => {
    if (!sheet.open || !activeThread) return;
    const thread = document.getElementById(commentDomId(activeThread));
    const box = thread?.closest(".rt-ScrollAreaViewport");
    if (!thread || !box) return;
    const at = thread.getBoundingClientRect();
    const edge = box.getBoundingClientRect();
    if (at.bottom > edge.bottom) box.scrollTop += at.top - edge.top;
  }, [sheet.open, activeThread]);

  const draftEl = draft
    ? ((draft.anchor ? changeElement(draft.anchor) : headingEl) ??
      sections.find((s) => s.key === draft.section)?.el ??
      null)
    : null;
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
    ...(draft && draftEl && !inline ? ["draft"] : []),
  ];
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
      ? draft.underThread &&
        placed.some((p) => p.item.comment.id === draft.underThread)
        ? draft.underThread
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
    focusFoot:
      focusId === "draft"
        ? (draft?.foot ?? null)
        : focusId === justPosted?.id
          ? postedFoot
          : null,
  });
  // Placed before it may glide, so a new card doesn't slide down from the rail's top.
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
  const givesVerdict =
    canReview && (canApprove || canRequestChanges || myVerdict !== null);
  const crowded = shown === SUMMARY && givesVerdict;
  const barComment =
    here.length > 0 ||
    (view.permissions.canComment && (canReview || shown !== SUMMARY));
  const owesVerdict = givesVerdict && myVerdict === null;
  const nextLabel =
    order[index + 1] !== SUMMARY
      ? "Next"
      : owesVerdict
        ? "Finish review"
        : "Summary";
  const reviewing = owesVerdict && view.publish.requiresReview;
  const decisions = view.verdicts
    .filter((v) => !v.stale)
    .map((v) => ({
      verdict: v,
      thread: verdictThread(placed, v),
    }));

  const engaged = inline
    ? shown
    : (preview ?? draft?.section ?? working?.section ?? null);
  useEffect(() => {
    sections.forEach((s) =>
      s.el.setAttribute("data-review-dim", s.key === engaged ? "0" : "1"),
    );
  }, [sections, engaged]);
  useEffect(() => {
    sections.forEach((s) =>
      s.el.toggleAttribute("data-review-current", s.key === shown),
    );
  }, [sections, shown]);
  const focusThread = (p: Placed) => {
    setActiveThread(p.item.comment.id);
    if (p.section === current || isGeneral(p)) return;
    lockScroll();
    setCurrent(p.section);
  };
  const revealThread = (p: Placed) => {
    if (isGeneral(p)) {
      openThread(p);
      return;
    }
    lockScroll();
    scrollToEl(p.el, 56);
  };
  const jumpToThread = (p: Placed, alone = false) => {
    openThread(p);
    focusThread(p);
    revealThread(p);
    if (inline) openSheet(p.section, alone ? p.item.comment.id : null);
  };
  const myVerdictThread = decisions.find(
    (d) => d.verdict.userId === userId,
  )?.thread;
  const myReview = myVerdictThread?.item.comment;
  const myDecision = myReview?.decision;
  const editMyReview: ReviewFormMenu | undefined =
    myReview && myDecision && myDecision !== "comment" && mine(myReview)
      ? (menu, side) =>
          reviewPopover(menu, {
            side,
            edit: {
              id: myReview.id,
              decision: myDecision,
              text: myReview.text,
              onSave: (text) => editComment(myReview.id, text),
            },
          })
      : undefined;
  const otherVerdict =
    myVerdict === "approved"
      ? canRequestChanges && "request-changes"
      : canApprove && "approve";
  const switchMyVerdict: ReviewFormMenu | undefined =
    canReview && otherVerdict
      ? (menu, side) =>
          reviewPopover(menu, { side, decisionOnOpen: otherVerdict })
      : undefined;
  const pageOrder = [...placed].sort((a, b) =>
    a.el === b.el
      ? 0
      : a.el.compareDocumentPosition(b.el) & Node.DOCUMENT_POSITION_FOLLOWING
        ? -1
        : 1,
  );
  const commentOnRevision = (requestChanges = false, commentOnly = false) => {
    if (!view.permissions.canComment) return;
    setDraft({
      anchor: null,
      section: firstPage,
      requestChanges,
      commentOnly,
    });
  };
  const startComment = (
    requestChanges = false,
    key = current,
    foot?: Element | null,
  ) => {
    if (key === SUMMARY || key === OVERVIEW) {
      commentOnRevision(requestChanges, key === SUMMARY);
      if (!inline) {
        window.scrollTo({
          top: 0,
          behavior: prefersReducedMotion() ? "auto" : "smooth",
        });
      }
      return;
    }
    if (!view.permissions.canComment) return;
    setDraft({
      anchor: sections.find((s) => s.key === key)?.anchor ?? null,
      section: key,
      requestChanges,
      foot,
    });
  };

  const startThread = (anchor: ReviewAnchor, underThread?: string) => {
    const at = changeElement(anchor);
    const section = sections.find((s) => s.el.contains(at));
    setDraft({
      anchor,
      section: section?.key ?? current,
      requestChanges: false,
      underThread,
    });
    if (section) {
      lockScroll();
      setCurrent(section.key);
    }
    if (at && !underThread && !inline) scrollToEl(at, 56);
  };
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
  const newThreadBeside = (p: Placed) => {
    const anchor = p.item.comment.anchor;
    if (isGeneral(p) || !anchor || anchor.type === "comment") {
      commentOnRevision();
    } else {
      startThread(anchor, p.item.comment.id);
    }
  };

  const selectPage = (e: React.MouseEvent) => {
    const t = e.target;
    if (!active || !(t instanceof Element)) return;
    const key = sections.find((s) => s.el.contains(t))?.key;
    if (!key || key === current) return;
    if (
      !inline ||
      t.closest(INTERACTIVE) ||
      window.getSelection()?.toString()
    ) {
      lockScroll();
      setCurrent(key);
    } else {
      go(key);
    }
  };
  const labelOf = (
    key: string,
    c: Pick<ReviewComment, "anchor" | "anchorMissing">,
  ) =>
    threadLabel(
      c,
      view.changes,
      sections.find((s) => s.key === key),
    );
  const setDraftMode = (requestChanges: boolean) =>
    setDraft((d) => d && { ...d, requestChanges });
  const draftKey = (d: Draft) =>
    `new:${endpoints.base}:${JSON.stringify(d.anchor)}`;
  // Keyed, so text typed for one line never carries over to another.
  const draftCard = (d: Draft, ready: boolean) => (
    <DraftCard
      key={draftKey(d)}
      phone={inline}
      draftKey={draftKey(d)}
      draft={d}
      label={labelOf(d.section, { anchor: d.anchor, anchorMissing: false })}
      placed={ready}
      canRequestChanges={canRequestChanges && !d.commentOnly}
      onMode={setDraftMode}
      onCancel={() => setDraft(null)}
      onPost={async (text) => {
        const threadsBeforeSend = new Set(placed.map((p) => p.item.comment.id));
        setDraft((now) => now && { ...now, threadsBeforeSend });
        try {
          await post(text, d.anchor, d.requestChanges);
        } catch (e) {
          // Still a draft, so no later comment may take over from it.
          setDraft((now) =>
            now?.threadsBeforeSend === threadsBeforeSend
              ? { ...now, threadsBeforeSend: undefined }
              : now,
          );
          throw e;
        }
        // Unless another was started since.
        setDraft((now) =>
          now?.threadsBeforeSend === threadsBeforeSend ? null : now,
        );
      }}
    />
  );
  const openComments = () => {
    if (here.length) openSheet(shown);
    else startComment();
  };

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

  const glyph = (key: string, at: string) => (
    <SectionGlyph
      commented={commented.has(key)}
      flagged={flagged.has(key)}
      current={at === key}
    />
  );
  const outlineItem = (
    { key, label }: Pick<Section, "key" | "label">,
    i: number,
  ) => (
    <button
      key={`${key}:${i}`}
      type="button"
      className={clsx(
        styles.outlineItem,
        current === key && styles.outlineItemCurrent,
      )}
      onClick={() => go(key)}
    >
      {glyph(key, current)}
      <span className={styles.outlineLabel}>{label}</span>
    </button>
  );

  const pagerLabel =
    shown === SUMMARY || changeCount === 0 ? (
      "Summary"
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

  const railThread = (
    p: Placed,
    rest?: Partial<Parameters<typeof RailThread>[0]>,
  ) => (
    <RailThread
      key={p.item.comment.id}
      placed={p}
      label={labelOf(p.section, p.item.comment)}
      own={own}
      open={isOpen(p)}
      canReply={view.permissions.canComment}
      onReply={reply}
      onOpen={() => openThread(p)}
      reacting={reacting}
      {...rest}
    />
  );

  const verdictMenu = (side?: "top" | "bottom") =>
    myVerdict ? (
      <ChosenVerdict
        verdict={myVerdict}
        onRetract={retractVerdict}
        onEdit={editMyReview}
        onSwitch={switchMyVerdict}
        short={inline}
        side={side}
      />
    ) : null;

  const sheetThreads = pageOrder.filter((p) =>
    sheet.thread
      ? p.item.comment.id === sheet.thread
      : p.section === sheet.section,
  );
  const sheetTitle = sheet.thread
    ? sheetThreads[0]?.item.comment.decision === "comment"
      ? "Comment"
      : "Review"
    : sheet.section === OVERVIEW
      ? "General comments"
      : `Comments on ${
          sections.find((s) => s.key === sheet.section)?.label ?? "this change"
        }`;
  const closeSheet = () => {
    setSheet((s) => ({ ...s, open: false }));
    setActiveThread(null);
  };
  const commentSheet = inline && (
    <BottomSheet
      // A thread shown alone takes the sheet with it when it's deleted.
      open={sheet.open && (!sheet.thread || sheetThreads.length > 0)}
      onOpenChange={closeSheet}
      title={sheetTitle}
      header={
        <Flex align="center" justify="between" gap="3">
          <Heading as="h5" size="sm" mb="0">
            {sheetTitle}
          </Heading>
          <Button variant="ghost" size="sm" onClick={closeSheet}>
            Close
          </Button>
        </Flex>
      }
      footer={
        !sheet.thread &&
        view.permissions.canComment && (
          <Button
            variant="outline"
            size="md"
            icon={<CommentPlusIcon />}
            onClick={() => startComment(false, sheet.section)}
          >
            Comment…
          </Button>
        )
      }
    >
      <Flex direction="column" gap="2">
        {sheetThreads.map((p) => railThread(p, { open: true }))}
        {sheetThreads.length === 0 && (
          <Text size="sm" color="text-low">
            No comments yet
          </Text>
        )}
      </Flex>
    </BottomSheet>
  );
  const actions = (
    <Slot
      render={ribbonActions}
      with={{ publishPopover, verdictMenu: verdictMenu() }}
    />
  );
  const activity = (
    <span className={styles.allCommentsTrigger}>
      <ActivityMenu
        sheet={inline}
        open={historyOpen}
        setOpen={setHistoryOpen}
        title="Revision history"
        tools={
          <Switch
            id="review-history-comments"
            size="sm"
            label="Show comments"
            value={showHistoryComments}
            onChange={setShowHistoryComments}
          />
        }
        trigger={
          <ActivityButton
            label="Revision history"
            icon={<HistoryIcon />}
            compact={inline}
            tooltip={inline ? undefined : "Revision history"}
          />
        }
      >
        {historyFeed}
      </ActivityMenu>
      <ActivityMenu
        sheet={inline}
        open={allOpen}
        setOpen={setAllOpen}
        title="Comments"
        trigger={
          <ActivityButton
            label={`Comments: ${commentCount}`}
            icon={<PiChatsCircle size={20} />}
            count={commentCount}
            compact={inline}
            tooltip={inline ? undefined : "Comments"}
          />
        }
        tools={
          pageOrder.length > 1 && (
            <CommentSort sort={commentSort} setSort={setCommentSort} />
          )
        }
      >
        <CommentList
          threads={sortThreads(pageOrder, commentSort)}
          onPick={(p) => {
            setAllOpen(false);
            jumpToThread(p, true);
          }}
        />
      </ActivityMenu>
    </span>
  );

  return (
    <div
      ref={layoutRef}
      className={clsx(
        styles.layout,
        inline && styles.phone,
        mode === "mid" && styles.noOutline,
      )}
      style={
        {
          "--review-sticky-top":
            stickyTop === undefined ? "var(--tabs-bottom)" : `${stickyTop}px`,
          ...(inline && { "--review-ribbon-h": `${ribbonH}px` }),
          ...(inline &&
            actionsEnd !== null && {
              "--review-actions-end": `${actionsEnd}px`,
            }),
          ...(!inline &&
            actionsW > 0 && {
              "--review-actions-room": `calc(${actionsW}px + var(--space-5))`,
            }),
        } as React.CSSProperties
      }
    >
      <div ref={pinProbe} className={styles.pinProbe} aria-hidden />
      {inline && (
        <div ref={ribbonRef} className={styles.ribbon}>
          <div className={styles.ribbonActions}>{actions}</div>
          {activity}
        </div>
      )}

      {mode === "full" && (
        <nav className={styles.outline} aria-label="Changes">
          <ScrollArea className={styles.about}>
            <div className={styles.aboutBody}>
              {about}
              <ReviewerList view={view} mutate={refresh} />
            </div>
          </ScrollArea>
          {(sections.length > 0 || active) && (
            <>
              <div className={styles.outlineHead}>Changes</div>
              <ScrollArea className={styles.outlineScroll}>
                <div className={styles.outlineList}>
                  {sections.map(outlineItem)}
                  {sections.length > 0 && active && (
                    <Separator size="4" my="2" />
                  )}
                  {active &&
                    outlineItem(
                      { key: SUMMARY, label: "Summary" },
                      sections.length,
                    )}
                </div>
              </ScrollArea>
            </>
          )}
        </nav>
      )}

      <div className={clsx(styles.main, inline && styles.mainRibbon)}>
        <div
          ref={contentRef}
          className={clsx(styles.content, !active && styles.noDock)}
        >
          {otherDrafts && (
            <div
              className={clsx(
                styles.headingNotice,
                !otherDrafts.promoted && styles.quietNotice,
              )}
            >
              {otherDrafts.content}
            </div>
          )}
          {notice && <div className={styles.headingNotice}>{notice}</div>}
          {!inline && (
            <div
              className={clsx(styles.floatingActions, afloat && styles.afloat)}
            >
              <div ref={actionsRef} className={styles.actionGroup}>
                {actions}
              </div>
            </div>
          )}
          <div ref={setHeadingEl} className={styles.heading}>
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
                            {mentionsAsText(thread.item.comment.text)}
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
                          onSwitch={switchMyVerdict}
                        >
                          {icon}
                        </RetractVerdictMenu>
                        {thread ? (
                          <button
                            type="button"
                            className={styles.decisionJump}
                            onClick={() => jumpToThread(thread, true)}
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
                    onClick={() => jumpToThread(thread, true)}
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
            <div className={styles.groupLabel}>
              <Flex align="center" gap="2">
                <Heading as="h2" size="lg" mb="0">
                  Changes
                </Heading>
                {sections.length > 0 && (
                  <div className={styles.groupCount}>
                    <Badge
                      label={String(sections.length)}
                      color="gray"
                      variant="soft"
                      radius="full"
                      size="sm"
                    />
                  </div>
                )}
              </Flex>
              {versions && (
                <Text size="sm" color="text-low" whiteSpace="nowrap">
                  <span className={styles.groupVersionsWord}>Revision </span>
                  {versions}
                </Text>
              )}
            </div>
            <div className={styles.groupActions}>
              {copyDiff}
              {formatSwitch}
            </div>
          </div>
          <Separator size="4" />
          {notices}
          <div ref={changesRef} className={styles.changes} onClick={selectPage}>
            <ReviewSectionState.Provider value={sectionState}>
              <Slot render={changes} with={commentOn} />
            </ReviewSectionState.Provider>
          </div>

          {active && (
            <div ref={summaryRef} className={styles.summary}>
              <Heading as="h3" size="md" mt="6" mb="3">
                Summary
              </Heading>
              <Flex direction="column" gap="4">
                {givesVerdict &&
                  !inline &&
                  (view.publish.requiresReview ||
                    !!myVerdict ||
                    view.reviewers.some(
                      (r) => r.type === "user" && r.userId === userId,
                    )) && (
                    <div className={styles.card}>
                      <Heading as="h4" size="sm" mb="1">
                        Your Review
                      </Heading>
                      <Flex
                        align="center"
                        justify="between"
                        gap="3"
                        wrap="wrap"
                      >
                        <Flex
                          align="center"
                          gap="2"
                          className={styles.reviewStatus}
                        >
                          {myVerdict && (
                            <ReviewerVerdictIcon
                              status={myVerdict}
                              name="You"
                            />
                          )}
                          <Text color="text-low">
                            {myVerdict === "approved"
                              ? "You approved this draft"
                              : myVerdict === "changes-requested"
                                ? "You requested changes to this draft"
                                : canApprove && canRequestChanges
                                  ? "Approve this draft, or request changes before it publishes"
                                  : canApprove
                                    ? "Approve this draft before it publishes"
                                    : CONTRIBUTOR_APPROVAL_BLOCKED}
                          </Text>
                        </Flex>
                        <div className={styles.decisions}>
                          <ReviewDecisions
                            myVerdict={myVerdict}
                            reviewPopover={reviewPopover}
                            onRetract={retractVerdict}
                            onEdit={editMyReview}
                            canApprove={canApprove}
                            canRequestChanges={canRequestChanges}
                          />
                        </div>
                      </Flex>
                    </div>
                  )}
                {publishChecklist(!canReview)}
              </Flex>
            </div>
          )}

          {active &&
            dockSlot &&
            createPortal(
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
                    onClick={() => startComment(true, current, dockSlot)}
                  >
                    Request changes
                  </Button>
                )}
                {view.permissions.canComment && (
                  <Button
                    variant="outline"
                    size="md"
                    icon={<CommentPlusIcon />}
                    onClick={() => startComment(false, current, dockSlot)}
                  >
                    Comment…
                  </Button>
                )}
              </div>,
              dockSlot,
            )}
          {active && inline && (
            <div
              className={styles.dockWrap}
              onPointerDown={commitShown}
              onFocus={commitShown}
            >
              {shown === OVERVIEW ? (
                <div className={styles.dock}>
                  <Text>
                    <Text weight="semibold">{changeCount}</Text>{" "}
                    {changeCount === 1 ? "change" : "changes"}
                    {reviewing ? " to review" : ""}
                  </Text>
                  <span className={styles.dockSpacer} />
                  <Button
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
                  className={clsx(
                    styles.dock,
                    crowded && styles.dockCrowded,
                    nextLabel !== "Next" && styles.dockLongNext,
                  )}
                >
                  <Button
                    variant="outline"
                    size="md"
                    aria-label="Previous"
                    className={styles.dockPrevious}
                    disabled={index <= 0}
                    onClick={() => go(order[index - 1])}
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
                    {[
                      { key: OVERVIEW, label: "Overview" },
                      ...sections,
                      { key: SUMMARY, label: "Summary" },
                    ].map(({ key, label }, i) => (
                      <DropdownMenuItem
                        key={`${key}:${i}`}
                        onClick={() => go(key)}
                      >
                        <Flex align="center" gap="2">
                          {glyph(key, shown)}
                          {label}
                        </Flex>
                      </DropdownMenuItem>
                    ))}
                  </DropdownMenu>
                  <span className={styles.dockSpacer} />
                  {barComment && (
                    <Button
                      size="md"
                      variant="outline"
                      aria-label="Comment"
                      className={clsx(
                        styles.dockComment,
                        crowded && styles.dockIcon,
                      )}
                      icon={
                        <CommentCount
                          count={commentsIn(here.map((p) => p.item))}
                          adds={here.length === 0}
                        />
                      }
                      onClick={openComments}
                    >
                      <span className={styles.dockCommentWord}>Comment</span>
                    </Button>
                  )}
                  {shown !== SUMMARY ? (
                    <Button
                      variant={owesVerdict ? undefined : "outline"}
                      size="md"
                      icon={<PiCaretRight />}
                      iconPosition="right"
                      onClick={() => go(order[index + 1])}
                    >
                      {nextLabel}
                    </Button>
                  ) : givesVerdict ? (
                    (verdictMenu("top") ?? (
                      <ReviewDecisions
                        myVerdict={myVerdict}
                        reviewPopover={reviewPopover}
                        onRetract={retractVerdict}
                        onEdit={editMyReview}
                        canApprove={canApprove}
                        canRequestChanges={canRequestChanges}
                        short
                        side="top"
                      />
                    ))
                  ) : null}
                </div>
              )}
            </div>
          )}
        </div>

        <div className={styles.railColumn}>
          {!inline && <div className={styles.railTools}>{activity}</div>}
          <div
            ref={railRef}
            className={styles.rail}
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
              const active = activeThread === id && isOpen(p);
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
                    // Menus portal out of the card, but their clicks still bubble here.
                    const t = e.target;
                    if (
                      !(t instanceof Element) ||
                      !e.currentTarget.contains(t) ||
                      (t.closest(INTERACTIVE) &&
                        !t.closest("[data-thread-open]"))
                    ) {
                      return;
                    }
                    if (window.getSelection()?.isCollapsed === false) return;
                    revealThread(p);
                  }}
                >
                  {railThread(p, {
                    active,
                    onNewThread:
                      active &&
                      !draft &&
                      p.item.comment.decision !== "approve" &&
                      view.permissions.canComment
                        ? () => newThreadBeside(p)
                        : null,
                  })}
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
      {commentSheet}
      {inline && draft && draftCard(draft, true)}
    </div>
  );
}
