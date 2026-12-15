import { Flex } from "@radix-ui/themes";
import { PiCheckBold, PiInfo } from "react-icons/pi";
import NoticeBanner from "@/components/Reviews/NoticeBanner";
import Text from "@/ui/Text";
import Tooltip from "@/ui/Tooltip";

const WHY =
  "Your organization's approval rules don't require a review for these changes";

// As a row of the publish checklist: met before it starts.
export function NoReviewTodo() {
  return (
    <NoticeBanner
      todo
      icon={<PiCheckBold />}
      iconColor="green"
      title="No review needed"
      body={WHY}
    />
  );
}

// That a change needs no review, with why on hover.
export default function NoReviewNote({ why = WHY }: { why?: string }) {
  return (
    <Flex align="center" gap="1">
      <Text size="sm" color="text-mid">
        No review needed
      </Text>
      <Tooltip content={why}>
        <span style={{ display: "inline-flex", color: "var(--gray-10)" }}>
          <PiInfo />
        </span>
      </Tooltip>
    </Flex>
  );
}
