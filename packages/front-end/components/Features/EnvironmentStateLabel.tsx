import { ReactNode, useRef } from "react";
import { Box, Flex } from "@radix-ui/themes";
import Text from "@/ui/Text";
import { useIsOverflowingX } from "@/hooks/useIsOverflowing";
import StateTooltip from "./StateTooltip";
import styles from "./StateTooltip.module.scss";

export default function EnvironmentStateLabel({
  env,
  icon,
  tooltip,
  light = false,
}: {
  env: string;
  icon: ReactNode;
  tooltip: ReactNode;
  // Regular weight, closer to its icon.
  light?: boolean;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const cutOff = useIsOverflowingX(ref, true, env);
  return (
    <StateTooltip
      content={
        <>
          {cutOff ? (
            <Box style={{ overflowWrap: "anywhere" }}>
              <strong>{env}</strong>
            </Box>
          ) : null}
          {tooltip}
        </>
      }
    >
      <Flex
        gap={light ? "1" : "2"}
        align="center"
        minWidth="0"
        display="inline-flex"
        maxWidth="100%"
        tabIndex={0}
        className={styles.trigger}
      >
        <Flex flexShrink="0">{icon}</Flex>
        <Box ref={ref} className="text-ellipsis" minWidth="0">
          <Text weight={light ? "regular" : "medium"} color="text-mid">
            {env}
          </Text>
        </Box>
      </Flex>
    </StateTooltip>
  );
}
