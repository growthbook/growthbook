import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/router";
import omit from "lodash/omit";
import { Box, Flex, IconButton, Separator } from "@radix-ui/themes";
import {
  PiCaretDown,
  PiCaretLeft,
  PiCaretRight,
  PiPencilSimple,
} from "react-icons/pi";
import { date, formatShortAgo } from "shared/dates";
import { encodeAnchor, parseAnchor } from "shared/enterprise";
import type { ReviewAnchor } from "shared/validators";
import useApi from "@/hooks/useApi";
import { useLocalStorage } from "@/hooks/useLocalStorage";
import useMediaQuery from "@/hooks/useMediaQuery";
import { useAuth } from "@/services/auth";
import { useUser } from "@/services/UserContext";
import { NARROW_LAYOUT_BREAKPOINT_PX } from "@/components/Layout/constants";
import CollapsiblePanelLayout, {
  DetailsPanelToggle,
  PANEL_WIDTH_PX,
} from "@/components/CollapsiblePanelLayout";
import LoadingSpinner from "@/components/LoadingSpinner";
import SectionFrame from "@/components/SectionFrame";
import Markdown from "@/components/Markdown/Markdown";
import ReviewCommentPopover from "@/components/Reviews/ReviewCommentPopover";
import CommentComposer from "@/components/Comments/CommentComposer";
import { useRefreshNotifications } from "@/components/Notifications/useRefreshNotifications";
import type {
  InboxNeighbor,
  InboxPositionResponse,
  ReviewEngine,
  ReviewRequestView,
} from "@/components/Notifications/types";
import Heading from "@/ui/Heading";
import Text from "@/ui/Text";
import Badge from "@/ui/Badge";
import Button from "@/ui/Button";
import Callout from "@/ui/Callout";
import HelperText from "@/ui/HelperText";
import Tooltip from "@/ui/Tooltip";
import { TextField } from "@/ui/TextField";
import {
  DropdownMenu,
  DropdownMenuItem,
  MoreMenuTrigger,
} from "@/ui/DropdownMenu";
import { revealWhenDrawn } from "./highlight";
import ReviewChanges, { ReviewChangesCopyAs } from "./ReviewChanges";
import ReviewRail, { type CommentFocus, type RailTab } from "./ReviewRail";
import { useReviewHistory } from "./useReviewActivity";
import { reviewEndpoints, type ReviewEndpoints } from "./useReviewTarget";
import {
  entityNoun,
  reviewApiPath,
  reviewHref,
  reviewVersions,
  statusColor,
  statusLabel,
} from "./utils";

// The host page's details column pads its right side by this much; the rail
// runs through it to the window's edge, as the page's own panel does.
const COLUMN_END = "var(--column-end)";

const ACTIVE = ["draft", "pending-review", "approved", "changes-requested"];
const IN_REVIEW = ["pending-review", "approved", "changes-requested"];

// Beside the title, centred on its line.
const titleInline = {
  verticalAlign: "top",
  height: "var(--heading-line-height-6)",
  lineHeight: 0,
} as const;

function Section({
  title,
  aside,
  action,
  target,
  children,
}: {
  title: string;
  aside?: string;
  action?: React.ReactNode;
  target?: string;
  children: React.ReactNode;
}) {
  return (
    <Box mb="6" data-review-target={target}>
      <Flex align="center" gap="2" mb="3" style={{ minHeight: 28 }}>
        {/* As the Feature Flag page's section frames head theirs. */}
        <Heading as="h4" size="md" mb="0">
          {title}
        </Heading>
        {aside && (
          <Text size="md" color="text-low">
            {aside}
          </Text>
        )}
        {action && <Box ml="auto">{action}</Box>}
      </Flex>
      {children}
    </Box>
  );
}

function draftLine(view: ReviewRequestView): string {
  const { draft, base } = view.versions;
  const live = view.versions.live ?? view.liveNow.version;
  const name = `${ACTIVE.includes(view.status) ? "Draft" : "Revision"} v${draft ?? "?"}`;
  if (base !== null && (live === null || base === live)) {
    return `${name} based on v${base}`;
  }
  return live !== null ? `${name} · live is v${live}` : name;
}

export type ReviewPanel = {
  open: boolean;
  setOpen: (open: boolean) => void;
  width: number;
  setWidth: (width: number) => void;
};

