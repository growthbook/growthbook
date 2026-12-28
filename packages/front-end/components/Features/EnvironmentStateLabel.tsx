import { ReactNode } from "react";
import { Box, Flex } from "@radix-ui/themes";
import Text from "@/ui/Text";

// An environment's name beside its state.
export default function EnvironmentStateLabel({
  env,
  icon,
}: {
  env: string;
  icon: ReactNode;
}) {
  return (
    <Flex
      gap="2"
      align="center"
      minWidth="0"
      display="inline-flex"
      maxWidth="100%"
    >
      <Flex flexShrink="0">{icon}</Flex>
      <Box className="text-ellipsis" title={env} minWidth="0">
        <Text weight="medium">{env}</Text>
      </Box>
    </Flex>
  );
}
