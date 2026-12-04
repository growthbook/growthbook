import type { ActivityLogEntry, Revision } from "shared/enterprise";
import { ConflictError } from "back-end/src/util/errors";

// How long a stranded-merge recovery claim is honoured. Applying takes seconds; a
// marker older than this means the claiming process died before releasing it.
export const MERGE_RECOVERY_LEASE_MS = 10 * 60 * 1000;

// A recovery claim ("merge-recovered") is a lease on the revision's current
// merge. Null while another request holds a live lease.
export function claimRecoveryLease(
  existing: Pick<Revision, "status" | "activityLog">,
  claim: ActivityLogEntry,
  now: Date,
): ActivityLogEntry[] | null {
  // A rollback can reopen the revision after the recovery read it. A lease left
  // on the draft would outlive that merge and block the next one's rollback.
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

// Leases belong to one merge: a new merge starts without the ones an earlier
// merge left.
export function withoutRecoveryLeases<
  T extends Pick<ActivityLogEntry, "action">,
>(log: T[]): T[] {
  return log.filter((e) => e.action !== "merge-recovered");
}
