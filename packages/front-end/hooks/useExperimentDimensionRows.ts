import { useMemo } from "react";
import {
  ExperimentReportResultDimension,
  MetricSnapshotSettings,
} from "shared/types/report";
import { CustomMetricSlice, MetricOverride } from "shared/types/experiment";
import { FactTableDefinition } from "shared/types/fact-table";
import {
  ExperimentMetricDefinition,
  ExperimentSortBy,
  quantileMetricType,
  isFactFunnelMetric,
  funnelStepMetricId,
  resolveMetricsForSnapshot,
  getSliceDataForMetric,
  SliceDataForMetric,
  restoreOpenAdjustedCI,
} from "shared/experiments";
import { useDefinitions } from "@/services/DefinitionsContext";
import {
  applyMetricOverrides,
  ExperimentTableRow,
  compareRows,
  NO_DATA_ERROR_MESSAGE,
} from "@/services/experiments";
import { RowError } from "@/components/Experiment/ResultsTable";
import { SSRPolyfills } from "@/hooks/useSSRPolyfills";
import { useOrganizationMetricDefaults } from "@/hooks/useOrganizationMetricDefaults";
import { getExperimentTableMetrics } from "@/services/experimentTableMetrics";
import { getSliceRowLabel } from "./useExperimentTableRows";

export interface UseExperimentDimensionRowsParams {
  results: ExperimentReportResultDimension[];
  goalMetrics: string[];
  secondaryMetrics: string[];
  guardrailMetrics: string[];
  metricOverrides: MetricOverride[];
  ssrPolyfills?: SSRPolyfills;
  metricTagFilter?: string[];
  metricsFilter?: string[];
  sortBy?: ExperimentSortBy;
  sortDirection?: "asc" | "desc" | null;
  customMetricOrder?: string[];
  analysisBarSettings?: {
    variationFilter: number[];
  };
  settingsForSnapshotMetrics?: MetricSnapshotSettings[];
  dimensionValuesFilter?: string[];
  showErrorsOnQuantileMetrics?: boolean;
  customMetricSlices?: CustomMetricSlice[];
}

export interface UseExperimentDimensionRowsReturn {
  tables: Array<{
    metric: ExperimentMetricDefinition;
    isGuardrail: boolean;
    rows: ExperimentTableRow[];
  }>;
}

