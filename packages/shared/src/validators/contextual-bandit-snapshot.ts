import { z } from "zod";
import type { ExperimentSnapshotTraffic } from "shared/types/experiment-snapshot";
import { baseSchema } from "./base-model";
import { contextualBanditAnalysisUnitValidator } from "./contextual-bandit";
import { queryPointerValidator } from "./queries";

/**
 * Frozen, self-contained settings for a single CB snapshot run. Intentionally
 * CB-specific and `.strict()` so unrelated experiment fields can't bleed in.
 */
export const contextualBanditSnapshotSettingsValidator = z
  .object({
    experimentId: z.string(),
    trackingKey: z.string(),
    contextualBanditId: z.string(),

    datasourceId: z.string(),
    contextualBanditQueryId: z.string(),
    query: z.string(),
    userIdType: z.string(),
    contextualAttributes: z.array(z.string()),
    analysisUnit: contextualBanditAnalysisUnitValidator.optional(),

    decisionMetric: z.string(),
    metricSettings: z.record(z.string(), z.unknown()),

    variations: z.array(
      z.object({
        id: z.string(),
        weight: z.number(),
      }),
    ),

    minUsersPerLeaf: z.number().int().positive(),
    maxLeaves: z.number().int().positive(),
    priorSampleSize: z.number().int().nonnegative().optional(),
    banditModelVersion: z.number().int().nonnegative(),

    startDate: z.date(),
    endDate: z.date().nullable().optional(),
    reweight: z.boolean(),
    banditWeightsSeed: z.number(),
    periodWeighting: z.boolean().optional(),
  })
  .strict();

export type ContextualBanditSnapshotSettings = z.infer<
  typeof contextualBanditSnapshotSettingsValidator
>;

const trafficDimensionValidator = z.object({
  name: z.string(),
  srm: z.number(),
  variationUnits: z.array(z.number()),
});

/** Health traffic shape, matching `ExperimentSnapshotTraffic` for reuse of the experiment health UI. */
export const contextualBanditTrafficValidator = z.object({
  overall: trafficDimensionValidator,
  dimension: z.record(z.string(), z.array(trafficDimensionValidator)),
  error: z.string().optional(),
});

// Compile-time guard: keep this validator's inferred type in lockstep with the
// experiment health UI's `ExperimentSnapshotTraffic`.
type AssertExtends<T extends U, U> = T;
export type ContextualBanditTrafficTypeCheck = [
  AssertExtends<
    z.infer<typeof contextualBanditTrafficValidator>,
    ExperimentSnapshotTraffic
  >,
  AssertExtends<
    ExperimentSnapshotTraffic,
    z.infer<typeof contextualBanditTrafficValidator>
  >,
];

/**
 * Observed vs. expected units per leaf & variation for a single bandit period.
 */
export const contextualBanditSrmLatestPeriodValidator = z.object({
  banditVersion: z.string(),
  leaves: z.array(
    z.object({
      leafId: z.string(),
      observed: z.array(z.number()),
      expected: z.array(z.number()),
    }),
  ),
});

export type ContextualBanditSrmLatestPeriod = z.infer<
  typeof contextualBanditSrmLatestPeriodValidator
>;

export const contextualBanditSnapshotValidator = baseSchema
  .extend({
    contextualBandit: z.string(),
    status: z.enum(["pending", "running", "success", "error", "partial"]),
    error: z.string().optional(),
    runStarted: z.date().nullable(),
    queries: z.array(queryPointerValidator),
    frozenSettings: contextualBanditSnapshotSettingsValidator.optional(),
    contextualBanditEventId: z.string().nullable().optional(),
    weightsWereUpdated: z.boolean().optional(),
    banditVersion: z.number().int().nonnegative().optional(),
    triggeredBy: z.enum(["manual", "schedule"]).optional(),
    srm: z
      .object({
        statistic: z.number(),
        pValue: z.number(),
        degreesOfFreedom: z.number().int().nonnegative(),
        latestPeriod: contextualBanditSrmLatestPeriodValidator.optional(),
      })
      .optional(),
    // Set whenever the SRM query ran, even when too little data for a p-value.
    multipleExposures: z.number().int().nonnegative().optional(),
    traffic: contextualBanditTrafficValidator.optional(),
    // Warehouse `variation_id` values returned by the assignment query that
    // matched no configured variation key. Their rows are dropped during
    // snapshot processing, so a non-empty list explains 0-user variations.
    unknownVariations: z.array(z.string()).optional(),
  })
  .strict();

export type ContextualBanditSnapshotInterface = z.infer<
  typeof contextualBanditSnapshotValidator
>;
