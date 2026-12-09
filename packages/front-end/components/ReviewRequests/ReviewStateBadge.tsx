import { Flex } from "@radix-ui/themes";
import {
  PiChatCircleFill,
  PiCheckCircleFill,
  PiDotsThreeCircleFill,
  PiWarningCircleFill,
} from "react-icons/pi";
import type { ReviewerState } from "shared/enterprise";
import Badge from "@/ui/Badge";
import { REVIEWER_STATE } from "./utils";

const STATE_ICON: Record<ReviewerState, typeof PiCheckCircleFill> = {
  approved: PiCheckCircleFill,
  changes: PiWarningCircleFill,
  awaiting: PiDotsThreeCircleFill,
  stale: PiDotsThreeCircleFill,
  "not-reviewed": PiDotsThreeCircleFill,
  commented: PiChatCircleFill,
};

export function ReviewStateBadge({
  state,
  size = "sm",
  muted = false,
}: {
  state: ReviewerState;
  size?: "xs" | "sm";
  // A verdict that no longer stands.
  muted?: boolean;
}) {
  const { label, color: stateColor } = REVIEWER_STATE[state];
  const color = muted ? "gray" : stateColor;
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
