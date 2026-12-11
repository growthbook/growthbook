import { ReactNode } from "react";
import { Box, Flex, Separator } from "@radix-ui/themes";
import { PiDivideBold } from "react-icons/pi";
import clsx from "clsx";
import Text from "@/ui/Text";
import Heading from "@/ui/Heading";
import Frame from "@/ui/Frame";
import { viewTransitionProps } from "@/services/viewTransition";
import {
  LABEL_WIDTH,
  MIN_FIELD_WIDTH_PX,
} from "@/components/Experiment/TabbedPage/SetupFieldRow";
import styles from "./cardLayout.module.scss";

// Every row's control is as wide, so the rows line up; a pair, or a small
// field beside other text, takes half of it.
export const FIELD_WIDTH = "240px";
// Pickers of named things (fact tables, the metric type), wide enough
// for the type picker's longest description and no wider than the row.
export const WIDE_FIELD_WIDTH = "min(100%, 600px)";
export const HALF_WIDTH = `calc((${FIELD_WIDTH} - var(--space-3)) / 2)`;

export const TIME_UNITS = ["minutes", "hours", "days", "weeks"] as const;
export type TimeUnit = (typeof TIME_UNITS)[number];
// Rows inside a part card label narrower than the page's.
const PART_LABEL_WIDTH_PX = 140;
const PART_LABEL_WIDTH = `${PART_LABEL_WIDTH_PX}px`;
// A card holds its rows side by side: label, gap, field and its padding.
const PART_CARD_MIN_WIDTH_PX =
  PART_LABEL_WIDTH_PX + 16 + MIN_FIELD_WIDTH_PX + 48;
// A part's label fits beside its card down to SETUP_ROWS_STACK_BELOW_PX, where
// every row of the editor stacks its label at once.
// Lines up with the part cards: past the label column while it's beside
// them, and at the left edge once the label moves above.
export function PartInset({
  py,
  pb,
  children,
}: {
  py?: "1" | "3";
  pb?: "2";
  children: ReactNode;
}) {
  return (
    <Box py={py} pb={pb} className={styles.partInset}>
      {children}
    </Box>
  );
}

// A section's view-transition name, so it grows or shrinks into place when the
// page switches between viewing and editing.
export const sectionTransitionProps = (name: string) =>
  viewTransitionProps(`metric-section-${name}`);

// A section of the page as the experiment page draws one: under its heading,
// if any, ruled off from the section above unless it's the first.
export function PageSection({
  name,
  title,
  description,
  first = false,
  children,
}: {
  name: string;
  title?: ReactNode;
  description?: ReactNode;
  first?: boolean;
  children: ReactNode;
}) {
  return (
    <>
      {first ? null : <Separator size="4" my="2" />}
      {/* Untitled, a row clears the separators by less than a heading would. */}
      <Box
        pt={title ? "4" : first ? "0" : "2"}
        pb={title ? "4" : "2"}
        {...sectionTransitionProps(name)}
      >
        {title ? (
          <Heading color="text-high" as="h4" size="sm" mb="1">
            {title}
          </Heading>
        ) : null}
        {description ? (
          <Text as="p" color="text-low" mb="2">
            {description}
          </Text>
        ) : null}
        {children}
      </Box>
    </>
  );
}

// A metric's part (ratio side, funnel step, compound component) as a row:
// its label on the left, its fields in a card. Opaque, so a dragged card
// hides what it passes over.
export function PartCard({
  label,
  title,
  actions,
  children,
}: {
  label: ReactNode;
  title?: ReactNode;
  actions?: ReactNode;
  children: ReactNode;
}) {
  return (
    <Flex gap="4" py="2" wrap="wrap">
      <Box flexShrink="0" width={LABEL_WIDTH} className={styles.partLabel}>
        {typeof label === "string" ? (
          <Text weight="medium" color="text-high">
            {label}
          </Text>
        ) : (
          label
        )}
      </Box>
      <Frame
        data-own-rows
        mb="0"
        px="5"
        py="2"
        flexGrow="1"
        flexBasis="0"
        style={{
          minWidth: `min(100%, ${PART_CARD_MIN_WIDTH_PX}px)`,
          backgroundColor: "var(--gray-2)",
          ["--setup-label-width" as string]: PART_LABEL_WIDTH,
        }}
      >
        {title || actions ? (
          <Flex align="center" justify="between" gap="3" py="2">
            {title}
            {actions}
          </Flex>
        ) : null}
        {children}
      </Frame>
    </Flex>
  );
}

// Between part cards, under the cards, holding what joins them.
export function PartGap({ children }: { children: ReactNode }) {
  return <PartInset py="1">{children}</PartInset>;
}

// Joins the parts of a metric (ratio sides, funnel steps, compound
// components) with what relates them, such as ÷.
export function PartDivider({
  label,
  iconOnly = false,
  children,
}: {
  label: string;
  iconOnly?: boolean;
  children: ReactNode;
}) {
  return (
    <div
      className={clsx(styles.partDivider, iconOnly && styles.iconOnly)}
      role="separator"
      aria-label={label}
    >
      <span aria-hidden="true">{children}</span>
    </div>
  );
}

export const PART_ICON_SIZE = 18;

export function RatioDivider() {
  return (
    <PartDivider label="divided by">
      <PiDivideBold size={PART_ICON_SIZE} />
    </PartDivider>
  );
}

export function Muted({ children }: { children: ReactNode }) {
  return <Text color="text-mid">{children}</Text>;
}