export function useExperimentDimensionRows({
  results,
  goalMetrics,
  secondaryMetrics,
  guardrailMetrics,
  metricOverrides,
  ssrPolyfills,
  metricTagFilter,
  metricsFilter,
  sortBy,
  sortDirection,
  customMetricOrder,
  analysisBarSettings,
  settingsForSnapshotMetrics,
  dimensionValuesFilter,
  showErrorsOnQuantileMetrics = false,
  customMetricSlices,
}: UseExperimentDimensionRowsParams): UseExperimentDimensionRowsReturn {
  const {
    getExperimentMetricById,
    getFactTableById: _getFactTableById,
    metricGroups,
    ready,
  } = useDefinitions();
  const getFactTableById: (id: string) => FactTableDefinition | null =
    ssrPolyfills?.getFactTableById || _getFactTableById;
  const { metricDefaults } = useOrganizationMetricDefaults();

  const tables = useMemo(() => {
    const getMetricById = (id: string) =>
      ssrPolyfills?.getExperimentMetricById?.(id) ||
      getExperimentMetricById(id);

    if (!results.length || (!ready && !ssrPolyfills)) {
      return [];
    }

    const { goals, secondaries, guardrails } = getExperimentTableMetrics({
      goalMetrics,
      secondaryMetrics,
      guardrailMetrics,
      metricGroups: ssrPolyfills?.metricGroups || metricGroups,
      getExperimentMetricById: getMetricById,
      metricsFilter,
      metricTagFilter,
      sortBy,
      customMetricOrder,
    });
    const settingsByMetric = new Map(
      settingsForSnapshotMetrics?.map((setting) => [setting.metric, setting]),
    );
    function processMetricsByType(
      metricIds: string[],
      resultGroup: "goal" | "secondary" | "guardrail",
    ) {
      const buildTable = (
        metric: ExperimentMetricDefinition,
        replacedByMetricName: string | undefined,
      ) => {
        const { newMetric, overrideFields } = applyMetricOverrides(
          metric,
          metricOverrides,
        );
        const metricSnapshotSettings = settingsByMetric.get(metric.id);

        // Handle quantile metric errors
        if (showErrorsOnQuantileMetrics && quantileMetricType(newMetric)) {
          return {
            metric: newMetric,
            isGuardrail: resultGroup === "guardrail",
            rows: [
              {
                label: "",
                metric: newMetric,
                variations: [],
                metricSnapshotSettings,
                resultGroup,
                metricOverrideFields: overrideFields,
                error: RowError.QUANTILE_AGGREGATION_ERROR,
                replacedByMetricName,
              },
            ],
          };
        }

        return {
          metric: newMetric,
          isGuardrail: resultGroup === "guardrail",
          rows: generateDimensionRowsForMetric({
            metricId: metric.id,
            resultGroup,
            results,
            dimensionValuesFilter,
            overrideFields,
            metricSnapshotSettings,
            newMetric,
            replacedByMetricName,
            sliceData: getSliceDataForMetric({
              metric,
              metricName: newMetric?.name || "",
              customMetricSlices,
              getFactTable: getFactTableById,
            }),
          }),
        };
      };

      const seenMetricIds = new Set<string>();
      return metricIds
        .flatMap((metricId) => {
          const experimentMetric = getMetricById(metricId);
          if (!experimentMetric) return [];
          const { metrics, replacedByMetricName } = resolveMetricsForSnapshot({
            metric: experimentMetric,
            getExperimentMetricById: getMetricById,
            results,
          });
          return metrics.map((metric) =>
            buildTable(metric, replacedByMetricName),
          );
        })
        .filter(
          (table) =>
            !seenMetricIds.has(table.metric.id) &&
            !!seenMetricIds.add(table.metric.id),
        );
    }

    const tables = [
      ...processMetricsByType(goals, "goal"),
      ...processMetricsByType(secondaries, "secondary"),
      ...processMetricsByType(guardrails, "guardrail"),
    ];

    // Sort rows within each table by significance or change if sortBy is set
    if (sortBy === "significance" || sortBy === "change") {
      const sortOptions = {
        sortBy,
        variationFilter: analysisBarSettings?.variationFilter ?? [],
        metricDefaults,
        sortDirection: sortDirection || "desc",
      };

      // A funnel (or sliced metric) table's rows are dimension-value parents
      // with child rows (funnel steps or metric slices) beneath each. Sort the
      // parents but keep each parent's children attached in their original
      // order; a flat sort would tear that grouping apart.
      return tables.map((table) =>
        table.rows.some((row) => row.isChildRow)
          ? {
              ...table,
              rows: sortFunnelDimensionRows(table.rows, sortOptions),
            }
          : {
              ...table,
              rows: [...table.rows].sort((a, b) =>
                compareRows(a, b, sortOptions),
              ),
            },
      );
    }

    return tables;
  }, [
    results,
    metricGroups,
    metricOverrides,
    ssrPolyfills,
    metricTagFilter,
    sortBy,
    sortDirection,
    customMetricOrder,
    analysisBarSettings,
    settingsForSnapshotMetrics,
    dimensionValuesFilter,
    getExperimentMetricById,
    getFactTableById,
    customMetricSlices,
    ready,
    metricDefaults,
    goalMetrics,
    secondaryMetrics,
    guardrailMetrics,
    metricsFilter,
    showErrorsOnQuantileMetrics,
  ]);

  return {
    tables,
  };
}

// Helper function to determine metric result group
export function getMetricResultGroup(
  metricId: string,
  goalMetrics: string[],
  secondaryMetrics: string[],
): "goal" | "secondary" | "guardrail" {
  return goalMetrics.includes(metricId)
    ? "goal"
    : secondaryMetrics.includes(metricId)
      ? "secondary"
      : "guardrail";
}

// Helper function to filter dimension results
function includeVariation(
  dimensionResults: ExperimentReportResultDimension[],
  dimensionValuesFilter?: string[],
): ExperimentReportResultDimension[] {
  if (!dimensionValuesFilter || dimensionValuesFilter.length === 0) {
    return dimensionResults;
  }
  return dimensionResults.filter((d) => dimensionValuesFilter.includes(d.name));
}

