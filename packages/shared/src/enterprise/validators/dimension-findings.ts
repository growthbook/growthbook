import { z } from "zod";
import { baseSchema } from "../../validators/base-model";

// Mirrors MetricStats; only `count` is read on the read path, by the
// sample-size check for quantile metrics.
export const dimensionFindingMetricStats = z
  .object({
    users: z.number(),
    count: z.number(),
    stddev: z.number(),
    mean: z.number(),
    sub_count: z.number().optional(),
  })
  .strict();

export const dimensionFindingTier = z.enum(["high", "some"]);
export type DimensionFindingTier = z.infer<typeof dimensionFindingTier>;

// The adjusted p-values at or below which a row gets each tier.
export const dimensionFindingsSettings = z
  .object({
    fdrHigh: z.number(),
    fdrSome: z.number(),
  })
  .strict();
export type DimensionFindingsSettings = z.infer<
  typeof dimensionFindingsSettings
>;

export const dimensionFindingArm = z
  .object({
    value: z.number().optional(),
    denominator: z.number().optional(),
    cr: z.number().optional(),
    users: z.number().optional(),
    stats: dimensionFindingMetricStats.optional(),
  })
  .strict();
export type DimensionFindingArm = z.infer<typeof dimensionFindingArm>;

export const dimensionFindingSlice = z
  .object({
    lift: z.number().nullable(),
    // A null bound is an open side.
    ciLower: z.number().nullable(),
    ciUpper: z.number().nullable(),
    pValue: z.number().optional(),
    pValueAdjusted: z.number().optional(),
    ciAdjusted: z
      .tuple([z.number().nullable(), z.number().nullable()])
      .optional(),
    chanceToWin: z.number().optional(),
    uplift: z
      .object({
        dist: z.string(),
        mean: z.number().optional(),
        stddev: z.number().optional(),
      })
      .optional(),
    variation: dimensionFindingArm.optional(),
    baseline: dimensionFindingArm.optional(),
  })
  .strict();

// What testing this slice against the rest of its dimension produced.
export const dimensionFindingSliceVsRest = z
  .object({
    // Null when no test of the slice against the rest was run.
    z: z.number().nullable(),
  })
  .strict();

// One metric, one non-baseline variation and one value of a dimension.
export const dimensionFindingRow = z
  .object({
    metricId: z.string(),
    variationId: z.string(),
    value: z.string(),
    unitShare: z.number(),
    // How far the slice's interval sits from the overall one.
    gap: z.number(),
    sliceVsRest: dimensionFindingSliceVsRest,
    slice: dimensionFindingSlice,
  })
  .strict();
export type DimensionFindingRow = z.infer<typeof dimensionFindingRow>;

export const MAX_FINDINGS_ERROR_LENGTH = 500;

// What one dimension's query stores for an update.
export const dimensionFindingsEntry = z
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
    findings: z.array(dimensionFindingRow).nullable(),
  })
  .strict();
export type DimensionFindingsEntry = z.infer<typeof dimensionFindingsEntry>;

export const dimensionFindingComputedRow = dimensionFindingRow
  .extend({
    dimensionId: z.string(),
    sliceVsRest: dimensionFindingSliceVsRest
      .extend({
        // Null without a tier: the stored rows only give it at or below fdrSome.
        pValueAdjusted: z.number().nullable(),
      })
      .strict(),
    tier: dimensionFindingTier.nullable(),
  })
  .strict();
export type DimensionFindingComputedRow = z.infer<
  typeof dimensionFindingComputedRow
>;

const UNSAFE_DIMENSION_FINDINGS_KEYS = [
  "__proto__",
  "constructor",
  "prototype",
];

/**
 * A dimension ID is a record key and part of the `dimensions.<id>` update path,
 * so it is constrained here rather than checked at each write. A dot would
 * write to a different nested path and MongoDB rejects a leading `$`.
 */
export const dimensionFindingsKey = z
  .string()
  .min(1)
  .regex(/^[A-Za-z0-9_:-]+$/)
  // The character class admits these; they are unsafe as object keys.
  .refine((id) => !UNSAFE_DIMENSION_FINDINGS_KEYS.includes(id));

// One document per Overall Results update.
export const dimensionFindingsValidator = baseSchema
  .extend({
    experiment: z.string(),
    phase: z.number(),
    // The update's main (Overall Results) snapshot. Unique per organization.
    snapshotId: z.string(),
    // When the update stopped producing entries; null while more may arrive.
    completedAt: z.date().nullable(),
    // What the run was computed with.
    settings: dimensionFindingsSettings,
    // Keyed by dimension ID; each breakdown's runner replaces its own entry.
    dimensions: z.record(dimensionFindingsKey, dimensionFindingsEntry),
  })
  .strict();

export type DimensionFindingsInterface = z.infer<
  typeof dimensionFindingsValidator
>;

// Unsafe IDs are skipped rather than encoded; the schema above is the whole
// rule, so switching to encoding later is a one-file change.
export function isSafeDimensionFindingsKey(id: string): boolean {
  return dimensionFindingsKey.safeParse(id).success;
}

// The entry a dimension gets when its breakdown is planned but has not run.
export function getPendingDimensionFindingsEntry(): DimensionFindingsEntry {
  return {
    status: "pending",
    testsRun: 0,
    testsByMetric: {},
    findings: null,
  };
}
