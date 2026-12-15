import { Flex } from "@radix-ui/themes";
import { PiInfo } from "react-icons/pi";
import Text from "@/ui/Text";
import Tooltip from "@/ui/Tooltip";

// That a change needs no review, with why on hover.
export default function NoReviewNote({
  children,
  why = "Your organization's approval rules don't require a review for these changes",
}: {
  children: string;
  why?: string;
}) {
  return (
    <Flex align="center" gap="1">
      <Text size="sm" color="text-mid">
        {children}
      </Text>
      <Tooltip content={why}>
        <span style={{ display: "inline-flex", color: "var(--gray-10)" }}>
          <PiInfo />
        </span>
      </Tooltip>
    </Flex>
  );
}
