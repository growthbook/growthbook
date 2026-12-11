import { createHash } from "crypto";
import { FeatureInterface } from "shared/types/feature";
import {
  DataSourceInterface,
  FeatureUsageQuery,
} from "shared/types/datasource";
import { OrganizationInterface } from "shared/types/organization";
import {
  DEFAULT_FEATURE_USAGE_LIVE_REFRESH,
  ExplorationConfig,
  FeatureUsageLiveRefresh,
  FeatureUsageRange,
  FeatureUsageGraphResult,
  FeatureUsageResultInterface,
  FeatureUsageResultRow,
  readFeatureUsageLiveRefresh,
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
  FEATURE_DIAGNOSTICS_CACHE_MINUTES,
  FEATURE_DIAGNOSTICS_LIVE_REFRESH,
  FEATURE_DIAGNOSTICS_MIN_CACHE_MINUTES,
  IS_CLOUD,
} from "back-end/src/util/secrets";
import {
  getBackendFeatureValue,
  getTrustedOrgAttributes,
  isCloudFeatureFlagOn,
} from "back-end/src/services/growthbook";
import { ReqContext } from "back-end/types/request";
import { readFeatureUsageRows } from "back-end/src/models/FeatureUsageResultModel";
import { logger } from "back-end/src/util/logger";

// A failed query is saved too, so it isn't rerun on every view: 5 minutes, or
// a minute for the live range, which polls every few seconds
const FEATURE_USAGE_ERROR_CACHE_MS = 5 * 60 * 1000;
const FEATURE_USAGE_LIVE_ERROR_CACHE_MS = 60 * 1000;
const FEATURE_USAGE_LIVE_MIN_CACHE_MS = 5 * 1000;

/**
 * Whether the org has Feature Diagnostics' evaluations visualizations: the
 * org setting, on by default, and on cloud the `feature-diagnostics` flag.
 */
export function isFeatureDiagnosticsEnabled(org: OrganizationInterface) {
  return (
    (org.settings?.enableFeatureDiagnostics ?? true) &&
    isCloudFeatureFlagOn("feature-diagnostics", org)
  );
}

/**
 * How often the live range refreshes: the `feature-usage-auto-refresh-interval`
 * flag on cloud, the `FEATURE_DIAGNOSTICS_LIVE_REFRESH` env var on self-hosted.
 */
export function getFeatureUsageLiveRefresh(
  org: OrganizationInterface,
): FeatureUsageLiveRefresh {
  if (!IS_CLOUD) return FEATURE_DIAGNOSTICS_LIVE_REFRESH;
  return readFeatureUsageLiveRefresh(
    getBackendFeatureValue(
      "feature-usage-auto-refresh-interval",
      DEFAULT_FEATURE_USAGE_LIVE_REFRESH,
      getTrustedOrgAttributes(org),
    ),
  );
}

/**
 * Minutes a Data Source's results are reused: its own cache time or the
 * server default, but never under the server minimum. 0 means not saved.
 */
export function getFeatureUsageCacheMinutes(
  query: Pick<FeatureUsageQuery, "cacheMinutes"> | undefined,
): number {
  const set = query?.cacheMinutes;
  const minutes =
    set !== undefined && Number.isInteger(set) && set >= 0
      ? set
      : FEATURE_DIAGNOSTICS_CACHE_MINUTES;
  return Math.max(FEATURE_DIAGNOSTICS_MIN_CACHE_MINUTES, minutes);
}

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

/** A run's result for every environment, saved or not. */
type FeatureUsageRun = {
  result: FeatureUsageGraphResult | null;
  failed: boolean;
};

// Viewers who load the same expired result at once share one query. Per
// server: another server could still run its own.
const inFlight = new Map<string, Promise<FeatureUsageRun>>();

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
  /** How often the browser polls the live range */
  liveRefresh: FeatureUsageLiveRefresh;
};

function toGraphResult(
  result: FeatureUsageResultInterface,
): FeatureUsageGraphResult {
  return {
    bucket: result.bucket,
    start: result.start,
    end: result.end,
    dateUpdated: result.dateUpdated,
    ranAt: result.ranAt,
    rows: readFeatureUsageRows(result),
  };
}

