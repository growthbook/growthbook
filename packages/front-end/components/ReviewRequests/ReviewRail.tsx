import { ReactNode } from "react";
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
import Metadata from "@/ui/Metadata";
import Button from "@/ui/Button";
import Link from "@/ui/Link";
import Text from "@/ui/Text";
import Badge from "@/ui/Badge";
import ReviewerList, { PersonRow } from "./ReviewerList";
import type { ReviewEndpoints } from "./useReviewTarget";
import ReviewPublishPanel from "./ReviewPublishPanel";
import {
  entityNoun,
  entityRoute,
  joinNames,
  reviewTodoSummary,
  type ReviewRequestEvent,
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

const DECISION_LABEL = {
  comment: null,
  approve: { label: "Approved", color: "green" },
  "request-changes": { label: "Changes requested", color: "red" },
} as const;

function matchesAnchor(c: ReviewComment, anchor: ReviewAnchor): boolean {
  switch (anchor.type) {
    case "comment":
      return c.id === anchor.id;
    case "rule":
      // A rule can span environments; its comments are about the rule.
      return c.anchor?.type === "rule" && c.anchor.ruleId === anchor.ruleId;
    case "field":
      return c.anchor?.type === "field" && c.anchor.field === anchor.field;
    case "path":
      return c.anchor?.type === "path" && c.anchor.path === anchor.path;
  }
}

type TimelineItem =
  | { kind: "comment"; date: string; comment: ReviewComment }
  | { kind: "request"; date: string; event: ReviewRequestEvent };

function CommentItem({ comment: c }: { comment: ReviewComment }) {
  const decision = DECISION_LABEL[c.decision];
  return (
    <Flex gap="2" align="start">
      <UserAvatar name={c.author?.name ?? ""} size="sm" variant="soft" />
      <Box flexGrow="1" minWidth="0">
        <Flex align="center" gap="2" wrap="wrap" style={{ minHeight: 24 }}>
          <Text size="sm" weight="semibold">
            {c.author?.name || "Unknown"}
          </Text>
          {decision && (
            <Badge label={decision.label} color={decision.color} size="xs" />
          )}
          {c.anchor?.type === "rule" && (
            <Badge
              label={
                c.anchorMissing ? "Removed rule" : `Rule ${c.anchor.ruleId}`
              }
              color="gray"
              size="xs"
            />
          )}
          <Text size="sm" color="text-low">
            {formatShortAgo(new Date(c.dateCreated))}
          </Text>
        </Flex>
        {c.text && (
          <Box
            mt="1"
            px="3"
            py="2"
            style={{
              background: "var(--color-panel-solid)",
              border: "1px solid var(--gray-a5)",
              borderRadius: "var(--radius-3)",
            }}
          >
            <Markdown>{c.text}</Markdown>
          </Box>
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

function CommentsTab({
  view,
  endpoints,
  mutate,
  anchor,
  clearAnchor,
  requests,
  composerFocus,
}: {
  view: ReviewRequestView;
  endpoints: ReviewEndpoints;
  mutate: () => Promise<void>;
  anchor: ReviewAnchor | null;
  clearAnchor: () => void;
  requests: ReviewRequestEvent[];
  composerFocus: number;
}) {
  const { apiCall } = useAuth();
  const asked = view.reviewers.map((r) => r.name);
  const items: TimelineItem[] = [
    ...view.comments
      .filter((c) => !anchor || matchesAnchor(c, anchor))
      .map((c) => ({
        kind: "comment" as const,
        date: c.dateCreated,
        comment: c,
      })),
    ...(anchor
      ? []
      : requests.map((e) => ({
          kind: "request" as const,
          date: e.date,
          event: e,
        }))),
  ].sort((a, b) => new Date(b.date).getTime() - new Date(a.date).getTime());
  return (
    <Box px="5" py="4">
      {anchor && (
        <Flex align="center" gap="2" mb="3">
          <Text size="sm" color="text-mid">
            {anchor.type === "comment"
              ? "Linked comment"
              : `Comments on this ${anchor.type}`}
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
            key={composerFocus}
            autofocus={composerFocus > 0}
            mentions
            compact
            placeholder="Leave a comment…"
            onSubmit={async (text) => {
              await apiCall(endpoints.commentUrl, {
                method: "POST",
                body: endpoints.commentBody(
                  text,
                  anchor && anchor.type !== "comment" ? anchor : null,
                ),
              });
              await mutate();
            }}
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
                <CommentItem key={item.comment.id} comment={item.comment} />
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
  composerFocus: number;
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
            composerFocus={props.composerFocus}
          />
        </TabsContent>
      </ScrollArea>
    </Tabs>
  );
}
