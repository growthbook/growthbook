import { ReactNode } from "react";
import { Box, BoxProps, Flex, FlexProps } from "@radix-ui/themes";
import styles from "./PowerFlow.module.scss";

export default function FlowCard({
  children,
  gap,
  p = "4",
}: {
  children: ReactNode;
  gap?: FlexProps["gap"];
  p?: BoxProps["p"];
}) {
  return (
    <Box p={p} className={styles.card}>
      {gap ? (
        <Flex direction="column" gap={gap}>
          {children}
        </Flex>
      ) : (
        children
      )}
    </Box>
  );
}
