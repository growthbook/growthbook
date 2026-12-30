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
  PiTrash,
} from "react-icons/pi";
import { formatShortAgo } from "shared/dates";
import { isInReviewCycle } from "shared/enterprise";
import {
  isActiveDraftStatus,
  reviewAnchorSchema,
  type ReviewAnchor,
} from "shared/validators";
import { useAuth } from "@/services/auth";
import { useUser } from "@/services/UserContext";
import { mentionsAsText } from "@/components/Markdown/mentions";
import CommentComposer from "@/components/Comments/CommentComposer";
import UserAvatar from "@/components/Avatar/UserAvatar";
import OptionCheck from "@/components/Forms/OptionCheck";
import { revisionStatusIcon } from "@/components/Reviews/RevisionStatusBadge";
import type { EditedReview } from "@/components/Reviews/ReviewCommentPopover";
import { ReviewerVerdictIcon } from "@/components/Reviews/ReviewPeople";
import type {
  ReviewComment,
  ReviewRequestView,
} from "@/components/Notifications/types";
import Avatar from "@/ui/Avatar";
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
import HistoryFeed from "./HistoryFeed";
import HistoryIcon from "./HistoryIcon";
import styles from "./ReviewScroll.module.scss";
import RetractVerdictMenu, {
  type ReviewFormMenu,
  VerdictMenu,
} from "./RetractVerdictMenu";

const SUMMARY = "summary";
// On a phone, the revision's heading is a page of its own, before the changes.
const OVERVIEW = "overview";
const INTERACTIVE =
  'a, button, input, textarea, select, label, [role="button"], [role="menuitem"], [contenteditable="true"]';

// Where a verdict can be taken back: once it has moved the draft's status.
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
  // From the Summary, whose own buttons request changes.
  plain?: boolean;
  // The thread it was started under, which holds still above it.
  under?: string;
  // The page actions it was started from; its bottom edge sits level with
  // theirs.
  foot?: Element | null;
  // Once it's sent, the threads there were before it.
  sentAfter?: ReadonlySet<string>;
};
type Mode = "full" | "mid" | "phone";
export type RibbonTools = {
  // The Summary's publish controls in a popover on the trigger.
  publishPopover: (trigger: ReactNode) => ReactNode;
  // Your standing verdict's menu, to edit or retract it from the bar.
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

// Calls `read` now, and once a frame when what's under `el` changes.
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

// What a thread is about, e.g. "Rule 2: Experiment", a rule numbered as the
// outline does.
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
  const section = sections.find((s) => s.el === el || s.el.contains(el));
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
  // Out of the page: with its verdict, standing or not, and its age.
  byline?: boolean;
}) {
  const c = item.comment;
  return (
    <>
      {c.deleted ? (
        <Avatar size="sm" variant="soft" color="gray">
          <PiTrash />
        </Avatar>
      ) : (
        <UserAvatar name={c.author?.name ?? ""} size="sm" variant="soft" />
      )}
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
          <span className={styles.threadAge}>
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

const COMMENT_SORTS = { page: "Page order", newest: "Newest first" };

// Every thread on the revision. `threads` come in page order.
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
          className={styles.threadHead}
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
        <Box px="3" py="2">
          <Text size="sm" color="text-low">
            No comments yet
          </Text>
        </Box>
      )}
    </>
  );
}

// A square ghost button, its count in its corner. It passes on what a
// popover or sheet gives its trigger.
const ActivityButton = forwardRef<
  HTMLButtonElement,
  {
    label: string;
    icon: ReactNode;
    count?: number;
    // Smaller around the same icon, for a phone's bar.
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

// A popover, or on a phone a sheet across the bottom.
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
        <div className={styles.activitySheetList}>{children}</div>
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
          <Flex
            align="center"
            justify="between"
            gap="2"
            className={styles.allCommentsTools}
          >
            <Text size="sm" weight="semibold">
              {title}
            </Text>
            {tools}
          </Flex>
          <ScrollArea className={styles.allCommentsScroll}>
            <div className={styles.allCommentsList}>{children}</div>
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
  // Starts another thread where this one is.
  onNewThread?: (() => void) | null;
}) {
  const c = item.comment;
  const { attempt, error } = useAttempt();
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
            ? () => void attempt(() => own.onResolve(c.id))
            : null
        }
      />
    ) : null;
  // A standing verdict carries its color: red for changes, green for
  // approval. Open with replies, only its comment does, so they aren't part
  // of it.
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
      {/* Opens on its own while you're on its change; a click opens it now. */}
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
                        // Not a click on the card, which goes to its line.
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
  // Written in a sheet over the page.
  phone: boolean;
  draftKey: string;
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

