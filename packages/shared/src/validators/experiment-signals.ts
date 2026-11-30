import { z } from "zod";

export const experimentSignalTier = z.enum(["high", "some"]);
export type ExperimentSignalTier = z.infer<typeof experimentSignalTier>;

// One metric, one non-baseline variation and one value of a dimension.
export const experimentSignalRow = z
  .object({
    dimension: z.string(),
    dimensionValue: z.string(),
    metricId: z.string(),
    variationIndex: z.number(),
    lift: z.number().nullable(),
    // A null bound is an open side.
    ciLower: z.number().nullable(),
    ciUpper: z.number().nullable(),
    unitShare: z.number(),
    // Null when no test of the slice against the rest was run.
    z: z.number().nullable(),
    pValue: z.number().nullable(),
    // Null outside the corrected family.
    pValueAdjusted: z.number().nullable(),
    gap: z.number(),
    tier: experimentSignalTier.nullable(),
  })
  .strict();
export type ExperimentSignalRow = z.infer<typeof experimentSignalRow>;
