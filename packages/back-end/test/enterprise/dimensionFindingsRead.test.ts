import {
  DimensionFindingsInterface,
  DimensionFindingsEntry,
} from "shared/enterprise";
import { ApiReqContext } from "back-end/types/api";
import {
  getDimensionFindingsForSnapshot,
  getDimensionFindingsForSnapshots,
  getLatestDimensionFindingsStatus,
  resolveDimensionFindings,
} from "back-end/src/enterprise/services/dimensionFindingsRead";

function entry(
  overrides: Partial<DimensionFindingsEntry> = {},
): DimensionFindingsEntry {
  return {
    status: "pending",
    testsRun: 0,
    testsByMetric: {},
    findings: null,
    ...overrides,
  };
}

function signal(overrides = {}) {
  return {
    metricId: "met_goal",
    variationId: "1",
    value: "US",
    unitShare: 0.25,
    gap: 0,
    sliceVsRest: { z: 5 },
    slice: { lift: 0.12, ciLower: 0.05, ciUpper: 0.2 },
    ...overrides,
  };
}

// The row shape #8069 shipped, before the slice/sliceVsRest nesting.
function legacySignal(overrides = {}) {
  return {
    metricId: "met_goal",
    variationId: "1",
    value: "US",
    unitShare: 0.25,
    z: 5,
    gap: 0,
    lift: 0.12,
    ciLower: 0.05,
    ciUpper: 0.2,
    ...overrides,
  };
}

function succeededEntry(overrides = {}): DimensionFindingsEntry {
  return entry({
    status: "succeeded",
    snapshotId: "snp_breakdown",
    testsRun: 1,
    testsByMetric: { met_goal: 1 },
    findings: [signal()],
    ...overrides,
  });
}

function findingsDoc(
  overrides: Partial<DimensionFindingsInterface> = {},
): DimensionFindingsInterface {
  return {
    id: "dfnd_1",
    organization: "org_1",
    dateCreated: new Date(),
    dateUpdated: new Date(),
    experiment: "exp_1",
    phase: 0,
    snapshotId: "snp_main",
    completedAt: null,
    settings: { fdrHigh: 0.01, fdrSome: 0.05 },
    dimensions: { dim_a: succeededEntry() },
    ...overrides,
  } as DimensionFindingsInterface;
}

function makeContext({ premium = true } = {}) {
  const getBySnapshotId = jest.fn();
  const getBySnapshotIds = jest.fn();
  const getLatestByExperimentPhase = jest.fn();
  const context = {
    org: { id: "org_1", settings: {} },
    hasPremiumFeature: jest.fn(() => premium),
    models: {
      dimensionFindings: {
        getBySnapshotId,
        getBySnapshotIds,
        getLatestByExperimentPhase,
      },
    },
  } as unknown as ApiReqContext;
  return {
    context,
    getBySnapshotId,
    getBySnapshotIds,
    getLatestByExperimentPhase,
  };
}

beforeEach(() => jest.clearAllMocks());

const completed = (doc: ReturnType<typeof findingsDoc>) => ({
  ...doc,
  completedAt: new Date(),
});

