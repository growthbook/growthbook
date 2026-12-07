import {
  DimensionFindingsInterface,
  ExperimentSignalsDimension,
} from "shared/enterprise";
import { ApiReqContext } from "back-end/types/api";
import {
  getDimensionFindingsForSnapshot,
  getDimensionFindingsForSnapshots,
  getLatestDimensionFindingsStatus,
  resolveDimensionFindings,
} from "back-end/src/enterprise/services/dimensionFindingsRead";

function entry(
  overrides: Partial<ExperimentSignalsDimension> = {},
): ExperimentSignalsDimension {
  return {
    status: "pending",
    testsRun: 0,
    testsByMetric: {},
    signals: null,
    ...overrides,
  };
}

function signal(overrides = {}) {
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

function doneEntry(overrides = {}): ExperimentSignalsDimension {
  return entry({
    status: "done",
    snapshotId: "snp_breakdown",
    testsRun: 1,
    testsByMetric: { met_goal: 1 },
    signals: [signal()],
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
    dagId: "dag_1",
    settings: { fdrHigh: 0.01, fdrSome: 0.05 },
    dimensions: { dim_a: doneEntry() },
    ...overrides,
  } as DimensionFindingsInterface;
}

function makeContext({ premium = true } = {}) {
  const getBySnapshotId = jest.fn();
  const getBySnapshotIds = jest.fn();
  const getLatestByExperimentPhase = jest.fn();
  const getById = jest.fn();
  const getByIds = jest.fn();
  const context = {
    org: { id: "org_1", settings: {} },
    hasPremiumFeature: jest.fn(() => premium),
    models: {
      dimensionFindings: {
        getBySnapshotId,
        getBySnapshotIds,
        getLatestByExperimentPhase,
      },
      dags: { getById, getByIds },
    },
  } as unknown as ApiReqContext;
  return {
    context,
    getBySnapshotId,
    getBySnapshotIds,
    getLatestByExperimentPhase,
    getById,
    getByIds,
  };
}

beforeEach(() => jest.clearAllMocks());

describe("resolveDimensionFindings", () => {
  it("reports done with rows and counts when every entry is done", () => {
    const result = resolveDimensionFindings(findingsDoc(), null);

    expect(result.status).toBe("done");
    expect(result.dimensions.dim_a).toEqual({
      status: "done",
      snapshotId: "snp_breakdown",
    });
    expect(result.familySize).toBe(1);
    expect(result.testsByMetric).toEqual({ met_goal: 1 });
    expect(result.rows).toHaveLength(1);
    expect(result.rows[0].dimensionId).toBe("dim_a");
    expect(result.rows[0].tier).toBe("high");
  });

  it("keeps a pending entry pending while its DAG is active", () => {
    const doc = findingsDoc({
      dimensions: { dim_a: doneEntry(), dim_b: entry() },
    });

    const result = resolveDimensionFindings(doc, "active");

    expect(result.status).toBe("analyzing");
    expect(result.dimensions.dim_b.status).toBe("pending");
  });

  it.each([
    ["its DAG has finished", "done" as const],
    ["it has no DAG", null],
  ])("reports a pending entry as skipped when %s", (_label, dagValue) => {
    const doc = findingsDoc({
      dimensions: { dim_a: doneEntry(), dim_b: entry() },
    });

    const result = resolveDimensionFindings(doc, dagValue);

    expect(result.status).toBe("done");
    expect(result.dimensions.dim_b.status).toBe("skipped");
  });

  it("leaves a failed entry failed and keeps its breakdown snapshot", () => {
    const doc = findingsDoc({
      dimensions: {
        dim_a: entry({
          status: "failed",
          snapshotId: "snp_failed",
          error: "SELECT * FROM secrets failed",
        }),
      },
    });

    const result = resolveDimensionFindings(doc, "done");

    expect(result.dimensions.dim_a).toEqual({
      status: "failed",
      snapshotId: "snp_failed",
    });
  });

  it("never carries the stored error text", () => {
    const doc = findingsDoc({
      dimensions: {
        dim_a: entry({ status: "failed", error: "warehouse detail leaked" }),
      },
    });

    const serialized = JSON.stringify(resolveDimensionFindings(doc, "done"));

    expect(serialized).not.toContain("warehouse detail leaked");
    expect(serialized).not.toContain("error");
  });

  it("counts nothing for a skipped entry", () => {
    const doc = findingsDoc({
      dimensions: { dim_a: entry({ testsRun: 9 }) },
    });

    const result = resolveDimensionFindings(doc, "done");

    expect(result.familySize).toBe(0);
    expect(result.testsByMetric).toEqual({});
  });

  it.each([
    ["its DAG is active", "active" as const, "pending"],
    ["its DAG has finished", "done" as const, "skipped"],
  ])("reports a prepared entry as %s -> %s", (_label, dagStatus, expected) => {
    const doc = findingsDoc({
      dimensions: {
        dim_a: doneEntry(),
        dim_b: doneEntry({ status: "prepared" }),
      },
    });

    const result = resolveDimensionFindings(doc, dagStatus);

    // `prepared` is a storage state and never reaches a reader.
    expect(result.dimensions.dim_b.status).toBe(expected);
  });

  it("counts nothing for a prepared entry and keeps the update analyzing", () => {
    const doc = findingsDoc({
      dimensions: { dim_a: doneEntry({ status: "prepared", testsRun: 9 }) },
    });

    const result = resolveDimensionFindings(doc, "active");

    expect(result.status).toBe("analyzing");
    expect(result.familySize).toBe(0);
    expect(result.rows).toEqual([]);
  });

  it("carries the experiment, phase and snapshot of the document", () => {
    const result = resolveDimensionFindings(
      findingsDoc({ experiment: "exp_9", phase: 3 }),
      null,
    );

    expect(result).toMatchObject({
      experiment: "exp_9",
      phase: 3,
      snapshotId: "snp_main",
    });
  });

  it("reports a null snapshot for an entry that has none", () => {
    const doc = findingsDoc({ dimensions: { dim_a: entry() } });

    expect(resolveDimensionFindings(doc, "active").dimensions.dim_a).toEqual({
      status: "pending",
      snapshotId: null,
    });
  });

  it("reports done for a document with no dimensions", () => {
    const result = resolveDimensionFindings(
      findingsDoc({ dimensions: {} }),
      null,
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

  it("returns null and reads no DAG when there is no document", async () => {
    const ctx = makeContext();
    ctx.getBySnapshotId.mockResolvedValue(null);

    expect(
      await getDimensionFindingsForSnapshot({
        context: ctx.context,
        snapshotId: "snp_main",
      }),
    ).toBeNull();
    expect(ctx.getById).not.toHaveBeenCalled();
  });

  it("reports done once the DAG has finished", async () => {
    const ctx = makeContext();
    ctx.getBySnapshotId.mockResolvedValue(findingsDoc());
    ctx.getById.mockResolvedValue({ id: "dag_1", status: "done" });

    const result = await getDimensionFindingsForSnapshot({
      context: ctx.context,
      snapshotId: "snp_main",
    });

    expect(result?.status).toBe("done");
  });

  it("is still analyzing while the DAG runs, even with every entry written", async () => {
    // The last breakdown writes its entry before it concludes, and a failed
    // node can still be retried, so finished entries do not mean a finished
    // update.
    const ctx = makeContext();
    ctx.getBySnapshotId.mockResolvedValue(findingsDoc());
    ctx.getById.mockResolvedValue({ id: "dag_1", status: "active" });

    const result = await getDimensionFindingsForSnapshot({
      context: ctx.context,
      snapshotId: "snp_main",
    });

    expect(result?.status).toBe("analyzing");
    expect(result?.dimensions.dim_a.status).toBe("done");
  });

  it("reads the DAG once when something is pending", async () => {
    const ctx = makeContext();
    ctx.getBySnapshotId.mockResolvedValue(
      findingsDoc({ dimensions: { dim_b: entry() } }),
    );
    ctx.getById.mockResolvedValue({ id: "dag_1", status: "active" });

    const result = await getDimensionFindingsForSnapshot({
      context: ctx.context,
      snapshotId: "snp_main",
    });

    expect(ctx.getById).toHaveBeenCalledTimes(1);
    expect(ctx.getById).toHaveBeenCalledWith("dag_1");
    expect(result?.status).toBe("analyzing");
  });

  it("treats a missing DAG as skipped", async () => {
    const ctx = makeContext();
    ctx.getBySnapshotId.mockResolvedValue(
      findingsDoc({ dimensions: { dim_b: entry() } }),
    );
    ctx.getById.mockResolvedValue(null);

    const result = await getDimensionFindingsForSnapshot({
      context: ctx.context,
      snapshotId: "snp_main",
    });

    expect(result?.dimensions.dim_b.status).toBe("skipped");
  });

  it("reads no DAG for a document that has none", async () => {
    const ctx = makeContext();
    ctx.getBySnapshotId.mockResolvedValue(
      findingsDoc({ dagId: undefined, dimensions: { dim_b: entry() } }),
    );

    const result = await getDimensionFindingsForSnapshot({
      context: ctx.context,
      snapshotId: "snp_main",
    });

    expect(ctx.getById).not.toHaveBeenCalled();
    expect(result?.dimensions.dim_b.status).toBe("skipped");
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

  it("makes one findings read and one DAG read for the page", async () => {
    const ctx = makeContext();
    ctx.getBySnapshotIds.mockResolvedValue([
      findingsDoc({ snapshotId: "snp_a", dimensions: { dim_b: entry() } }),
      findingsDoc({ snapshotId: "snp_b", dimensions: { dim_b: entry() } }),
      findingsDoc({ snapshotId: "snp_c", dagId: "dag_2" }),
    ]);
    ctx.getByIds.mockResolvedValue([
      { id: "dag_1", status: "active" },
      { id: "dag_2", status: "done" },
    ]);

    const map = await getDimensionFindingsForSnapshots({
      context: ctx.context,
      snapshotIds: ["snp_a", "snp_b", "snp_c"],
    });

    expect(ctx.getBySnapshotIds).toHaveBeenCalledTimes(1);
    expect(ctx.getByIds).toHaveBeenCalledTimes(1);
    // De-duplicated: snp_a and snp_b share a DAG.
    expect(ctx.getByIds).toHaveBeenCalledWith(["dag_1", "dag_2"]);
    expect([...map.keys()]).toEqual(["snp_a", "snp_b", "snp_c"]);
    expect(map.get("snp_a")?.status).toBe("analyzing");
    expect(map.get("snp_c")?.status).toBe("done");
  });

  it("reads no DAG when no document on the page has one", async () => {
    const ctx = makeContext();
    ctx.getBySnapshotIds.mockResolvedValue([findingsDoc({ dagId: undefined })]);

    await getDimensionFindingsForSnapshots({
      context: ctx.context,
      snapshotIds: ["snp_main"],
    });

    expect(ctx.getByIds).not.toHaveBeenCalled();
  });

  it("treats a document whose DAG is missing from the batch as skipped", async () => {
    const ctx = makeContext();
    ctx.getBySnapshotIds.mockResolvedValue([
      findingsDoc({ dagId: "dag_gone", dimensions: { dim_b: entry() } }),
    ]);
    ctx.getByIds.mockResolvedValue([]);

    const map = await getDimensionFindingsForSnapshots({
      context: ctx.context,
      snapshotIds: ["snp_main"],
    });

    expect(map.get("snp_main")?.dimensions.dim_b.status).toBe("skipped");
  });
});

describe("getLatestDimensionFindingsStatus", () => {
  it("reuses the resolved document when it is the newest", async () => {
    const ctx = makeContext();
    ctx.getLatestByExperimentPhase.mockResolvedValue([findingsDoc()]);
    const resolved = resolveDimensionFindings(findingsDoc(), null);

    const latest = await getLatestDimensionFindingsStatus({
      context: ctx.context,
      experimentId: "exp_1",
      phase: 0,
      resolved,
    });

    expect(latest).toEqual({ snapshotId: "snp_main", status: "done" });
    expect(ctx.getById).not.toHaveBeenCalled();
  });

  it("resolves a different newest document on its own", async () => {
    const ctx = makeContext();
    ctx.getLatestByExperimentPhase.mockResolvedValue([
      findingsDoc({ snapshotId: "snp_newer", dimensions: { dim_b: entry() } }),
    ]);
    ctx.getById.mockResolvedValue({ id: "dag_1", status: "active" });

    const latest = await getLatestDimensionFindingsStatus({
      context: ctx.context,
      experimentId: "exp_1",
      phase: 0,
      resolved: resolveDimensionFindings(findingsDoc(), null),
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
