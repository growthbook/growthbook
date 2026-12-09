import { ReactElement, ReactNode } from "react";
import { Box, Flex } from "@radix-ui/themes";
import Badge from "@/ui/Badge";
import { Popover } from "@/ui/Popover";
import Text from "@/ui/Text";
import type { RadixColor } from "@/ui/HelperText";
import { ITEM_TYPES, ItemType } from "./itemTypes";
import styles from "./Home.module.scss";

export default function ItemSummary({
  type,
  name,
  badge,
  summary,
  meta,
  descriptionId,
  children,
}: {
  type: ItemType;
  name: string;
  badge?: { label: string; color: RadixColor; description: string };
  summary?: string;
  meta?: string;
  descriptionId: string;
  children: ReactNode;
}): ReactElement {
  const { Icon, mono } = ITEM_TYPES[type];
  // The specific reason when there is one, otherwise the badge's general one.
  const status = summary || badge?.description;
  const description = [status, meta].filter(Boolean).join(" ");

  return (
    <Popover
      openOnHover
      hoverDelay={300}
      hoverCloseDelay={150}
      openOnFocusVisible
      restingPointerOnly
      anchorOnly
      anchorDisplay="block"
      trigger={
        <Box>
          {children}
          <span id={descriptionId} hidden>
            {description}
          </span>
        </Box>
      }
      side="bottom"
      align="start"
      sideOffset={4}
      showArrow={false}
      flush
      width={320}
      content={
        <Box p="3">
          <Flex direction="column" gap="2">
            <Flex align="start" justify="between" gap="3">
              <Flex align="center" gap="2" minWidth="0">
                <Icon aria-hidden className={styles.typeIcon} />
                <Text
                  size="md"
                  weight="semibold"
                  color="text-high"
                  mono={mono}
                  overflowWrap="anywhere"
                >
                  {name}
                </Text>
              </Flex>
              {badge ? (
                <Badge label={badge.label} color={badge.color} variant="soft" />
              ) : null}
            </Flex>
            {status ? (
              <Text size="md" weight="medium" color="text-high">
                {status}
              </Text>
            ) : null}
            {meta ? (
              <Text size="sm" color="text-low">
                {meta}
              </Text>
            ) : null}
          </Flex>
        </Box>
      }
    />
  );
}
