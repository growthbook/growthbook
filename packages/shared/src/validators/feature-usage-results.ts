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
  value: z.string(),
  /** The value source, like force or experiment; absent when not mapped */
  source: z.string().optional(),
  /** The rule that served the value, `$default` for the default value */
  ruleId: z.string().optional(),
  evaluations: z.number(),
});

/** The latest evaluation counts for a Feature Flag, saved per query. */
export const featureUsageResultValidator = baseSchema.extend({
  feature: z.string(),
  datasource: z.string(),
  /** Sorted; empty means all environments */
  environments: z.array(z.string()),
  /**
   * The sorted environments as one JSON string, for the unique index.
   * Mongo would apply a unique index on the array to each item instead.
   */
  environmentsKey: z.string(),
  range: featureUsageRangeValidator,
  bucket: z.enum(["minute", "hour", "day"]),
  /** The first and last instants counted, from Product Analytics' date range */
  start: z.date(),
  end: z.date().optional(),
  rows: z.array(featureUsageResultRowValidator),
  /** A hash of the feature usage query and mapping the rows came from */
  queryHash: z.string().optional(),
  /** When the query last succeeded */
  ranAt: z.date().optional(),
  /** Set when the last run failed; the rows are then from the last success */
  error: z.string().optional(),
  failedAt: z.date().optional(),
});

export type FeatureUsageRange = z.infer<typeof featureUsageRangeValidator>;
export type FeatureUsageResultRow = z.infer<
  typeof featureUsageResultRowValidator
>;
export type FeatureUsageResultInterface = z.infer<
  typeof featureUsageResultValidator
>;
