import { ReactNode } from "react";
import { Box, Flex } from "@radix-ui/themes";
import {
  PiCheckCircleFill,
  PiTrash,
  PiWarningCircleFill,
} from "react-icons/pi";
import { datetime, formatShortAgo } from "shared/dates";
import type { ReviewComment } from "@/components/Notifications/types";
import UserAvatar from "@/components/Avatar/UserAvatar";
import Markdown from "@/components/Markdown/Markdown";
import Avatar from "@/ui/Avatar";
import Badge from "@/ui/Badge";
import Text from "@/ui/Text";
import Tooltip from "@/ui/Tooltip";
import styles from "./ReviewRail.module.scss";
import { isVerdictLine, REVIEWER_STATE } from "./utils";

const DECISION_STATE = {
  comment: null,
  approve: "approved",
  "request-changes": "changes",
} as const;

export function CommentHeader({
  comment: c,
  reply,
  actions,
  aside,
}: {
  comment: ReviewComment;
  reply: boolean;
  actions?: ReactNode;
  aside?: ReactNode;
}) {
  const ago = formatShortAgo(new Date(c.dateCreated));
  return (
    <Flex align="center" gap="2" style={{ minHeight: 28 }}>
      <Flex align="center" gap="2" flexGrow="1" minWidth="0">
        <Text size="sm" weight="semibold" color="text-high" truncate>
          {c.author?.name || "Unknown"}
        </Text>
        {reply && <DecisionBadge comment={c} />}
        {reply && c.resolved && (
          <Badge label="Resolved" color="gray" variant="solid" size="xs" />
        )}
        <Tooltip content={datetime(c.dateCreated)}>
          <Text size="sm" color="text-low" whiteSpace="nowrap">
            {c.decision !== "comment" || reply ? ago : `commented ${ago}`}
          </Text>
        </Tooltip>
      </Flex>
      {actions && (
        <Box flexShrink="0" className={styles.actions}>
          {actions}
        </Box>
      )}
      {aside && (
        <Flex align="center" flexShrink="0">
          {aside}
        </Flex>
      )}
    </Flex>
  );
}

function DecisionBadge({ comment: c }: { comment: ReviewComment }) {
  const state = DECISION_STATE[c.decision];
  if (!state) return null;
  return (
    <Badge
      color={c.resolved ? "gray" : REVIEWER_STATE[state].color}
      radius="full"
      size="xs"
      label={
        <Flex as="span" align="center" gap="1">
          {state === "approved" ? (
            <PiCheckCircleFill size={12} />
          ) : (
            <PiWarningCircleFill size={12} />
          )}
          {REVIEWER_STATE[state].label}
        </Flex>
      }
    />
  );
}

export function CommentBody({ comment: c }: { comment: ReviewComment }) {
  if (c.text) {
    return (
      <Text as="div" size="md">
        <Markdown>{c.text}</Markdown>
      </Text>
    );
  }
  if (c.decision === "comment" || isVerdictLine(c)) return null;
  return (
    <Text as="div" size="sm" color="text-low" fontStyle="italic">
      {c.decision === "approve" ? "Approved" : "Requested changes"} with no
      comment
    </Text>
  );
}

export function CommentAvatar({ comment: c }: { comment: ReviewComment }) {
  return c.deleted ? (
    <Avatar size="sm" variant="soft" color="gray">
      <PiTrash />
    </Avatar>
  ) : (
    <UserAvatar name={c.author?.name ?? ""} size="sm" variant="soft" />
  );
}

export function CommentLine({
  comment: c,
  id,
  children,
}: {
  comment: ReviewComment;
  id?: string;
  children: ReactNode;
}) {
  return (
    <Flex id={id} align="start" className={styles.comment} style={{ gap: 6 }}>
      {/* Centres the 24px avatar on the 28px header line. */}
      <Box flexShrink="0" style={{ marginTop: 2, lineHeight: 0 }}>
        <CommentAvatar comment={c} />
      </Box>
      <Box flexGrow="1" minWidth="0">
        {children}
      </Box>
    </Flex>
  );
}
