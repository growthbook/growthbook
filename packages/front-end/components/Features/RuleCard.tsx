import React from "react";
import clsx from "clsx";
import { Box, Card, Flex } from "@radix-ui/themes";
import { PiDotsSixVertical } from "react-icons/pi";
import Badge from "@/ui/Badge";
import Text from "@/ui/Text";
import CopyableCode from "@/components/Settings/CopyableCode";
import Button from "@/ui/Button";
import Tooltip from "@/ui/Tooltip";
import cornerStyles from "./CornerActions.module.scss";
import styles from "./RuleCard.module.scss";

// A header's title or actions row.
export const ruleHeaderRowClass = styles.headerRow;

// A rule card's ⋮, shown on hover with the card's other actions.
export const ruleRowMenuClass = clsx(cornerStyles.actions, styles.rowMenu);

// A rule card's Edit, in its header and shown on hover, as its ⋮ is.
export function RuleEditButton({
  onClick,
  disabledReason = null,
}: {
  onClick: () => void;
  // Shown disabled, with this as its tooltip.
  disabledReason?: string | null;
}) {
  return (
    <Tooltip content={disabledReason} enabled={!!disabledReason}>
      <Button
        variant="ghost"
        size="sm"
        className={cornerStyles.actions}
        // Wider than its label, so it's an easier target.
        style={{ minWidth: "var(--space-7)" }}
        disabled={!!disabledReason}
        onClick={onClick}
      >
        Edit
      </Button>
    </Tooltip>
  );
}

// A rule card's id under its title, for "Show rule IDs".
export function RuleIdLine({ id }: { id: string }) {
  return (
    <Flex align="center" gap="1" mt="1">
      <Text size="sm" color="text-low">
        Rule ID:
      </Text>
      <Text size="sm">
        <CopyableCode value={id} muted />
      </Text>
    </Flex>
  );
}

export function RuleHeader({
  title,
  below,
  actions,
  gap = "8",
}: {
  title: React.ReactNode;
  below?: React.ReactNode;
  actions?: React.ReactNode;
  // Room kept between the title and the actions, which on the rule list
  // includes its hover-only Edit and menu.
  gap?: "3" | "8";
}) {
  return (
    <Flex
      justify="between"
      align="start"
      gap={gap}
      style={{ maxWidth: "100%" }}
    >
      <Box style={{ flex: "0 1 auto", minWidth: 0 }}>
        <Flex align="center" gap="2" wrap="wrap" className={ruleHeaderRowClass}>
          {title}
        </Flex>
        {below}
      </Box>
      <Flex
        align="center"
        gap="3"
        flexShrink="0"
        className={ruleHeaderRowClass}
      >
        {actions}
      </Flex>
    </Flex>
  );
}

export type RuleCardSideColor =
  | "active"
  | "skipped"
  | "disabled"
  | "unreachable"
  | "removed";

interface Props {
  // Omitted for a card outside the rule order (the default value), which has
  // no number or handle.
  index?: number;
  sideColor: RuleCardSideColor;
  // Spread onto the drag handle div (e.g. `useSortable`'s attributes +
  // listeners). When omitted, the column stays reserved but empty so
  // rule cards align in the same column whether draggable or not.
  dragHandleProps?: React.HTMLAttributes<HTMLDivElement>;
  // A copy nothing can reorder (a review's): the column stays, the grip goes.
  readOnly?: boolean;
  header: React.ReactNode;
  // Callouts shown as a full-width strip under the header.
  ribbon?: React.ReactNode;
  children: React.ReactNode;
}

export default function RuleCard({
  index,
  sideColor,
  dragHandleProps,
  readOnly = false,
  header,
  ribbon,
  children,
}: Props) {
  // Its values' copy and fullscreen buttons show while it's hovered.
  return (
    <Card
      className={clsx(
        cornerStyles.hoverActions,
        styles.card,
        index === undefined && styles.noIndex,
      )}
    >
      <div className={clsx(styles.sideBar, styles[sideColor])} />
      <Box px="2" pt="2" pb="4">
        <Flex align="start" gap="2" mb="2">
          <Flex align="center" gap="1" className={styles.leading}>
            <Flex
              align="center"
              className={clsx(cornerStyles.actions, styles.handle)}
            >
              {dragHandleProps ? (
                <Tooltip
                  content="Drag and drop to re-order rules"
                  touchReveal={false}
                >
                  <div {...dragHandleProps} className={styles.grab}>
                    <PiDotsSixVertical size={16} />
                  </div>
                </Tooltip>
              ) : index !== undefined ? (
                <Box
                  aria-hidden
                  className={styles.idleHandle}
                  style={readOnly ? { visibility: "hidden" } : undefined}
                >
                  <PiDotsSixVertical size={16} />
                </Box>
              ) : null}
            </Flex>
            {index !== undefined ? (
              <Badge
                label={<>{index}</>}
                radius="full"
                color="gray"
                className={styles.index}
              />
            ) : null}
          </Flex>
          <Flex
            align="center"
            flexGrow="1"
            minWidth="0"
            className={styles.header}
          >
            <Box width="100%">{header}</Box>
          </Flex>
        </Flex>
        {ribbon ? (
          <div className={styles.ribbon}>{ribbon}</div>
        ) : (
          <div aria-hidden className={styles.divider} />
        )}
        <Box className={styles.body}>{children}</Box>
      </Box>
    </Card>
  );
}
