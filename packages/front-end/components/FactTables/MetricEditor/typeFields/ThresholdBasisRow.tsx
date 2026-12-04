import { Box, Flex } from "@radix-ui/themes";
import { FactTableDefinition } from "shared/types/fact-table";
import TextField from "@/ui/TextField";
import Text from "@/ui/Text";
import ShapeSelect, {
  SHAPE_LABELS,
} from "@/components/FactTables/MetricEditor/ShapeSelect";
import ColumnSelect from "@/components/FactTables/MetricEditor/ColumnSelect";
import {
  columnsForShape,
  columnValueLabel,
  fitColumn,
  shapeFromColumnRef,
  THRESHOLD_SHAPES,
} from "@/components/FactTables/MetricEditor/metricFormTranslation";
import { HALF_WIDTH } from "@/components/FactTables/MetricEditor/cardLayout";

export type ThresholdBasisValue = {
  aggregateFilterColumn?: string;
  aggregateFilter?: string;
};

// The ONE row (spec): Shape (count|sum only) + Column (if applicable) +
// comparison text. Shared by the standalone Threshold type and
// RetentionFields' optional threshold - both write the same
// aggregateFilterColumn/aggregateFilter pair.
export function ThresholdBasisRow({
  value,
  onChange,
  factTable,
  canEdit = true,
  inline = false,
}: {
  value: ThresholdBasisValue;
  onChange: (value: ThresholdBasisValue) => void;
  factTable: FactTableDefinition | null;
  canEdit?: boolean;
  // Unlabelled controls for a card row, whose label names them.
  inline?: boolean;
}) {
  const shape =
    shapeFromColumnRef({ column: value.aggregateFilterColumn || "$$count" }) ??
    "count";

  // Read back as a phrase, such as "Sum of Revenue >= 3".
  if (!canEdit) {
    const hasColumn =
      columnsForShape(shape, factTable, { hasCountDistinctHLL: () => false })
        .length > 0;
    return (
      <Text>
        {SHAPE_LABELS[shape]}
        {hasColumn
          ? ` of ${columnValueLabel(value.aggregateFilterColumn || "", factTable)}`
          : ""}{" "}
        {value.aggregateFilter || "—"}
      </Text>
    );
  }

  const width = inline ? HALF_WIDTH : undefined;
  return (
    <Flex
      gap={inline ? "3" : "2"}
      align={inline ? "center" : "end"}
      wrap="wrap"
    >
      <ShapeSelect
        label="Threshold"
        width={width}
        value={shape}
        shapes={THRESHOLD_SHAPES}
        factTable={factTable}
        // THRESHOLD_SHAPES is count/sum only - distinct never appears, so
        // this value never actually gates anything here.
        hasCountDistinctHLL={false}
        onChange={(newShape) =>
          onChange({
            ...value,
            aggregateFilterColumn: fitColumn(
              newShape,
              factTable,
              value.aggregateFilterColumn || "",
              { hasCountDistinctHLL: () => false },
            ),
          })
        }
      />
      <ColumnSelect
        shape={shape}
        factTable={factTable}
        hasCountDistinctHLL={false}
        width={width}
        value={value.aggregateFilterColumn || ""}
        onChange={(column) =>
          onChange({ ...value, aggregateFilterColumn: column })
        }
      />
      <Box width={width}>
        <TextField
          label={inline ? undefined : "Comparison"}
          aria-label={inline ? "Comparison" : undefined}
          placeholder=">= 3"
          value={value.aggregateFilter || ""}
          onChange={(e) =>
            onChange({ ...value, aggregateFilter: e.target.value })
          }
        />
      </Box>
    </Flex>
  );
}

export default ThresholdBasisRow;
