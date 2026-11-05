import { Flex } from "@radix-ui/themes";
import {
  PiCheckCircleFill,
  PiDotsThreeCircleFill,
  PiWarningCircleFill,
} from "react-icons/pi";
import type { ReviewerState } from "shared/enterprise";
import Badge from "@/ui/Badge";
import Link from "@/ui/Link";
import Text from "@/ui/Text";
import Table, { TableBody, TableCell, TableRow } from "@/ui/Table";
import { PersonAvatar } from "./ReviewerList";
import {
  REVIEWER_STATE,
  compactAge,
  reviewCounts,
  type ReviewRow,
} from "./utils";

const STATE_ICON: Record<ReviewerState, typeof PiCheckCircleFill> = {
  approved: PiCheckCircleFill,
  changes: PiWarningCircleFill,
  awaiting: PiDotsThreeCircleFill,
  stale: PiDotsThreeCircleFill,
  "not-reviewed": PiDotsThreeCircleFill,
};

export function ReviewStateBadge({
  state,
  size = "sm",
}: {
  state: ReviewerState;
  size?: "xs" | "sm";
}) {
  const { label, color } = REVIEWER_STATE[state];
  const Icon = STATE_ICON[state];
  return (
    <Badge
      color={color}
      radius="full"
      size={size}
      label={
        <Flex as="span" align="center" gap="1">
          <Icon size={size === "xs" ? 12 : 14} />
          {label}
        </Flex>
      }
    />
  );
}

// "2 of 4 approved · 1 changes requested"
export function ReviewSummary({ rows }: { rows: ReviewRow[] }) {
  const { asked, approved, changes } = reviewCounts(rows);
  if (!asked) return null;
  const parts = [
    approved > 0 || changes === 0 ? (
      <span
        key="ok"
        style={approved ? { color: "var(--green-11)" } : undefined}
      >
        {approved} of {asked} approved
      </span>
    ) : null,
    changes > 0 ? (
      <span key="ch" style={{ color: "var(--red-11)" }}>
        {changes} changes requested
      </span>
    ) : null,
  ].filter(Boolean);
  return (
    <Text size="sm" weight="medium" color="text-mid">
      {parts.map((part, i) => (
        <span key={i}>
          {i > 0 && " · "}
          {part}
        </span>
      ))}
    </Text>
  );
}

// Where each reviewer stands. Comments live in the Comments tab.
export default function ReviewsTable({
  rows,
  onOpenComment,
}: {
  rows: ReviewRow[];
  onOpenComment: (commentId: string) => void;
}) {
  return (
    <Table variant="surface" size="sm">
      <TableBody>
        {rows.map((r) => (
          <TableRow key={r.key}>
            <TableCell style={{ verticalAlign: "middle" }}>
              <Flex align="center" gap="3" minWidth="0">
                <PersonAvatar name={r.name} team={r.team} />
                <Text size="sm" weight="medium" truncate>
                  {r.name || "Unknown"}
                </Text>
                {r.commentId && (
                  <Link
                    size="sm"
                    weight="medium"
                    onClick={() => r.commentId && onOpenComment(r.commentId)}
                  >
                    Comment
                  </Link>
                )}
              </Flex>
            </TableCell>
            <TableCell
              justify="end"
              style={{ verticalAlign: "middle", width: 1 }}
            >
              <ReviewStateBadge state={r.state} />
            </TableCell>
            <TableCell
              justify="end"
              style={{ verticalAlign: "middle", width: 56 }}
            >
              <Text size="sm" color="text-low">
                {r.date ? compactAge(r.date) : ""}
              </Text>
            </TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}
