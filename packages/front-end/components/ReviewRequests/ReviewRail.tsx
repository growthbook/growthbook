import { ReactNode, useState } from "react";
import { Box, Flex } from "@radix-ui/themes";
import { date, formatShortAgo } from "shared/dates";
import type { ReviewAnchor } from "shared/validators";
import { useAuth } from "@/services/auth";
import Markdown from "@/components/Markdown/Markdown";
import MarkdownInput from "@/components/Markdown/MarkdownInput";
import type {
  ReviewComment,
  ReviewRequestView,
} from "@/components/Notifications/types";
import { Tabs, TabsList, TabsTrigger } from "@/ui/Tabs";
import Button from "@/ui/Button";
import Link from "@/ui/Link";
import Text from "@/ui/Text";
import Badge from "@/ui/Badge";
import HelperText from "@/ui/HelperText";
import ReviewerList, { PersonRow } from "./ReviewerList";
import type { ReviewEndpoints } from "./useReviewTarget";
import ReviewPublishPanel from "./ReviewPublishPanel";
import { entityNoun, entityRoute } from "./utils";

const ACTIVE = ["draft", "pending-review", "approved", "changes-requested"];

function Group({ title, children }: { title: string; children: ReactNode }) {
  return (
    <Box py="4" style={{ borderTop: "1px solid var(--gray-a5)" }}>
      <Text
        as="div"
        size="sm"
        weight="semibold"
        color="text-mid"
        textTransform="uppercase"
        mb="2"
      >
        {title}
      </Text>
      <Flex direction="column" gap="2">
        {children}
      </Flex>
    </Box>
  );
}

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <Box>
      <Text as="div" size="sm" color="text-mid">
        {label}
      </Text>
      <Text as="div" size="sm">
        {children}
      </Text>
    </Box>
  );
}

function RequestTab({
  view,
  mutate,
}: {
  view: ReviewRequestView;
  mutate: () => Promise<void>;
}) {
  const active = ACTIVE.includes(view.status);
  const { draft, base, live } = view.versions;
  return (
    <>
      <Group title="Contributors">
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
        <ReviewerList view={view} mutate={mutate} />
      </Group>
      <Group title="General">
        {view.opened && (
          <Field label="Opened">
            {date(view.opened)} · {formatShortAgo(new Date(view.opened))}
          </Field>
        )}
        {view.project && <Field label="Project">{view.project.name}</Field>}
        {view.owner && <Field label="Owner">{view.owner.name}</Field>}
        {view.environments.length > 0 && (
          <Field label="Environments">
            <Flex gap="1" wrap="wrap" mt="1">
              {view.environments.map((env) => (
                <Badge key={env} label={env} color="gray" size="xs" />
              ))}
            </Flex>
          </Field>
        )}
        <Field label="Revision">
          {base !== null ? `v${base} → ` : ""}v{draft ?? "?"}
          {live !== null ? ` · live is v${live}` : ""}
        </Field>
      </Group>
      {active && (
        <Group title="Publish">
          <ReviewPublishPanel view={view} refreshView={mutate} />
        </Group>
      )}
    </>
  );
}

