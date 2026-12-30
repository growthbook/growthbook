import React from "react";
import clsx from "clsx";
import { Box, Card, Flex } from "@radix-ui/themes";
import { PiDotsSixVertical } from "react-icons/pi";
import Badge from "@/ui/Badge";
import Text from "@/ui/Text";
import CopyableCode from "@/components/Settings/CopyableCode";
import Tooltip from "@/ui/Tooltip";
import QuickEditButton, {
  editsOnClick,
  revealsQuickEdit,
} from "@/components/Experiment/TabbedPage/QuickEditButton";
import { AddRuleCardEdge } from "./AddRuleBelow";
import cornerStyles from "./CornerActions.module.scss";
import styles from "./RuleCard.module.scss";

// A header's title or actions row.
export const ruleHeaderRowClass = styles.headerRow;

// A rule card's ⋮. Always shown: appearing on hover beside the pencil, it would
// read as what a click on the header opens.
export const ruleRowMenuClass = styles.rowMenu;

// A rule card's pencil, clicked from anywhere in its header. It shows only
// where a click reaches it, so not over the header's other controls.
export function RuleEditButton({
  label = "Edit rule",
  onClick,
  disabledReason = null,
}: {
  label?: string;
  onClick: () => void;
  // Shown disabled, with this as its tooltip.
  disabledReason?: string | null;
}) {
  return (
    <span className={clsx(revealsQuickEdit, styles.edit)}>
      <QuickEditButton
        label={label}
        onClick={onClick}
        blockedReason={disabledReason}
        labelTooltip={false}
        fillsRow
      />
    </span>
  );
}

// The controls after a header's pencil. The space around them isn't part of its
// click area, so moving between them doesn't flash the pencil.
export function RuleHeaderControls({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <Flex align="center" gap="3" className={styles.controls}>
      {children}
    </Flex>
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
  header: React.ReactNode;
  // Callouts shown as a full-width strip under the header.
  ribbon?: React.ReactNode;
  children: React.ReactNode;
}

export default function RuleCard({
  index,
  sideColor,
  dragHandleProps,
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
        <Flex
          align="start"
          gap="2"
          className={clsx(styles.headerBar, editsOnClick)}
        >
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
                <Box aria-hidden className={styles.idleHandle}>
                  <PiDotsSixVertical size={16} />
                </Box>
              ) : null}
            </Flex>
            {index !== undefined ? (
              <Badge label={<>{index}</>} radius="full" color="gray" count />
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
      <AddRuleCardEdge />
    </Card>
  );
}
