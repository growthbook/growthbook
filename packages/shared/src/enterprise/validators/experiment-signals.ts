import { z } from "zod";

export const experimentSignalTier = z.enum(["high", "some"]);
export type ExperimentSignalTier = z.infer<typeof experimentSignalTier>;

// The adjusted p-values at or below which a row gets each tier.
export const experimentSignalsSettings = z
  .object({
    fdrHigh: z.number(),
    fdrSome: z.number(),
  })
  .strict();
export type ExperimentSignalsSettings = z.infer<
  typeof experimentSignalsSettings
>;

// One metric, one non-baseline variation and one value of a dimension.
export const experimentSignalRow = z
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
export type ExperimentSignalRow = z.infer<typeof experimentSignalRow>;

// What one dimension's query stores for an update.
export const experimentSignalsDimension = z
  .object({
    status: z.enum(["pending", "succeeded", "failed"]),
    snapshotId: z.string().optional(),
    error: z.string().optional(),
    testsRun: z.number(),
    // Corrected tests run per metric; a metric outside the family has no key.
    testsByMetric: z.record(z.string(), z.number()),
    signals: z.array(experimentSignalRow).nullable(),
  })
  .strict();
export type ExperimentSignalsDimension = z.infer<
  typeof experimentSignalsDimension
>;

// A stored row with what is computed across every dimension on read.
export const experimentSignalComputedRow = experimentSignalRow
  .extend({
    dimensionId: z.string(),
    // Null without a tier: the stored rows only give it at or below fdrSome.
    pValueAdjusted: z.number().nullable(),
    tier: experimentSignalTier.nullable(),
  })
  .strict();
export type ExperimentSignalComputedRow = z.infer<
  typeof experimentSignalComputedRow
>;
