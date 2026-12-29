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

// One exploration's result for a widget. The first load only reads the cache
// ("required"); refresh(cache) runs it again. Polling and supersession are
// the shared runner's. A null config reads and runs nothing.
export default function useExploration(
  requestedConfig: ExplorationConfig | null,
) {
  // An equal config is the same config, whatever object holds it.
  const [config, setConfig] = useState(requestedConfig);
  if (!isEqual(config, requestedConfig)) setConfig(requestedConfig);
  const { fetchData } = useExploreData();
  const { begin } = useExplorationRunner();
  const [outcome, setOutcome] = useState<{
    config: ExplorationConfig;
    data: ProductAnalyticsExploration | null;
    error: string | null;
  } | null>(null);
  // False until the first cache read finishes
  const [checked, setChecked] = useState(false);
  const [loading, setLoading] = useState(false);
  // A result or error belongs to the config that produced it.
  const current = outcome?.config === config ? outcome : null;

  const readFor = useRef<ExplorationConfig | null>(null);

  const refresh = useCallback(
    async (cache: CacheOption) => {
      const run = begin();
      readFor.current = config;
      if (!config) {
        setLoading(false);
        return;
      }
      setOutcome((previous) =>
        previous?.config === config ? { ...previous, error: null } : null,
      );
      if (cache !== "required") setLoading(true);
      const startTime = Date.now();
      let result = await fetchData(config, { cache });
      if (!run.isCurrent()) return;
      if (result.data?.status === "running") {
        const polled = await run.pollUntilDone([result], startTime);
        if (!polled) return;
        result = { ...result, ...polled.results[0] };
        if (polled.timedOut) {
          result.error = "Timed out waiting for the query to finish.";
        }
      }
      const { data, error } = result;
      setOutcome((previous) => {
        const kept = previous?.config === config ? previous.data : null;
        return {
          config,
          data: !error && data?.status === "success" ? data : kept,
          error,
        };
      });
      setLoading(false);
      setChecked(true);
    },
    [config, fetchData, begin],
  );

  useEffect(() => {
    // A cache read would cancel a run in flight, so it waits for the run.
    if (loading || readFor.current === config) return;
    refresh("required");
  }, [config, loading, refresh]);

  return {
    data: current?.data ?? null,
    checked,
    loading,
    error: current?.error ?? null,
    refresh,
  };
}
