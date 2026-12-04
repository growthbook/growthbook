import { Box, Flex } from "@radix-ui/themes";
import { useState } from "react";
import {
  ColumnRef,
  FactTableDefinition,
  MetricQuantileSettings,
} from "shared/types/fact-table";
import { quantileSettingsValidator } from "shared/validators";
import { Select, SelectItem } from "@/ui/Select";
import TextField from "@/ui/TextField";
import Checkbox from "@/ui/Checkbox";
import Text from "@/ui/Text";
import HelperText from "@/ui/HelperText";
import SetupFieldRow from "@/components/Experiment/TabbedPage/SetupFieldRow";
import { useUnsavedChanges } from "@/components/FactTables/MetricEditor/metricChanges";
import { getPercentileLabel } from "@/services/metrics";
import ShapeSelect from "@/components/FactTables/MetricEditor/ShapeSelect";
import ColumnSelect, {
  ColumnValue,
} from "@/components/FactTables/MetricEditor/ColumnSelect";
import {
  FIELD_WIDTH,
  WIDE_FIELD_WIDTH,
  HALF_WIDTH,
  Muted,
} from "@/components/FactTables/MetricEditor/cardLayout";
import {
  columnValueLabel,
  onQuantileScopeChange,
  onShapeChange,
  shapeFromColumnRef,
  shapeNeedsColumn,
  SHAPES,
} from "@/components/FactTables/MetricEditor/metricFormTranslation";

const QUANTILE_OPTIONS = [
  { value: "0.5", label: "Median (P50)" },
  { value: "0.9", label: "P90" },
  { value: "0.95", label: "P95" },
  { value: "0.99", label: "P99" },
];

const SCOPE_LABELS = { event: "Each event", unit: "Each unit" };

