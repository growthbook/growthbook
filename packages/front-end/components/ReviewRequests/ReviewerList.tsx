import { ReactNode, useState } from "react";
import clsx from "clsx";
import { Box, Flex, IconButton } from "@radix-ui/themes";
import { PiArrowClockwise, PiPlus, PiUsers, PiX } from "react-icons/pi";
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
import type { ReviewRequestView } from "@/components/Notifications/types";
import { Popover } from "@/ui/Popover";
import { TextField } from "@/ui/TextField";
import Badge from "@/ui/Badge";
import Button from "@/ui/Button";
import Callout from "@/ui/Callout";
import Text from "@/ui/Text";
import HelperText from "@/ui/HelperText";
import Tooltip from "@/ui/Tooltip";
import { PanelSection } from "@/components/DetailsPanel";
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
        width: 20,
        height: 20,
        borderRadius: 4,
        background: "var(--violet-a3)",
        color: "var(--violet-11)",
        flex: "none",
      }}
    >
      <PiUsers size={12} />
    </Flex>
  );
}

// Not components/Reviews/ReviewPeople's PersonRow, which takes an EventUser for
// the older Review & Publish tab.
export function ReviewerRow({
  name,
  team,
  hint,
  you = false,
  className,
  children,
}: {
  name: string;
  team?: boolean;
  hint?: string;
  you?: boolean;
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
          {you && <Text color="text-low"> (you)</Text>}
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

export default function ReviewerList({
  view,
  mutate,
}: {
  view: ReviewRequestView;
  mutate: () => Promise<unknown>;
}) {
  const { apiCall } = useAuth();
  const { users, teams, userId } = useUser();
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // A pick the server refused as unable to approve, waiting on "Ask anyway".
  const [nonApprover, setNonApprover] = useState<{
    ref: ReviewerRef;
    names: string[];
  } | null>(null);
  const base = reviewApiPath(view.engine, view.ref);
  const editable =
    view.permissions.canManageAsks &&
    ["draft", "pending-review", "approved", "changes-requested"].includes(
      view.status,
    );
  // A draft has no review round to ask again for.
  const canReRequest = editable && view.status !== "draft";

  const taken = new Set(
    view.reviewers
      .filter((r) => r.kind === "ask" || r.state !== "stale")
      .map((r) => reviewerKey(r)),
  );
  const candidates: Candidate[] = [
    ...(teams ?? []).map((t) => ({
      type: "team" as const,
      id: t.id,
      name: t.name,
      sub: `Team · ${t.members?.length ?? 0} people`,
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

  const add = editable ? (
    <Popover
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (!next) setNonApprover(null);
      }}
      side="bottom"
      align="end"
      showArrow={false}
      contentStyle={{ padding: 8, width: 280 }}
      trigger={
        <IconButton
          variant="ghost"
          color="violet"
          size="1"
          radius="full"
          aria-label="Request review"
          style={{ margin: 0 }}
        >
          <PiPlus />
        </IconButton>
      }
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
            <TextField
              autoFocus
              placeholder="Request a person or team…"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
            <Box mt="1" style={{ maxHeight: 240, overflowY: "auto" }}>
              {candidates.slice(0, 20).map((c) => (
                <Box key={`${c.type}:${c.id}`} asChild px="2" py="1">
                  <button
                    type="button"
                    className={pickerStyles.row}
                    onClick={() => addReviewer(candidateRef(c))}
                  >
                    <Text as="div" size="sm">
                      {c.name}
                    </Text>
                    <Text as="div" size="sm" color="text-low">
                      {c.sub}
                    </Text>
                  </button>
                </Box>
              ))}
              {candidates.length === 0 && (
                <Box p="2">
                  <Text size="sm" color="text-low">
                    No matches
                  </Text>
                </Box>
              )}
            </Box>
          </Box>
        )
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
    <PanelSection title="Reviewers" action={add}>
      <Flex direction="column" gap="3">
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
            return (
              <ReviewerRow
                key={`${r.kind}:${reviewerKey(r)}`}
                name={r.name}
                team={r.type === "team"}
                you={you}
                hint={r.previousState ? PREVIOUSLY[r.previousState] : undefined}
                className={clsx(
                  styles.row,
                  you && r.state === "awaiting" && styles.mine,
                )}
              >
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
                    <Badge label={state.label} color={state.color} size="xs" />
                  )}
                </Flex>
                {(again || removable) && (
                  <Flex align="center" gap="1">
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
                              ? (teams?.find((t) => t.id === again.teamId)
                                  ?.name ?? "their team")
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
                            run(() =>
                              patchReviewers({ remove: [reviewerRef(r)] }),
                            )
                          }
                        >
                          <PiX />
                        </IconButton>
                      </Tooltip>
                    )}
                  </Flex>
                )}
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
