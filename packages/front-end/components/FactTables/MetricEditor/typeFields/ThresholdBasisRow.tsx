import { useState } from "react";
import { Box, Flex } from "@radix-ui/themes";
import { FactTableDefinition } from "shared/types/fact-table";
import { parseAggregateFilter } from "shared/aggregate-filters";
import TextField from "@/ui/TextField";
import Text from "@/ui/Text";
import SelectField, {
  FormatOptionLabelType,
} from "@/components/Forms/SelectField";
import {
  COMPARISON_OPERATORS,
  formatOperatorLabel,
  OperatorOption,
} from "@/components/Features/conditionOperatorOptions";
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

const OPERATOR_SQL: Record<string, string> = {
  $eq: "=",
  $ne: "!=",
  $gt: ">",
  $gte: ">=",
  $lt: "<",
  $lte: "<=",
};
const DEFAULT_OPERATOR = "$gte";
// Wide enough for the symbol it shows; its menu spells each one out.
const OPERATOR_WIDTH = "64px";
const AMOUNT = /^\d+(\.\d+)?$/;

function operatorFor(sql: string): OperatorOption | undefined {
  const normalized = sql === "<>" ? "!=" : sql;
  return COMPARISON_OPERATORS.find((o) => OPERATOR_SQL[o.value] === normalized);
}

// Read back with the operators' symbols, such as "≥ 3".
function comparisonText(aggregateFilter: string): string {
  const { conditions, invalid } = parseAggregateFilter(aggregateFilter);
  if (!conditions.length && !invalid.length) return "—";
  return [
    ...conditions.map(
      (c) => `${operatorFor(c.operator)?.icon ?? c.operator} ${c.value}`,
    ),
    ...invalid,
  ].join(" and ");
}

// An operator picked from the condition editor's list, then an amount. A
// saved filter it can't show, such as ">=3,<10", stays editable as text.
function ComparisonInput({
  value,
  onChange,
}: {
  value: string;
  onChange: (value: string) => void;
}) {
  const { conditions, invalid } = parseAggregateFilter(value);
  const savedOperator =
    operatorFor(conditions[0]?.operator ?? "")?.value ?? DEFAULT_OPERATOR;
  const savedAmount = conditions[0]?.value ?? "";
  const [operator, setOperator] = useState(savedOperator);
  const [amount, setAmount] = useState(savedAmount);
  // The value last written from here; any other came from outside, such as
  // a discarded change, and replaces what's shown.
  const [written, setWritten] = useState(value);
  if (value !== written) {
    setWritten(value);
    setOperator(savedOperator);
    setAmount(savedAmount);
  }

  if (conditions.length > 1 || invalid.length) {
    return (
      <Box width={HALF_WIDTH}>
        <TextField
          aria-label="Comparison"
          value={value}
          onChange={(e) => onChange(e.target.value)}
        />
      </Box>
    );
  }

  const write = (nextOperator: string, nextAmount: string) => {
    const next = AMOUNT.test(nextAmount)
      ? `${OPERATOR_SQL[nextOperator]}${nextAmount}`
      : "";
    setWritten(next);
    onChange(next);
  };

  return (
    <>
      <Box width={OPERATOR_WIDTH}>
        <SelectField
          size="md"
          aria-label="Operator"
          value={operator}
          options={COMPARISON_OPERATORS}
          sort={false}
          isSearchable={false}
          formatOptionLabel={formatOperatorLabel as FormatOptionLabelType}
          containerStyles={{
            menu: (base) => ({ ...base, minWidth: 240 }),
          }}
          onChange={(v) => {
            setOperator(v);
            write(v, amount);
          }}
        />
      </Box>
      <Box width={HALF_WIDTH}>
        <TextField
          aria-label="Amount"
          type="number"
          min={0}
          step="any"
          placeholder="3"
          value={amount}
          onChange={(e) => {
            setAmount(e.target.value);
            write(operator, e.target.value);
          }}
        />
      </Box>
    </>
  );
}

// The ONE row (spec): Shape (count|sum only) + Column (if applicable) +
// comparison. Shared by the standalone Threshold type and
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

  // Read back as a phrase, such as "Sum of Revenue ≥ 3".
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
        {comparisonText(value.aggregateFilter || "")}
      </Text>
    );
  }

  const width = inline ? HALF_WIDTH : undefined;
  const comparison = (
    <ComparisonInput
      value={value.aggregateFilter || ""}
      onChange={(aggregateFilter) => onChange({ ...value, aggregateFilter })}
    />
  );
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
      {inline ? (
        comparison
      ) : (
        <Flex direction="column">
          <Text as="label" weight="semibold">
            Comparison
          </Text>
          <Flex gap="2" align="center">
            {comparison}
          </Flex>
        </Flex>
      )}
    </Flex>
  );
}

export default ThresholdBasisRow;
