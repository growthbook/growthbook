import { Fragment, ReactNode, useState } from "react";
import clsx from "clsx";
import { Box, Flex, IconButton, Separator } from "@radix-ui/themes";
import {
  PiArrowClockwise,
  PiCaretDown,
  PiChatCircle,
  PiMagnifyingGlassBold,
  PiPlus,
  PiUsers,
  PiX,
} from "react-icons/pi";
import {
  reviewerKey,
  reviewerRef,
  type PreviousVerdict,
  type ReviewersPatch,
} from "shared/enterprise";
import type { ReviewerRef } from "shared/validators";
import { useUser } from "@/services/UserContext";
import { useAuth } from "@/services/auth";
import UserAvatar from "@/components/Avatar/UserAvatar";
import type {
  ReviewRequestView,
  ReviewViewReviewer,
} from "@/components/Notifications/types";
import { Popover } from "@/ui/Popover";
import { TextField } from "@/ui/TextField";
import Badge from "@/ui/Badge";
import Button from "@/ui/Button";
import Callout from "@/ui/Callout";
import Text from "@/ui/Text";
import HelperText from "@/ui/HelperText";
import Tooltip from "@/ui/Tooltip";
import ScrollArea from "@/ui/ScrollArea";
import { PanelSection } from "@/components/DetailsPanel";
import Avatar from "@/ui/Avatar";
import { ReviewerVerdictIcon } from "@/components/Reviews/ReviewPeople";
import { revisionStatusIcon } from "@/components/Reviews/RevisionStatusBadge";
import pickerStyles from "@/components/Notifications/PickerRow.module.scss";
import { REVIEWER_STATE, reRequestRef, reviewApiPath } from "./utils";
import { canSendOptionalReview, nonApproverIds } from "./reviewerAsks";
import { reviewEndpoints } from "./useReviewTarget";
import styles from "./ReviewerList.module.scss";

type Candidate = {
  type: "user" | "team";
  id: string;
  name: string;
  sub: string;
};

const PREVIOUSLY: Record<PreviousVerdict, string> = {
  approved: "Previously approved",
  changes: "Previously requested changes",
};

// Teams listed before "Show more".
const TEAM_LIMIT = 3;

function candidateRef(c: Candidate): ReviewerRef {
  return c.type === "user"
    ? { type: "user", userId: c.id }
    : { type: "team", teamId: c.id };
}

export function PersonAvatar({
  name,
  team = false,
}: {
  name: string;
  team?: boolean;
}) {
  if (!team) return <UserAvatar name={name} size="sm" variant="soft" />;
  return (
    <Flex
      align="center"
      justify="center"
      style={{
        width: 24,
        height: 24,
        borderRadius: 4,
        background: "var(--violet-a3)",
        color: "var(--violet-11)",
        flex: "none",
      }}
    >
      <PiUsers size={14} />
    </Flex>
  );
}

// Not components/Reviews/ReviewPeople's PersonRow, which takes an EventUser for
// the older Review & Publish tab.
export function ReviewerRow({
  name,
  team,
  hint,
  className,
  children,
}: {
  name: string;
  team?: boolean;
  hint?: string;
  className?: string;
  children?: ReactNode;
}) {
  return (
    <Flex
      align="center"
      gap="2"
      className={className}
      style={{ minHeight: 28 }}
    >
      <PersonAvatar name={name} team={team} />
      <Box flexGrow="1" minWidth="0">
        <Text as="div" size="sm" truncate>
          {name || "Unknown"}
        </Text>
        {hint && (
          <Text as="div" size="sm" color="text-low">
            {hint}
          </Text>
        )}
      </Box>
      {children}
    </Flex>
  );
}

