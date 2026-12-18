import { useMemo } from "react";
import {
  DimensionFindingArm,
  DimensionFindingComputedRow,
} from "shared/enterprise";
import {
  ExperimentReportResultDimension,
  ExperimentReportVariation,
  MetricSnapshotSettings,
} from "shared/types/report";
import { SnapshotMetric } from "shared/types/experiment-snapshot";
import {
  ExperimentMetricDefinition,
  formatDimensionValueForDisplay,
  restoreOpenAdjustedCI,
} from "shared/experiments";
import { MetricOverride } from "shared/types/experiment";
import {
  applyMetricOverrides,
  ExperimentTableRow,
} from "@/services/experiments";
import { getMetricResultGroup } from "@/hooks/useExperimentDimensionRows";

type FindingsTable = {
  resultGroup: "goal" | "secondary" | "guardrail";
  metric: ExperimentMetricDefinition;
  rows: ExperimentTableRow[];
};

function armStats(arm: DimensionFindingArm | undefined): SnapshotMetric {
  return {
    value: arm?.value ?? 0,
    cr: arm?.cr ?? 0,
    users: arm?.users ?? 0,
    denominator: arm?.denominator,
    stats: arm?.stats,
  };
}

function statsFromFinding(row: DimensionFindingComputedRow): SnapshotMetric {
  const { slice } = row;
  return {
    ...armStats(slice.variation),
    expected: slice.lift ?? undefined,
    ci:
      slice.ciLower === null && slice.ciUpper === null
        ? undefined
        : [slice.ciLower ?? -Infinity, slice.ciUpper ?? Infinity],
    pValue: slice.pValue,
    pValueAdjusted: slice.pValueAdjusted,
    ciAdjusted: slice.ciAdjusted
      ? [slice.ciAdjusted[0] ?? -Infinity, slice.ciAdjusted[1] ?? Infinity]
      : undefined,
    chanceToWin: slice.chanceToWin,
    uplift: slice.uplift,
  };
}

function baselineFromFinding(row: DimensionFindingComputedRow): SnapshotMetric {
  return armStats(row.slice.baseline);
}

function variationArray(
  length: number,
  baselineRow: number,
  variationIndex: number,
  stats: SnapshotMetric,
  baseline: SnapshotMetric,
): SnapshotMetric[] {
  const empty: SnapshotMetric = { value: 0, cr: 0, users: 0 };
  return Array.from({ length }, (_, i) =>
    i === variationIndex ? stats : i === baselineRow ? baseline : empty,
  );
}

