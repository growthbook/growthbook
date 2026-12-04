import { z } from "zod";
import { baseSchema } from "../../validators/base-model";
import {
  ExperimentFindingsDimension,
  experimentFindingsDimension,
  experimentFindingsSettings,
} from "./experiment-findings";

// One document per Overall Results update.
export const dimensionFindingsValidator = baseSchema
  .extend({
    experiment: z.string(),
    phase: z.number(),
    // The update's main (Overall Results) snapshot. Unique per organization.
    snapshotId: z.string(),
    // The update's DAG. Lets a reader tell whether a pending entry is still coming.
    dagId: z.string().optional(),
    // What the run was computed with.
    settings: experimentFindingsSettings,
    // Keyed by dimension ID; each breakdown's runner replaces its own entry.
    dimensions: z.record(z.string(), experimentFindingsDimension),
  })
  .strict();

export type DimensionFindingsInterface = z.infer<
  typeof dimensionFindingsValidator
>;

const UNSAFE_DIMENSION_FINDINGS_KEYS = [
  "__proto__",
  "constructor",
  "prototype",
];

/**
 * Dimension IDs are record keys and part of the `dimensions.<id>` update path.
 * IDs from config.yml are free text: a dot writes to a different nested path, a
 * leading `$` is rejected by MongoDB, and the prototype keys are unsafe to set.
 *
 * Unsafe IDs are skipped rather than encoded. Keeping the whole rule here makes
 * switching to encoding a one-file change.
 */
export function isSafeDimensionFindingsKey(id: string): boolean {
  if (id === "") return false;
  if (id.startsWith("$")) return false;
  if (id.includes(".") || id.includes("\0")) return false;
  return !UNSAFE_DIMENSION_FINDINGS_KEYS.includes(id);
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