// Specialized row generation for dimension mode - creates one row per dimension result
export function generateDimensionRowsForMetric({
  metricId,
  resultGroup,
  results,
  dimensionValuesFilter,
  overrideFields,
  metricSnapshotSettings,
  newMetric,
  replacedByMetricName,
  sliceData = [],
}: {
  metricId: string;
  resultGroup: "goal" | "secondary" | "guardrail";
  results: ExperimentReportResultDimension[];
  dimensionValuesFilter?: string[];
  overrideFields: string[];
  metricSnapshotSettings: MetricSnapshotSettings | undefined;
  newMetric: ExperimentMetricDefinition;
  replacedByMetricName?: string;
  sliceData?: SliceDataForMetric[];
}): ExperimentTableRow[] {
  const filteredResults = includeVariation(results, dimensionValuesFilter);

  const funnelSteps = isFactFunnelMetric(newMetric)
    ? newMetric.funnelSettings.steps
    : [];

  const noData = () => ({
    users: 0,
    value: 0,
    cr: 0,
    errorMessage: NO_DATA_ERROR_MESSAGE,
  });

  const rows: ExperimentTableRow[] = [];

  // One row per dimension result. For a funnel metric the dimension value is
  // the parent (whole-funnel completion) and each step follows as a child row,
  // mirroring the overall table's nesting one level deeper. Metric slices nest
  // the same way: each slice of the metric becomes a child row of the
  // dimension value, read from that dimension value's results.
  filteredResults.forEach((dimensionResult) => {
    const parentRow: ExperimentTableRow = {
      label: dimensionResult.name,
      dimensionValue: dimensionResult.name,
      metric: newMetric,
      metricOverrideFields: overrideFields,
      rowClass: newMetric?.inverse ? "inverse" : "",
      variations: dimensionResult.variations.map((v) => {
        const stats = v.metrics?.[metricId];
        return stats ? restoreOpenAdjustedCI(stats) : noData();
      }),
      metricSnapshotSettings,
      resultGroup,
      replacedByMetricName,
    };

    const parentRowId = `${metricId}:${dimensionResult.name}`;

    if (!funnelSteps.length) {
      const sliceRows: ExperimentTableRow[] = [];
      sliceData.forEach((slice) => {
        const variations = dimensionResult.variations.map(
          (v) => v.metrics?.[slice.id] || noData(),
        );
        // Skip "other" slice rows with no data (matches the overall table)
        if (
          slice.sliceLevels.every((dl) => dl.levels.length === 0) &&
          variations.every((v) => v.value === 0)
        ) {
          return;
        }
        sliceRows.push({
          label: getSliceRowLabel(slice),
          dimensionValue: dimensionResult.name,
          metric: {
            ...newMetric,
            name: slice.name,
          },
          metricOverrideFields: overrideFields,
          rowClass: newMetric?.inverse ? "inverse" : "",
          sliceId: slice.id,
          variations,
          metricSnapshotSettings,
          resultGroup,
          replacedByMetricName,
          numChildren: 0,
          isSliceRow: true,
          isChildRow: true,
          childRowType: "slice",
          parentRowId,
          sliceLevels: slice.sliceLevels.map((dl) => ({
            column: dl.column,
            datatype: dl.datatype,
            levels: dl.levels,
          })),
          allSliceLevels: slice.allSliceLevels,
          isHiddenByFilter: false,
        });
      });
      if (sliceRows.length) {
        parentRow.numChildren = sliceRows.length;
      }
      rows.push(parentRow, ...sliceRows);
      return;
    }

    parentRow.numChildren = funnelSteps.length;
    rows.push(parentRow);

    funnelSteps.forEach((step, stepIndex) => {
      const stepMetricId = funnelStepMetricId(metricId, stepIndex);
      rows.push({
        label: step.name,
        dimensionValue: dimensionResult.name,
        metric: newMetric,
        metricOverrideFields: overrideFields,
        rowClass: newMetric?.inverse ? "inverse" : "",
        variations: dimensionResult.variations.map(
          (v) => v.metrics?.[stepMetricId] || noData(),
        ),
        metricSnapshotSettings,
        resultGroup,
        replacedByMetricName,
        numChildren: 0,
        isChildRow: true,
        childRowType: "funnelStep",
        funnelStepIndex: stepIndex,
        funnelStepOptional: step.optional,
        parentRowId,
        isHiddenByFilter: false,
      });
    });
  });

  return rows;
}

export interface FunnelDimensionRowGroup {
  parent: ExperimentTableRow;
  children: ExperimentTableRow[];
}

// A funnel dimension table is a flat list of dimension-value parent rows, each
// followed by its step child rows. Group them so a parent can move without
// detaching its steps.
export function groupFunnelDimensionRows(
  rows: ExperimentTableRow[],
): FunnelDimensionRowGroup[] {
  const groups: FunnelDimensionRowGroup[] = [];
  for (const row of rows) {
    if (row.isChildRow && groups.length > 0) {
      groups[groups.length - 1].children.push(row);
    } else {
      groups.push({ parent: row, children: [] });
    }
  }
  return groups;
}

// Sort the parent dimension rows by significance/change while keeping each
// parent's step children beneath it in their original step order.
export function sortFunnelDimensionRows(
  rows: ExperimentTableRow[],
  sortOptions: Parameters<typeof compareRows>[2],
): ExperimentTableRow[] {
  return groupFunnelDimensionRows(rows)
    .sort((a, b) => compareRows(a.parent, b.parent, sortOptions))
    .flatMap((group) => [group.parent, ...group.children]);
}

export const DEFAULT_VISIBLE_DIMENSION_VALUES = 6;

export function limitDimensionValueRows(
  rows: ExperimentTableRow[],
  limit: number,
): { rows: ExperimentTableRow[]; hiddenCount: number } {
  let valuesSeen = 0;
  const kept = rows.filter((row) => {
    if (!row.isChildRow) valuesSeen++;
    return valuesSeen <= limit;
  });
  return { rows: kept, hiddenCount: Math.max(valuesSeen - limit, 0) };
}
