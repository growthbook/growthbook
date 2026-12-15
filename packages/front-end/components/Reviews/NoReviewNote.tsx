import { Flex } from "@radix-ui/themes";
import { PiCheckBold, PiInfo } from "react-icons/pi";
import Text from "@/ui/Text";
import Tooltip from "@/ui/Tooltip";

const WHY =
  "Your organization's approval rules don't require a review for these changes";

function Why({ why }: { why: string }) {
  return (
    <Tooltip content={why}>
      <span style={{ display: "inline-flex", color: "var(--gray-10)" }}>
        <PiInfo />
      </span>
    </Tooltip>
  );
}

// Leading a publish card: where it stands before anything's done, its icon
// as the checklist's are.
export function NoReviewStatus() {
  return (
    <Flex align="center" gap="3" data-publish-check="done">
      <Flex
        align="center"
        justify="center"
        flexShrink="0"
        style={{
          width: 28,
          height: 28,
          borderRadius: "50%",
          background: "var(--green-a3)",
          color: "var(--green-11)",
          fontSize: 18,
        }}
      >
        <PiCheckBold />
      </Flex>
      <Text size="md" weight="semibold">
        <span style={{ color: "var(--green-11)" }}>No review needed</span>
      </Text>
      <Why why={WHY} />
    </Flex>
  );
}

// That a change needs no review, with why on hover.
export default function NoReviewNote({ why = WHY }: { why?: string }) {
  return (
    <Flex align="center" gap="1">
      <Text size="sm" color="text-mid">
        No review needed
      </Text>
      <Why why={why} />
    </Flex>
  );
}
