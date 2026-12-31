import type { ActivityLogEntry, Revision } from "shared/enterprise";
import { ConflictError } from "back-end/src/util/errors";

// How long a stranded-merge recovery claim is honoured. Applying takes seconds; a
// marker older than this means the claiming process died before releasing it.
export const MERGE_RECOVERY_LEASE_MS = 10 * 60 * 1000;

// Null while another request holds a live lease on this merge.
export function claimRecoveryLease(
  existing: Pick<Revision, "status" | "activityLog">,
  claim: ActivityLogEntry,
  now: Date,
): ActivityLogEntry[] | null {
  // A lease left on a reopened draft would block the next merge's rollback.
  if (existing.status !== "merged") {
    throw new ConflictError(
      "This revision went back to draft after a failed publish. Reload it and publish again.",
    );
  }
  const cutoff = now.getTime() - MERGE_RECOVERY_LEASE_MS;
  const log = existing.activityLog ?? [];
  const held = log.some(
    (e) =>
      e.action === "merge-recovered" &&
      new Date(e.dateCreated).getTime() > cutoff,
  );
  return held ? null : [...withoutRecoveryLeases(log), claim];
}

export function withoutRecoveryLeases<
  T extends Pick<ActivityLogEntry, "action">,
>(log: T[]): T[] {
  return log.filter((e) => e.action !== "merge-recovered");
}
