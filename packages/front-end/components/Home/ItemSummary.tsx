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
  status,
  meta,
  descriptionId,
  children,
}: {
  type: ItemType;
  name: string;
  // Needs Attention rows have one; Jump Back In rows don't.
  status?: {
    badge: { label: string; color: RadixColor };
    summary: string;
  };
  meta?: string;
  descriptionId: string;
  children: ReactNode;
}): ReactElement {
  const { Icon, mono } = ITEM_TYPES[type];
  const description = [status?.summary, meta].filter(Boolean).join(" ");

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
            {status ? (
              <Badge
                label={status.badge.label}
                color={status.badge.color}
                variant="soft"
              />
            ) : null}
          </Flex>
          {status ? (
            <Text size="md" weight="medium" color="text-high">
              {status.summary}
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
