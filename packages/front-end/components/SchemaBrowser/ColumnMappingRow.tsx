import { ReactNode, useState } from "react";
import { Box, Flex, IconButton } from "@radix-ui/themes";
import {
  PiArrowBendDownRightBold,
  PiArrowsSplitBold,
  PiBracketsCurlyBold,
  PiCalendarBold,
  PiClockBold,
  PiColumnsBold,
  PiEqualsBold,
  PiFlagBold,
  PiFlaskBold,
  PiFunnelBold,
  PiGlobeBold,
  PiListNumbersBold,
  PiPlus,
  PiUserBold,
  PiX,
} from "react-icons/pi";
import { DetectedColumn } from "shared/types/fact-table";
import SelectField from "@/components/Forms/SelectField";
import Button from "@/ui/Button";
import HelperText from "@/ui/HelperText";
import Link from "@/ui/Link";
import TextField from "@/ui/TextField";
import Tooltip from "@/ui/Tooltip";
import {
  Select,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectSeparator,
} from "@/ui/Select";
import { TableCell, TableRow } from "@/ui/Table";
import Text from "@/ui/Text";

// Select value for the "type a value" option; never a real column name
const CUSTOM_VALUE = "__custom__";

export const validColumn = (options: DetectedColumn[], column: string) =>
  options.some((c) => c.column === column) ? column : "";

const KIND_ICONS = {
  experiment: {
    tooltip: "The experiment's tracking key",
    icon: <PiFlaskBold />,
  },
  variation: {
    tooltip: "Which variation the unit saw",
    icon: <PiArrowsSplitBold />,
  },
  identifier: {
    tooltip: "Unit identifier type",
    icon: <PiUserBold />,
  },
  timestamp: { tooltip: "Main date field", icon: <PiClockBold /> },
  event: {
    tooltip: "Event name filter",
    icon: <PiFunnelBold />,
  },
  partition: {
    tooltip: "Date partition filter",
    icon: <PiCalendarBold />,
  },
  columns: {
    tooltip: "Other columns to include",
    icon: <PiColumnsBold />,
  },
  feature: {
    tooltip: "The Feature Flag's key",
    icon: <PiFlagBold />,
  },
  environment: {
    tooltip: "The environment",
    icon: <PiGlobeBold />,
  },
  value: {
    tooltip: "The value that was served",
    icon: <PiEqualsBold />,
  },
  attributes: {
    tooltip: "The user's attributes",
    icon: <PiBracketsCurlyBold />,
  },
  rule: {
    tooltip: "The rule that served the value",
    icon: <PiListNumbersBold />,
  },
  source: {
    tooltip: "Where the value came from",
    icon: <PiArrowBendDownRightBold />,
  },
};

export function ColumnKindIcon({
  kind,
  tooltip,
  label,
}: {
  kind: keyof typeof KIND_ICONS;
  tooltip?: string;
  /** Shown after the icon; hovering either one shows the tooltip. */
  label?: ReactNode;
}) {
  const content = tooltip ?? KIND_ICONS[kind].tooltip;
  return (
    <Tooltip content={content} side="left">
      {/* Focusable, so keyboard users can read the tooltip. A visible label
          names it already, so the tooltip only names a bare icon. */}
      <Flex
        as="span"
        align="center"
        gap="2"
        flexShrink="0"
        tabIndex={0}
        aria-label={label ? undefined : content}
      >
        {KIND_ICONS[kind].icon}
        {label}
      </Flex>
    </Tooltip>
  );
}

