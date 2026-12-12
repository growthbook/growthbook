import { Box } from "@radix-ui/themes";
import { FactTableDefinition } from "shared/types/fact-table";
import { Select, SelectItem } from "@/ui/Select";
import Callout from "@/ui/Callout";
import Text from "@/ui/Text";
import SetupFieldRow from "@/components/Experiment/TabbedPage/SetupFieldRow";
import {
  aggregationForShape,
  columnsForShape,
  columnValueLabel,
  RatioShape,
  shapeNeedsColumn,
} from "./metricFormTranslation";
import { Muted, WIDE_FIELD_WIDTH } from "./cardLayout";

// A column read back, with how it's aggregated per user. Without a shape
// (HLL or KLL merge), the stored aggregation is shown as is.
export function ColumnValue({
  shape,
  aggregation,
  column,
  factTable,
}: {
  shape: RatioShape | null;
  aggregation?: string;
  column: string;
  factTable: FactTableDefinition | null;
}) {
  const agg = shape ? aggregationForShape(shape) : aggregation;
  return (
    <Text>
      {columnValueLabel(column, factTable)}
      {agg ? <Muted> ({agg.toUpperCase()} per user)</Muted> : null}
    </Text>
  );
}

// hasCountDistinctHLL is required, not defaulted: forgetting it would
// silently offer "Count distinct" columns on a datasource that can't run it.
export default function ColumnSelect({
  shape,
  factTable,
  hasCountDistinctHLL,
  value,
  onChange,
  width,
  row = false,
  canEdit = true,
  showUnavailableWarning = true,
  changed = false,
}: {
  shape: RatioShape;
  factTable: FactTableDefinition | null;
  hasCountDistinctHLL: boolean;
  value: string;
  onChange: (column: string) => void;
  // Set for a control beside others in a row, which names it instead.
  width?: string;
  // Its own labelled row of the card, or nothing for a shape with no column.
  row?: boolean;
  canEdit?: boolean;
  showUnavailableWarning?: boolean;
  // Marks its row for an unsaved change.
  changed?: boolean;
}) {
  if (!canEdit) {
    if (!shapeNeedsColumn(shape)) return null;
    return (
      <SetupFieldRow label="Column" content="text">
        <ColumnValue shape={shape} column={value} factTable={factTable} />
      </SetupFieldRow>
    );
  }

  const columns = columnsForShape(shape, factTable, {
    hasCountDistinctHLL: () => hasCountDistinctHLL,
  });
  const inline = row || !!width;
  const control =
    columns.length === 0 ? (
      !showUnavailableWarning ||
      !factTable ||
      !shapeNeedsColumn(shape) ? null : (
        <Callout status="warning" size="sm">
          {shape === "distinct" && !hasCountDistinctHLL
            ? "Count distinct is not supported by this Data Source. Choose a different metric type or a fact table from a supported Data Source."
            : shape === "distinct"
              ? "No eligible string columns in this fact table. Count distinct requires a string column. Choose a different fact table or metric type."
              : "No eligible numeric columns in this fact table. This aggregation requires a numeric column. Choose a different fact table or metric type."}
        </Callout>
      )
    ) : (
      <Box width={row ? WIDE_FIELD_WIDTH : width}>
        <Select
          label={inline ? undefined : "Column"}
          aria-label={inline ? "Column" : undefined}
          value={value}
          setValue={onChange}
        >
          {columns.map((column) => {
            const col = factTable?.columns.find((c) => c.column === column);
            return (
              <SelectItem key={column} value={column}>
                {col?.name || column}
              </SelectItem>
            );
          })}
        </Select>
      </Box>
    );

  if (!row || !control) return control;
  return (
    <SetupFieldRow label="Column" labelAlign="center" changed={changed}>
      {control}
    </SetupFieldRow>
  );
}
