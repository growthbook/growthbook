import { Box, Flex } from "@radix-ui/themes";
import { ReactNode } from "react";
import { ColumnRef, FactTableDefinition } from "shared/types/fact-table";
import useFullFactTable from "@/hooks/useFullFactTable";
import { Select, SelectItem } from "@/ui/Select";
import Checkbox from "@/ui/Checkbox";
import SetupFieldRow from "@/components/Experiment/TabbedPage/SetupFieldRow";
import ThresholdBasisRow from "@/components/FactTables/MetricEditor/typeFields/ThresholdBasisRow";
import FactTableLink from "@/components/FactTables/MetricEditor/FactTableLink";
import RowFilterRow from "@/components/FactTables/MetricEditor/RowFilterRow";
import { useUnsavedChanges } from "@/components/FactTables/MetricEditor/metricChanges";
import ShapeSelect from "@/components/FactTables/MetricEditor/ShapeSelect";
import ColumnSelect, {
  ColumnValue,
} from "@/components/FactTables/MetricEditor/ColumnSelect";
import {
  CardPart,
  FIELD_WIDTH,
  HALF_WIDTH,
  PartCard,
  PartGap,
  RatioDivider,
} from "@/components/FactTables/MetricEditor/cardLayout";
import {
  onFactTableChange,
  onShapeChange,
  RatioShape,
  shapeFromColumnRef,
  shapeNeedsColumn,
} from "@/components/FactTables/MetricEditor/metricFormTranslation";

const RATIO_SHAPES: readonly RatioShape[] = [
  "count",
  "sum",
  "max",
  "distinct",
  "days",
  "users",
];

function RatioPart({
  label,
  path,
  value,
  onChange,
  factTable,
  hasCountDistinctHLL,
  factTableSelect,
  after,
  canEdit = true,
}: {
  label: string;
  // Where the side is in the form.
  path: "numerator" | "denominator";
  value: ColumnRef;
  onChange: (value: ColumnRef) => void;
  factTable: FactTableDefinition | null;
  hasCountDistinctHLL: boolean;
  // Edit mode's fact table picker; none hides the row.
  factTableSelect?: ReactNode;
  after?: ReactNode;
  canEdit?: boolean;
}) {
  const shape = shapeFromColumnRef(value) ?? "sum";
  const changed = useUnsavedChanges();

  return (
    <PartCard>
      <CardPart title={label}>
        {canEdit ? (
          factTableSelect ? (
            <SetupFieldRow
              label="Fact table"
              labelAlign="center"
              changed={changed(`${path}.factTableId`)}
            >
              <Box width={FIELD_WIDTH}>{factTableSelect}</Box>
            </SetupFieldRow>
          ) : null
        ) : (
          <SetupFieldRow label="Fact table" content="text">
            {/* An empty id means the metric's primary fact table. */}
            <FactTableLink id={value.factTableId || factTable?.id} />
          </SetupFieldRow>
        )}
        <RowFilterRow
          value={value.rowFilters || []}
          onChange={(rowFilters) => onChange({ ...value, rowFilters })}
          factTable={factTable}
          canEdit={canEdit}
          changed={changed(`${path}.rowFilters`)}
        />
        {canEdit ? (
          <SetupFieldRow
            label="Value"
            content="field"
            changed={changed(`${path}.column`, `${path}.aggregation`)}
          >
            <Flex gap="3" align="center" wrap="wrap">
              <ShapeSelect
                label="Aggregation"
                width={shapeNeedsColumn(shape) ? HALF_WIDTH : FIELD_WIDTH}
                value={shape}
                shapes={RATIO_SHAPES}
                factTable={factTable}
                hasCountDistinctHLL={hasCountDistinctHLL}
                onChange={(newShape) =>
                  onChange(
                    onShapeChange(value, newShape, factTable, {
                      hasCountDistinctHLL: () => hasCountDistinctHLL,
                    }),
                  )
                }
              />
              <ColumnSelect
                shape={shape}
                factTable={factTable}
                hasCountDistinctHLL={hasCountDistinctHLL}
                width={HALF_WIDTH}
                value={value.column}
                onChange={(column) => onChange({ ...value, column })}
              />
            </Flex>
          </SetupFieldRow>
        ) : (
          <SetupFieldRow label="Value" content="text">
            <ColumnValue
              shape={shape}
              column={value.column}
              factTable={factTable}
            />
          </SetupFieldRow>
        )}
        {after}
      </CardPart>
    </PartCard>
  );
}