export default function QuantileFields({
  quantileSettings,
  onQuantileSettingsChange,
  numerator,
  onNumeratorChange,
  factTable,
  hasCountDistinctHLL,
  canEdit = true,
}: {
  quantileSettings: MetricQuantileSettings;
  onQuantileSettingsChange: (value: MetricQuantileSettings) => void;
  numerator: ColumnRef;
  onNumeratorChange: (value: ColumnRef) => void;
  factTable: FactTableDefinition | null;
  hasCountDistinctHLL: boolean;
  canEdit?: boolean;
}) {
  const scope = quantileSettings.type;
  const shape =
    scope === "unit" ? (shapeFromColumnRef(numerator) ?? "sum") : "sum";
  const isPresetQuantile = QUANTILE_OPTIONS.some(
    (o) => o.value === quantileSettings.quantile + "",
  );
  // Tracked separately from isPresetQuantile so picking "Custom" reveals the
  // input without first mutating quantile to some seed value (matches
  // FactMetricModal's QuantileSelector).
  const [showCustom, setShowCustom] = useState(!isPresetQuantile);
  const isCustomQuantile = showCustom || !isPresetQuantile;
  const changed = useUnsavedChanges();

  if (!canEdit) {
    return (
      <>
        <SetupFieldRow label="Across" content="text">
          <Text>{SCOPE_LABELS[scope]}</Text>
        </SetupFieldRow>
        <SetupFieldRow label="Value" content="text">
          {scope === "unit" ? (
            <ColumnValue
              shape={shape}
              column={numerator.column}
              factTable={factTable}
            />
          ) : (
            <Text>{columnValueLabel(numerator.column, factTable)}</Text>
          )}
        </SetupFieldRow>
        <SetupFieldRow label="Percentile" content="text">
          <Text>
            {getPercentileLabel(quantileSettings.quantile)}
            {quantileSettings.ignoreZeros ? (
              <Muted> · Ignoring zeros</Muted>
            ) : null}
          </Text>
        </SetupFieldRow>
      </>
    );
  }

  return (
    <>
      <SetupFieldRow
        label="Across"
        labelAlign="center"
        changed={changed("quantileSettings.type")}
      >
        <Box width={WIDE_FIELD_WIDTH}>
          <Select
            aria-label="Across"
            value={scope}
            setValue={(newScope) => {
              if (newScope !== "unit" && newScope !== "event") return;
              onNumeratorChange(
                onQuantileScopeChange(numerator, newScope, factTable, {
                  hasCountDistinctHLL: () => hasCountDistinctHLL,
                }),
              );
              onQuantileSettingsChange({ ...quantileSettings, type: newScope });
            }}
          >
            <SelectItem value="event">{SCOPE_LABELS.event}</SelectItem>
            <SelectItem value="unit">{SCOPE_LABELS.unit}</SelectItem>
          </Select>
        </Box>
      </SetupFieldRow>

      <SetupFieldRow
        label="Value"
        content="field"
        changed={changed("numerator.column", "numerator.aggregation")}
      >
        <Flex gap="3" align="center" wrap="wrap">
          {scope === "unit" && (
            <ShapeSelect
              label="Per-user aggregation"
              width={shapeNeedsColumn(shape) ? HALF_WIDTH : FIELD_WIDTH}
              value={shape}
              shapes={SHAPES}
              factTable={factTable}
              hasCountDistinctHLL={hasCountDistinctHLL}
              onChange={(newShape) =>
                onNumeratorChange(
                  onShapeChange(numerator, newShape, factTable, {
                    hasCountDistinctHLL: () => hasCountDistinctHLL,
                  }),
                )
              }
            />
          )}
          <ColumnSelect
            shape={shape}
            factTable={factTable}
            hasCountDistinctHLL={hasCountDistinctHLL}
            width={scope === "unit" ? HALF_WIDTH : FIELD_WIDTH}
            value={numerator.column}
            onChange={(column) => onNumeratorChange({ ...numerator, column })}
            showUnavailableWarning={scope === "event"}
          />
        </Flex>
      </SetupFieldRow>

      <SetupFieldRow
        label="Percentile"
        content="field"
        changed={changed(
          "quantileSettings.quantile",
          "quantileSettings.ignoreZeros",
        )}
      >
        <Flex gap="3" align="center" wrap="wrap">
          <Box width={isCustomQuantile ? HALF_WIDTH : FIELD_WIDTH}>
            <Select
              aria-label="Percentile"
              value={
                isCustomQuantile ? "custom" : quantileSettings.quantile + ""
              }
              setValue={(v) => {
                if (v === "custom") {
                  setShowCustom(true);
                  return;
                }
                setShowCustom(false);
                onQuantileSettingsChange({
                  ...quantileSettings,
                  quantile: parseFloat(v),
                });
              }}
            >
              {QUANTILE_OPTIONS.map((o) => (
                <SelectItem key={o.value} value={o.value}>
                  {o.label}
                </SelectItem>
              ))}
              <SelectItem value="custom">Custom</SelectItem>
            </Select>
          </Box>
          {isCustomQuantile && (
            <Box width={HALF_WIDTH}>
              <TextField
                aria-label="Custom percentile"
                type="number"
                step={0.001}
                min={0.001}
                max={0.999}
                placeholder="0.9"
                value={quantileSettings.quantile}
                onChange={(e) =>
                  onQuantileSettingsChange({
                    ...quantileSettings,
                    quantile: Number(e.target.value),
                  })
                }
                onBlur={(e) => {
                  // Common mistake: entering 90 instead of 0.9 (matches
                  // FactMetricModal's QuantileSelector).
                  const value = Number(e.target.value);
                  if (value > 10 && value < 100) {
                    onQuantileSettingsChange({
                      ...quantileSettings,
                      quantile: value / 100,
                    });
                  }
                }}
              />
            </Box>
          )}
          <Checkbox
            label="Ignore zeros"
            weight="regular"
            value={quantileSettings.ignoreZeros}
            setValue={(ignoreZeros) =>
              onQuantileSettingsChange({ ...quantileSettings, ignoreZeros })
            }
          />
        </Flex>
        {isCustomQuantile &&
        !quantileSettingsValidator.safeParse(quantileSettings).success ? (
          <HelperText status="error" mt="2">
            Enter a percentile greater than 0 and less than 1
          </HelperText>
        ) : null}
      </SetupFieldRow>
    </>
  );
}
