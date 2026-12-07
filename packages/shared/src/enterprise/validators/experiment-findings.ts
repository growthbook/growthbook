import { z } from "zod";

export const experimentFindingTier = z.enum(["high", "some"]);
export type ExperimentFindingTier = z.infer<typeof experimentFindingTier>;

// The adjusted p-values at or below which a row gets each tier.
export const experimentFindingsSettings = z
  .object({
    fdrHigh: z.number(),
    fdrSome: z.number(),
  })
  .strict();
export type ExperimentFindingsSettings = z.infer<
  typeof experimentFindingsSettings
>;

// One metric, one non-baseline variation and one value of a dimension.
export const experimentFindingRow = z
  .object({
    metricId: z.string(),
    variationId: z.string(),
    value: z.string(),
    unitShare: z.number(),
    // Null when no test of the slice against the rest was run.
    z: z.number().nullable(),
    gap: z.number(),
    lift: z.number().nullable(),
    // A null bound is an open side.
    ciLower: z.number().nullable(),
    ciUpper: z.number().nullable(),
  })
  .strict();
export type ExperimentFindingRow = z.infer<typeof experimentFindingRow>;

export const MAX_FINDINGS_ERROR_LENGTH = 500;

// What one dimension's query stores for an update.
export const experimentFindingsDimension = z
  .object({
    // `prepared` is written before the breakdown claims its snapshot, and
    // promoted to `succeeded` once it does. A reader treats it as not yet
    // arrived.
    status: z.enum(["pending", "prepared", "succeeded", "failed"]),
    snapshotId: z.string().optional(),
    error: z.string().max(MAX_FINDINGS_ERROR_LENGTH).optional(),
    testsRun: z.number(),
    // Corrected tests run per metric; a metric outside the family has no key.
    testsByMetric: z.record(z.string(), z.number()),
    findings: z.array(experimentFindingRow).nullable(),
  })
  .strict();
export type ExperimentFindingsDimension = z.infer<
  typeof experimentFindingsDimension
>;

// A stored row with what is computed across every dimension on read.
export const experimentFindingComputedRow = experimentFindingRow
  .extend({
    dimensionId: z.string(),
    // Null without a tier: the stored rows only give it at or below fdrSome.
    pValueAdjusted: z.number().nullable(),
    tier: experimentFindingTier.nullable(),
  })
  .strict();
export type ExperimentFindingComputedRow = z.infer<
  typeof experimentFindingComputedRow
>;
