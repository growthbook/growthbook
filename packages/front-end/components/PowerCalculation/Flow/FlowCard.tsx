import { ReactNode } from "react";
import { Box, BoxProps, Flex, FlexProps } from "@radix-ui/themes";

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
    <Box
      p={p}
      style={{
        border: "1px solid var(--gray-a5)",
        borderRadius: "var(--radius-4)",
      }}
    >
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