function ObjectTab({ view }: { view: ReviewRequestView }) {
  const href = entityRoute(view.parent);
  const noun = entityNoun(view.parent?.type);
  return (
    <>
      <Group title={noun}>
        <Text weight="medium">{view.parent?.name || view.name}</Text>
        {href && <Link href={href}>Open {noun}</Link>}
      </Group>
      <Group title="Revisions">
        {view.liveNow.version !== null && (
          <Field label={`v${view.liveNow.version} · live`}>
            {[
              view.liveNow.publishedBy?.name,
              view.liveNow.datePublished || view.liveNow.dateUpdated
                ? formatShortAgo(
                    new Date(
                      view.liveNow.datePublished ??
                        view.liveNow.dateUpdated ??
                        "",
                    ),
                  )
                : null,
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
      </Group>
    </>
  );
}

const DECISION_LABEL = {
  comment: null,
  approve: { label: "Approved", color: "green" },
  "request-changes": { label: "Requested changes", color: "red" },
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

function CommentsTab({
  view,
  endpoints,
  mutate,
  anchor,
  clearAnchor,
}: {
  view: ReviewRequestView;
  endpoints: ReviewEndpoints;
  mutate: () => Promise<void>;
  anchor: ReviewAnchor | null;
  clearAnchor: () => void;
}) {
  const { apiCall } = useAuth();
  const [text, setText] = useState("");
  const [error, setError] = useState<string | null>(null);
  const comments = [...view.comments]
    .filter((c) => !anchor || matchesAnchor(c, anchor))
    .sort(
      (a, b) =>
        new Date(b.dateCreated).getTime() - new Date(a.dateCreated).getTime(),
    );
  return (
    <Box pt="4">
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
        <Box mb="4">
          <MarkdownInput
            value={text}
            setValue={setText}
            placeholder="Leave a comment…"
            showButtons={false}
            mentions
            compact
          />
          <Flex justify="end" gap="2" mt="2">
            <Button variant="ghost" onClick={() => setText("")}>
              Discard
            </Button>
            <Button
              disabled={!text.trim()}
              setError={setError}
              onClick={async () => {
                await apiCall(endpoints.commentUrl, {
                  method: "POST",
                  body: endpoints.commentBody(
                    text,
                    anchor && anchor.type !== "comment" ? anchor : null,
                  ),
                });
                setText("");
                await mutate();
              }}
            >
              Comment
            </Button>
          </Flex>
          {error && <HelperText status="error">{error}</HelperText>}
        </Box>
      )}
      <Flex direction="column" gap="4">
        {comments.length === 0 && (
          <Text size="sm" color="text-low">
            No comments yet.
          </Text>
        )}
        {comments.map((c) => {
          const decision = DECISION_LABEL[c.decision];
          return (
            <Box key={c.id}>
              <PersonRow name={c.author?.name ?? ""}>
                <Text size="sm" color="text-low">
                  {formatShortAgo(new Date(c.dateCreated))}
                </Text>
              </PersonRow>
              <Flex gap="1" ml="6" mb="1" wrap="wrap">
                {decision && (
                  <Badge
                    label={decision.label}
                    color={decision.color}
                    size="xs"
                  />
                )}
                {c.anchor?.type === "rule" && (
                  <Badge
                    label={
                      c.anchorMissing
                        ? "Removed rule"
                        : `Rule ${c.anchor.ruleId}`
                    }
                    color="gray"
                    size="xs"
                  />
                )}
              </Flex>
              {c.text && (
                <Box ml="6">
                  <Markdown>{c.text}</Markdown>
                </Box>
              )}
            </Box>
          );
        })}
      </Flex>
    </Box>
  );
}

export type RailTab = "request" | "object" | "comments";

export default function ReviewRail(props: {
  view: ReviewRequestView;
  endpoints: ReviewEndpoints;
  mutate: () => Promise<void>;
  tab: RailTab;
  setTab: (tab: RailTab) => void;
  anchor: ReviewAnchor | null;
  clearAnchor: () => void;
}) {
  const { tab, setTab } = props;
  const noun = entityNoun(props.view.parent?.type);
  return (
    <Box>
      <Tabs value={tab} onValueChange={(v) => setTab(v as RailTab)}>
        <TabsList size="sm">
          <TabsTrigger value="request">Request</TabsTrigger>
          <TabsTrigger value="object">{noun}</TabsTrigger>
          <TabsTrigger value="comments">
            Comments ({props.view.comments.length})
          </TabsTrigger>
        </TabsList>
      </Tabs>
      {tab === "request" && (
        <RequestTab view={props.view} mutate={props.mutate} />
      )}
      {tab === "object" && <ObjectTab view={props.view} />}
      {tab === "comments" && (
        <CommentsTab
          view={props.view}
          endpoints={props.endpoints}
          mutate={props.mutate}
          anchor={props.anchor}
          clearAnchor={props.clearAnchor}
        />
      )}
    </Box>
  );
}
