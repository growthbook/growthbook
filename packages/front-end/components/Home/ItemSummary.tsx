import { ReactElement, ReactNode } from "react";
import { Box, Flex } from "@radix-ui/themes";
import Badge from "@/ui/Badge";
import HoverCard from "@/ui/HoverCard";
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
  // Each renders only when set; a row's change text can go in meta instead.
  badge?: { label: string; color: RadixColor };
  summary?: string;
  meta?: string;
  descriptionId: string;
  children: ReactNode;
}): ReactElement {
  const { Icon, mono } = ITEM_TYPES[type];
  const description = [summary, meta].filter(Boolean).join(" ");

  return (
    <HoverCard
      trigger={
        <Box>
          {children}
          <span id={descriptionId} hidden>
            {description}
          </span>
        </Box>
      }
      width={320}
      content={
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
          {summary ? (
            <Text size="md" weight="medium" color="text-high">
              {summary}
            </Text>
          ) : null}
          {meta ? (
            <Text size="sm" color="text-low">
              {meta}
            </Text>
          ) : null}
        </Flex>
      }
    />
  );
}