describe("resolveDimensionFindings", () => {
  it("reports done with rows and counts once the update completed", () => {
    const result = resolveDimensionFindings(completed(findingsDoc()));

    expect(result.status).toBe("done");
    expect(result.dimensions.dim_a).toEqual({
      status: "succeeded",
      snapshotId: "snp_breakdown",
    });
    expect(result.familySize).toBe(1);
    expect(result.rows).toHaveLength(1);
  });

  it("fails a succeeded entry whose rows predate the current row shape", () => {
    const doc = completed(
      findingsDoc({
        dimensions: {
          dim_a: succeededEntry({ findings: [legacySignal()] }),
          dim_b: succeededEntry(),
        },
      }),
    );

    const result = resolveDimensionFindings(doc);

    expect(result.dimensions.dim_a.status).toBe("failed");
    expect(result.dimensions.dim_b.status).toBe("succeeded");
    // The unreadable entry contributes nothing rather than throwing.
    expect(result.rows).toHaveLength(1);
    expect(result.rows[0].dimensionId).toBe("dim_b");
  });

  it.each([
    ["pending", entry()],
    ["prepared", succeededEntry({ status: "prepared" })],
  ])("keeps a %s entry coming while the update runs", (_label, pending) => {
    const doc = findingsDoc({
      dimensions: { dim_a: succeededEntry(), dim_b: pending },
    });

    const result = resolveDimensionFindings(doc);

    expect(result.status).toBe("analyzing");
    // `prepared` is a storage state and never reaches a reader.
    expect(result.dimensions.dim_b.status).toBe("pending");
  });

  it.each([
    ["pending", entry()],
    ["prepared", succeededEntry({ status: "prepared" })],
  ])("reports a %s entry as skipped once it completed", (_label, pending) => {
    const doc = completed(
      findingsDoc({
        dimensions: { dim_a: succeededEntry(), dim_b: pending },
      }),
    );

    const result = resolveDimensionFindings(doc);

    expect(result.status).toBe("done");
    expect(result.dimensions.dim_b.status).toBe("skipped");
  });

  it("leaves a failed entry failed and keeps its breakdown snapshot", () => {
    const doc = completed(
      findingsDoc({
        dimensions: {
          dim_a: entry({
            status: "failed",
            snapshotId: "snp_failed",
            error: "SELECT * FROM secrets failed",
          }),
        },
      }),
    );

    expect(resolveDimensionFindings(doc).dimensions.dim_a).toEqual({
      status: "failed",
      snapshotId: "snp_failed",
    });
  });

  it("never carries the stored error text", () => {
    const doc = completed(
      findingsDoc({
        dimensions: {
          dim_a: entry({ status: "failed", error: "warehouse detail leaked" }),
        },
      }),
    );

    const serialized = JSON.stringify(resolveDimensionFindings(doc));

    expect(serialized).not.toContain("warehouse detail leaked");
    expect(serialized).not.toContain("error");
  });

  it.each([
    ["skipped", entry({ testsRun: 9 })],
    ["prepared", succeededEntry({ status: "prepared", testsRun: 9 })],
  ])("counts nothing for a %s entry", (_label, ignored) => {
    const doc = completed(findingsDoc({ dimensions: { dim_a: ignored } }));

    const result = resolveDimensionFindings(doc);

    expect(result.familySize).toBe(0);
    expect(result.testsByMetric).toEqual({});
    expect(result.rows).toEqual([]);
  });

  it("carries the experiment, phase and snapshot of the document", () => {
    const result = resolveDimensionFindings(
      completed(findingsDoc({ experiment: "exp_9", phase: 3 })),
    );

    expect(result).toMatchObject({
      experiment: "exp_9",
      phase: 3,
      snapshotId: "snp_main",
    });
  });

  it("reports a null snapshot for an entry that has none", () => {
    const doc = findingsDoc({ dimensions: { dim_a: entry() } });

    expect(resolveDimensionFindings(doc).dimensions.dim_a).toEqual({
      status: "pending",
      snapshotId: null,
    });
  });

  it("reports done for a document with no dimensions", () => {
    const result = resolveDimensionFindings(
      completed(findingsDoc({ dimensions: {} })),
    );

    expect(result).toMatchObject({ status: "done", familySize: 0, rows: [] });
  });
});

