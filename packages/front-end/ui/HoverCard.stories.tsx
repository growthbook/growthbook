import { Box, Flex } from "@radix-ui/themes";
import HoverCard from "./HoverCard";
import Link from "./Link";
import Text from "./Text";

export default function HoverCardStories() {
  return (
    <Flex direction="column" gap="3" maxWidth="400px">
      <Text color="text-low">
        Hover or tab to a row. The card opens after a short delay, stays open
        while you move onto it, and ignores touch.
      </Text>
      {["checkout-v2", "new-onboarding"].map((name) => (
        <HoverCard
          key={name}
          width={280}
          trigger={
            <Box>
              <Link href="#" block>
                {name}
              </Link>
            </Box>
          }
          content={
            <Flex direction="column" gap="1">
              <Text weight="semibold">{name}</Text>
              <Text size="sm" color="text-low">
                Owned by you · updated 2 hours ago
              </Text>
            </Flex>
          }
        />
      ))}
    </Flex>
  );
}
