import { useMemo } from "react";
import { useFeatureIsOn } from "@growthbook/growthbook-react";
import { MetricUsageSummary } from "shared/types/metric";
import useApi from "@/hooks/useApi";

export type MetricUsageMap = Map<string, MetricUsageSummary>;

const usageMaps = new WeakMap<object, MetricUsageMap>();

// Usage of each metric and Metric Group across the experiments the viewer can
// read. `usage` is null while loading, on error, or when the flag is off. An id missing from the map
// is unused.
export function useMetricUsage() {
  const enabled = useFeatureIsOn("metric-usage-sorting");
  const { data, error, mutate } = useApi<{
    metricUsage: MetricUsageSummary[];
  }>("/metrics/usage", {
    // Fetched once per session (until mutate); picker mounts reuse the cache.
    autoRevalidate: false,
    revalidateIfStale: false,
    shouldRun: () => enabled,
  });
  const usage: MetricUsageMap | null = useMemo(() => {
    if (!data) return null;
    // Every menu option calls this hook, so build the map once per response.
    let map = usageMaps.get(data);
    if (!map) {
      map = new Map(data.metricUsage.map((u) => [u.metricId, u]));
      usageMaps.set(data, map);
    }
    return map;
  }, [data]);
  return { enabled, usage, error, mutate };
}
