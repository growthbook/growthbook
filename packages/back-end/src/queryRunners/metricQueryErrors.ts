import {
  ExperimentMetricInterface,
  getFunnelStepMetrics,
  isFactFunnelMetric,
} from "shared/experiments";
import type { QueryInterface } from "shared/types/query";
import type { QueryMap } from "back-end/src/queryRunners/QueryExecutor";
import { parseUnitDimQueryName } from "back-end/src/queryRunners/unitDimensionQueryNaming";

const DEPENDENCIES_FAILED_PREFIX = "Dependencies failed";

const GENERIC_METRIC_QUERY_ERROR = "A query this metric needs failed";

export const getDependenciesFailedError = (queryIds: string[]): string =>
  `${DEPENDENCIES_FAILED_PREFIX}: ${queryIds}`;

export const isDependenciesFailedError = (error: string | undefined): boolean =>
  !!error?.startsWith(DEPENDENCIES_FAILED_PREFIX);

export function getResultMetricIds(
  metrics: readonly ExperimentMetricInterface[],
): string[] {
  return metrics.flatMap((metric) => [
    metric.id,
    ...(isFactFunnelMetric(metric)
      ? getFunnelStepMetrics(metric).map((step) => step.id)
      : []),
  ]);
}

function getRootCauseError(
  query: QueryInterface,
  queriesById: ReadonlyMap<string, QueryInterface>,
): string | null {
  if (query.error && !isDependenciesFailedError(query.error)) {
    return query.error;
  }
  for (const id of query.dependencies ?? []) {
    const dependency = queriesById.get(id);
    if (dependency?.status !== "failed") continue;
    const error = getRootCauseError(dependency, queriesById);
    if (error !== null) return error;
  }
  return null;
}

export function getMetricQueryErrors(
  analysisQueryData: QueryMap,
  allQueryData: QueryMap,
): Map<string, string> {
  const queriesById = new Map(
    [...allQueryData.values()].map((query) => [query.id, query]),
  );
  const errors = new Map<string, string>();
  analysisQueryData.forEach((query, name) => {
    if (query.status !== "failed" || parseUnitDimQueryName(name)) return;
    const error =
      getRootCauseError(query, queriesById) ?? GENERIC_METRIC_QUERY_ERROR;
    query.metricIds?.forEach((metricId) => errors.set(metricId, error));
  });
  return errors;
}
