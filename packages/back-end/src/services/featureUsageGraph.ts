import { createHash } from "crypto";
import { FeatureInterface } from "shared/types/feature";
import { DataSourceInterface } from "shared/types/datasource";
import {
  ExplorationConfig,
  FeatureUsageRange,
  FeatureUsageGraphResult,
  FeatureUsageResultInterface,
  FeatureUsageResultRow,
} from "shared/validators";
import {
  calculateProductAnalyticsDateRange,
  getDateGranularity,
} from "shared/enterprise";
import {
  formatQueryExecutionErrorForApi,
  getActiveFeatureUsageQuery,
  getFeatureUsageReturnedColumn,
} from "shared/util";
import { getSourceIntegrationObject } from "back-end/src/services/datasource";
import {
  FEATURE_USAGE_CACHE_MINUTES,
  FEATURE_USAGE_LIVE_REFRESH_SECONDS,
} from "back-end/src/util/secrets";
import { ReqContext } from "back-end/types/request";
import { readFeatureUsageRows } from "back-end/src/models/FeatureUsageResultModel";
import { logger } from "back-end/src/util/logger";

// Any viewer runs the query when the saved result is older than the cache
// time. It returns only counts by value and environment, and the cache keeps
// warehouse load to one query per cache period for each Feature Flag, Data
// Source and range. Picking environments only filters the saved rows.
const FEATURE_USAGE_CACHE_MS = FEATURE_USAGE_CACHE_MINUTES * 60 * 1000;

// Error results are rerun sooner, so a fixed query shows up quickly
const FEATURE_USAGE_ERROR_CACHE_MS = 5 * 60 * 1000;

// The live graph polls every few seconds, so its results are reused for only
// that long. A failing live query waits a minute before it runs again.
const FEATURE_USAGE_LIVE_CACHE_MS = FEATURE_USAGE_LIVE_REFRESH_SECONDS * 1000;
const FEATURE_USAGE_LIVE_ERROR_CACHE_MS = Math.max(
  FEATURE_USAGE_LIVE_CACHE_MS,
  60 * 1000,
);

// Results kept per Feature Flag, across its Data Sources and ranges
const MAX_RESULTS_PER_FEATURE = 20;

// Product Analytics' date ranges: 24 hours back from now, or from UTC
// midnight 6 or 29 days ago
const DATE_RANGES: Record<
  Exclude<FeatureUsageRange, "1h">,
  ExplorationConfig["dateRange"]
> = {
  "1d": {
    predefined: "customLookback",
    lookbackValue: 24,
    lookbackUnit: "hour",
  },
  "7d": { predefined: "last7Days" },
  "30d": { predefined: "last30Days" },
};

/**
 * The range's start and end, and its bucket size, as Product Analytics picks
 * them. The past hour, which Product Analytics doesn't offer, is 60 minutes.
 */
export function getFeatureUsageDateRange(range: FeatureUsageRange): {
  start: Date;
  end: Date;
  bucket: FeatureUsageResultInterface["bucket"];
} {
  if (range === "1h") {
    const now = new Date();
    const start = new Date(now);
    start.setUTCSeconds(0, 0);
    start.setUTCMinutes(start.getUTCMinutes() - 59);
    return { start, end: now, bucket: "minute" };
  }
  const dateRange = calculateProductAnalyticsDateRange(DATE_RANGES[range]);
  // Every range here is under 63 days, so this is hour or day
  const bucket =
    getDateGranularity("auto", dateRange) === "hour" ? "hour" : "day";
  return { start: dateRange.startDate, end: dateRange.endDate, bucket };
}

// Bumped when the graph query's results change shape, so saved ones rerun
const GRAPH_QUERY_VERSION = 4;

/** Changes when the Data Source's feature usage query or its mapping does. */
export function getFeatureUsageQueryHash(datasource: DataSourceInterface) {
  const query = getActiveFeatureUsageQuery(
    datasource.settings?.queries?.featureUsage,
  );
  return createHash("sha256")
    .update(
      JSON.stringify([
        GRAPH_QUERY_VERSION,
        datasource.type,
        query?.query ?? null,
        query?.columnMapping ?? null,
        query?.columns ?? null,
      ]),
    )
    .digest("hex");
}

// Viewers who load the same stale graph at once share one query. Per server:
// another server could still run its own.
const inFlight = new Map<string, Promise<FeatureUsageResultInterface>>();

/**
 * The rows for the picked environments, added up across them. Empty means
 * every environment, including rows with no environment.
 */