// The verdict as the timeline and Reviewers widget draw it: solid for one that
// stands, soft with an hourglass once stale, a dashed ring when it can't count
// toward approval, a spinner while it's awaited, and a bubble for a comment
// without one.
export function ReviewerGlyph({ r }: { r: ReviewViewReviewer }) {
  if (r.state === "approved" || r.state === "changes") {
    return (
      <ReviewerVerdictIcon
        status={r.state === "approved" ? "approved" : "changes-requested"}
        name={r.name}
        uncoveredReason={
          r.state === "approved" && !r.canApprove
            ? "their approval doesn't count toward what this needs"
            : undefined
        }
      />
    );
  }
  if (r.state === "stale" && r.previousState) {
    return (
      <ReviewerVerdictIcon
        status={
          r.previousState === "approved" ? "approved" : "changes-requested"
        }
        name={r.name}
        stale
      />
    );
  }
  return (
    <Tooltip content={REVIEWER_STATE[r.state].label}>
      <span style={{ display: "inline-flex" }}>
        <Avatar size="sm" variant="soft" color="gray">
          <>
            {r.state === "commented" ? (
              <PiChatCircle />
            ) : (
              revisionStatusIcon("pending-review")
            )}
          </>
        </Avatar>
      </span>
    </Tooltip>
  );
}

// Who may be asked for a review, while the revision is open.
export function canAskReviewers(view: ReviewRequestView): boolean {
  return (
    view.permissions.canManageAsks &&
    ["draft", "pending-review", "approved", "changes-requested"].includes(
      view.status,
    )
  );
}