// Narrow, the rail opens only on request, over the content.
export function useReviewPanel(): ReviewPanel {
  const [storedOpen, setStoredOpen] = useLocalStorage(
    "review-details-panel-open",
    true,
  );
  const [width, setWidth] = useLocalStorage(
    "review-details-panel-width",
    PANEL_WIDTH_PX,
  );
  const narrow = useMediaQuery(`(max-width: ${NARROW_LAYOUT_BREAKPOINT_PX}px)`);
  const [openWhileNarrow, setOpenWhileNarrow] = useState(false);
  useEffect(() => setOpenWhileNarrow(false), [narrow]);
  const [open, setOpen]: [boolean, (open: boolean) => void] = narrow
    ? [openWhileNarrow, setOpenWhileNarrow]
    : [storedOpen, setStoredOpen];
  return { open, setOpen, width, setWidth };
}

export type ReviewMenuAction = {
  label: string;
  onSelect: () => void;
  color?: "red";
  // Shown, greyed out, with why.
  disabledReason?: string;
};

type HostProps = {
  // Where the rail sticks: under the host page's own fixed header and tabs.
  stickyTop?: number;
  // Given when the host page's header toggles the rail.
  panel?: ReviewPanel;
  // The host's own revision tools (compare, revert), in the More menu.
  menuActions?: ReviewMenuAction[];
  // Why the host page refuses to publish (e.g. a locked Config).
  publishBlockedReason?: string;
  // The host page's data, refreshed after anything changes here.
  onChange?: () => unknown;
};

export default function ReviewView({
  engine,
  refKey,
  ...host
}: {
  engine: ReviewEngine;
  refKey: string;
} & HostProps) {
  const { data, error, mutate } = useApi<{ review: ReviewRequestView }>(
    reviewApiPath(engine, refKey),
  );
  const refreshNotifications = useRefreshNotifications();
  const { onChange } = host;
  const refresh = async () => {
    await Promise.all([mutate(), refreshNotifications(), onChange?.()]);
  };
  if (error) {
    return (
      <Box p="5">
        <Callout status="error">{error.message}</Callout>
      </Box>
    );
  }
  if (!data) return <LoadingSpinner />;
  return (
    <ReviewContent
      key={`${engine}:${refKey}`}
      view={data.review}
      engine={engine}
      refKey={refKey}
      endpoints={reviewEndpoints(engine, refKey)}
      refresh={refresh}
      {...host}
    />
  );
}

