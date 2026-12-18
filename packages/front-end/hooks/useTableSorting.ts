import { useMemo } from "react";
import { ExperimentSortBy } from "shared/experiments";
import { MetricDefaults } from "shared/types/organization";
import {
  ExperimentTableRow,
  ResultSortSettings,
  compareRows,
} from "@/services/experiments";
import { useOrganizationMetricDefaults } from "@/hooks/useOrganizationMetricDefaults";

interface UseTableSortingParams extends ResultSortSettings {
  rows: ExperimentTableRow[];
  sortBy: ExperimentSortBy;
  sortDirection: "asc" | "desc" | null;
}

export function sortExperimentTableRows({
  rows,
  sortBy,
  sortDirection,
  ...settings
}: UseTableSortingParams & {
  metricDefaults: MetricDefaults;
}): ExperimentTableRow[] {
  // Only significance and change are sortable; anything else is a no-op.
  if (
    !sortBy ||
    !sortDirection ||
    (sortBy !== "significance" && sortBy !== "change")
  ) {
    return rows;
  }

  const sortOptions = {
    sortBy,
    sortDirection,
    ...settings,
  };

  const parentRows = rows.filter((row) => !row.parentRowId);
  const sortedParents = [...parentRows].sort((a, b) =>
    compareRows(a, b, sortOptions),
  );

  const result: ExperimentTableRow[] = [];
  sortedParents.forEach((parent) => {
    result.push(parent);
    const childRows = rows.filter(
      (row) => row.parentRowId === parent.metric?.id,
    );
    // Funnel steps always render in funnel order regardless of the active
    // column sort; slice children still sort within their group.
    const isFunnelSteps = childRows.some(
      (row) => row.childRowType === "funnelStep",
    );
    const sortedChildren = isFunnelSteps
      ? [...childRows].sort(
          (a, b) => (a.funnelStepIndex ?? 0) - (b.funnelStepIndex ?? 0),
        )
      : [...childRows].sort((a, b) => compareRows(a, b, sortOptions));
    result.push(...sortedChildren);
  });

  return result;
}

export function useTableSorting({
  rows,
  sortBy,
  sortDirection,
  baselineRow,
  statsEngine,
  variationFilter,
}: UseTableSortingParams): ExperimentTableRow[] {
  const { metricDefaults } = useOrganizationMetricDefaults();

  return useMemo(() => {
    if (!metricDefaults) return rows;
    return sortExperimentTableRows({
      rows,
      sortBy,
      sortDirection,
      baselineRow,
      statsEngine,
      variationFilter,
      metricDefaults,
    });
  }, [
    rows,
    sortBy,
    sortDirection,
    baselineRow,
    statsEngine,
    variationFilter,
    metricDefaults,
  ]);
}
