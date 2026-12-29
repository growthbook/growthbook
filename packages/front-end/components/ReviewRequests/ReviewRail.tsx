import { ReactNode, useEffect, useRef, useState } from "react";
import { Box, Flex, Separator } from "@radix-ui/themes";
import { date, formatShortAgo } from "shared/dates";
import type { ReviewAnchor } from "shared/validators";
import { useAuth } from "@/services/auth";
import { useUser } from "@/services/UserContext";
import Markdown from "@/components/Markdown/Markdown";
import CommentComposer from "@/components/Comments/CommentComposer";
import UserAvatar from "@/components/Avatar/UserAvatar";
import { PanelSection } from "@/components/DetailsPanel";
import {
  MarkdownValue,
  PanelEditButton,
} from "@/components/DetailsPanelFields";
import type {
  ReviewComment,
  ReviewRequestView,
} from "@/components/Notifications/types";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/ui/Tabs";
import ScrollArea from "@/ui/ScrollArea";
import Metadata from "@/ui/Metadata";
import Button from "@/ui/Button";
import Link from "@/ui/Link";
import Text from "@/ui/Text";
import Badge from "@/ui/Badge";
import {
  DropdownMenu,
  DropdownMenuItem,
  MoreMenuTrigger,
} from "@/ui/DropdownMenu";
import ReviewerList, { ReviewerRow } from "./ReviewerList";
import type { ReviewEndpoints } from "./useReviewTarget";
import ReviewPublishPanel from "./ReviewPublishPanel";
import { ReviewStateBadge } from "./ReviewStateBadge";
import { RULE_TYPE_LABEL } from "./RuleCards";
import { commentDomId, flashComment, revealInChanges } from "./highlight";
import {
  anchorFieldLabel,
  commentThreads,
  reviewTodoSummary,
  threadHas,
  type ReviewEvent,
  type ReviewHistory,
  type ThreadItem,
} from "./utils";

const ACTIVE = ["draft", "pending-review", "approved", "changes-requested"];

// Runs edge to edge, past the panel's padding.
function EdgeSeparator() {
  return (
    <Box mx="-5">
      <Separator size="4" />
    </Box>
  );
}

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <Metadata
      size="sm"
      stacked
      label={label}
      value={
        <Text as="div" size="sm" color="text-high">
          {children}
        </Text>
      }
    />
  );
}

function revisionLine(view: ReviewRequestView): string {
  const { draft, base } = view.versions;
  const live = view.versions.live ?? view.liveNow.version;
  const from = base !== null && base === live ? `v${base} → ` : "";
  return `${from}v${draft ?? "?"}${live !== null ? ` · live is v${live}` : ""}`;
}

// The revision's description, edited in place: its pencil swaps the text for
// the composer.
function DescriptionField({
  view,
  endpoints,
  mutate,
}: {
  view: ReviewRequestView;
  endpoints: ReviewEndpoints;
  mutate: () => Promise<void>;
}) {
  const { apiCall } = useAuth();
  const [editing, setEditing] = useState(false);
  const canEdit =
    view.permissions.canEditDescription && ACTIVE.includes(view.status);
  return (
    <Metadata
      size="sm"
      stacked
      label="Description"
      action={
        canEdit && !editing ? (
          <PanelEditButton
            label="Edit description"
            onClick={() => setEditing(true)}
          />
        ) : null
      }
      value={
        // Open only while it can still save: a draft published meanwhile
        // closes it.
        editing && canEdit ? (
          <Box width="100%">
            <CommentComposer
              cta="Save"
              placeholder="Describe this revision..."
              initialValue={view.description}
              autofocus
              autofocusAtEnd
              allowEmpty
              compact
              onCancel={() => setEditing(false)}
              onSubmit={async (value) => {
                await apiCall(endpoints.description.url, {
                  method: endpoints.description.method,
                  body: endpoints.description.body(value.trim()),
                });
                await mutate();
                setEditing(false);
              }}
            />
          </Box>
        ) : (
          <MarkdownValue markdown={view.description} />
        )
      }
    />
  );
}