export function sumEnvironments(
  rows: FeatureUsageResultRow[],
  environments: string[],
): FeatureUsageResultRow[] {
  const picked = new Set(environments);
  const sums = new Map<string, FeatureUsageResultRow>();
  for (const { environment, ...row } of rows) {
    if (picked.size && !picked.has(environment ?? "")) {
      continue;
    }
    const key = JSON.stringify([row.t, row.value, row.source, row.ruleId]);
    const sum = sums.get(key);
    if (sum) sum.evaluations += row.evaluations;
    else sums.set(key, { ...row });
  }
  return [...sums.values()];
}

export const FEATURE_USAGE_QUERY_FAILED =
  "Failed to load evaluations for this Data Source.";

export type FeatureUsageGraphResponse = {
  result: FeatureUsageGraphResult | null;
  error?: string;
};

/**
 * The saved evaluation counts for a Feature Flag, run again first when there
 * are none or they're older than the cache time.
 */
export async function getFeatureUsageGraph(
  context: ReqContext,
  feature: Pick<FeatureInterface, "id" | "project">,
  datasource: DataSourceInterface,
  options: {
    environments: string[];
    range: FeatureUsageRange;
  },
): Promise<FeatureUsageGraphResponse> {
  const key = {
    feature: feature.id,
    datasource: datasource.id,
    range: options.range,
  };
  // Anyone who can view the Feature Flag sees the graph, so a failed query
  // shows a general message instead of the warehouse's error
  // Without an environment column, every row counts for any environment
  const query = getActiveFeatureUsageQuery(
    datasource.settings?.queries?.featureUsage,
  );
  const environments =
    query && getFeatureUsageReturnedColumn(query, "environment")
      ? options.environments
      : [];
  const respond = (
    result: FeatureUsageResultInterface | null,
    error?: string,
  ): FeatureUsageGraphResponse => ({
    result: result && {
      bucket: result.bucket,
      start: result.start,
      end: result.end,
      dateUpdated: result.dateUpdated,
      ranAt: result.ranAt,
      rows: sumEnvironments(readFeatureUsageRows(result), environments),
    },
    error: error ?? (result?.error ? FEATURE_USAGE_QUERY_FAILED : undefined),
  });
  const live = options.range === "1h";
  if (live && !query?.liveRefresh) {
    return {
      result: null,
      error: "Live refresh is off for this Data Source's feature usage query.",
    };
  }
  const queryHash = getFeatureUsageQueryHash(datasource);
  const saved = await context.models.featureUsageResults.getLatest(key);
  if (saved && saved.queryHash === queryHash) {
    const lastRun = saved.error ? saved.failedAt : saved.ranAt;
    const maxAge = live
      ? saved.error
        ? FEATURE_USAGE_LIVE_ERROR_CACHE_MS
        : FEATURE_USAGE_LIVE_CACHE_MS
      : saved.error
        ? FEATURE_USAGE_ERROR_CACHE_MS
        : FEATURE_USAGE_CACHE_MS;
    if (lastRun && Date.now() - lastRun.getTime() < maxAge) {
      return respond(saved);
    }
  }

  const integration = getSourceIntegrationObject(context, datasource);
  if (
    !integration.getFeatureUsageGraphQuery ||
    !integration.runFeatureUsageGraphQuery
  ) {
    return respond(saved, "This Data Source can't chart feature evaluations.");
  }

  const getQuery = integration.getFeatureUsageGraphQuery.bind(integration);
  const runQuery = integration.runFeatureUsageGraphQuery.bind(integration);
  const inFlightKey = JSON.stringify([
    context.org.id,
    key.feature,
    key.datasource,
    key.range,
    // A run started before the query was edited isn't joined
    queryHash,
  ]);
  let run = inFlight.get(inFlightKey);
  if (!run) {
    run = (async () => {
      const { start, end, bucket } = getFeatureUsageDateRange(options.range);
      try {
        const sql = getQuery({
          feature: feature.id,
          start,
          end,
          bucket,
        });
        const rows = await runQuery(sql);
        return await context.models.featureUsageResults.save(key, {
          bucket,
          start,
          end,
          queryHash,
          rows,
        });
      } catch (e) {
        logger.warn(e, "Feature usage graph query failed");
        // Saved too, so a failing query isn't rerun on every view
        return context.models.featureUsageResults.save(key, {
          bucket,
          start,
          end,
          queryHash,
          error: formatQueryExecutionErrorForApi(e),
        });
      }
    })().finally(() => {
      inFlight.delete(inFlightKey);
      // Not awaited: a failure here shouldn't affect the graph
      context.models.featureUsageResults
        .prune(
          feature.id,
          MAX_RESULTS_PER_FEATURE,
          new Date(Date.now() - FEATURE_USAGE_CACHE_MS),
        )
        .catch((e) => logger.error(e, "Failed to prune feature usage results"));
    });
    inFlight.set(inFlightKey, run);
  }
  const result = await run;
  return respond(result);
}
