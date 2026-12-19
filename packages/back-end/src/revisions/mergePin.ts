import type { Revision } from "shared/enterprise";

// One merge of a generic revision. `dateUpdated` moves with any later write to
// the merged revision (a comment), so it stands in only for a merge recorded
// without a date.
export type MergePin = { mergedAt: Date };

export function mergePinOf(
  merged: Pick<Revision, "resolution" | "dateUpdated">,
): MergePin {
  return { mergedAt: merged.resolution?.dateCreated ?? merged.dateUpdated };
}
