import { Flex } from "@radix-ui/themes";
import Text from "./Text";
import MentionChip from "./MentionChip";

export default function MentionChipStories() {
  return (
    <Flex direction="column" gap="2">
      <Text size="sm">
        <MentionChip>@Ana Lopez</MentionChip> mind having a look?
      </Text>
      <Text size="md">
        Thanks{" "}
        <MentionChip
          card={<Text size="sm">Platform team · 4 members (hover card)</Text>}
        >
          @Platform
        </MentionChip>
        , publishing now
      </Text>
    </Flex>
  );
}
