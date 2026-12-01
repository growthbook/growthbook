import type { ActivityLogEntry } from "shared/enterprise";
import {
  claimRecoveryLease,
  MERGE_RECOVERY_LEASE_MS,
  withoutRecoveryLeases,
} from "back-end/src/revisions/recoveryLease";
import { ConflictError } from "back-end/src/util/errors";

const now = new Date("2026-11-30T12:00:00Z");
const entry = (
  id: string,
  action: ActivityLogEntry["action"],
  msAgo = 0,
): ActivityLogEntry => ({
  id,
  userId: "u_1",
  action,
  dateCreated: new Date(now.getTime() - msAgo),
});
const claim = entry("rvl_new", "merge-recovered");

describe("claimRecoveryLease", () => {
  it("refuses a revision that a rollback reopened after the recovery read it", () => {
    expect(() =>
      claimRecoveryLease(
        { status: "draft", activityLog: [entry("act_1", "reopened")] },
        claim,
        now,
      ),
    ).toThrow(ConflictError);
  });

  it("leaves a live lease to its holder", () => {
    expect(
      claimRecoveryLease(
        {
          status: "merged",
          activityLog: [entry("rvl_live", "merge-recovered")],
        },
        claim,
        now,
      ),
    ).toBeNull();
  });

  it("takes over a lease its holder let lapse", () => {
    const log = [
      entry("act_1", "merged"),
      entry("rvl_dead", "merge-recovered", MERGE_RECOVERY_LEASE_MS + 1),
    ];
    expect(
      claimRecoveryLease({ status: "merged", activityLog: log }, claim, now),
    ).toEqual([log[0], claim]);
  });
});

describe("withoutRecoveryLeases", () => {
  it("drops the leases an earlier merge left, and nothing else", () => {
    const log = [
      entry("act_1", "created"),
      entry("rvl_old", "merge-recovered"),
      entry("act_2", "reopened"),
    ];
    expect(withoutRecoveryLeases(log)).toEqual([log[0], log[2]]);
  });
});
