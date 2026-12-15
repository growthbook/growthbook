import { useMemo } from "react";
import {
  ExperimentReportResultDimension,
  MetricSnapshotSettings,
} from "shared/types/report";
import { MetricOverride } from "shared/types/experiment";
import { FactTableDefinition } from "shared/types/fact-table";
import {
  ExperimentMetricDefinition,
  ExperimentSortBy,
  funnelStepMetricId,
  isFactFunnelMetric,
  getSliceDataForMetric,
  SliceDataForMetric,
  generateSliceString,
  generateSelectAllSliceString,
  resolveMetricsForSnapshot,
  restoreOpenAdjustedCI,
} from "shared/experiments";
import { useDefinitions } from "@/services/DefinitionsContext";
import { getExperimentTableMetrics } from "@/services/experimentTableMetrics";
import {
  applyMetricOverrides,
  ExperimentTableRow,
  NewMetricRowState,
  NO_DATA_ERROR_MESSAGE,
} from "@/services/experiments";
import { SSRPolyfills } from "@/hooks/useSSRPolyfills";
import { useTableSorting } from "@/hooks/useTableSorting";

export interface UseExperimentTableRowsParams {
  results: ExperimentReportResultDimension;
  goalMetrics: string[];
  secondaryMetrics: string[];
  guardrailMetrics: string[];
  metricOverrides: MetricOverride[];
  ssrPolyfills?: SSRPolyfills;
  customMetricSlices?: Array<{
    slices: Array<{
      column: string;
      levels: string[];
    }>;
  }>;
  metricTagFilter?: string[];
  metricsFilter?: string[];
  sliceTagsFilter?: string[];
  sortBy?: ExperimentSortBy;
  sortDirection?: "asc" | "desc" | null;
  customMetricOrder?: string[];
  analysisBarSettings?: {
    variationFilter: number[];
  };
  settingsForSnapshotMetrics?: MetricSnapshotSettings[];
  shouldShowMetricSlices?: boolean;
  enableExpansion?: boolean;
  expandedMetrics: Record<string, boolean>;
  newMetricStates?: Map<string, NewMetricRowState>;
}

export interface UseExperimentTableRowsReturn {
  rows: ExperimentTableRow[];
  selection: ReturnType<typeof getExperimentTableMetrics>;
  getChildRowCounts: (
    metricId: string,
    resultGroup: ExperimentTableRow["resultGroup"],
  ) => number;
}