function RequestTab({
  view,
  endpoints,
  mutate,
  publishBlockedReason,
}: {
  view: ReviewRequestView;
  endpoints: ReviewEndpoints;
  mutate: () => Promise<void>;
  publishBlockedReason?: string;
}) {
  const active = ACTIVE.includes(view.status);
  return (
    <Flex px="5" py="4" direction="column" gap="4">
      <ReviewerList view={view} mutate={mutate} />
      <EdgeSeparator />
      {active && (
        <>
          <PanelSection title="Publish">
            <ReviewPublishPanel
              view={view}
              refreshView={mutate}
              reviewTodo={reviewTodoSummary(view)}
              publishBlockedReason={publishBlockedReason}
            />
          </PanelSection>
          <EdgeSeparator />
        </>
      )}
      <PanelSection title="General">
        <Flex direction="column" gap="3">
          <DescriptionField view={view} endpoints={endpoints} mutate={mutate} />
          <Field label="Author">
            <ReviewerRow name={view.author?.name ?? ""} />
          </Field>
          {view.contributors.length > 0 && (
            <Field label="Contributors">
              {view.contributors.map((c) => (
                <ReviewerRow key={c.id} name={c.name} />
              ))}
            </Field>
          )}
          {view.owner && (
            <Field label="Owner">
              <ReviewerRow name={view.owner.name} />
            </Field>
          )}
          {view.opened && (
            <Field label="Opened">
              {date(view.opened)} · {formatShortAgo(new Date(view.opened))}
            </Field>
          )}
          {view.project && <Field label="Project">{view.project.name}</Field>}
          {view.environments.length > 0 && (
            <Field label="Environments">
              <Flex gap="1" wrap="wrap">
                {view.environments.map((env) => (
                  <Badge key={env} label={env} color="gray" size="xs" />
                ))}
              </Flex>
            </Field>
          )}
          <Field label="Revision">{revisionLine(view)}</Field>
        </Flex>
      </PanelSection>
    </Flex>
  );
}

const DECISION_STATE = {
  comment: null,
  approve: "approved",
  "request-changes": "changes",
} as const;

type Narrowing = Exclude<ReviewAnchor, { type: "comment" }>;

function matchesAnchor(c: ReviewComment, anchor: Narrowing): boolean {
  switch (anchor.type) {
    case "rule":
      // A rule can span environments; its comments are about the rule.
      return c.anchor?.type === "rule" && c.anchor.ruleId === anchor.ruleId;
    case "field":
      return c.anchor?.type === "field" && c.anchor.field === anchor.field;
    case "path":
      return c.anchor?.type === "path" && c.anchor.path === anchor.path;
  }
}

function ruleDescription(
  changes: ReviewRequestView["changes"],
  ruleId: string,
): string | null {
  const change = changes.rules.find((r) => r.ruleId === ruleId);
  const rule: unknown = change?.after ?? change?.before;
  if (!rule || typeof rule !== "object" || !("description" in rule)) {
    return null;
  }
  const { description } = rule;
  return typeof description === "string" && description.trim()
    ? description.trim()
    : null;
}

function anchorLabel(
  c: ReviewComment,
  changes: ReviewRequestView["changes"],
): string | null {
  const anchor = c.anchor;
  if (!anchor || anchor.type === "comment") return null;
  if (anchor.type === "field" || anchor.type === "path") {
    return anchorFieldLabel(anchor);
  }
  if (c.anchorMissing) return `${anchor.env} · Removed rule`;
  let title = ruleDescription(changes, anchor.ruleId);
  if (!title) {
    const change = changes.rules.find((r) => r.ruleId === anchor.ruleId);
    const rule: unknown = change?.after ?? change?.before;
    const type =
      rule && typeof rule === "object" && "type" in rule ? rule.type : null;
    title =
      Object.entries(RULE_TYPE_LABEL).find(([k]) => k === type)?.[1] ?? "Rule";
  }
  return `${anchor.env} · ${title}`;
}

