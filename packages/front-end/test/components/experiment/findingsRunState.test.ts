import { describe, it, expect } from "vitest";
import {
  getFindingsRunState,
  notCheckedCount,
} from "@/components/Experiment/Findings/findingsRunState";
import {
  ResolvedDimensionFindings,
  ResolvedDimensionStatus,
} from "@/types/dimension-findings";

const findings = (
  status: "analyzing" | "done",
  dimensions: Record<string, ResolvedDimensionStatus>,
  rowCount = 1,
  snapshotId = "snp_new",
): ResolvedDimensionFindings => ({
  experiment: "exp_1",
  phase: 0,
  snapshotId,
  status,
  dimensions: Object.fromEntries(
    Object.entries(dimensions).map(([id, s]) => [
      id,
      { status: s, snapshotId: null },
    ]),
  ),
  familySize: 1,
  testsByMetric: {},
  rows: Array.from({ length: rowCount }, () => ({
    // Only the row count matters here.
  })) as ResolvedDimensionFindings["rows"],
});

const run = (args: Partial<Parameters<typeof getFindingsRunState>[0]>) =>
  getFindingsRunState({
    findings: null,
    latest: null,
    findingsDate: new Date("2026-12-14T10:00:00Z"),
    ...args,
  });

describe("getFindingsRunState", () => {
  it("reports running with no prior findings", () => {
    const state = run({
      latest: { snapshotId: "snp_new", status: "analyzing" },
    });
    expect(state).toEqual({ kind: "running", staleSince: null });
  });

  it("reports running against an older completed run, and names its age", () => {
    const state = run({
      findings: findings("done", { browser: "succeeded" }, 1, "snp_old"),
      latest: { snapshotId: "snp_new", status: "analyzing" },
    });
    expect(state.kind).toBe("running");
    expect(state.kind === "running" && state.staleSince).toBeInstanceOf(Date);
  });

  it("does not name an age when the findings on screen are the newest run", () => {
    const state = run({
      findings: findings("analyzing", { browser: "pending" }, 0, "snp_new"),
      latest: { snapshotId: "snp_new", status: "analyzing" },
    });
    expect(state).toEqual({ kind: "running", staleSince: null });
  });

  it("says nothing when no run exists", () => {
    expect(run({})).toEqual({ kind: "none" });
  });

  it("groups a clean run as all checked", () => {
    const state = run({
      findings: findings("done", {
        browser: "succeeded",
        country: "succeeded",
      }),
      latest: { snapshotId: "snp_new", status: "done" },
    });
    expect(state.kind).toBe("done");
    if (state.kind !== "done") return;
    expect(state.groups.checked).toEqual(["browser", "country"]);
    expect(notCheckedCount(state.groups)).toBe(0);
  });

  it("reports only dimensions the run recorded", () => {
    const state = run({
      findings: findings("done", { browser: "succeeded" }),
      latest: { snapshotId: "snp_new", status: "done" },
    });
    expect(state.kind).toBe("done");
    if (state.kind !== "done") return;
    // A dimension absent from the document is not inferred into any group.
    expect(state.groups).toEqual({
      checked: ["browser"],
      analysisError: [],
      notRun: [],
    });
  });

  it("reports failed when any dimension errored", () => {
    const state = run({
      findings: findings("done", {
        browser: "succeeded",
        country: "failed",
      }),
      latest: { snapshotId: "snp_new", status: "done" },
    });
    expect(state.kind).toBe("failed");
    if (state.kind !== "failed") return;
    expect(state.groups.analysisError).toEqual(["country"]);
  });

  it("reports empty when a clean run produced no rows", () => {
    const state = run({
      findings: findings("done", { browser: "succeeded" }, 0),
      latest: { snapshotId: "snp_new", status: "done" },
    });
    expect(state.kind).toBe("empty");
  });

  it("counts a skipped dimension once, as not run", () => {
    const state = run({
      findings: findings("done", {
        browser: "succeeded",
        country: "skipped",
      }),
      latest: { snapshotId: "snp_new", status: "done" },
    });
    expect(state.kind).toBe("done");
    if (state.kind !== "done") return;
    expect(state.groups.notRun).toEqual(["country"]);
    expect(notCheckedCount(state.groups)).toBe(1);
  });
});