export function useExperimentTableRows({
  results,
  goalMetrics,
  secondaryMetrics,
  guardrailMetrics,
  metricOverrides,
  ssrPolyfills,
  customMetricSlices,
  metricTagFilter,
  metricsFilter,
  sliceTagsFilter,
  sortBy,
  sortDirection,
  customMetricOrder,
  analysisBarSettings,
  settingsForSnapshotMetrics,
  shouldShowMetricSlices = true,
  enableExpansion: _enableExpansion = true,
  expandedMetrics,
  newMetricStates,
}: UseExperimentTableRowsParams): UseExperimentTableRowsReturn {
  const {
    getExperimentMetricById: _getExperimentMetricById,
    getFactTableById: _getFactTableById,
    metricGroups: _metricGroups,
    ready,
  } = useDefinitions();

  const getExperimentMetricById =
    ssrPolyfills?.getExperimentMetricById || _getExperimentMetricById;
  const getFactTableById = ssrPolyfills?.getFactTableById || _getFactTableById;
  const metricGroups = ssrPolyfills?.metricGroups || _metricGroups;

  const metricOrder =
    sortBy === "metrics" || sortBy === "metricTags" ? sortBy : null;
  const selection = useMemo(
    () =>
      getExperimentTableMetrics({
        goalMetrics,
        secondaryMetrics,
        guardrailMetrics,
        metricGroups,
        getExperimentMetricById,
        metricsFilter,
        metricTagFilter,
        sortBy: metricOrder,
        customMetricOrder,
      }),
    [
      goalMetrics,
      secondaryMetrics,
      guardrailMetrics,
      metricGroups,
      getExperimentMetricById,
      metricsFilter,
      metricTagFilter,
      metricOrder,
      customMetricOrder,
    ],
  );

  const unsortedRows = useMemo<ExperimentTableRow[]>(() => {
    if (!results?.variations || (!ready && !ssrPolyfills)) return [];
    const settingsByMetric = new Map(
      settingsForSnapshotMetrics?.map((setting) => [setting.metric, setting]),
    );
    function getRowsForMetricGroup(
      metricIds: string[],
      resultGroup: "goal" | "secondary" | "guardrail",
    ): ExperimentTableRow[] {
      return generateRowsForMetricGroup({
        metricIds,
        resultGroup,
        results,
        metricOverrides,
        settingsByMetric,
        shouldShowMetricSlices,
        customMetricSlices,
        expandedMetrics,
        getExperimentMetricById,
        getFactTableById,
        sliceTagsFilter,
        newMetricStates,
      });
    }

    return [
      ...getRowsForMetricGroup(selection.goals, "goal"),
      ...getRowsForMetricGroup(selection.secondaries, "secondary"),
      ...getRowsForMetricGroup(selection.guardrails, "guardrail"),
    ];
  }, [
    results,
    selection,
    metricOverrides,
    settingsForSnapshotMetrics,
    ready,
    ssrPolyfills,
    getExperimentMetricById,
    getFactTableById,
    expandedMetrics,
    shouldShowMetricSlices,
    sliceTagsFilter,
    customMetricSlices,
    newMetricStates,
  ]);

  // Apply sorting using the reusable useTableSorting hook
  const rows = useTableSorting({
    rows: unsortedRows,
    sortBy: sortBy ?? null,
    sortDirection: sortDirection ?? null,
    variationFilter: analysisBarSettings?.variationFilter ?? [],
  });

  const getChildRowCounts = useMemo(() => {
    const counts = new Map<string, number>();
    for (const row of unsortedRows) {
      if (!row.parentRowId || row.isHiddenByFilter) continue;
      const key = `${row.resultGroup}:${row.parentRowId}`;
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
    return (metricId: string, resultGroup: ExperimentTableRow["resultGroup"]) =>
      counts.get(`${resultGroup}:${metricId}`) ?? 0;
  }, [unsortedRows]);

  return {
    rows,
    selection,
    getChildRowCounts,
  };
}

/**
 * Rows for one result group, substituting the metrics a newer metric replaces
 * when the snapshot only has the older ones. Ids in a group are already
 * deduped, but substitution can reintroduce collisions - two new metrics can
 * each replace the same older one - so keep the first occurrence.
 */
export function generateRowsForMetricGroup({
  metricIds,
  newMetricStates,
  ...params
}: Omit<
  Parameters<typeof generateRowsForMetric>[0],
  "metricId" | "newMetricState"
> & {
  metricIds: string[];
  newMetricStates?: Map<string, NewMetricRowState>;
}): ExperimentTableRow[] {
  const { results, getExperimentMetricById } = params;
  const seen = new Set<string>();
  return metricIds.flatMap((metricId) => {
    const metric = getExperimentMetricById(metricId);
    if (!metric) return [];
    const { metrics, replacedByMetricName } = resolveMetricsForSnapshot({
      metric,
      getExperimentMetricById,
      results: Array.isArray(results) ? results : [results],
    });
    return metrics.flatMap((m) => {
      if (seen.has(m.id)) return [];
      seen.add(m.id);
      const rows = generateRowsForMetric({
        ...params,
        metricId: m.id,
        newMetricState: newMetricStates?.get(m.id),
      });
      return replacedByMetricName
        ? rows.map((row) => ({ ...row, replacedByMetricName }))
        : rows;
    });
  });
}

export function getSliceRowLabel(slice: SliceDataForMetric): string {
  return slice.sliceLevels
    .map((dl) => {
      if (dl.levels.length === 0) {
        const emptyValue = dl.datatype === "string" ? "other" : "null";
        return `${dl.column}: ${emptyValue}`;
      }
      const value = dl.levels[0];
      if (dl.datatype === "boolean") {
        return `${dl.column}: ${value}`;
      }
      return value;
    })
    .join(" + ");
}

export function generateRowsForMetric({
  metricId,
  resultGroup,
  results,
  metricOverrides,
  settingsByMetric,
  shouldShowMetricSlices,
  customMetricSlices,
  expandedMetrics,
  getExperimentMetricById,
  getFactTableById,
  sliceTagsFilter,
  newMetricState,
}: {
  metricId: string;
  resultGroup: "goal" | "secondary" | "guardrail";
  results: ExperimentReportResultDimension | ExperimentReportResultDimension[];
  metricOverrides: MetricOverride[];
  settingsByMetric?: ReadonlyMap<string, MetricSnapshotSettings>;
  shouldShowMetricSlices: boolean;
  customMetricSlices?: Array<{
    slices: Array<{
      column: string;
      levels: string[];
    }>;
  }>;
  expandedMetrics?: Record<string, boolean>;
  getExperimentMetricById: (id: string) => ExperimentMetricDefinition | null;
  getFactTableById: (id: string) => FactTableDefinition | null;
  sliceTagsFilter?: string[];
  newMetricState?: NewMetricRowState;
}): ExperimentTableRow[] {
  const resultsArray = Array.isArray(results) ? results : [results];
  const metric = getExperimentMetricById(metricId);
  if (!metric) return [];

  const { newMetric, overrideFields } = applyMetricOverrides(
    metric,
    metricOverrides,
  );
  const metricSnapshotSettings = settingsByMetric?.get(metricId);
  // Calculate slice count (will be computed from actual slice data below)
  let numSlices = 0;

  const sliceData: SliceDataForMetric[] = shouldShowMetricSlices
    ? getSliceDataForMetric({
        metric,
        metricName: newMetric?.name || "",
        customMetricSlices,
        getFactTable: getFactTableById,
      })
    : [];

  numSlices = sliceData.length;

  // A funnel expands into its steps in a results table and slices each step in
  // the drilldown, so it has no slices a slice filter could match here.
  const hasDisplayableSlices = numSlices > 0 && !isFactFunnelMetric(metric);

  // If slice filter is active and metric has no slices, don't show parent row (unless "overall" filter is set)
  if (
    sliceTagsFilter &&
    sliceTagsFilter.length > 0 &&
    !hasDisplayableSlices &&
    !sliceTagsFilter.includes("overall")
  ) {
    return [];
  }

  const noDataVariations = () =>
    resultsArray[0].variations.map(() => ({
      users: 0,
      value: 0,
      cr: 0,
      errorMessage: NO_DATA_ERROR_MESSAGE,
    }));

  if (newMetricState) {
    return [
      {
        label: newMetric?.name,
        metric: newMetric,
        metricOverrideFields: overrideFields,
        rowClass: newMetric?.inverse ? "inverse" : "",
        variations: noDataVariations(),
        metricSnapshotSettings,
        resultGroup,
        numChildren: 0,
        newMetricState,
      },
    ];
  }

  // When slice filters are active and metric has slices, make parent row label-only (unless "overall" filter is set)
  const isLabelOnly =
    sliceTagsFilter &&
    sliceTagsFilter.length > 0 &&
    hasDisplayableSlices &&
    !sliceTagsFilter.includes("overall");

  const funnelSteps = isFactFunnelMetric(metric)
    ? metric.funnelSettings.steps
    : [];

  const parentRow: ExperimentTableRow = {
    label: newMetric?.name,
    metric: newMetric,
    metricOverrideFields: overrideFields,
    rowClass: newMetric?.inverse ? "inverse" : "",
    variations: isLabelOnly
      ? noDataVariations()
      : resultsArray[0].variations.map((v) => {
          const stats = v.metrics?.[metricId];
          return stats
            ? restoreOpenAdjustedCI(stats)
            : {
                users: 0,
                value: 0,
                cr: 0,
                errorMessage: NO_DATA_ERROR_MESSAGE,
              };
        }),
    metricSnapshotSettings,
    resultGroup,
    numChildren: numSlices,
    labelOnly: isLabelOnly,
  };

  const rows: ExperimentTableRow[] = [];

  if (numSlices > 0) {
    const expandedKey = `${metricId}:${resultGroup}`;
    // Auto-expand all metrics when slice filter is active
    const isExpanded =
      sliceTagsFilter && sliceTagsFilter.length > 0
        ? true
        : !!expandedMetrics?.[expandedKey];

    // Track if any slice matches the filter (for parent row visibility)
    let hasMatchingSlice = false;

    sliceData.forEach((slice) => {
      // Check if slice matches filter
      let sliceMatches = true;
      if (sliceTagsFilter && sliceTagsFilter.length > 0) {
        // Check if any "select all" filter is active for columns in this slice
        const hasSelectAllFilter = slice.sliceLevels.some((sliceLevel) => {
          const selectAllTag = generateSelectAllSliceString(sliceLevel.column);
          return sliceTagsFilter.includes(selectAllTag);
        });

        if (hasSelectAllFilter) {
          // If "select all" is active for any column in this slice, include it
          sliceMatches = true;
          hasMatchingSlice = true;
        } else {
          // Extract slice tags from slice data
          const sliceTags: string[] = [];
          // Generate single dimension tags
          slice.sliceLevels.forEach((sliceLevel) => {
            const value = sliceLevel.levels[0] || "";
            const tag = generateSliceString({ [sliceLevel.column]: value });
            sliceTags.push(tag);
          });
          // Generate combined tag for multi-dimensional slices
          if (slice.sliceLevels.length > 1) {
            const slices: Record<string, string> = {};
            slice.sliceLevels.forEach((sl) => {
              slices[sl.column] = sl.levels[0] || "";
            });
            const comboTag = generateSliceString(slices);
            sliceTags.push(comboTag);
          }
          // Check if any slice tag matches the filter
          sliceMatches = sliceTags.some((tag) => sliceTagsFilter.includes(tag));
          if (sliceMatches) {
            hasMatchingSlice = true;
          }
        }
      }

      // Show if: expanded AND matches filter (when filter is active)
      const hasFilter = sliceTagsFilter && sliceTagsFilter.length > 0;
      const shouldShowLevel = hasFilter
        ? isExpanded && sliceMatches
        : isExpanded;

      const label = getSliceRowLabel(slice);

      const sliceRow: ExperimentTableRow = {
        label,
        metric: {
          ...newMetric,
          name: slice.name,
        },
        metricOverrideFields: overrideFields,
        rowClass: newMetric?.inverse ? "inverse" : "",
        sliceId: slice.id,
        variations: resultsArray[0].variations.map((v) => {
          // Use the slice metric's data instead of the parent metric's data
          return (
            v.metrics?.[slice.id] || {
              users: 0,
              value: 0,
              cr: 0,
              errorMessage: NO_DATA_ERROR_MESSAGE,
            }
          );
        }),
        metricSnapshotSettings,
        resultGroup,
        numChildren: 0,
        isSliceRow: true,
        isChildRow: true,
        childRowType: "slice",
        parentRowId: metricId,
        sliceLevels: slice.sliceLevels.map((dl) => ({
          column: dl.column,
          datatype: dl.datatype,
          levels: dl.levels,
        })),
        allSliceLevels: slice.allSliceLevels,
        // Only use isHiddenByFilter when there's actually a filter active
        // When no filter, expansion state is handled by rendering logic
        isHiddenByFilter: hasFilter ? !shouldShowLevel : false,
      };

      // Skip "other" slice rows with no data
      if (
        slice.sliceLevels.every((dl) => dl.levels.length === 0) &&
        sliceRow.variations.every((v) => v.value === 0)
      ) {
        return;
      }
      rows.push(sliceRow);
    });

    // If slice filter is active and no slices match, don't show parent row
    // Exception: if "overall" is in the filter, show the row anyway
    if (
      sliceTagsFilter &&
      sliceTagsFilter.length > 0 &&
      !hasMatchingSlice &&
      !sliceTagsFilter.includes("overall")
    ) {
      return [];
    }
  }

  if (funnelSteps.length) {
    // Two-level hierarchy: parent → steps (no slices)
    parentRow.numChildren = funnelSteps.length;
    funnelSteps.forEach((step, stepIndex) => {
      const stepMetricId = funnelStepMetricId(metricId, stepIndex);
      rows.push({
        label: step.name,
        metric: newMetric,
        metricOverrideFields: overrideFields,
        rowClass: newMetric?.inverse ? "inverse" : "",
        variations: resultsArray[0].variations.map(
          (v) =>
            v.metrics?.[stepMetricId] || {
              users: 0,
              value: 0,
              cr: 0,
              errorMessage: NO_DATA_ERROR_MESSAGE,
            },
        ),
        metricSnapshotSettings,
        resultGroup,
        numChildren: 0,
        isChildRow: true,
        childRowType: "funnelStep",
        funnelStepIndex: stepIndex,
        funnelStepOptional: step.optional,
        parentRowId: metricId,
        isHiddenByFilter: false,
      });
    });
  }

  // Add parent row only if we should show it
  rows.unshift(parentRow);

  return rows;
}