// Picks a person or team to ask for a review of this revision.
export function AskReviewers({
  view,
  mutate,
  trigger,
}: {
  view: ReviewRequestView;
  mutate: () => Promise<unknown>;
  trigger: ReactNode;
}) {
  const { apiCall } = useAuth();
  const { users, teams } = useUser();
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState(false);
  const [allTeams, setAllTeams] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // A pick the server refused as unable to approve, waiting on "Ask anyway".
  const [nonApprover, setNonApprover] = useState<{
    ref: ReviewerRef;
    names: string[];
  } | null>(null);
  const base = reviewApiPath(view.engine, view.ref);
  const taken = new Set(
    view.reviewers
      .filter(
        (r) =>
          r.kind === "ask" || (r.state !== "stale" && r.state !== "commented"),
      )
      .map((r) => reviewerKey(r)),
  );
  // The author's teams and the project's come first.
  const relevance = (t: NonNullable<typeof teams>[number]) =>
    Number(!!t.members?.some((m) => m.id === view.author?.id)) +
    Number(
      !!view.project &&
        !!t.projectRoles?.some((pr) => pr.project === view.project?.id),
    );
  const candidates: Candidate[] = [
    ...[...(teams ?? [])]
      .sort((a, b) => relevance(b) - relevance(a))
      .map((t) => ({
        type: "team" as const,
        id: t.id,
        name: t.name,
        sub: `${t.members?.length ?? 0} ${t.members?.length === 1 ? "person" : "people"}`,
      })),
    ...[...users.values()].map((u) => ({
      type: "user" as const,
      id: u.id,
      name: u.name || u.email,
      sub: u.email,
    })),
  ].filter(
    (c) =>
      !taken.has(reviewerKey(candidateRef(c))) &&
      c.id !== view.author?.id &&
      `${c.name} ${c.sub}`.toLowerCase().includes(query.trim().toLowerCase()),
  );

  const teamItems = candidates.filter((c) => c.type === "team");
  const groups = [
    {
      title: "Teams",
      items: allTeams ? teamItems : teamItems.slice(0, TEAM_LIMIT),
      more: allTeams ? 0 : Math.max(0, teamItems.length - TEAM_LIMIT),
    },
    {
      title: "People",
      items: candidates.filter((c) => c.type === "user").slice(0, 20),
      more: 0,
    },
  ].filter((g) => g.items.length > 0);

  const addReviewer = async (ref: ReviewerRef, allowNonApprovers = false) => {
    setError(null);
    let refused: string[] = [];
    try {
      await apiCall(
        `${base}/reviewers`,
        {
          method: "PATCH",
          body: JSON.stringify({
            add: [ref],
            ...(allowNonApprovers ? { allowNonApprovers: true } : {}),
          }),
        },
        (response: unknown) => {
          refused = nonApproverIds(response);
        },
      );
    } catch (e) {
      if (refused.length && !allowNonApprovers) {
        setNonApprover({
          ref,
          names: refused.map((id) => {
            const user = users.get(id);
            return user?.name || user?.email || id;
          }),
        });
      } else {
        setError((e as Error).message);
      }
      return;
    }
    setNonApprover(null);
    setOpen(false);
    setQuery("");
    await mutate();
  };

  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (!next) {
          setNonApprover(null);
          setAllTeams(false);
        }
      }}
      side="bottom"
      align="start"
      showArrow={false}
      contentStyle={{ padding: nonApprover ? 8 : 0, width: 280 }}
      trigger={trigger}
      content={
        nonApprover ? (
          <Flex direction="column" gap="3" p="1">
            <Callout status="warning" size="sm">
              {nonApprover.names.join(", ")} cannot approve this draft.
            </Callout>
            <Flex justify="end" gap="2">
              <Button
                variant="ghost"
                size="sm"
                onClick={() => setNonApprover(null)}
              >
                Cancel
              </Button>
              <Button
                size="sm"
                onClick={() => addReviewer(nonApprover.ref, true)}
              >
                Ask anyway
              </Button>
            </Flex>
          </Flex>
        ) : (
          <Box>
            <Box p="2">
              <TextField
                autoFocus
                placeholder="Request a person or team…"
                prepend={<PiMagnifyingGlassBold size={14} />}
                value={query}
                onChange={(e) => setQuery(e.target.value)}
              />
            </Box>
            {/* Its scrollbar runs down the popover's own edge. */}
            <ScrollArea className={styles.pickerScroll} gutter>
              <Box px="2" pb="2">
                {groups.map((g, gi) => (
                  <Fragment key={g.title}>
                    {gi > 0 && <Separator size="4" my="2" />}
                    <Box px="2" py="1">
                      <Text
                        size="sm"
                        weight="medium"
                        color="text-low"
                        textTransform="uppercase"
                      >
                        {g.title}
                      </Text>
                    </Box>
                    {g.items.map((c) => (
                      <Box key={`${c.type}:${c.id}`} asChild px="2" py="1">
                        <button
                          type="button"
                          className={pickerStyles.row}
                          onClick={() => addReviewer(candidateRef(c))}
                        >
                          <Flex align="center" gap="2">
                            <PersonAvatar
                              name={c.name}
                              team={c.type === "team"}
                            />
                            <Box minWidth="0">
                              <Text as="div" size="sm" truncate>
                                {c.name}
                              </Text>
                              <Text
                                as="div"
                                size="sm"
                                color="text-low"
                                truncate
                              >
                                {c.sub}
                              </Text>
                            </Box>
                          </Flex>
                        </button>
                      </Box>
                    ))}
                    {g.more > 0 && (
                      <Box asChild px="2" py="1">
                        <button
                          type="button"
                          className={pickerStyles.row}
                          onClick={() => setAllTeams(true)}
                        >
                          <Flex align="center" gap="2">
                            <Flex
                              align="center"
                              justify="center"
                              width="24px"
                              flexShrink="0"
                            >
                              <PiCaretDown size={14} color="var(--gray-11)" />
                            </Flex>
                            <Text size="sm" weight="medium" color="text-low">
                              Show more ({g.more})
                            </Text>
                          </Flex>
                        </button>
                      </Box>
                    )}
                  </Fragment>
                ))}
                {error && (
                  <HelperText status="error" size="sm">
                    {error}
                  </HelperText>
                )}
                {candidates.length === 0 && (
                  <Box p="2">
                    <Text size="sm" color="text-low">
                      No matches
                    </Text>
                  </Box>
                )}
              </Box>
            </ScrollArea>
          </Box>
        )
      }
    />
  );
}

