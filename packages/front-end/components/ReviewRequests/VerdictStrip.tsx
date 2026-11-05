import { Box, Flex } from "@radix-ui/themes";
import { formatShortAgo } from "shared/dates";
import UserAvatar from "@/components/Avatar/UserAvatar";
import Markdown from "@/components/Markdown/Markdown";
import type { ReviewRequestView } from "@/components/Notifications/types";
import Link from "@/ui/Link";
import Text from "@/ui/Text";
import { joinNames, type ReviewActivity } from "./utils";

const TINT = {
  approve: { background: "var(--green-a2)", border: "var(--green-a5)" },
  "request-changes": { background: "var(--red-a2)", border: "var(--red-a5)" },
  neutral: { background: "var(--color-panel-solid)", border: "var(--gray-a5)" },
};

// The latest request or verdict, above the description.
export default function VerdictStrip({
  activity,
  view,
  userId,
  onReply,
  onViewInComments,
}: {
  activity: ReviewActivity;
  view: Pick<ReviewRequestView, "reviewers">;
  userId: string | undefined;
  onReply: () => void;
  onViewInComments: () => void;
}) {
  let actor: string;
  let avatar: string;
  let did: string;
  let text: string;
  let date: string;
  let tint: keyof typeof TINT = "neutral";
  if (activity.kind === "verdict") {
    const c = activity.comment;
    actor = c.author?.name || "Someone";
    avatar = actor;
    did = c.decision === "approve" ? "approved" : "requested changes";
    text = c.text;
    date = c.dateCreated;
    tint = c.decision === "approve" ? "approve" : "request-changes";
  } else {
    const e = activity.event;
    const mine = !!userId && e.userId === userId;
    const askedOfMe = view.reviewers.some(
      (r) => r.type === "user" && r.userId === userId && r.state === "awaiting",
    );
    const asked = view.reviewers.map((r) => r.name);
    actor = mine ? "You" : e.name || "Someone";
    avatar = e.name;
    did =
      askedOfMe && !mine
        ? "requested your review"
        : asked.length
          ? `requested review from ${joinNames(asked)}`
          : "requested review";
    text = e.comment;
    date = e.date;
  }
  const { background, border } = TINT[tint];
  return (
    <Flex
      gap="3"
      align="start"
      p="3"
      mb="5"
      style={{
        background,
        border: `1px solid ${border}`,
        borderRadius: "var(--radius-3)",
      }}
    >
      <UserAvatar name={avatar} size="sm" variant="soft" />
      <Box flexGrow="1" minWidth="0">
        <Flex align="baseline" justify="between" gap="3">
          <Text size="sm" color="text-mid">
            <Text weight="semibold" color="text-high">
              {actor}
            </Text>{" "}
            {did}
          </Text>
          <Text size="sm" color="text-low" whiteSpace="nowrap">
            {formatShortAgo(new Date(date))}
          </Text>
        </Flex>
        {text && (
          <Box mt="1">
            <Markdown>{text}</Markdown>
          </Box>
        )}
        {tint === "request-changes" && (
          <Flex gap="3" mt="1">
            <Link onClick={onReply}>Reply</Link>
            <Link onClick={onViewInComments}>View in Comments</Link>
          </Flex>
        )}
      </Box>
    </Flex>
  );
}
