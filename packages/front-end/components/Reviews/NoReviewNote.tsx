import { Flex } from "@radix-ui/themes";
import { PiCheckCircleFill, PiInfo } from "react-icons/pi";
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

// Leading a publish card: where it stands before anything's done.
export function NoReviewStatus() {
  return (
    <Flex align="center" gap="2">
      <span
        style={{
          display: "inline-flex",
          color: "var(--green-10)",
          fontSize: 18,
        }}
      >
        <PiCheckCircleFill />
      </span>
      <Text size="md" weight="medium" color="text-high">
        No review needed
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
