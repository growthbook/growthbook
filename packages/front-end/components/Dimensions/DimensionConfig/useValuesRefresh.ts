import { useState } from "react";
import { DimensionValuesQuery } from "shared/validators";
import { useAuth } from "@/services/auth";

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
  // A finished refresh nobody saved, kept when the modal closes; it saves
  // along with the values. One that found nothing new only matters to the
  // modal that started it.
  const unsavedRun =
    run?.status === "succeeded" &&
    !run.saved &&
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

  return { run, refreshing, refreshFinished, unsavedRun, error, start, cancel };
}
