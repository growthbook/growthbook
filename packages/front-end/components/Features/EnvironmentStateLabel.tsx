import { ReactElement, ReactNode, useRef } from "react";
import { Box, Flex } from "@radix-ui/themes";
import Text from "@/ui/Text";
import { useIsOverflowingX } from "@/hooks/useIsOverflowing";

// An environment's name beside its state. The tooltip explaining the state also
// gives the full name when it's cut off, so there's only ever one.
export default function EnvironmentStateLabel({
  env,
  icon,
  tooltip,
  renderTooltip,
}: {
  env: string;
  icon: ReactNode;
  tooltip: ReactNode;
  renderTooltip: (label: ReactElement, content: ReactNode) => ReactElement;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const cutOff = useIsOverflowingX(ref, true, env);
  return renderTooltip(
    <Flex
      gap="2"
      align="center"
      minWidth="0"
      display="inline-flex"
      maxWidth="100%"
    >
      <Flex flexShrink="0">{icon}</Flex>
      <Box ref={ref} className="text-ellipsis" minWidth="0">
        <Text weight="medium">{env}</Text>
      </Box>
    </Flex>,
    cutOff ? (
      <>
        <Box style={{ overflowWrap: "anywhere" }}>
          <strong>{env}</strong>
        </Box>
        {tooltip}
      </>
    ) : (
      tooltip
    ),
  );
}
