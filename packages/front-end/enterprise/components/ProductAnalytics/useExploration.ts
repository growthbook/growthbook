import { useCallback, useEffect, useRef, useState } from "react";
import { isEqual } from "lodash";
import type {
  ExplorationConfig,
  ProductAnalyticsExploration,
} from "shared/validators";
import {
  CacheOption,
  useExploreData,
} from "@/enterprise/components/ProductAnalytics/useExploreData";
import useExplorationRunner from "@/enterprise/components/ProductAnalytics/useExplorationRunner";

type ExplorationRun = ReturnType<
  ReturnType<typeof useExplorationRunner>["begin"]
>;
type FetchData = ReturnType<typeof useExploreData>["fetchData"];

function useSameConfigWhileEqual(
  requestedConfig: ExplorationConfig | null,
): ExplorationConfig | null {
  const [config, setConfig] = useState(requestedConfig);
  if (!isEqual(config, requestedConfig)) setConfig(requestedConfig);
  return config;
}

/** Null when a newer run replaced this one. */
async function fetchUntilDone(
  run: ExplorationRun,
  fetchData: FetchData,
  config: ExplorationConfig,
  cache: CacheOption,
): Promise<{
  data: ProductAnalyticsExploration | null;
  error: string | null;
} | null> {
  const startTime = Date.now();
  const first = await fetchData(config, { cache });
  if (!run.isCurrent()) return null;
  if (first.data?.status !== "running") return first;
  const polled = await run.pollUntilDone([first], startTime);
  if (!polled) return null;
  const last = { ...first, ...polled.results[0] };
  return polled.timedOut
    ? { ...last, error: "Timed out waiting for the query to finish." }
    : last;
}

// One exploration's result for a widget. The first load only reads the cache
// ("required"); refresh(cache) runs it again. A null config reads and runs
// nothing.
export default function useExploration(
  requestedConfig: ExplorationConfig | null,
) {
  const config = useSameConfigWhileEqual(requestedConfig);
  const { fetchData } = useExploreData();
  const { begin } = useExplorationRunner();
  const [outcome, setOutcome] = useState<{
    config: ExplorationConfig;
    data: ProductAnalyticsExploration | null;
    error: string | null;
  } | null>(null);
  // False until the first cache read finishes
  const [checked, setChecked] = useState(false);
  const [runningConfig, setRunningConfig] = useState<ExplorationConfig | null>(
    null,
  );
  // A result or error belongs to the config that produced it.
  const current = outcome?.config === config ? outcome : null;

  const readFor = useRef<ExplorationConfig | null>(null);

  const refresh = useCallback(
    async (cache: CacheOption) => {
      const run = begin();
      readFor.current = config;
      if (!config) {
        setRunningConfig(null);
        return;
      }
      setOutcome((previous) =>
        previous?.config === config ? { ...previous, error: null } : null,
      );
      if (cache !== "required") setRunningConfig(config);
      const result = await fetchUntilDone(run, fetchData, config, cache);
      if (!result) return;
      const { data, error } = result;
      setOutcome((previous) => {
        const kept = previous?.config === config ? previous.data : null;
        return {
          config,
          data: !error && data?.status === "success" ? data : kept,
          error,
        };
      });
      setRunningConfig(null);
      setChecked(true);
    },
    [config, fetchData, begin],
  );

  useEffect(() => {
    // A cache read would cancel a run in flight, so it waits for the run.
    if (runningConfig !== null || readFor.current === config) return;
    refresh("required");
  }, [config, runningConfig, refresh]);

  return {
    data: current?.data ?? null,
    checked,
    loading: runningConfig !== null && runningConfig === config,
    error: current?.error ?? null,
    refresh,
  };
}