function CommentHeader({
  comment: c,
  reply = false,
  withdrawn = false,
  actions,
}: {
  comment: ReviewComment;
  reply?: boolean;
  withdrawn?: boolean;
  actions?: ReactNode;
}) {
  const state = DECISION_STATE[c.decision];
  const ago = formatShortAgo(new Date(c.dateCreated));
  return (
    <Flex align="start" gap="2">
      <Flex
        align="center"
        gap="2"
        wrap="wrap"
        flexGrow="1"
        minWidth="0"
        style={{ minHeight: 24 }}
      >
        <Text size="sm" weight="semibold">
          {c.author?.name || "Unknown"}
        </Text>
        {state && (
          <ReviewStateBadge state={state} size="xs" muted={withdrawn} />
        )}
        {withdrawn && (
          <Badge label="Retracted" color="gray" variant="solid" size="xs" />
        )}
        <Text size="sm" color="text-low">
          {state || reply ? ago : `commented ${ago}`}
        </Text>
      </Flex>
      {actions && <Box flexShrink="0">{actions}</Box>}
    </Flex>
  );
}

function CommentCard({
  comment: c,
  label,
}: {
  comment: ReviewComment;
  label: string | null;
}) {
  return (
    <Box
      data-comment-card=""
      mt="1"
      px="3"
      py="2"
      style={{
        background: "var(--color-panel-solid)",
        border: "1px solid var(--gray-a5)",
        borderRadius: "var(--radius-3)",
      }}
    >
      {label && (
        <Box mb="1">
          <Badge label={label} color="gray" size="xs" radius="small" />
        </Box>
      )}
      <Markdown>{c.text}</Markdown>
    </Box>
  );
}

type OwnComments = {
  canEdit: (c: ReviewComment) => boolean;
  canDelete: (c: ReviewComment) => boolean;
  onEdit: (id: string, text: string) => Promise<void>;
  onDelete: (id: string) => Promise<void>;
};

function CommentEntry({
  comment: c,
  label,
  reply = false,
  withdrawn = false,
  own,
}: {
  comment: ReviewComment;
  label: string | null;
  reply?: boolean;
  withdrawn?: boolean;
  own: OwnComments;
}) {
  const [editing, setEditing] = useState(false);
  const canEdit = own.canEdit(c);
  const canDelete = own.canDelete(c);
  return (
    <>
      <CommentHeader
        comment={c}
        reply={reply}
        withdrawn={withdrawn}
        actions={
          !editing && (canEdit || canDelete) ? (
            <DropdownMenu
              trigger={
                <MoreMenuTrigger
                  label="Comment actions"
                  size="sm"
                  style={{ margin: 0 }}
                />
              }
              variant="soft"
              menuPlacement="end"
            >
              {canEdit && (
                <DropdownMenuItem onClick={() => setEditing(true)}>
                  Edit
                </DropdownMenuItem>
              )}
              {canDelete && (
                <DropdownMenuItem
                  color="red"
                  confirmation={{
                    confirmationTitle: "Delete Comment",
                    cta: "Delete",
                    submit: () => own.onDelete(c.id),
                  }}
                >
                  Delete
                </DropdownMenuItem>
              )}
            </DropdownMenu>
          ) : null
        }
      />
      {editing ? (
        <Box mt="1">
          <CommentComposer
            autofocus
            mentions
            compact
            cta="Save"
            initialValue={c.text}
            onCancel={() => setEditing(false)}
            onSubmit={async (text) => {
              await own.onEdit(c.id, text);
              setEditing(false);
            }}
          />
        </Box>
      ) : (
        c.text && <CommentCard comment={c} label={label} />
      )}
    </>
  );
}

