import { ReactNode, useMemo, useState } from "react";
import { Flex } from "@radix-ui/themes";
import { FactMetricInterface } from "shared/types/fact-table";
import { getFactMetricPrimaryFactTableId } from "shared/experiments";
import {
  DefinitionsContext,
  useDefinitions,
} from "@/services/DefinitionsContext";
import usePermissionsUtil from "@/hooks/usePermissionsUtils";
import PermissionBlocker from "@/ui/PermissionBlocker";
import Callout from "@/ui/Callout";
import {
  getMetricPreviewConfig,
  getMetricPreviewUnits,
} from "@/components/FactTables/MetricEditor/metricPreview";
import { usePreviewDateRange } from "@/components/QueryPreview/previewUtils";
import PreviewUnitSelect from "@/components/QueryPreview/PreviewUnitSelect";
import MetricPreviewChart from "./MainSection/MetricPreviewChart";
import PreviewExplorer, { DisabledPreview } from "./PreviewExplorer";

export default function MetricPerformance({
  metric,
  metricType,
  datasourceId,
  draft = false,
  autoRun = false,
  note,
}: {
  metric: FactMetricInterface | null;
  /** The draft's type, known even while `metric` is null. */
  metricType?: FactMetricInterface["metricType"];
  datasourceId: string;
  draft?: boolean;
  autoRun?: boolean;
  note?: ReactNode;
}) {
  const definitions = useDefinitions();
  const { getFactTableById, getDatasourceById } = definitions;
  const previewDefinitions = useMemo(
    () => ({
      ...definitions,
      getFactMetricById: (id: string) =>
        draft && metric && id === metric.id
          ? metric
          : definitions.getFactMetricById(id),
    }),
    [definitions, draft, metric],
  );
  const [selectedUnit, setSelectedUnit] = useState<string | null>(null);
  const [selectedDenominatorUnit, setSelectedDenominatorUnit] = useState<
    string | null
  >(null);
  const units = getMetricPreviewUnits(metric, getFactTableById);
  const unit =
    selectedUnit && units.numerator.includes(selectedUnit)
      ? selectedUnit
      : (units.numerator[0] ?? null);
  const denominatorUnit =
    selectedDenominatorUnit &&
    units.denominator.includes(selectedDenominatorUnit)
      ? selectedDenominatorUnit
      : (units.denominator[0] ?? null);
  const numeratorFactTable = getFactTableById(
    metric ? getFactMetricPrimaryFactTableId(metric) : "",
  );
  const denominatorFactTable = getFactTableById(
    metric?.denominator?.factTableId ?? "",
  );
  const isRatio = metric?.metricType === "ratio";
  const dateRange = usePreviewDateRange();
  const config = useMemo(
    () =>
      metric
        ? getMetricPreviewConfig(metric, {
            draft,
            unit,
            denominatorUnit,
            dateRange,
          })
        : null,
    [metric, draft, unit, denominatorUnit, dateRange],
  );
  const permissions = usePermissionsUtil();
  const datasource = getDatasourceById(datasourceId);
  if (!datasource)
    return (
      <DisabledPreview description="Select a fact table to see live sample data for the last 7 days" />
    );
  if (!permissions.canRunMetricQueries(datasource))
    return (
      <DisabledPreview description="Live sample data for the last 7 days appears here">
        <PermissionBlocker>
          You don’t have permission to load this metric’s performance.
        </PermissionBlocker>
      </DisabledPreview>
    );
  return (
    <DefinitionsContext.Provider value={previewDefinitions}>
      <PreviewExplorer
        config={config}
        autoRun={autoRun}
        trackingSource="metric-preview"
        emptyDescription="Run the query to see live sample data"
        incompleteDescription="Complete the metric definition to see live sample data"
        warehouseUnavailableText="Metric performance will be available when the warehouse is ready"
        isRelevantResult={({ dataset }) => {
          const draftMetric =
            dataset.type === "metric" ? dataset.values[0]?.draftMetric : null;
          const resultType =
            dataset.type === "funnel" ? "funnel" : draftMetric?.metricType;
          return !resultType || resultType === metricType;
        }}
        renderChart={(state) => <MetricPreviewChart {...state} />}
        note={note}
        controls={
          <Flex direction="column" gap="3" width="100%" minWidth="0">
            {units.numerator.length > 0 && (
              <PreviewUnitSelect
                units={units.numerator}
                value={unit}
                setValue={setSelectedUnit}
                factTable={numeratorFactTable}
                label={isRatio ? "Numerator unit" : "Unit"}
              />
            )}
            {metric?.metricType === "funnel" &&
              units.numerator.length === 0 && (
                <Callout status="info" size="sm">
                  The steps need a shared identifier to preview this funnel
                </Callout>
              )}
            {isRatio && units.denominator.length > 0 && (
              <PreviewUnitSelect
                units={units.denominator}
                value={denominatorUnit}
                setValue={setSelectedDenominatorUnit}
                factTable={denominatorFactTable}
                label="Denominator unit"
              />
            )}
          </Flex>
        }
      />
    </DefinitionsContext.Provider>
  );
}
