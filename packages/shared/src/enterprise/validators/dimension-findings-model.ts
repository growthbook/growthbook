import { z } from "zod";
import { baseSchema } from "../../validators/base-model";
import {
  ExperimentFindingsDimension,
  experimentFindingsDimension,
  experimentFindingsSettings,
} from "./experiment-findings";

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
    settings: experimentFindingsSettings,
    // Keyed by dimension ID; each breakdown's runner replaces its own entry.
    dimensions: z.record(dimensionFindingsKey, experimentFindingsDimension),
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
export function getPendingDimensionFindingsEntry(): ExperimentFindingsDimension {
  return {
    status: "pending",
    testsRun: 0,
    testsByMetric: {},
    findings: null,
  };
}
