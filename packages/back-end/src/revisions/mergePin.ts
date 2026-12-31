import type { Revision } from "shared/enterprise";

// A comment moves `dateUpdated`, so it stands in only for a merge recorded without a date.
export type MergePin = { mergedAt: Date };

export function mergePinOf(
  merged: Pick<Revision, "resolution" | "dateUpdated">,
): MergePin {
  return { mergedAt: merged.resolution?.dateCreated ?? merged.dateUpdated };
}
