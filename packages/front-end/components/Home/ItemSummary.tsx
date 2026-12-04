import { ReactElement, ReactNode } from "react";
import { Box, Flex } from "@radix-ui/themes";
import Badge from "@/ui/Badge";
import { Popover } from "@/ui/Popover";
import Text from "@/ui/Text";
import type { RadixColor } from "@/ui/HelperText";
import { ITEM_TYPES, ItemType } from "./itemTypes";
import { useHoverIntent } from "./useHoverIntent";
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
  const { open, setOpen, triggerProps } = useHoverIntent();
  const { label, Icon, mono } = ITEM_TYPES[type];
  const showSummary = summary && summary !== badge?.description;
  const description = [badge?.description, showSummary && summary, meta]
    .filter(Boolean)
    .join(" ");

  return (
    <Popover
      open={open}
      onOpenChange={setOpen}
      anchorOnly
      anchorDisplay="block"
      trigger={
        <Box {...triggerProps}>
          {children}
          <span id={descriptionId} hidden>
            {description}
          </span>
        </Box>
      }
      side="bottom"
      align="start"
      showArrow={false}
      flush
      width={320}
      onOpenAutoFocus={(e) => e.preventDefault()}
      onCloseAutoFocus={(e) => e.preventDefault()}
      onInteractOutside={(e) => e.preventDefault()}
      content={
        <Box p="3" {...triggerProps}>
          <Flex direction="column" gap="2">
            <Flex align="center" gap="2">
              <Icon aria-hidden className={styles.typeIcon} />
              <Text size="sm" color="text-mid">
                {label}
              </Text>
              {badge ? (
                <Badge label={badge.label} color={badge.color} variant="soft" />
              ) : null}
            </Flex>
            {badge ? (
              <Text size="sm" color="text-mid">
                {badge.description}
              </Text>
            ) : null}
            <Text
              weight="semibold"
              color="text-high"
              mono={mono}
              overflowWrap="anywhere"
            >
              {name}
            </Text>
            {showSummary ? <Text color="text-high">{summary}</Text> : null}
            {meta ? (
              <Text size="sm" color="text-mid">
                {meta}
              </Text>
            ) : null}
          </Flex>
        </Box>
      }
    />
  );
}
