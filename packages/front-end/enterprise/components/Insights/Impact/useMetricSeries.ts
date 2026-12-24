import { useCallback, useEffect, useMemo, useState } from "react";
import { FactMetricInterface } from "shared/types/fact-table";
import {
  ExplorationConfig,
  ExplorationDateRange,
  ProductAnalyticsExploration,
} from "shared/validators";
import useApi from "@/hooks/useApi";
import { useDefinitions } from "@/services/DefinitionsContext";
import usePermissionsUtil from "@/hooks/usePermissionsUtils";
import {
  CacheOption,
  useExploreData,
} from "@/enterprise/components/ProductAnalytics/useExploreData";
import {
  getMetricPreviewConfig,
  getMetricPreviewUnits,
} from "@/components/FactTables/MetricEditor/metricPreview";
import {
  explorationPollDelayMs,
  getQueryTimeoutErrorMessage,
} from "@/enterprise/components/ProductAnalytics/util";
import { useAuth } from "@/services/auth";
import { toSeries } from "./impactData";

// 0 once it's done, gone, or past the polling limit
function pollDelayForExploration(
  exploration: ProductAnalyticsExploration | undefined | null,
): number {
  if (exploration?.status !== "running") return 0;
  const started = exploration.runStarted
    ? new Date(exploration.runStarted).getTime()
    : Date.now();
  return explorationPollDelayMs(Math.floor((Date.now() - started) / 1000));
}

// Scaled impact exists only for these, so they're the only ones charted
const CHARTABLE_TYPES: FactMetricInterface["metricType"][] = [
  "mean",
  "proportion",
];

export type MetricSeriesStatus =
  | "unsupported"
  | "loading"
  | "not-run"
  | "running"
  | "error"
  | "success";

export function useMetricSeries(
  metric: FactMetricInterface | null,
  dateRange: ExplorationDateRange,
) {
  const { getFactTableById, getDatasourceById } = useDefinitions();
  const permissions = usePermissionsUtil();
  const { fetchData } = useExploreData();
  const { apiCall } = useAuth();

  const config = useMemo<ExplorationConfig | null>(() => {
    if (!metric || !CHARTABLE_TYPES.includes(metric.metricType)) return null;
    const units = getMetricPreviewUnits(metric, getFactTableById);
    return {
      ...getMetricPreviewConfig(metric, {
        draft: false,
        unit: units.numerator[0] ?? null,
        denominatorUnit: units.denominator[0] ?? null,
        dateRange,
      }),
      chartType: "line",
      dimensions: [
        { dimensionType: "date", column: "date", dateGranularity: "day" },
      ],
    };
  }, [metric, dateRange, getFactTableById]);
  const configKey = config ? JSON.stringify(config) : "";
  const datasource = metric ? getDatasourceById(metric.datasource) : null;
  const canRun = !!datasource && permissions.canRunMetricQueries(datasource);

  type LoadState = {
    key: string;
    pending: boolean;
    exploration: ProductAnalyticsExploration | null;
    error: string | null;
  };
  const [state, setState] = useState<LoadState | null>(null);

  const load = useCallback(
    async (cache: CacheOption): Promise<LoadState | null> => {
      if (!config) return null;
      // `/run` checks query permission even for a cache read
      let { data, error } =
        cache === "required" && !canRun
          ? await apiCall<{ exploration: ProductAnalyticsExploration | null }>(
              "/product-analytics/cached",
              { method: "POST", body: JSON.stringify({ config }) },
            ).then(
              ({ exploration }) => ({ data: exploration, error: null }),
              (e: Error) => ({ data: null, error: e.message }),
            )
          : await fetchData(config, { cache });
      if (cache === "required" && !data && !error && canRun) {
        ({ data, error } = await fetchData(config, { cache: "preferred" }));
      }
      return { key: configKey, pending: false, exploration: data, error };
    },
    [config, configKey, fetchData, canRun, apiCall],
  );

  useEffect(() => {
    let ignore = false;
    load("required").then((result) => {
      if (!ignore && result) setState(result);
    });
    return () => {
      ignore = true;
    };
  }, [load]);

  const run = async () => {
    setState({ key: configKey, pending: true, exploration: null, error: null });
    const result = await load("never");
    if (result) {
      setState((prev) => (prev?.key === result.key ? result : prev));
    }
  };

  const current = state?.key === configKey ? state : null;
  const runningId =
    current?.exploration?.status === "running" ? current.exploration.id : "";
  const { data: polled, error: pollError } = useApi<{
    exploration: ProductAnalyticsExploration;
  }>(`/product-analytics/exploration/${runningId}`, {
    shouldRun: () => !!runningId,
    refreshInterval: (latest) => pollDelayForExploration(latest?.exploration),
  });
  const exploration =
    runningId && polled?.exploration?.id === runningId
      ? polled.exploration
      : (current?.exploration ?? null);
  const timedOut =
    exploration?.status === "running" &&
    pollDelayForExploration(exploration) === 0;
  const failure =
    current?.error ??
    (runningId && pollError ? pollError.message : null) ??
    (timedOut ? getQueryTimeoutErrorMessage("metric") : null);

  let status: MetricSeriesStatus;
  if (!config) status = "unsupported";
  else if (!current || current.pending) status = "loading";
  else if (failure || exploration?.status === "error") status = "error";
  else if (!exploration) status = "not-run";
  else if (exploration.status === "running") status = "running";
  else status = "success";

  const series = useMemo(
    () =>
      status === "success" && exploration && config
        ? toSeries(exploration, config)
        : null,
    [status, exploration, config],
  );

  return {
    status,
    series,
    error: failure ?? exploration?.error ?? null,
    lastUpdated: exploration?.dateUpdated ?? null,
    canRun,
    run,
  };
}