// Lays the rail's cards beside what they're about. The one in focus sits
// level with its line; the rest give way above and below it.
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
  // Where the one in focus sits, when not level with its line.
  focusTop: number | null;
  // The page actions its bottom edge sits level with instead, if any.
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
          // In line order still, wherever the one in focus is held.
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
    // Nothing above the first line anything is anchored to, so what sits
    // over the heading stays clear: those that would be give way downward,
    // and only as far as they must.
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
    // The rail comes and goes with its comments; watch its grid while it's here.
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
      // An experiment's to-do list counts as one check, however long it is.
      const rows = [
        ...el.querySelectorAll<HTMLElement>(
          "[data-publish-todo], [data-publish-list-met]",
        ),
      ];
      const met = rows.filter(
        (r) => (r.dataset.met ?? r.dataset.publishListMet) === "1",
      ).length;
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
  // Beside the other verdict, a badge tells which is yours.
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
  myVerdict: string | null;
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
                // Filled only until you've given a verdict.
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
  // Given whether to name who else wrote it, which the outline does when
  // shown, and the way to comment on the revision as a whole, to place.
  heading: (people: boolean, comment: ReactNode) => ReactNode;
  formatSwitch: ReactNode;
  ribbonActions: (tools: RibbonTools) => ReactNode;
  // Copies the changes; beside their label, not on the ribbon.
  copyDiff?: ReactNode;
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
  // A strip above that one.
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
  // Where the pinned header and the action bar end.
  const pinProbe = useRef<HTMLDivElement>(null);
  const sections = useReviewSections(changesRef);
  const mode = useMode(layoutRef);
  const inline = mode === "phone";
  // The page you start on: the overview on a phone, else the first change.
  const firstPage = inline ? OVERVIEW : (sections[0]?.key ?? SUMMARY);
  // Open for review. A closed revision only shows its changes: no actions or
  // bar to page through them, and no page marked as the one under review.
  const active = isActiveDraftStatus(view.status);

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
  const [railBox, setRailBox] = useState<{
    end: number;
    width: number;
  } | null>(null);
  useEffect(() => {
    const el = ribbonRef.current;
    const col = railColRef.current;
    if (!el || !headingEl || !col) return;
    const observer = new ResizeObserver(() => {
      const bar = el.getBoundingClientRect();
      const rail = col.getBoundingClientRect();
      setRibbonH(el.offsetHeight);
      setActionsEnd(bar.right - headingEl.getBoundingClientRect().right);
      setRailBox({
        end: bar.right - rail.right,
        width: rail.width,
      });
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
  // ends under doesn't take over.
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

  // A page's actions sit below it; a phone's are in the bar instead.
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
  const publishChecklist = (panel: { publishPlaceholder?: boolean } = {}) => (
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
  // The one you just wrote from a page's Comment button stays where you wrote
  // it, until you leave it.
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
  // The posted comment takes over from its draft in the render it arrives in,
  // so its card never shows anywhere else first.
  const posted = placed.find(
    ({ item: { comment: c } }) =>
      draft?.sentAfter && !draft.sentAfter.has(c.id) && c.author?.id === userId,
  );
  if (draft && posted) {
    setDraft(null);
    if (!inline) {
      const { id } = posted.item.comment;
      setActiveThread(id);
      if (draft.foot) setJustPosted({ id, foot: draft.foot });
    }
  }
  // On a phone, the page whose threads the sheet shows, or the one thread you
  // picked; still them as it slides away.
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
  // A verdict of yours can take words later, even if it had none.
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

  // A deep link opens its thread, wherever it is, makes it the one you're
  // working in and brings it into view, once. On a phone that's in the sheet.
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
  // Of several threads in the sheet, the one you opened is in view.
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
    // On a phone, a draft is written over the page.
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
    focusFoot:
      focusId === "draft"
        ? (draft?.foot ?? null)
        : focusId === justPosted?.id
          ? postedFoot
          : null,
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
  const givesVerdict =
    canReview && (canApprove || canRequestChanges || myVerdict !== null);
  const crowded = shown === SUMMARY && givesVerdict;
  // Off the bar at the Summary for anyone not reviewing: the Summary takes no
  // comments itself.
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
  // Each verdict that stands, with the thread it was given in, if any.
  const decisions = view.verdicts
    .filter((v) => !v.stale)
    .map((v) => ({
      verdict: v,
      thread: verdictThread(placed, v),
    }));

  // Which change is under review. On a phone, the page you're on. Wider,
  // only while you're at it: pointing at it, or in its comments.
  const engaged = inline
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
  const jumpToThread = (p: Placed, alone = false) => {
    openThread(p);
    focusThread(p);
    revealThread(p);
    if (inline) openSheet(p.section, alone ? p.item.comment.id : null);
  };
  // Your standing verdict, in the form that gave it.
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
  // As they sit down the page: the revision's own first, then by change.
  const pageOrder = [...placed].sort((a, b) =>
    a.el === b.el
      ? 0
      : a.el.compareDocumentPosition(b.el) & Node.DOCUMENT_POSITION_FOLLOWING
        ? -1
        : 1,
  );
  // A comment on the revision as a whole, beside its heading.
  const commentOnRevision = (requestChanges = false, plain = false) => {
    if (!view.permissions.canComment) return;
    setDraft({
      anchor: null,
      section: firstPage,
      requestChanges,
      plain,
    });
  };
  const startComment = (
    requestChanges = false,
    key = current,
    foot?: Element | null,
  ) => {
    // From the summary, one on the revision as a whole, at its top.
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
    if (at && !under && !inline) scrollToEl(at, 56);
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
      canRequestChanges={canRequestChanges && !d.plain}
      onMode={setDraftMode}
      onCancel={() => setDraft(null)}
      onPost={async (text) => {
        const sentAfter = new Set(placed.map((p) => p.item.comment.id));
        setDraft((now) => now && { ...now, sentAfter });
        try {
          await post(text, d.anchor, d.requestChanges);
        } catch (e) {
          // Still a draft, so no later comment may take over from it.
          setDraft((now) =>
            now?.sentAfter === sentAfter
              ? { ...now, sentAfter: undefined }
              : now,
          );
          throw e;
        }
        // Not one started since this one's comment arrived.
        setDraft((now) => (now?.sentAfter === sentAfter ? null : now));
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
    myVerdict === "approved" || myVerdict === "changes-requested" ? (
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
          ...(actionsEnd !== null && {
            "--review-actions-end": `${actionsEnd}px`,
          }),
          "--review-ribbon-h": `${ribbonH}px`,
        } as React.CSSProperties
      }
    >
      <div ref={pinProbe} className={styles.pinProbe} aria-hidden />
      <div ref={ribbonRef} className={styles.ribbon}>
        <div className={styles.ribbonActions}>
          <Slot
            render={ribbonActions}
            with={{ publishPopover, verdictMenu: verdictMenu() }}
          />
        </div>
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
          </div>
        )}
      </div>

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
          {/* The first change's own room above it is the gap. */}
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
                {/* On a phone the bar carries the verdicts. With no review
                  needed, only for someone asked for one or who gave one. */}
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
                          {(myVerdict === "approved" ||
                            myVerdict === "changes-requested") && (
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
                {publishChecklist({
                  publishPlaceholder: !canReview,
                })}
              </Flex>
            </div>
          )}

          {active &&
            dockSlot &&
            createPortal(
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
                  {/* A draft picks comment or change request itself. */}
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
                      onClick={() =>
                        go(order[Math.min(order.length - 1, index + 1)])
                      }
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

        {/* Narrow, over the content's edge: a marker per thread whose line
            has no comment icon of its own. */}
        <div ref={railColRef} className={styles.railColumn}>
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
                    // Not from its controls (menus included, which portal
                    // out of it), only from the card or its open button.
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
