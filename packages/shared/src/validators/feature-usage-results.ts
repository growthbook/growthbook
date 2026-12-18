import { z } from "zod";
import { baseSchema } from "./base-model";

/** "1h" is only offered when the feature usage query has live refresh on. */
export const featureUsageRanges = ["1h", "1d", "7d", "30d"] as const;
export const featureUsageRangeValidator = z.enum(featureUsageRanges);

/** Stands for every value past the most common ones in saved results. */
export const FEATURE_USAGE_OTHER_VALUE = "\u0000other";

export const featureUsageResultRowValidator = z.object({
  /** Start of the minute, hour or day, as an ISO date in UTC */
  t: z.string(),
  /** Absent when the environment column isn't mapped */
  environment: z.string().optional(),
  value: z.string(),
  /** The value source, like force or experiment; absent when not mapped */
  source: z.string().optional(),
  /** The rule that served the value, `$default` for the default value */
  ruleId: z.string().optional(),
  evaluations: z.number(),
});

/**
 * A row as saved: its value is a position in the result's `values`, since
 * long JSON values would otherwise repeat in every row.
 */
export const featureUsageStoredRowValidator = featureUsageResultRowValidator
  .omit({ value: true })
  .extend({ valueIndex: z.number() });

/**
 * The latest evaluation counts for a Feature Flag, saved per Data Source and
 * range until its Data Source's cache time ends. Rows cover every
 * environment, so picking environments runs no query.
 */
export const featureUsageResultValidator = baseSchema.extend({
  feature: z.string(),
  datasource: z.string(),
  range: featureUsageRangeValidator,
  bucket: z.enum(["minute", "hour", "day"]),
  /** The first and last instants counted, from Product Analytics' date range */
  start: z.date(),
  end: z.date().optional(),
  /** Each distinct value once, in the order rows refer to them */
  values: z.array(z.string()),
  rows: z.array(featureUsageStoredRowValidator),
  /** A hash of the feature usage query and mapping the rows came from */
  queryHash: z.string().optional(),
  /** When the query succeeded */
  ranAt: z.date().optional(),
  /** Set when the query failed; there are then no rows */
  error: z.string().optional(),
  failedAt: z.date().optional(),
  /** When the result is reused until and then deleted */
  expiresAt: z.date(),
});

export type FeatureUsageRange = z.infer<typeof featureUsageRangeValidator>;
export type FeatureUsageResultRow = z.infer<
  typeof featureUsageResultRowValidator
>;
export type FeatureUsageStoredRow = z.infer<
  typeof featureUsageStoredRowValidator
>;
export type FeatureUsageResultInterface = z.infer<
  typeof featureUsageResultValidator
>;

/** A saved result as the graph endpoint returns it, with values in each row. */
export type FeatureUsageGraphResult = Pick<
  FeatureUsageResultInterface,
  "bucket" | "start" | "end" | "dateUpdated" | "ranAt"
> & { rows: FeatureUsageResultRow[] };

// A refresh interval in milliseconds: 0 turns polling off, otherwise at least
// a second so a typo can't flood the warehouse
const liveRefreshIntervalValidator = z.union([
  z.literal(0),
  z.number().int().min(1000),
]);

/**
 * How often the live (past hour) evaluations visualization refreshes, in
 * milliseconds: with evaluations, without any, and the slowest it polls when
 * the user is idle. 0 turns polling off. The shape of the
 * `feature-usage-auto-refresh-interval` GrowthBook flag, where a missing key
 * keeps its default.
 */
export const featureUsageLiveRefreshValidator = z.object({
  withData: liveRefreshIntervalValidator.optional(),
  withoutData: liveRefreshIntervalValidator.optional(),
  unfocused: liveRefreshIntervalValidator.optional(),
});
export type FeatureUsageLiveRefresh = Required<
  z.infer<typeof featureUsageLiveRefreshValidator>
>;

/** The old usage sparkline's refresh intervals. */
export const DEFAULT_FEATURE_USAGE_LIVE_REFRESH: FeatureUsageLiveRefresh = {
  withData: 5000,
  withoutData: 15000,
  unfocused: 60000,
};

/**
 * Reads refresh intervals key by key, so one bad or missing key falls back to
 * its default without dropping the others.
 */
export function readFeatureUsageLiveRefresh(
  value: unknown,
): FeatureUsageLiveRefresh {
  const input =
    value && typeof value === "object"
      ? (value as Record<string, unknown>)
      : {};
  const read = (key: keyof FeatureUsageLiveRefresh) => {
    const parsed = liveRefreshIntervalValidator.safeParse(input[key]);
    return parsed.success
      ? parsed.data
      : DEFAULT_FEATURE_USAGE_LIVE_REFRESH[key];
  };
  return {
    withData: read("withData"),
    withoutData: read("withoutData"),
    unfocused: read("unfocused"),
  };
}
