import { useMemo } from "react";
import { ExperimentSortBy } from "shared/experiments";
import { MetricDefaults } from "shared/types/organization";
import { ExperimentTableRow, compareRows } from "@/services/experiments";
import { useOrganizationMetricDefaults } from "@/hooks/useOrganizationMetricDefaults";

interface UseTableSortingParams {
  rows: ExperimentTableRow[];
  sortBy: ExperimentSortBy;
  sortDirection: "asc" | "desc" | null;
  variationFilter?: number[];
}

/**
 * Sort experiment table rows by the compareRows logic while keeping each
 * parent's children grouped beneath it. Funnel steps always keep their funnel
 * order (first step to last); slice children sort within their group. Pure so
 * it can be unit-tested without the hook.
 */
export function sortExperimentTableRows({
  rows,
  sortBy,
  sortDirection,
  variationFilter = [],
  metricDefaults,
}: {
  rows: ExperimentTableRow[];
  sortBy: ExperimentSortBy;
  sortDirection: "asc" | "desc" | null;
  variationFilter?: number[];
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
    variationFilter,
    metricDefaults,
    sortDirection,
  };

  const parents: ExperimentTableRow[] = [];
  const children = new Map<string, ExperimentTableRow[]>();
  for (const row of rows) {
    if (!row.parentRowId) {
      parents.push(row);
      continue;
    }
    const key = `${row.resultGroup}:${row.parentRowId}`;
    const siblings = children.get(key) ?? [];
    siblings.push(row);
    children.set(key, siblings);
  }

  const compare = (a: ExperimentTableRow, b: ExperimentTableRow) =>
    compareRows(a, b, sortOptions);
  parents.sort(compare);
  if (!children.size) return parents;

  const result: ExperimentTableRow[] = [];
  for (const parent of parents) {
    result.push(parent);
    const siblings = children.get(`${parent.resultGroup}:${parent.metric.id}`);
    if (!siblings) continue;
    if (siblings.some((row) => row.childRowType === "funnelStep")) {
      siblings.sort(
        (a, b) => (a.funnelStepIndex ?? 0) - (b.funnelStepIndex ?? 0),
      );
    } else {
      siblings.sort(compare);
    }
    result.push(...siblings);
  }
  return result;
}

/**
 * Hook wrapper around sortExperimentTableRows.
 * Reusable by both main results table and metric drilldown modal.
 */
export function useTableSorting({
  rows,
  sortBy,
  sortDirection,
  variationFilter = [],
}: UseTableSortingParams): ExperimentTableRow[] {
  const { metricDefaults } = useOrganizationMetricDefaults();

  return useMemo(() => {
    if (!metricDefaults) {
      return rows;
    }
    return sortExperimentTableRows({
      rows,
      sortBy,
      sortDirection,
      variationFilter,
      metricDefaults,
    });
  }, [rows, sortBy, sortDirection, variationFilter, metricDefaults]);
}
