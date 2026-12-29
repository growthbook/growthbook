import { ReactNode } from "react";
import { Box, Flex, VisuallyHidden } from "@radix-ui/themes";
import { PiInfo } from "react-icons/pi";
import Text from "@/ui/Text";
import Tooltip from "@/ui/Tooltip";
import UnsavedDot from "@/components/UnsavedDot";
import styles from "./SetupFieldRow.module.scss";

// Shared by every setup field so their controls line up.
export const LABEL_WIDTH = "180px";

// Below this, a row puts its label above its value.
export const MIN_FIELD_WIDTH_PX = 260;

/**
 * Put on a layout whose rows should stack their labels all at once, below
 * SETUP_ROWS_STACK_BELOW_PX wide, rather than each row as it runs out of room.
 */
export const stacksSetupRows = {
  className: styles.stacksRows,
  "data-stacks-setup-rows": "",
};
// SetupFieldRow.module.scss holds the same number, less one.
export const SETUP_ROWS_STACK_BELOW_PX = 660;
const MIN_FIELD_WIDTH = `${MIN_FIELD_WIDTH_PX}px`;

// Nudges the label level with the text a taller control centres.
const LABEL_OFFSET: Record<LabelSize, string> = { md: "10px", lg: "6px" };
// Text inside a padded panel starts the panel's padding down.
const PANEL_PADDING = "var(--space-4)";
// A rich-text editor's text sits its border and padding down.
const EDITOR_INSET = "calc(var(--space-3) + 1px)";
// Centres the label on a 32px field, such as a ui Select.
const FIELD_OFFSET = "6px";

type LabelSize = "md" | "lg";

export default function SetupFieldRow({
  id,
  label,
  labelSize = "md",
  labelWeight = labelSize === "lg" ? "semibold" : "medium",
  tooltip,
  labelBadge,
  content = "control",
  labelAlign = "top",
  stacked = false,
  changed = false,
  required = false,
  htmlFor,
  children,
}: {
  /** For pointing at the field from elsewhere on the page. */
  id?: string;
  label: string;
  /** `lg` for a field whose label doubles as the section's title. */
  labelSize?: LabelSize;
  labelWeight?: "medium" | "semibold";
  tooltip?: string;
  /** Beside the label, for what is true of the field whatever its value. */
  labelBadge?: ReactNode;
  /**
   * `text` for a row that only reads a value back, which needs no offset;
   * `panel` for values inside a padded panel; `editor` for a rich-text editor;
   * `field` for controls that start with a 32px field and may run on below it.
   */
  content?: "control" | "text" | "panel" | "editor" | "field";
  /** `center` for a row whose control is a single line, such as a select. */
  labelAlign?: "top" | "center";
  /** Label above, for a control that needs the row's full width. */
  stacked?: boolean;
  /** Marks the label for an unsaved change. */
  changed?: boolean;
  /** Marks the label as needing a value before saving. */
  required?: boolean;
  /** The control the label names, by its id. */
  htmlFor?: string;
  children: ReactNode;
}) {
  return (
    // A narrow row wraps, putting the label on its own line.
    <Flex
      id={id}
      // Text shares the label's baseline, whatever their sizes.
      align={
        labelAlign === "center"
          ? "center"
          : content === "text"
            ? "baseline"
            : "start"
      }
      gapX="4"
      // Stacked, the label sits just above its value.
      gapY={content === "text" ? "1" : "2"}
      py="2"
      wrap="wrap"
    >
      <Box
        flexShrink="0"
        className={styles.label}
        // Narrowed by `--setup-label-width` for rows nested in a card.
        width={stacked ? "100%" : `var(--setup-label-width, ${LABEL_WIDTH})`}
        style={{
          paddingTop:
            stacked || content === "text" || labelAlign === "center"
              ? "0"
              : content === "panel"
                ? PANEL_PADDING
                : content === "editor"
                  ? EDITOR_INSET
                  : content === "field"
                    ? FIELD_OFFSET
                    : LABEL_OFFSET[labelSize],
        }}
      >
        <Flex align="center" gap="1" position="relative">
          {changed ? <UnsavedDot /> : null}
          <Text
            as="label"
            size={labelSize}
            weight={labelWeight}
            color="text-high"
            mb="0"
            htmlFor={htmlFor}
          >
            {label}
            {required ? (
              <>
                <span aria-hidden="true" style={{ color: "var(--red-11)" }}>
                  {" "}
                  *
                </span>
                <VisuallyHidden> (required)</VisuallyHidden>
              </>
            ) : null}
          </Text>
          {tooltip ? (
            <InfoTip content={<Text align="left">{tooltip}</Text>} />
          ) : null}
          {labelBadge}
        </Flex>
      </Box>
      <Box
        flexGrow="1"
        flexBasis="0"
        style={{ minWidth: `min(100%, ${MIN_FIELD_WIDTH})` }}
      >
        {children}
      </Box>
    </Flex>
  );
}

export function InfoTip({ content }: { content: ReactNode }) {
  return (
    <Tooltip content={content}>
      {/* Focusable, so the tip opens from the keyboard too. */}
      <span
        tabIndex={0}
        role="img"
        aria-label="More information"
        style={{
          display: "inline-flex",
          verticalAlign: "middle",
          color: "var(--color-text-mid)",
        }}
      >
        <PiInfo />
      </span>
    </Tooltip>
  );
}

/**
 * Rows edited together, on a gray ground that reaches past them so their
 * labels stay in line with the rows around it.
 */
export function SetupFieldGroup({
  inset = false,
  children,
}: {
  /** Inside its container, for rows with none around them to line up with. */
  inset?: boolean;
  children: ReactNode;
}) {
  return (
    <Box
      mx={inset ? "0" : "-4"}
      px="4"
      py="2"
      my="2"
      style={{
        backgroundColor: "var(--gray-a2)",
        borderRadius: "var(--radius-3)",
      }}
    >
      {children}
    </Box>
  );
}
