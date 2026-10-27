import { Flex } from "@radix-ui/themes";
import { PiUsers } from "react-icons/pi";
import UserAvatar from "@/components/Avatar/UserAvatar";
import Text from "@/ui/Text";
import type { MentionCandidate } from "./mentions";
import styles from "./MentionItem.module.scss";

export default function MentionItem({ entity }: { entity: MentionCandidate }) {
  return (
    <Flex align="center" gap="2" className={styles.row}>
      {entity.type === "team" ? (
        <Flex align="center" justify="center" className={styles.team}>
          <PiUsers size={12} />
        </Flex>
      ) : (
        <UserAvatar name={entity.name} size="sm" variant="soft" />
      )}
      <Text size="sm" truncate>
        {entity.name}
      </Text>
    </Flex>
  );
}