export default function useFindingsRows({
  findings,
  overallResult,
  variations,
  baselineRow,
  goalMetrics,
  secondaryMetrics,
  guardrailMetrics,
  getExperimentMetricById,
  metricOverrides,
  settingsForSnapshotMetrics,
  getBreakdownResults,
  dimensionFilter,
  allDimensionIds,
}: {
  findings: DimensionFindingComputedRow[];
  overallResult: ExperimentReportResultDimension | undefined;
  variations: ExperimentReportVariation[];
  baselineRow: number;
  goalMetrics: string[];
  secondaryMetrics: string[];
  guardrailMetrics?: string[];
  getExperimentMetricById: (id: string) => ExperimentMetricDefinition | null;
  metricOverrides?: MetricOverride[];
  settingsForSnapshotMetrics?: MetricSnapshotSettings[];
  getBreakdownResults?: (
    dimensionId: string,
  ) => ExperimentReportResultDimension[] | undefined;
  dimensionFilter?: string;
  allDimensionIds?: string[];
}): {
  tables: FindingsTable[];
  findingCount: number;
} {
  return useMemo(() => {
    const variationIndexById = new Map(
      variations.map((v) => [v.id, v.index] as const),
    );
    // Sized by the indexes themselves, which the table reads by position.
    const arrayLength = variations.reduce(
      (max, v) => Math.max(max, v.index + 1),
      variations.length,
    );

    const metricOrder = [
      ...goalMetrics,
      ...secondaryMetrics,
      ...(guardrailMetrics ?? []),
    ];
    const byMetric = new Map<string, DimensionFindingComputedRow[]>();
    findings.forEach((row) => {
      const list = byMetric.get(row.metricId);
      if (list) list.push(row);
      else byMetric.set(row.metricId, [row]);
    });

    const sortedMetricIds = [...byMetric.keys()].sort((a, b) => {
      const ai = metricOrder.indexOf(a);
      const bi = metricOrder.indexOf(b);
      return (ai === -1 ? Infinity : ai) - (bi === -1 ? Infinity : bi);
    });

    const tables: FindingsTable[] = [];
    let findingCount = 0;

    sortedMetricIds.forEach((metricId) => {
      const stored = getExperimentMetricById(metricId);
      if (!stored) return;
      const metricRows = byMetric.get(metricId) ?? [];
      const resultGroup = getMetricResultGroup(
        metricId,
        goalMetrics,
        secondaryMetrics,
      );
      const { newMetric: metric, overrideFields } = applyMetricOverrides(
        stored,
        metricOverrides ?? [],
      );

      const base = {
        metric,
        metricOverrideFields: overrideFields,
        metricSnapshotSettings: settingsForSnapshotMetrics?.find(
          (s) => s.metric === metricId,
        ),
        resultGroup,
        rowClass: metric.inverse ? "inverse" : "",
      };

      const rows: ExperimentTableRow[] = [
        { ...base, label: metric.name, variations: [], labelOnly: true },
      ];

      // Listing the checked values covers every comparison, so a metric that
      // found something for one of them is not blank under the others.
      const compared = getBreakdownResults
        ? variations.map((v) => v.index).filter((i) => i !== baselineRow)
        : metricRows
            .map((row) => variationIndexById.get(row.variationId))
            .filter((i): i is number => i !== undefined);
      const variationIndexes = [...new Set(compared)].sort((a, b) => a - b);

      variationIndexes.forEach((variationIndex) => {
        const overallStats =
          overallResult?.variations?.[variationIndex]?.metrics?.[metricId];
        const overallBaseline =
          overallResult?.variations?.[baselineRow]?.metrics?.[metricId];
        if (overallStats && overallBaseline) {
          rows.push({
            ...base,
            label: "Overall",
            dimensionValue: "",
            isOverallRow: true,
            variationIndexes: [variationIndex],
            variations: variationArray(
              arrayLength,
              baselineRow,
              variationIndex,
              overallStats,
              overallBaseline,
            ),
          });
        }

        const variationRows = metricRows.filter(
          (row) => variationIndexById.get(row.variationId) === variationIndex,
        );
        const flaggedValues = new Map<string, Set<string>>();
        variationRows.forEach((row) => {
          const values =
            flaggedValues.get(row.dimensionId) ?? new Set<string>();
          values.add(row.value);
          flaggedValues.set(row.dimensionId, values);
        });

        // Listing the checked values reaches every dimension this metric found
        // something in, not only the ones this comparison did.
        const found = new Set(
          (getBreakdownResults ? metricRows : variationRows).map(
            (row) => row.dimensionId,
          ),
        );
        // The findings arrive ranked, so this order is theirs.
        const renderedDimensionIds = dimensionFilter
          ? [dimensionFilter]
          : [
              ...found,
              ...(allDimensionIds ?? []).filter((id) => !found.has(id)),
            ];

        renderedDimensionIds.forEach((dimensionId) => {
          variationRows
            .filter((row) => row.dimensionId === dimensionId)
            .forEach((row) => {
              findingCount++;
              rows.push({
                ...base,
                label: formatDimensionValueForDisplay(row.value),
                dimensionValue: row.value,
                dimensionId,
                variationIndexes: [variationIndex],
                variations: variationArray(
                  arrayLength,
                  baselineRow,
                  variationIndex,
                  statsFromFinding(row),
                  baselineFromFinding(row),
                ),
              });
            });

          // Once per dimension. Reading them per finding repeated every value
          // when a dimension found more than one.
          const flagged = flaggedValues.get(dimensionId);
          getBreakdownResults?.(dimensionId)
            ?.filter((result) => !flagged?.has(result.name))
            .forEach((result) => {
              const stats =
                result.variations?.[variationIndex]?.metrics?.[metricId];
              const baseline =
                result.variations?.[baselineRow]?.metrics?.[metricId];
              if (!stats || !baseline) return;
              rows.push({
                ...base,
                label: formatDimensionValueForDisplay(result.name),
                dimensionValue: result.name,
                dimensionId,
                variationIndexes: [variationIndex],
                isChildRow: true,
                variations: variationArray(
                  arrayLength,
                  baselineRow,
                  variationIndex,
                  restoreOpenAdjustedCI(stats),
                  restoreOpenAdjustedCI(baseline),
                ),
              });
            });
        });
      });

      if (rows.length > 1) tables.push({ resultGroup, metric, rows });
    });

    return { tables, findingCount };
  }, [
    findings,
    overallResult,
    variations,
    baselineRow,
    goalMetrics,
    secondaryMetrics,
    guardrailMetrics,
    getExperimentMetricById,
    metricOverrides,
    settingsForSnapshotMetrics,
    getBreakdownResults,
    dimensionFilter,
    allDimensionIds,
  ]);
}