describe("getDimensionFindingsForSnapshot", () => {
  it("reads nothing without the feature", async () => {
    const ctx = makeContext({ premium: false });

    expect(
      await getDimensionFindingsForSnapshot({
        context: ctx.context,
        snapshotId: "snp_main",
      }),
    ).toBeNull();
    expect(ctx.getBySnapshotId).not.toHaveBeenCalled();
  });

  it("returns null when there is no document", async () => {
    const ctx = makeContext();
    ctx.getBySnapshotId.mockResolvedValue(null);

    expect(
      await getDimensionFindingsForSnapshot({
        context: ctx.context,
        snapshotId: "snp_main",
      }),
    ).toBeNull();
  });

  it("resolves the document it loaded, with no second read", async () => {
    const ctx = makeContext();
    ctx.getBySnapshotId.mockResolvedValue(completed(findingsDoc()));

    const result = await getDimensionFindingsForSnapshot({
      context: ctx.context,
      snapshotId: "snp_main",
    });

    expect(result?.status).toBe("done");
    expect(ctx.getBySnapshotId).toHaveBeenCalledTimes(1);
  });

  it("is still analyzing until the update completes", async () => {
    const ctx = makeContext();
    ctx.getBySnapshotId.mockResolvedValue(findingsDoc());

    const result = await getDimensionFindingsForSnapshot({
      context: ctx.context,
      snapshotId: "snp_main",
    });

    expect(result?.status).toBe("analyzing");
  });
});

describe("getDimensionFindingsForSnapshots", () => {
  it("reads nothing without the feature", async () => {
    const ctx = makeContext({ premium: false });

    expect(
      (
        await getDimensionFindingsForSnapshots({
          context: ctx.context,
          snapshotIds: ["snp_main"],
        })
      ).size,
    ).toBe(0);
    expect(ctx.getBySnapshotIds).not.toHaveBeenCalled();
  });

  it("makes one findings read for the whole page", async () => {
    const ctx = makeContext();
    ctx.getBySnapshotIds.mockResolvedValue([
      findingsDoc({ snapshotId: "snp_a" }),
      completed(findingsDoc({ snapshotId: "snp_b" })),
    ]);

    const map = await getDimensionFindingsForSnapshots({
      context: ctx.context,
      snapshotIds: ["snp_a", "snp_b"],
    });

    expect(ctx.getBySnapshotIds).toHaveBeenCalledTimes(1);
    expect([...map.keys()]).toEqual(["snp_a", "snp_b"]);
    expect(map.get("snp_a")?.status).toBe("analyzing");
    expect(map.get("snp_b")?.status).toBe("done");
  });
});

describe("getLatestDimensionFindingsStatus", () => {
  it("reuses the resolved document when it is the newest", async () => {
    const ctx = makeContext();
    ctx.getLatestByExperimentPhase.mockResolvedValue([
      completed(findingsDoc()),
    ]);
    const resolved = resolveDimensionFindings(completed(findingsDoc()));

    const latest = await getLatestDimensionFindingsStatus({
      context: ctx.context,
      experimentId: "exp_1",
      phase: 0,
      resolved,
    });

    expect(latest).toEqual({ snapshotId: "snp_main", status: "done" });
    expect(ctx.getLatestByExperimentPhase).toHaveBeenCalledTimes(1);
  });

  it("resolves a different newest document on its own", async () => {
    const ctx = makeContext();
    ctx.getLatestByExperimentPhase.mockResolvedValue([
      findingsDoc({ snapshotId: "snp_newer", dimensions: { dim_b: entry() } }),
    ]);

    const latest = await getLatestDimensionFindingsStatus({
      context: ctx.context,
      experimentId: "exp_1",
      phase: 0,
      resolved: resolveDimensionFindings(findingsDoc()),
    });

    expect(latest).toEqual({ snapshotId: "snp_newer", status: "analyzing" });
  });

  it("returns null without the feature or when the phase has none", async () => {
    const without = makeContext({ premium: false });
    expect(
      await getLatestDimensionFindingsStatus({
        context: without.context,
        experimentId: "exp_1",
        phase: 0,
        resolved: null,
      }),
    ).toBeNull();
    expect(without.getLatestByExperimentPhase).not.toHaveBeenCalled();

    const empty = makeContext();
    empty.getLatestByExperimentPhase.mockResolvedValue([]);
    expect(
      await getLatestDimensionFindingsStatus({
        context: empty.context,
        experimentId: "exp_1",
        phase: 0,
        resolved: null,
      }),
    ).toBeNull();
  });
});