// Ratio parts (spec): a part per side, Shape (both sides also offer "Unique
// users") + Column, denominator additionally offers a fact table override
// when its shape isn't "users", with Row filters directly after each table.
export default function RatioFields({
  numeratorFactTableSelect,
  numerator,
  onNumeratorChange,
  denominator,
  onDenominatorChange,
  factTable,
  availableFactTables,
  getFactTableById,
  hasCountDistinctHLL,
  canEdit = true,
}: {
  numeratorFactTableSelect: ReactNode;
  numerator: ColumnRef;
  onNumeratorChange: (value: ColumnRef) => void;
  denominator: ColumnRef;
  onDenominatorChange: (value: ColumnRef) => void;
  factTable: FactTableDefinition | null;
  availableFactTables: FactTableDefinition[];
  getFactTableById: (id: string) => FactTableDefinition | null;
  hasCountDistinctHLL: boolean;
  canEdit?: boolean;
}) {
  const denominatorShape = shapeFromColumnRef(denominator) ?? "sum";
  const changed = useUnsavedChanges();
  // getFactTableById (still used below, for onFactTableChange's own column
  // refit) returns the slim definitions-endpoint shape - fine for that, but
  // this specific value renders the denominator's own column/filter pickers,
  // which need jsonFields the same way the numerator's factTable prop does.
  const { factTable: fullDenominatorFactTable } = useFullFactTable(
    denominator.factTableId || null,
  );
  const denominatorFactTable = fullDenominatorFactTable ?? factTable;

  // A ratio numerator on unique users can require a minimum per user (the
  // same user filter the old modal offered). Save clears it for any other
  // aggregation, so only offer it here.
  const hasUserFilter = !!numerator.aggregateFilterColumn;
  const userFilter =
    numerator.column !== "$$distinctUsers" ? undefined : canEdit ? (
      <SetupFieldRow
        label="Threshold"
        content="text"
        changed={changed(
          "numerator.aggregateFilter",
          "numerator.aggregateFilterColumn",
        )}
      >
        <Flex direction="column" gap="2" align="start">
          <Checkbox
            label="Only count users who meet a threshold"
            weight="regular"
            value={hasUserFilter}
            setValue={(checked) =>
              onNumeratorChange({
                ...numerator,
                aggregateFilterColumn: checked ? "$$count" : undefined,
                aggregateFilter: checked ? "" : undefined,
              })
            }
          />
          {hasUserFilter && (
            <Box pl="5">
              <ThresholdBasisRow
                inline
                value={numerator}
                onChange={(v) => onNumeratorChange({ ...numerator, ...v })}
                factTable={factTable}
              />
            </Box>
          )}
        </Flex>
      </SetupFieldRow>
    ) : hasUserFilter ? (
      <SetupFieldRow label="Threshold" content="text">
        <ThresholdBasisRow
          value={numerator}
          onChange={() => {}}
          factTable={factTable}
          canEdit={false}
        />
      </SetupFieldRow>
    ) : undefined;

  return (
    <>
      <RatioPart
        label="Numerator"
        path="numerator"
        factTableSelect={numeratorFactTableSelect}
        value={numerator}
        onChange={onNumeratorChange}
        factTable={factTable}
        hasCountDistinctHLL={hasCountDistinctHLL}
        canEdit={canEdit}
        after={userFilter}
      />
      <PartGap>
        <RatioDivider />
      </PartGap>
      <RatioPart
        label="Denominator"
        path="denominator"
        value={denominator}
        onChange={onDenominatorChange}
        factTable={denominatorFactTable}
        hasCountDistinctHLL={hasCountDistinctHLL}
        canEdit={canEdit}
        factTableSelect={
          // Still show the picker for "users" when the denominator already
          // uses another table, so that override stays visible and editable.
          denominatorShape !== "users" ||
          denominator.factTableId !== numerator.factTableId ? (
            <Select
              aria-label="Denominator fact table"
              placeholder="Select a fact table"
              value={denominator.factTableId || factTable?.id || ""}
              setValue={(factTableId) =>
                onDenominatorChange(
                  onFactTableChange(
                    denominator,
                    getFactTableById(factTableId),
                    { hasCountDistinctHLL: () => hasCountDistinctHLL },
                  ),
                )
              }
            >
              {availableFactTables.map((ft) => (
                <SelectItem key={ft.id} value={ft.id}>
                  {ft.name}
                </SelectItem>
              ))}
            </Select>
          ) : undefined
        }
      />
    </>
  );
}