export default function ReviewerList({
  view,
  mutate,
  compact = false,
}: {
  view: ReviewRequestView;
  mutate: () => Promise<unknown>;
  // A narrow column: each verdict as its icon rather than a badge.
  compact?: boolean;
}) {
  const { apiCall } = useAuth();
  const { teams, userId } = useUser();
  const [error, setError] = useState<string | null>(null);
  const base = reviewApiPath(view.engine, view.ref);
  const editable = canAskReviewers(view);
  // A draft has no review round to ask again for.
  const canReRequest = editable && view.status !== "draft";

  const patchReviewers = (patch: ReviewersPatch) =>
    apiCall(`${base}/reviewers`, {
      method: "PATCH",
      body: JSON.stringify(patch),
    });

  const run = async (fn: () => Promise<unknown>) => {
    setError(null);
    try {
      await fn();
      await mutate();
    } catch (e) {
      setError((e as Error).message);
    }
  };

  const add = editable ? (
    <AskReviewers
      view={view}
      mutate={mutate}
      trigger={
        <IconButton
          variant="ghost"
          color="violet"
          size="1"
          radius="full"
          aria-label="Ask for a review"
          style={{ margin: 0 }}
        >
          <PiPlus />
        </IconButton>
      }
    />
  ) : null;

  const requestReview = canSendOptionalReview(view) ? (
    <Button
      variant="soft"
      style={{ width: "100%" }}
      onClick={() =>
        run(() => {
          const endpoint = reviewEndpoints(view.engine, view.ref).requestReview;
          return apiCall(endpoint.url, {
            method: "POST",
            body: endpoint.body(view.description),
          });
        })
      }
    >
      Request review
    </Button>
  ) : null;

  return (
    <PanelSection title="Reviewers" action={add} dense={compact}>
      <Flex direction="column" gap={compact ? "2" : "3"}>
        {view.reviewers.length === 0 ? (
          <Text size="sm" color="text-low">
            No reviewers yet.
          </Text>
        ) : (
          view.reviewers.map((r) => {
            const state = REVIEWER_STATE[r.state];
            const again = canReRequest ? reRequestRef(r) : null;
            const removable =
              editable && r.kind === "ask" && !r.requiredByPolicy;
            const you = r.type === "user" && r.userId === userId;
            const actions = (again || removable) && (
              <Flex
                align="center"
                gap="1"
                className={compact ? styles.hoverActions : undefined}
              >
                {again && (
                  <Tooltip content="Re-request review">
                    <IconButton
                      variant="ghost"
                      color="violet"
                      size="1"
                      radius="full"
                      style={{ margin: 0 }}
                      aria-label={`Re-request review from ${
                        again.type === "team"
                          ? (teams?.find((t) => t.id === again.teamId)?.name ??
                            "their team")
                          : r.name
                      }`}
                      onClick={() =>
                        run(() => patchReviewers({ reRequest: [again] }))
                      }
                    >
                      <PiArrowClockwise />
                    </IconButton>
                  </Tooltip>
                )}
                {removable && (
                  <Tooltip content="Remove">
                    <IconButton
                      variant="ghost"
                      color="gray"
                      size="1"
                      radius="full"
                      style={{ margin: 0 }}
                      aria-label={`Remove ${r.name}`}
                      onClick={() =>
                        run(() => patchReviewers({ remove: [reviewerRef(r)] }))
                      }
                    >
                      <PiX />
                    </IconButton>
                  </Tooltip>
                )}
              </Flex>
            );
            return (
              <ReviewerRow
                key={`${r.kind}:${reviewerKey(r)}`}
                name={r.name}
                team={r.type === "team"}
                hint={
                  compact
                    ? r.requiredByPolicy
                      ? "Required"
                      : r.kind === "ask"
                        ? "Invited"
                        : undefined
                    : r.previousState
                      ? PREVIOUSLY[r.previousState]
                      : undefined
                }
                className={clsx(
                  styles.row,
                  compact && styles.compact,
                  you && r.state === "awaiting" && styles.mine,
                )}
              >
                {compact && actions}
                {compact ? (
                  <ReviewerGlyph r={r} />
                ) : (
                  <Flex align="center" gap="1">
                    {r.requiredByPolicy && (
                      <Badge label="Required" color="gray" size="xs" />
                    )}
                    {state.hint ? (
                      <Tooltip content={state.hint}>
                        <span>
                          <Badge
                            label={state.label}
                            color={state.color}
                            size="xs"
                          />
                        </span>
                      </Tooltip>
                    ) : (
                      <Badge
                        label={state.label}
                        color={state.color}
                        size="xs"
                      />
                    )}
                  </Flex>
                )}
                {!compact && actions}
              </ReviewerRow>
            );
          })
        )}
        {requestReview}
        {error && <HelperText status="error">{error}</HelperText>}
      </Flex>
    </PanelSection>
  );
}
