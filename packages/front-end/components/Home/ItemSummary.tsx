import { ReactElement, ReactNode, useRef } from "react";
import { Box, Flex } from "@radix-ui/themes";
import Badge from "@/ui/Badge";
import { Popover } from "@/ui/Popover";
import Text from "@/ui/Text";
import type { RadixColor } from "@/ui/HelperText";
import { ITEM_TYPES, ItemType } from "./itemTypes";
import { useHoverIntent } from "./useHoverIntent";
import styles from "./Home.module.scss";

// A read-only summary of a Home row, shown on hover or keyboard focus. The row
// itself stays the link.
export default function ItemSummary({
  type,
  name,
  badge,
  summary,
  meta,
  children,
}: {
  type: ItemType;
  name: string;
  // `tooltip` explains the status; it shows under the badge.
  badge?: { label: string; color: RadixColor; tooltip: string };
  summary?: string;
  meta?: ReactNode;
  children: ReactNode;
}): ReactElement {
  const { open, setOpen, triggerProps } = useHoverIntent();
  const anchor = useRef<HTMLDivElement>(null);
  const { label, Icon, mono } = ITEM_TYPES[type];

  return (
    <Popover
      open={open}
      onOpenChange={setOpen}
      anchorOnly
      trigger={
        <Box ref={anchor} className={styles.summaryAnchor} {...triggerProps}>
          {children}
        </Box>
      }
      side="bottom"
      align="start"
      showArrow={false}
      contentClassName={styles.summary}
      contentStyle={{ padding: 0 }}
      onOpenAutoFocus={(e) => e.preventDefault()}
      onCloseAutoFocus={(e) => e.preventDefault()}
      // Radix counts focus on the row as outside the popover and would close
      // it. When the popover mounts inside the row's own focusin, its document
      // listener even receives that same event.
      onFocusOutside={(e) => {
        if (e.target instanceof Node && anchor.current?.contains(e.target)) {
          e.preventDefault();
        }
      }}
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
                {badge.tooltip}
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
            {summary && summary !== badge?.tooltip ? (
              <Text color="text-high">{summary}</Text>
            ) : null}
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