function CommentThread({
  item,
  view,
  canReply,
  onReply,
  own,
  onReveal,
}: {
  item: Extract<ThreadItem, { kind: "comment" }>;
  view: ReviewRequestView;
  canReply: boolean;
  onReply: (parentId: string, text: string) => Promise<void>;
  own: OwnComments;
  onReveal?: () => void;
}) {
  const [replying, setReplying] = useState(false);
  // Near the panel's bottom an opened reply box would hide its buttons.
  const replyBox = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (replying) replyBox.current?.scrollIntoView({ block: "nearest" });
  }, [replying]);
  const c = item.comment;
  const label = anchorLabel(c, view.changes);
  const anchor = c.anchor;
  const showable =
    anchor && anchor.type !== "comment" && !c.anchorMissing ? anchor : null;
  // A verdict without a comment is one line: nothing to reply to.
  const replyable = canReply && !!c.text;
  return (
    <Flex gap="2" align="start" id={commentDomId(c.id)}>
      <UserAvatar name={c.author?.name ?? ""} size="sm" variant="soft" />
      <Box flexGrow="1" minWidth="0">
        <CommentEntry
          comment={c}
          label={label}
          withdrawn={item.withdrawn}
          own={own}
        />
        {(replyable || showable) && (
          <Flex gap="3" mt="1">
            {replyable && (
              <Link size="sm" weight="medium" onClick={() => setReplying(true)}>
                Reply
              </Link>
            )}
            {showable && (
              <Link
                size="sm"
                weight="medium"
                onClick={() => {
                  onReveal?.();
                  revealInChanges(showable);
                }}
              >
                Show in Changes
              </Link>
            )}
          </Flex>
        )}
        {(item.replies.length > 0 || replying) && (
          <Flex
            direction="column"
            gap="3"
            mt="2"
            pl="3"
            style={{ borderLeft: "2px solid var(--gray-a4)" }}
          >
            {item.replies.map((r) => (
              <Box key={r.id} id={commentDomId(r.id)}>
                <CommentEntry
                  comment={r}
                  label={anchorLabel(r, view.changes)}
                  reply
                  own={own}
                />
              </Box>
            ))}
            {replying && (
              <Box ref={replyBox}>
                <CommentComposer
                  autofocus
                  mentions
                  compact
                  cta="Reply"
                  placeholder="Reply…"
                  onCancel={() => setReplying(false)}
                  onSubmit={async (text) => {
                    await onReply(c.id, text);
                    setReplying(false);
                  }}
                />
              </Box>
            )}
          </Flex>
        )}
      </Box>
    </Flex>
  );
}

// The log does not record who a request went to, so the line does not say.
function EventItem({ event }: { event: ReviewEvent }) {
  return (
    <Flex gap="2" align="start">
      <UserAvatar name={event.name} size="sm" variant="soft" />
      <Box flexGrow="1" minWidth="0" pt="1">
        <Text size="sm" color="text-mid">
          <Text size="sm" weight="semibold" color="text-high">
            {event.name || "Someone"}
          </Text>{" "}
          {event.verb}{" "}
          <Text size="sm" whiteSpace="nowrap">
            · {formatShortAgo(new Date(event.date))}
          </Text>
        </Text>
        {event.comment && (
          <Box mt="1">
            <Markdown>{event.comment}</Markdown>
          </Box>
        )}
      </Box>
    </Flex>
  );
}

export type CommentFocus = { id: string; nonce: number };