function ReviewContent({
  view,
  engine,
  refKey,
  endpoints,
  refresh,
  stickyTop,
  panel: hostPanel,
  menuActions = [],
  publishBlockedReason,
}: {
  view: ReviewRequestView;
  engine: ReviewEngine;
  refKey: string;
  endpoints: ReviewEndpoints;
  refresh: () => Promise<void>;
} & HostProps) {
  const router = useRouter();
  const { apiCall } = useAuth();
  const { userId } = useUser();
  // Only this review's place and neighbours, not the inbox's rows.
  const { data: around } = useApi<InboxPositionResponse>(
    `/reviews/inbox/position?engine=${engine}&ref=${encodeURIComponent(refKey)}`,
  );
  const position = around?.position ?? null;
  // An action can take this review out of the inbox. Its last neighbours stay,
  // so the reviewer can still move on.
  const [lastPosition, setLastPosition] = useState(position);
  useEffect(() => {
    if (position) setLastPosition(position);
  }, [position]);
  const arrows = position ?? lastPosition;
  const history = useReviewHistory(view);

  const [editingTitle, setEditingTitle] = useState<string | null>(null);
  const [editDescription, setEditDescription] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const anchorParam =
    typeof router.query.anchor === "string" ? router.query.anchor : null;
  const anchor = parseAnchor(anchorParam);
  // A comment deep link: ?comment=<id> or ?anchor=comment:<id>.
  const linkedComment =
    typeof router.query.comment === "string"
      ? router.query.comment
      : anchor?.type === "comment"
        ? anchor.id
        : null;
  const [focus, setFocus] = useState<CommentFocus | null>(null);
  const [railTab, setRailTab] = useState<RailTab>(
    anchor || linkedComment ? "comments" : "request",
  );
  // The anchor this page last set itself (a card's comment button), so a
  // link's anchor can be told from it.
  const ownAnchor = useRef<string | null>(null);
  // Keeps the page's tab (#review) when the anchor changes.
  const setAnchor = (next: ReviewAnchor | null) => {
    ownAnchor.current = next ? encodeAnchor(next) : null;
    const query = omit(router.query, "anchor");
    void router.replace(
      {
        pathname: router.pathname,
        query: next ? { ...query, anchor: encodeAnchor(next) } : query,
        hash: window.location.hash.slice(1) || undefined,
      },
      undefined,
      { shallow: true, scroll: false },
    );
  };

  const ownPanel = useReviewPanel();
  const panel = hostPanel ?? ownPanel;
  // The toggle is a fresh start: a width dragged out earlier is forgotten.
  const togglePanel = (open: boolean) => {
    panel.setWidth(PANEL_WIDTH_PX);
    panel.setOpen(open);
  };
  const showComments = () => {
    panel.setOpen(true);
    setRailTab("comments");
  };
  // Narrow, the panel lies over the page: it would hide what it points at.
  const narrow = useMediaQuery(`(max-width: ${NARROW_LAYOUT_BREAKPOINT_PX}px)`);
  // On arrival, and again when a later link (the bell) names another one.
  useEffect(() => {
    if (linkedComment) {
      panel.setOpen(true);
      setRailTab("comments");
      setFocus((prev) => ({
        id: linkedComment,
        nonce: (prev?.nonce ?? 0) + 1,
      }));
    } else if (anchorParam) {
      showComments();
    }
    // Follows the link only.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [linkedComment, anchorParam]);
  // A link that names a change (a bell row on a rule comment) also brings
  // that change into view; a card's own comment button is already in view.
  useEffect(() => {
    const linked = parseAnchor(anchorParam);
    if (!linked || linked.type === "comment") return;
    if (anchorParam === ownAnchor.current) return;
    return revealWhenDrawn(linked);
  }, [anchorParam]);

  const noun = entityNoun(
    view.parent?.type ?? (engine === "feature" ? "feature" : undefined),
  );
  // Untitled, it would repeat the entity's name the page already heads with.
  const title =
    view.title ||
    (view.versions.draft !== null
      ? `Revision ${view.versions.draft}`
      : view.name);
  const active = ACTIVE.includes(view.status);
  const changesFrom = reviewVersions(view);

  const go = (to: InboxNeighbor | null) => {
    const href = to ? reviewHref(to.parent, to.version) : null;
    if (href) void router.push(href);
  };

  const p = view.permissions;
  const canEditDescription = p.canEditDescription && active;
  // Open only while it can still save: a draft published meanwhile closes it.
  const editingDescription = editDescription && canEditDescription;
  const myVerdict =
    IN_REVIEW.includes(view.status) &&
    view.verdicts.some((v) => v.userId === userId && !v.stale);
  const canRecall = p.canRecall && IN_REVIEW.includes(view.status);
  const canDiscard = p.canDiscard && active;
  const canReopen = p.canReopen && view.status === "discarded";
  // Review leads for whoever it's asked of; for everyone else it's secondary.
  const lane = position?.lane ?? null;
  const reviewAskedOfMe =
    lane === "need" ||
    lane === "again" ||
    view.reviewers.some(
      (r) => r.type === "user" && r.userId === userId && r.state === "awaiting",
    );
  const lastActivity = [
    position?.lastActivityAt ?? null,
    view.opened,
    ...view.comments.map((c) => c.dateCreated),
    ...history.events.map((e) => e.date),
  ]
    .filter((d): d is string => !!d)
    .sort((a, b) => new Date(b).getTime() - new Date(a).getTime())
    .at(0);

  const post = (url: string, body?: string) => async () => {
    setActionError(null);
    try {
      await apiCall(url, { method: "POST", ...(body ? { body } : {}) });
      await refresh();
    } catch (e) {
      setActionError((e as Error).message);
    }
  };

  const saveTitle = async () => {
    const next = (editingTitle ?? "").trim();
    setEditingTitle(null);
    if (!next || next === title) return;
    await apiCall(endpoints.title.url, {
      method: endpoints.title.method,
      body: endpoints.title.body(next),
    });
    await refresh();
  };

  const menuItem = (a: ReviewMenuAction) => (
    <DropdownMenuItem
      key={a.label}
      color={a.color}
      disabled={!!a.disabledReason}
      tooltip={a.disabledReason}
      onClick={a.onSelect}
    >
      {a.label}
    </DropdownMenuItem>
  );
  const hasMenu =
    canRecall || myVerdict || canDiscard || canReopen || menuActions.length > 0;

  return (
    <Box
      style={{
        marginRight: `calc(-1 * ${COLUMN_END})`,
        width: `calc(100% + ${COLUMN_END})`,
      }}
      data-review-view={`${engine}:${refKey}`}
    >
      <Box pt="4" style={{ paddingRight: COLUMN_END }}>
        <Flex align="start" justify="between" gap="5">
          {editingTitle !== null ? (
            <Box style={{ minWidth: 320 }}>
              <TextField
                autoFocus
                size="lg"
                value={editingTitle}
                onChange={(e) => setEditingTitle(e.target.value)}
                onBlur={saveTitle}
                onKeyDown={(e) => {
                  if (e.key === "Enter") saveTitle();
                  if (e.key === "Escape") setEditingTitle(null);
                }}
              />
            </Box>
          ) : (
            <Box minWidth="0">
              <Heading
                as="h2"
                size="xl"
                weight="medium"
                color="text-high"
                overflowWrap="anywhere"
              >
                {title}
                {p.canEditTitle && active && (
                  <>
                    {/* Keeps the pencil on the title's last line. */}
                    {"⁠"}
                    <Flex
                      as="span"
                      display="inline-flex"
                      align="center"
                      style={titleInline}
                    >
                      <IconButton
                        variant="ghost"
                        color="violet"
                        radius="full"
                        size="1"
                        ml="2"
                        aria-label="Edit title"
                        onClick={() => setEditingTitle(title)}
                      >
                        <PiPencilSimple size={16} />
                      </IconButton>
                    </Flex>
                  </>
                )}
                <Flex
                  as="span"
                  display="inline-flex"
                  align="center"
                  style={titleInline}
                >
                  <Box
                    as="span"
                    ml="3"
                    position="relative"
                    top="1px"
                    data-review-status={view.status}
                  >
                    <Badge
                      label={statusLabel(view.status)}
                      color={statusColor(view.status)}
                      variant="solid"
                      radius="full"
                    />
                  </Box>
                </Flex>
              </Heading>
            </Box>
          )}
          <Flex
            align="center"
            gap="4"
            flexShrink="0"
            minHeight="var(--space-6)"
          >
            {arrows && (
              <Flex align="center" gap="2">
                <IconButton
                  variant="ghost"
                  color="gray"
                  size="1"
                  aria-label="Previous review"
                  disabled={!arrows.previous}
                  onClick={() => go(arrows.previous)}
                >
                  <PiCaretLeft />
                </IconButton>
                {position && (
                  <Tooltip content="Your open requests and the ones you are asked to review">
                    <span>
                      <Text size="sm" color="text-mid">
                        {position.index + 1} of {position.total}
                      </Text>
                    </span>
                  </Tooltip>
                )}
                <IconButton
                  variant="ghost"
                  color="gray"
                  size="1"
                  aria-label="Next review"
                  disabled={!arrows.next}
                  onClick={() => go(arrows.next)}
                >
                  <PiCaretRight />
                </IconButton>
              </Flex>
            )}
            {IN_REVIEW.includes(view.status) &&
              view.author?.id !== userId &&
              (p.canRequestChanges || p.canComment) && (
                <ReviewCommentPopover
                  submitUrl={endpoints.submitUrl}
                  onSubmit={
                    engine === "generic"
                      ? async (decision, comment) => {
                          await apiCall(`${endpoints.base}/review`, {
                            method: "POST",
                            body: JSON.stringify({ decision, comment }),
                          });
                        }
                      : undefined
                  }
                  canComment={p.canComment}
                  canRequestChanges={p.canRequestChanges}
                  canApprove={p.canApprove}
                  // The two verdicts differ only by blockSelfApproval.
                  isBlockedContributor={p.canRequestChanges && !p.canApprove}
                  storageKey={`review-draft:${engine}:${refKey}`}
                  onSuccess={() => {
                    // The whole list, so the review just posted shows.
                    if (anchor) setAnchor(null);
                    return refresh();
                  }}
                  trigger={
                    <Button
                      variant={reviewAskedOfMe ? "solid" : "outline"}
                      icon={<PiCaretDown />}
                      iconPosition="right"
                    >
                      Review
                    </Button>
                  }
                />
              )}
            {hasMenu && (
              <DropdownMenu
                menuPlacement="end"
                trigger={<MoreMenuTrigger label="Review actions" size="lg" />}
              >
                {menuActions.filter((a) => a.color !== "red").map(menuItem)}
                {canRecall && (
                  <DropdownMenuItem
                    onClick={post(`${endpoints.base}/recall-review`)}
                  >
                    Return to draft state
                  </DropdownMenuItem>
                )}
                {myVerdict && (
                  <DropdownMenuItem
                    onClick={post(`${endpoints.base}/undo-review`)}
                  >
                    Retract review
                  </DropdownMenuItem>
                )}
                {canReopen && (
                  <DropdownMenuItem onClick={post(`${endpoints.base}/reopen`)}>
                    Reopen as draft
                  </DropdownMenuItem>
                )}
                {menuActions.filter((a) => a.color === "red").map(menuItem)}
                {canDiscard && (
                  <DropdownMenuItem
                    color="red"
                    confirmation={{
                      confirmationTitle: "Discard Draft?",
                      getConfirmationContent: async () =>
                        "This closes the request without publishing it. You can reopen it as a draft later.",
                      cta: "Discard",
                      ctaColor: "red",
                      submit: post(
                        endpoints.discard,
                        engine === "generic" ? "{}" : undefined,
                      ),
                    }}
                  >
                    Discard draft
                  </DropdownMenuItem>
                )}
              </DropdownMenu>
            )}
          </Flex>
        </Flex>
        <Flex align="center" justify="between" gap="4" wrap="wrap" py="3">
          <Text color="text-mid">{draftLine(view)}</Text>
          <Flex align="center">
            <Text color="text-mid">
              {[
                view.opened ? `Opened ${date(view.opened)}` : null,
                lastActivity
                  ? `Updated ${formatShortAgo(new Date(lastActivity))}`
                  : null,
              ]
                .filter(Boolean)
                .join(" · ")}
            </Text>
            {!hostPanel && (
              <DetailsPanelToggle open={panel.open} setOpen={togglePanel} />
            )}
          </Flex>
        </Flex>
        {actionError && (
          <HelperText status="error" mb="3">
            {actionError}
          </HelperText>
        )}
      </Box>
      <Separator size="4" />

      <CollapsiblePanelLayout
        open={panel.open}
        top={stickyTop === undefined ? "var(--tabs-bottom)" : `${stickyTop}px`}
        width={panel.width}
        onWidthChange={panel.setWidth}
        onCollapse={() => panel.setOpen(false)}
        panel={
          <ReviewRail
            view={view}
            endpoints={endpoints}
            mutate={refresh}
            tab={railTab}
            setTab={setRailTab}
            anchor={anchor}
            clearAnchor={() => setAnchor(null)}
            history={history}
            focus={focus}
            publishBlockedReason={publishBlockedReason}
            onReveal={narrow ? () => panel.setOpen(false) : undefined}
          />
        }
      >
        <Box
          pt="5"
          pb="6"
          style={
            {
              paddingRight: COLUMN_END,
              // Where a section's column heads stick: under the page's tabs.
              "--review-sticky-top":
                stickyTop === undefined
                  ? "var(--tabs-bottom)"
                  : `${stickyTop}px`,
            } as React.CSSProperties
          }
        >
          <SectionFrame
            title="Description"
            mb="6"
            actions={
              canEditDescription && !editingDescription ? (
                <IconButton
                  variant="ghost"
                  color="gray"
                  size="1"
                  radius="full"
                  aria-label="Edit description"
                  onClick={() => setEditDescription(true)}
                >
                  <PiPencilSimple />
                </IconButton>
              ) : undefined
            }
          >
            {editingDescription ? (
              <CommentComposer
                cta="Save"
                placeholder="Describe this revision..."
                initialValue={view.description}
                autofocus
                autofocusAtEnd
                allowEmpty
                onCancel={() => setEditDescription(false)}
                onSubmit={async (value) => {
                  await apiCall(endpoints.description.url, {
                    method: endpoints.description.method,
                    body: endpoints.description.body(value.trim()),
                  });
                  await refresh();
                  setEditDescription(false);
                }}
              />
            ) : view.description ? (
              <Markdown>{view.description}</Markdown>
            ) : (
              <Text color="text-low">No description</Text>
            )}
          </SectionFrame>
          <Section
            title="Changes"
            target="changes"
            aside={
              // The first revision has nothing before it.
              (view.versions.base ?? 0) > 0 && view.versions.draft !== null
                ? `${changesFrom.before} → ${changesFrom.after}`
                : undefined
            }
            action={
              <ReviewChangesCopyAs
                view={view}
                entityName={view.parent?.name || view.name}
                entityNoun={noun}
              />
            }
          >
            {view.divergence && (
              <Callout status="warning" size="sm" mb="3">
                Live changed after this draft was created.
              </Callout>
            )}
            <ReviewChanges
              view={view}
              entityName={view.parent?.name || view.name}
              entityNoun={noun}
              anchor={anchor}
              onComment={(next) => {
                setAnchor(next);
                showComments();
              }}
            />
          </Section>
        </Box>
      </CollapsiblePanelLayout>
    </Box>
  );
}
