import { ReactNode } from "react";
import { Box, Flex } from "@radix-ui/themes";
import styles from "./PublishCard.module.scss";

// The publish options with their button: level with the last option at the right
// edge, or under them all and full width where there's no room.
export default function PublishControls({
  options,
  children,
}: {
  options: ReactNode;
  // The button, with `publishStyles.action`.
  children: ReactNode;
}) {
  return (
    <Box className={styles.frame}>
      <Box className={styles.controls}>
        <Flex direction="column" gap="4" className={styles.options}>
          {options}
        </Flex>
        {children}
      </Box>
    </Box>
  );
}