/**
 * A Feature Flag's evaluation counts: the saved result while its cache time
 * lasts, otherwise the query runs again.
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
  const liveRefresh = getFeatureUsageLiveRefresh(context.org);
  const query = getActiveFeatureUsageQuery(
    datasource.settings?.queries?.featureUsage,
  );
  // Without an environment column, every row counts for any environment
  const environments =
    query && getFeatureUsageReturnedColumn(query, "environment")
      ? options.environments
      : [];
  // Anyone who can view the Feature Flag sees the graph, so a failed query
  // shows a general message instead of the warehouse's error
  const respond = (
    run: FeatureUsageRun,
    error?: string,
  ): FeatureUsageGraphResponse => ({
    result: run.result && {
      ...run.result,
      rows: sumEnvironments(run.result.rows, environments),
    },
    error: error ?? (run.failed ? FEATURE_USAGE_QUERY_FAILED : undefined),
    liveRefresh,
  });
  const fromSaved = (saved: FeatureUsageResultInterface): FeatureUsageRun =>
    saved.error
      ? { result: null, failed: true }
      : { result: toGraphResult(saved), failed: false };

  const live = options.range === "1h";
  if (live && !query?.liveRefresh) {
    return respond(
      { result: null, failed: false },
      "Live refresh is off for this Data Source's feature usage query.",
    );
  }
  const queryHash = getFeatureUsageQueryHash(datasource);
  // A live result is kept for the polling interval, and at least a few
  // seconds even when polling is off, so page loads don't each run the query
  const cacheMs = live
    ? Math.max(liveRefresh.withData, FEATURE_USAGE_LIVE_MIN_CACHE_MS)
    : getFeatureUsageCacheMinutes(query) * 60 * 1000;
  const errorCacheMs = live
    ? Math.max(liveRefresh.withData, FEATURE_USAGE_LIVE_ERROR_CACHE_MS)
    : FEATURE_USAGE_ERROR_CACHE_MS;
  const saved = await context.models.featureUsageResults.getLatest(key);
  if (saved && saved.queryHash === queryHash) {
    // Measured against the current cache time too, so shortening it takes
    // effect at once. Mongo deletes expired results only about once a minute.
    const savedAt = (saved.error ? saved.failedAt : saved.ranAt) ?? new Date(0);
    const reuseUntil = Math.min(
      saved.expiresAt.getTime(),
      savedAt.getTime() + (saved.error ? errorCacheMs : cacheMs),
    );
    if (reuseUntil > Date.now()) {
      return respond(fromSaved(saved));
    }
  }

  const integration = getSourceIntegrationObject(context, datasource);
  if (
    !integration.getFeatureUsageGraphQuery ||
    !integration.runFeatureUsageGraphQuery
  ) {
    return respond(
      { result: null, failed: false },
      "This Data Source can't chart feature evaluations.",
    );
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
    run = (async (): Promise<FeatureUsageRun> => {
      const { start, end, bucket } = getFeatureUsageDateRange(options.range);
      try {
        const sql = getQuery({
          feature: feature.id,
          start,
          end,
          bucket,
        });
        const rows = await runQuery(sql);
        // The Data Source's cache time is 0: return the rows without saving
        if (!cacheMs) {
          const now = new Date();
          return {
            result: { bucket, start, end, dateUpdated: now, ranAt: now, rows },
            failed: false,
          };
        }
        return fromSaved(
          await context.models.featureUsageResults.save(key, {
            bucket,
            start,
            end,
            queryHash,
            expiresAt: new Date(Date.now() + cacheMs),
            rows,
          }),
        );
      } catch (e) {
        logger.warn(e, "Feature usage graph query failed");
        // Saved even when results aren't, so a failing query isn't rerun on
        // every view
        await context.models.featureUsageResults
          .save(key, {
            bucket,
            start,
            end,
            queryHash,
            expiresAt: new Date(Date.now() + errorCacheMs),
            error: formatQueryExecutionErrorForApi(e),
          })
          .catch((saveError) =>
            logger.error(saveError, "Failed to save feature usage graph error"),
          );
        return { result: null, failed: true };
      }
    })().finally(() => {
      inFlight.delete(inFlightKey);
    });
    inFlight.set(inFlightKey, run);
  }
  return respond(await run);
}
