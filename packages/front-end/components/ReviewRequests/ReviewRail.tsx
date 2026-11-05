import { ReactNode, useEffect, useRef, useState } from "react";
import { Box, Flex, Separator } from "@radix-ui/themes";
import { date, formatShortAgo } from "shared/dates";
import type { ReviewAnchor } from "shared/validators";
import { useAuth } from "@/services/auth";
import Markdown from "@/components/Markdown/Markdown";
import CommentComposer from "@/components/Comments/CommentComposer";
import UserAvatar from "@/components/Avatar/UserAvatar";
import { PanelSection } from "@/components/Experiment/TabbedPage/ExperimentDetailsPanel";
import type {
  ReviewComment,
  ReviewRequestView,
} from "@/components/Notifications/types";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/ui/Tabs";
import ScrollArea from "@/ui/ScrollArea";
import SegmentedControl from "@/ui/SegmentedControl";
import Metadata from "@/ui/Metadata";
import Button from "@/ui/Button";
import Link from "@/ui/Link";
import Text from "@/ui/Text";
import Badge from "@/ui/Badge";
import ReviewerList, { PersonRow } from "./ReviewerList";
import type { ReviewEndpoints } from "./useReviewTarget";
import ReviewPublishPanel from "./ReviewPublishPanel";
import { ReviewStateBadge } from "./ReviewsSection";
import { RULE_TYPE_LABEL } from "./RuleCards";
import { commentDomId, flashComment, revealInChanges } from "./highlight";
import {
  commentThreads,
  entityNoun,
  entityRoute,
  joinNames,
  reviewTodoSummary,
  threadHas,
  type CommentFilter,
  type ReviewRequestEvent,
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

function RequestTab({
  view,
  mutate,
}: {
  view: ReviewRequestView;
  mutate: () => Promise<void>;
}) {
  const active = ACTIVE.includes(view.status);
  return (
    <Flex px="5" py="4" direction="column" gap="4">
      {active && (
        <>
          <PanelSection title="Publish">
            <ReviewPublishPanel
              view={view}
              refreshView={mutate}
              reviewTodo={reviewTodoSummary(view)}
            />
          </PanelSection>
          <EdgeSeparator />
        </>
      )}
      <ReviewerList view={view} mutate={mutate} />
      <EdgeSeparator />
      <PanelSection title="General">
        <Flex direction="column" gap="3">
          <Field label="Author">
            <PersonRow name={view.author?.name ?? ""} />
          </Field>
          {view.contributors.length > 0 && (
            <Field label="Contributors">
              {view.contributors.map((c) => (
                <PersonRow key={c.id} name={c.name} />
              ))}
            </Field>
          )}
          {view.owner && (
            <Field label="Owner">
              <PersonRow name={view.owner.name} />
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

function ObjectTab({ view }: { view: ReviewRequestView }) {
  const href = entityRoute(view.parent);
  const noun = entityNoun(view.parent?.type);
  const live = view.liveNow;
  const published = live.datePublished ?? live.dateUpdated;
  return (
    <Flex px="5" py="4" direction="column" gap="4">
      <PanelSection title={noun}>
        <Flex direction="column" gap="2">
          <Text weight="medium">{view.parent?.name || view.name}</Text>
          {href && <Link href={href}>Open {noun}</Link>}
        </Flex>
      </PanelSection>
      <EdgeSeparator />
      <PanelSection title="Revisions">
        <Flex direction="column" gap="3">
          {live.version !== null && (
            <Field label={`v${live.version} · live`}>
              {[
                live.publishedBy?.name,
                published ? formatShortAgo(new Date(published)) : null,
              ]
                .filter(Boolean)
                .join(" · ") || "—"}
            </Field>
          )}
          {view.versions.draft !== null && (
            <Field label={`v${view.versions.draft} · this draft`}>
              {view.status}
            </Field>
          )}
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

function anchorLabel(
  c: ReviewComment,
  changes: ReviewRequestView["changes"],
): string | null {
  const anchor = c.anchor;
  if (!anchor || anchor.type === "comment") return null;
  if (anchor.type === "field") return anchor.field;
  if (anchor.type === "path") return anchor.path || "/";
  if (c.anchorMissing) return `${anchor.env} · Removed rule`;
  const change = changes.rules.find((r) => r.ruleId === anchor.ruleId);
  const rule: unknown = change?.after ?? change?.before;
  let title = "Rule";
  if (rule && typeof rule === "object") {
    const description = "description" in rule ? rule.description : null;
    const type = "type" in rule ? rule.type : null;
    if (typeof description === "string" && description.trim()) {
      title = description.trim();
    } else {
      title =
        Object.entries(RULE_TYPE_LABEL).find(([k]) => k === type)?.[1] ?? title;
    }
  }
  return `${anchor.env} · ${title}`;
}

function CommentHeader({
  comment: c,
  reply = false,
}: {
  comment: ReviewComment;
  reply?: boolean;
}) {
  const state = DECISION_STATE[c.decision];
  const ago = formatShortAgo(new Date(c.dateCreated));
  return (
    <Flex align="center" gap="2" wrap="wrap" style={{ minHeight: 24 }}>
      <Text size="sm" weight="semibold">
        {c.author?.name || "Unknown"}
      </Text>
      {state && <ReviewStateBadge state={state} size="xs" />}
      <Text size="sm" color="text-low">
        {state || reply ? ago : `commented ${ago}`}
      </Text>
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

function CommentThread({
  item,
  view,
  canReply,
  onReply,
}: {
  item: Extract<ThreadItem, { kind: "comment" }>;
  view: ReviewRequestView;
  canReply: boolean;
  onReply: (parentId: string, text: string) => Promise<void>;
}) {
  const [replying, setReplying] = useState(false);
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
        <CommentHeader comment={c} />
        {c.text && <CommentCard comment={c} label={label} />}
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
                onClick={() => revealInChanges(showable)}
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
                <CommentHeader comment={r} reply />
                {r.text && (
                  <CommentCard
                    comment={r}
                    label={anchorLabel(r, view.changes)}
                  />
                )}
              </Box>
            ))}
            {replying && (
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
            )}
          </Flex>
        )}
      </Box>
    </Flex>
  );
}

function RequestItem({
  event,
  asked,
}: {
  event: ReviewRequestEvent;
  asked: string[];
}) {
  return (
    <Flex gap="2" align="start">
      <UserAvatar name={event.name} size="sm" variant="soft" />
      <Box flexGrow="1" minWidth="0" pt="1">
        <Text size="sm" color="text-mid">
          <Text weight="semibold" color="text-high">
            {event.name || "Someone"}
          </Text>{" "}
          {asked.length
            ? `requested review from ${joinNames(asked)}`
            : "requested review"}{" "}
          · {formatShortAgo(new Date(event.date))}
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

const FILTERS: { value: CommentFilter; label: string }[] = [
  { value: "all", label: "All" },
  { value: "reviews", label: "Reviews" },
  { value: "comments", label: "Comments" },
];

export type CommentFocus = { id: string; nonce: number };

function CommentsTab({
  view,
  endpoints,
  mutate,
  anchor,
  clearAnchor,
  requests,
  focus,
}: {
  view: ReviewRequestView;
  endpoints: ReviewEndpoints;
  mutate: () => Promise<void>;
  anchor: ReviewAnchor | null;
  clearAnchor: () => void;
  requests: ReviewRequestEvent[];
  focus: CommentFocus | null;
}) {
  const { apiCall } = useAuth();
  const [filter, setFilter] = useState<CommentFilter>("all");
  const narrowing: Narrowing | null =
    anchor && anchor.type !== "comment" ? anchor : null;
  const asked = view.reviewers.map((r) => r.name);
  const items = commentThreads({
    view,
    requests,
    filter,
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
      if (filter !== "all") setFilter("all");
      else if (narrowed) clearAnchor();
      return;
    }
    landed.current = focus.nonce;
    // After the panel and tab have laid out; a later render mustn't cancel it.
    window.setTimeout(() => flashComment(focus.id), 150);
  }, [focus, focusShown, filter, narrowed, clearAnchor]);

  const post = async (text: string, commentAnchor: ReviewAnchor | null) => {
    await apiCall(endpoints.commentUrl, {
      method: "POST",
      body: endpoints.commentBody(text, commentAnchor),
    });
    await mutate();
  };

  return (
    <Box px="5" py="4">
      <SegmentedControl
        size="sm"
        aria-label="Show"
        value={filter}
        setValue={setFilter}
        options={FILTERS}
        mb="3"
      />
      {narrowing && (
        <Flex align="center" gap="2" mb="3">
          <Text size="sm" color="text-mid">
            Comments on this {narrowing.type}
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
          {filter === "reviews" ? "No reviews yet." : "No comments yet."}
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
                  onReply={(parentId, text) =>
                    post(text, { type: "comment", id: parentId })
                  }
                />
              ) : (
                <RequestItem
                  key={item.event.id}
                  event={item.event}
                  asked={asked}
                />
              ),
            )}
          </Flex>
        </Box>
      )}
    </Box>
  );
}

export type RailTab = "request" | "object" | "comments";
const RAIL_TABS: RailTab[] = ["request", "object", "comments"];

// The review page's side panel, laid out as the experiment page's details
// panel: small tabs over a scrolling column of collapsible sections.
export default function ReviewRail(props: {
  view: ReviewRequestView;
  endpoints: ReviewEndpoints;
  mutate: () => Promise<void>;
  tab: RailTab;
  setTab: (tab: RailTab) => void;
  anchor: ReviewAnchor | null;
  clearAnchor: () => void;
  requests: ReviewRequestEvent[];
  focus: CommentFocus | null;
}) {
  const { tab, setTab, view } = props;
  const noun = entityNoun(view.parent?.type);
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
          <TabsTrigger value="object">{noun}</TabsTrigger>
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
          <RequestTab view={view} mutate={props.mutate} />
        </TabsContent>
        <TabsContent value="object">
          <ObjectTab view={view} />
        </TabsContent>
        <TabsContent value="comments">
          <CommentsTab
            view={view}
            endpoints={props.endpoints}
            mutate={props.mutate}
            anchor={props.anchor}
            clearAnchor={props.clearAnchor}
            requests={props.requests}
            focus={props.focus}
          />
        </TabsContent>
      </ScrollArea>
    </Tabs>
  );
}