function CommentsTab({
  view,
  endpoints,
  mutate,
  anchor,
  clearAnchor,
  history,
  focus,
  onReveal,
}: {
  view: ReviewRequestView;
  endpoints: ReviewEndpoints;
  mutate: () => Promise<void>;
  anchor: ReviewAnchor | null;
  clearAnchor: () => void;
  history: ReviewHistory;
  focus: CommentFocus | null;
  onReveal?: () => void;
}) {
  const { apiCall } = useAuth();
  const { userId } = useUser();
  const narrowing: Narrowing | null =
    anchor && anchor.type !== "comment" ? anchor : null;
  const items = commentThreads({
    view,
    history,
    matches: narrowing ? (c) => matchesAnchor(c, narrowing) : undefined,
  });

  // A deep link lands once: widen the list if it hides the comment, then
  // scroll to it and outline it.
  const landed = useRef<number | null>(null);
  const focusShown = !!focus && items.some((i) => threadHas(i, focus.id));
  const narrowed = !!narrowing;
  useEffect(() => {
    if (!focus || landed.current === focus.nonce) return;
    if (!focusShown) {
      if (narrowed) clearAnchor();
      return;
    }
    landed.current = focus.nonce;
    // After the panel and tab have laid out; a later render mustn't cancel it.
    window.setTimeout(() => flashComment(focus.id), 150);
  }, [focus, focusShown, narrowed, clearAnchor]);

  const post = async (text: string, commentAnchor: ReviewAnchor | null) => {
    await apiCall(endpoints.commentUrl, {
      method: "POST",
      body: endpoints.commentBody(text, commentAnchor),
    });
    await mutate();
  };

  const mine = (c: ReviewComment) =>
    view.permissions.canComment && !!c.text && c.author?.id === userId;
  const own: OwnComments = {
    canEdit: mine,
    canDelete: (c) => mine(c) && c.decision === "comment",
    onEdit: async (id, text) => {
      await apiCall(endpoints.ownCommentUrl(id), {
        method: "PUT",
        body: JSON.stringify({ comment: text }),
      });
      await mutate();
    },
    onDelete: async (id) => {
      await apiCall(endpoints.ownCommentUrl(id), { method: "DELETE" });
      await mutate();
    },
  };

  return (
    <Box px="5" py="4">
      {narrowing && (
        <Flex align="center" gap="2" mb="3">
          <Text size="sm" color="text-mid">
            {narrowing.type === "rule"
              ? `Comments on ${ruleDescription(view.changes, narrowing.ruleId) ?? "this rule"}`
              : `Comments on ${anchorFieldLabel(narrowing).toLowerCase()}`}
          </Text>
          <Box ml="auto">
            <Button variant="ghost" size="sm" onClick={clearAnchor}>
              Show all
            </Button>
          </Box>
        </Flex>
      )}
      {view.permissions.canComment && (
        <Box mb="5">
          <CommentComposer
            mentions
            compact
            placeholder="Leave a comment…"
            onSubmit={(text) => post(text, narrowing)}
          />
        </Box>
      )}
      {items.length === 0 ? (
        <Text size="sm" color="text-low">
          No comments yet.
        </Text>
      ) : (
        <Box position="relative">
          {/* The thread line, behind the avatars. */}
          <Box
            position="absolute"
            top="12px"
            bottom="12px"
            style={{
              left: 11,
              width: 1,
              background: "var(--gray-a5)",
            }}
          />
          <Flex direction="column" gap="4" position="relative">
            {items.map((item) =>
              item.kind === "comment" ? (
                <CommentThread
                  key={item.comment.id}
                  item={item}
                  view={view}
                  canReply={view.permissions.canComment}
                  onReveal={onReveal}
                  onReply={(parentId, text) =>
                    post(text, { type: "comment", id: parentId })
                  }
                  own={own}
                />
              ) : (
                <EventItem key={item.event.id} event={item.event} />
              ),
            )}
          </Flex>
        </Box>
      )}
    </Box>
  );
}

export type RailTab = "request" | "comments";
const RAIL_TABS: RailTab[] = ["request", "comments"];

export default function ReviewRail(props: {
  view: ReviewRequestView;
  endpoints: ReviewEndpoints;
  mutate: () => Promise<void>;
  tab: RailTab;
  setTab: (tab: RailTab) => void;
  anchor: ReviewAnchor | null;
  clearAnchor: () => void;
  history: ReviewHistory;
  focus: CommentFocus | null;
  publishBlockedReason?: string;
  // Before "Show in Changes" scrolls the page.
  onReveal?: () => void;
}) {
  const { tab, setTab, view } = props;
  const commentCount = view.comments.length;
  return (
    <Tabs
      value={tab}
      onValueChange={(value) => {
        const next = RAIL_TABS.find((t) => t === value);
        if (next) setTab(next);
      }}
      style={{
        display: "flex",
        flexDirection: "column",
        flex: 1,
        minHeight: 0,
      }}
    >
      <Flex pt="2" align="center" flexShrink="0">
        <TabsList
          size="sm"
          style={{
            flex: 1,
            minWidth: 0,
            paddingInline: "calc(var(--space-5) - 2 * var(--space-1))",
          }}
        >
          <TabsTrigger value="request">Request</TabsTrigger>
          <TabsTrigger value="comments">
            Comments
            {commentCount > 0 && (
              <Badge
                label={commentCount.toString()}
                size="xs"
                color="gray"
                variant="soft"
                radius="full"
                ml="1"
              />
            )}
          </TabsTrigger>
        </TabsList>
      </Flex>
      <ScrollArea fill style={{ flex: 1, minHeight: 0 }}>
        <TabsContent value="request">
          <RequestTab
            view={view}
            endpoints={props.endpoints}
            mutate={props.mutate}
            publishBlockedReason={props.publishBlockedReason}
          />
        </TabsContent>
        <TabsContent value="comments">
          <CommentsTab
            view={view}
            endpoints={props.endpoints}
            mutate={props.mutate}
            anchor={props.anchor}
            clearAnchor={props.clearAnchor}
            history={props.history}
            focus={props.focus}
            onReveal={props.onReveal}
          />
        </TabsContent>
      </ScrollArea>
    </Tabs>
  );
}
