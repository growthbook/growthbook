import { useState } from "react";
import {
  getColumnsWithValues,
  getExperimentDimensionKey,
} from "shared/experiments";
import { DataSourceSettings, ExposureQuery } from "shared/types/datasource";
import { DimensionValuesQuery } from "shared/validators";
import { useAuth } from "@/services/auth";

export const NO_REFRESH_PERMISSION =
  "You don't have permission to run queries on this Data Source.";

export function firstValuesTurnOnPrecompute(
  settings: DataSourceSettings,
  query: ExposureQuery,
  column: string,
): boolean {
  return (
    !!settings.exposureDimensionSettingsConfirmed &&
    !getColumnsWithValues(query).has(column) &&
    !settings.exposureDimensionSettings?.some(
      (s) => s.dimension === getExperimentDimensionKey(column),
    )
  );
}

export function getFirstValuesPermissionReason(
  column: string,
  queryName: string,
): string {
  return `Adding ${column}'s first values in ${queryName} turns pre-compute on, which needs permission to edit this Data Source's settings.`;
}

// Saving a refresh fills every Top Values column it covers, not just edited ones
export function refreshTurnsOnPrecompute(
  settings: DataSourceSettings,
  query: ExposureQuery,
  latestRun: DimensionValuesQuery["latestRun"] | undefined,
): boolean {
  return (query.dimensions ?? []).some(
    (column) =>
      !!latestRun?.changedDimensions.includes(
        getExperimentDimensionKey(column),
      ) && firstValuesTurnOnPrecompute(settings, query, column),
  );
}

export function getRefreshResultText(
  changedDimensions: string[],
  queryName: string,
): string {
  const count = changedDimensions.length;
  return count === 0
    ? `Refresh found no new values in ${queryName}.`
    : `Refresh found new values for ${count} ${count === 1 ? "dimension" : "dimensions"} in ${queryName}. Save to use them.`;
}

export function useValuesRefresh({
  datasourceId,
  query,
  mutate,
}: {
  datasourceId: string;
  query: DimensionValuesQuery;
  mutate: () => Promise<unknown>;
}) {
  const { apiCall } = useAuth();
  const [runId, setRunId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const run = query.latestRun;
  const refreshing =
    run?.status === "running" && (runId === null || run.id === runId);
  const refreshFinished = runId !== null && run?.id === runId && !refreshing;
  const foundNoTraffic = refreshFinished && !!run?.noTraffic;
  // A refresh that found nothing new only matters to the modal that started it
  const unsavedRun =
    run?.status === "succeeded" &&
    !run.saved &&
    !run.noTraffic &&
    (run.changedDimensions.length > 0 || run.id === runId)
      ? run
      : null;

  const source = { type: "exposureQuery" as const, id: query.source.id };

  const start = async () => {
    setError(null);
    try {
      const res = await apiCall<{ run: { id: string } }>(
        `/datasource/${datasourceId}/dimension-values/refresh`,
        { method: "POST", body: JSON.stringify({ source }) },
      );
      setRunId(res.run.id);
      await mutate();
    } catch (e) {
      setError(e.message);
    }
  };

  const cancel = async () => {
    setError(null);
    try {
      await apiCall(`/datasource/${datasourceId}/dimension-values/cancel`, {
        method: "POST",
        body: JSON.stringify({ source }),
      });
      // A cancelled refresh isn't an error to report
      setRunId(null);
      await mutate();
    } catch (e) {
      setError(e.message);
    }
  };

  return {
    run,
    refreshing,
    refreshFinished,
    foundNoTraffic,
    unsavedRun,
    error,
    start,
    cancel,
  };
}