export default function ColumnMappingRow({
  label,
  kind,
  tooltip,
  value,
  options,
  setValue,
  onRemove,
  append,
  customValue,
  error,
  markRequired,
  createable = false,
}: {
  label: string;
  kind: keyof typeof KIND_ICONS;
  // Replaces the kind's tooltip where the role means something more specific
  tooltip?: string;
  value: string;
  options: DetectedColumn[];
  setValue: (column: string) => void;
  onRemove?: () => void;
  // Shown next to the select once a column is picked
  append?: ReactNode;
  /** Lets the user type a value not in the options, like a JSON field path. */
  customValue?: { label: string; placeholder: string };
  /** Shown under the column, e.g. for a typed value that can't be used. */
  error?: string | null;
  /** Visual required indicator on the label, like TextField's. */
  markRequired?: boolean;
  /** Lets a column be typed in, for one that hasn't been detected yet. */
  createable?: boolean;
}) {
  const [adding, setAdding] = useState(false);
  const [typing, setTyping] = useState(false);
  // Set when the user leaves the text field for the picker, so focus follows
  const [backToPicker, setBackToPicker] = useState(false);
  // A value being typed is only flagged once the user leaves the field
  const [touched, setTouched] = useState(false);
  const selected = createable ? value : validColumn(options, value);
  // A saved JSON field path was typed in; a plain column the query no longer
  // returns stays in the picker so another can be selected
  const custom =
    !!customValue && (typing || (!!value && !selected && value.includes(".")));
  // A dotted option is a field inside a JSON column; those are listed apart so
  // the real columns stay easy to find
  const fieldOptions = options.filter((c) => c.column.includes("."));
  const columnOptions = options.filter((c) => !c.column.includes("."));
  const renderOption = (c: DetectedColumn) => (
    <SelectItem key={c.column} value={c.column}>
      {c.column}
    </SelectItem>
  );

  return (
    <TableRow align="center">
      <TableCell style={{ width: "40%" }}>
        <ColumnKindIcon
          kind={kind}
          tooltip={tooltip}
          label={
            <Text size="sm" weight="medium">
              {label}
              {markRequired ? (
                <span
                  style={{
                    color: "var(--red-11)",
                    marginLeft: "var(--space-1)",
                  }}
                >
                  *
                </span>
              ) : null}
            </Text>
          }
        />
      </TableCell>
      {selected || custom || adding || !onRemove || error ? (
        <>
          <TableCell>
            <Flex align="center" gap="2">
              <Box flexGrow="1" minWidth="0">
                {createable ? (
                  <SelectField
                    size="sm"
                    aria-label={label}
                    autoFocus={adding}
                    value={selected}
                    onChange={setValue}
                    placeholder="Select or type a column..."
                    createable
                    keepCreatableWhenEmpty
                    formatCreateLabel={(column) => `Use "${column}"`}
                    sort={false}
                    options={options.map((c) => ({
                      label: c.column,
                      value: c.column,
                    }))}
                  />
                ) : custom ? (
                  <TextField
                    size="sm"
                    aria-label={label}
                    autoFocus={typing}
                    placeholder={customValue.placeholder}
                    value={value}
                    onChange={(e) => setValue(e.target.value)}
                    onBlur={() => setTouched(true)}
                    error={(!typing || touched) && error ? error : undefined}
                    append={
                      <Link
                        aria-label={`Select a column for ${label}`}
                        onClick={() => {
                          setTyping(false);
                          setBackToPicker(true);
                          setTouched(false);
                          setValue("");
                        }}
                      >
                        Select a column
                      </Link>
                    }
                  />
                ) : (
                  <Select
                    size="sm"
                    mb="0"
                    aria-label={label}
                    autoFocus={adding || backToPicker}
                    value={selected || undefined}
                    setValue={(v) => {
                      if (customValue && v === CUSTOM_VALUE) {
                        setTyping(true);
                        setValue("");
                      } else {
                        setValue(v);
                      }
                    }}
                    placeholder="Select a column..."
                  >
                    {fieldOptions.length ? (
                      <>
                        <SelectGroup>
                          <SelectLabel>Columns</SelectLabel>
                          {columnOptions.map(renderOption)}
                        </SelectGroup>
                        <SelectGroup>
                          <SelectLabel>JSON fields</SelectLabel>
                          {fieldOptions.map(renderOption)}
                        </SelectGroup>
                      </>
                    ) : (
                      options.map(renderOption)
                    )}
                    {customValue ? (
                      <>
                        <SelectSeparator />
                        <SelectItem value={CUSTOM_VALUE}>
                          {customValue.label}
                        </SelectItem>
                      </>
                    ) : null}
                  </Select>
                )}
                {error && !custom ? (
                  <HelperText status="error" mt="1">
                    {error}
                  </HelperText>
                ) : null}
              </Box>
              {selected ? append : null}
            </Flex>
          </TableCell>
          <TableCell style={{ width: "40px" }}>
            {onRemove ? (
              <Flex align="center">
                <IconButton
                  type="button"
                  variant="ghost"
                  color="gray"
                  size="1"
                  onClick={() => {
                    setAdding(false);
                    setTyping(false);
                    setTouched(false);
                    onRemove();
                  }}
                  aria-label={`Remove ${label}`}
                >
                  <PiX />
                </IconButton>
              </Flex>
            ) : null}
          </TableCell>
        </>
      ) : (
        <TableCell colSpan={2}>
          <Button
            variant="ghost"
            size="sm"
            icon={<PiPlus />}
            onClick={() => setAdding(true)}
            aria-label={`Add ${label} column`}
          >
            Add column
          </Button>
        </TableCell>
      )}
    </TableRow>
  );
}
