import clsx from "clsx";
import { Flex } from "@radix-ui/themes";
import { PiUsersBold } from "react-icons/pi";
import UserAvatar from "@/components/Avatar/UserAvatar";
import Text from "@/ui/Text";
import type { MentionCandidate } from "./mentions";
import styles from "./MentionItem.module.scss";

export default function MentionItem({
  entity,
  highlighted = false,
}: {
  entity: MentionCandidate;
  highlighted?: boolean;
}) {
  return (
    <Flex
      align="center"
      gap="2"
      className={clsx(styles.row, highlighted && styles.highlighted)}
    >
      {entity.type === "team" ? (
        <Flex align="center" justify="center" className={styles.team}>
          <PiUsersBold size={11} />
        </Flex>
      ) : (
        <UserAvatar name={entity.name} size="sm" variant="soft" />
      )}
      <Text size="sm" truncate>
        {entity.name}
      </Text>
      {entity.hint ? (
        <span className={styles.hint}>
          <Text size="sm">{entity.hint}</Text>
        </span>
      ) : null}
    </Flex>
  );
}
