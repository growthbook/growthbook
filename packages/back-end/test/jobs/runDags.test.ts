import { DagInterface, DagNode } from "shared/validators";
import { ExperimentInterface } from "shared/types/experiment";
import { ExperimentSnapshotInterface } from "shared/types/experiment-snapshot";
import { getActions, runDagTick, sweepDags } from "back-end/src/jobs/runDags";
import { DagModel } from "back-end/src/models/DagModel";
import { DimensionFindingsModel } from "back-end/src/enterprise/models/DimensionFindingsModel";
import { computeMissingDimensionFindingsForExposureDimensions } from "back-end/src/enterprise/services/exposureDimensionFindings";
import { getExperimentById } from "back-end/src/models/ExperimentModel";
import { DagNodeState } from "back-end/src/services/dags";
import { getExperimentSnapshotNodeState } from "back-end/src/services/experimentSnapshotDagNode";
import {
  cloneSnapshotAsQueued,
  createExperimentSnapshotModel,
  dangerousDeleteQueuedSnapshotsByIds,
  dangerousFindSnapshotStatusesByIds,
  deleteQueuedSnapshots,
  errorQueuedSnapshot,
  findSnapshotsByIds,
  SnapshotRunStatus,
} from "back-end/src/models/ExperimentSnapshotModel";
import { startQueuedBreakdown } from "back-end/src/services/experiments";
import { getContextForAgendaJobByOrgId } from "back-end/src/services/organizations";
import { getAgendaInstance } from "back-end/src/services/queueing";
import { SNAPSHOT_INTERRUPTED_ERROR } from "back-end/src/services/snapshotCancellation";
import {
  QueuedSnapshotSupersededError,
  SnapshotInProgressError,
} from "back-end/src/util/errors";

jest.mock("back-end/src/services/organizations", () => ({
  getContextForAgendaJobByOrgId: jest.fn(),
}));

jest.mock("back-end/src/services/experiments", () => ({
  startQueuedBreakdown: jest.fn(),
}));

jest.mock("back-end/src/models/ExperimentModel", () => ({
  getExperimentById: jest.fn(),
}));

jest.mock("back-end/src/services/queueing", () => ({
  getAgendaInstance: jest.fn(),
}));

jest.mock("back-end/src/models/DagModel", () => ({
  DagModel: {
    dangerousFindAllActive: jest.fn(),
    dangerousMarkDone: jest.fn(),
  },
}));

jest.mock("back-end/src/enterprise/models/DimensionFindingsModel", () => ({
  DimensionFindingsModel: {
    dangerousFindCompletionByIds: jest.fn().mockResolvedValue([]),
    dangerousMarkComplete: jest.fn(),
  },
}));

jest.mock("back-end/src/enterprise/services/exposureDimensionFindings", () => ({
  computeMissingDimensionFindingsForExposureDimensions: jest.fn(),
}));

jest.mock("back-end/src/models/ExperimentSnapshotModel", () => ({
  createExperimentSnapshotModel: jest.fn(),
  dangerousDeleteQueuedSnapshotsByIds: jest.fn(),
  dangerousFindSnapshotStatusesByIds: jest.fn(),
  deleteQueuedSnapshots: jest.fn(),
  errorQueuedSnapshot: jest.fn(),
  findSnapshotsByIds: jest.fn(),
  cloneSnapshotAsQueued: jest.fn(),
}));

const now = new Date("2026-01-01T12:00:00Z");
const minutesAgo = (minutes: number) =>
  new Date(now.getTime() - minutes * 60 * 1000);

const snapshot = (
  overrides: Partial<SnapshotRunStatus>,
): SnapshotRunStatus => ({
  id: "snp_1",
  status: "running",
  error: null,
  runStarted: minutesAgo(1),
  queryCount: 0,
  ...overrides,
});

describe("getExperimentSnapshotNodeState", () => {
  it("passes queued and success through", () => {
    expect(
      getExperimentSnapshotNodeState(
        snapshot({ status: "queued", runStarted: null }),
        now,
      ),
    ).toEqual({ status: "queued" });
    expect(
      getExperimentSnapshotNodeState(snapshot({ status: "success" }), now),
    ).toEqual({
      status: "success",
    });
  });

  it("is stalled only after ten minutes with no queries saved", () => {
    const stalled = (overrides: Partial<SnapshotRunStatus>) =>
      getExperimentSnapshotNodeState(snapshot(overrides), now);

    expect(stalled({ runStarted: minutesAgo(9) })).toEqual({
      status: "running",
      stalled: false,
    });
    expect(stalled({ runStarted: minutesAgo(11) })).toEqual({
      status: "running",
      stalled: true,
    });
    expect(stalled({ runStarted: minutesAgo(11), queryCount: 3 })).toEqual({
      status: "running",
      stalled: false,
    });
  });

  it("does not retry a run that was interrupted or cancelled", () => {
    const failed = (error: string) =>
      getExperimentSnapshotNodeState(snapshot({ status: "error", error }), now);

    expect(failed("Query timed out")).toEqual({
      status: "error",
      retryable: true,
    });
    expect(failed(SNAPSHOT_INTERRUPTED_ERROR)).toEqual({
      status: "error",
      retryable: false,
    });
    expect(failed("Query cancelled by user (jane@example.com)")).toEqual({
      status: "error",
      retryable: false,
    });
  });
});

describe("getActions", () => {
  const node = (id: string, dependsOn: string[]): DagNode => ({
    id,
    dependsOn,
    type: "experiment-snapshot",
    targetId: `snp_${id}`,
    previousTargetIds: [],
    maxAttempts: 1,
  });
  const nodes = [node("main", []), node("a", ["main"]), node("b", ["main"])];
  // A breakdown that is still queued, as when its start keeps being refused
  const states = (n: DagNode): DagNodeState =>
    n.id === "a" ? { status: "queued" } : { status: "success" };

  it("keeps trying to start a queued node until the DAG is 48 hours old", () => {
    expect(
      getActions({ nodes, dateCreated: minutesAgo(47 * 60) }, states, now),
    ).toEqual([{ type: "start", nodeId: "a" }]);
  });

  it("drops what is still queued and closes a DAG older than 48 hours", () => {
    expect(
      getActions({ nodes, dateCreated: minutesAgo(49 * 60) }, states, now),
    ).toEqual([{ type: "drop", nodeId: "a" }, { type: "done" }]);
  });
});

describe("sweepDags", () => {
  const save = jest.fn();
  const create = jest.fn(() => ({
    unique: jest.fn(),
    schedule: jest.fn(),
    save,
  }));
  const dagCreatedHoursAgo = (hours: number) =>
    ({
      id: "dag_1",
      organization: "org_1",
      status: "active",
      dateCreated: new Date(Date.now() - hours * 60 * 60 * 1000),
      nodes: [
        {
          id: "a",
          dependsOn: [],
          type: "experiment-snapshot",
          targetId: "snp_a",
          previousTargetIds: [],
          maxAttempts: 1,
        },
      ],
    }) as DagInterface;

  beforeEach(() => {
    jest.clearAllMocks();
    jest.mocked(getAgendaInstance).mockReturnValue({
      create,
    } as unknown as ReturnType<typeof getAgendaInstance>);
    jest
      .mocked(dangerousFindSnapshotStatusesByIds)
      .mockResolvedValue([
        snapshot({ id: "snp_a", status: "queued", runStarted: null }),
      ]);
  });

  it("closes a DAG over an hour past the cap, with what it left queued, without scheduling a tick", async () => {
    jest
      .mocked(DagModel.dangerousFindAllActive)
      .mockResolvedValue([dagCreatedHoursAgo(49.5)]);

    await sweepDags();

    expect(dangerousDeleteQueuedSnapshotsByIds).toHaveBeenCalledWith(["snp_a"]);
    expect(DagModel.dangerousMarkDone).toHaveBeenCalledWith("dag_1");
    expect(create).not.toHaveBeenCalled();
  });

  it("completes the findings of a DAG it closes without a tick", async () => {
    const dag = dagCreatedHoursAgo(49.5);
    dag.nodes.push({
      id: "cleanup",
      dependsOn: ["a"],
      startsWhenDependencies: "finished",
      type: "dimension-findings-cleanup",
      targetId: "dfnd_1",
      previousTargetIds: [],
      maxAttempts: 1,
    });
    jest.mocked(DagModel.dangerousFindAllActive).mockResolvedValue([dag]);

    await sweepDags();

    expect(DimensionFindingsModel.dangerousMarkComplete).toHaveBeenCalledWith(
      "dfnd_1",
    );
    expect(DagModel.dangerousMarkDone).toHaveBeenCalledWith("dag_1");
  });

  it("still schedules a tick for a DAG just past the cap", async () => {
    jest
      .mocked(DagModel.dangerousFindAllActive)
      .mockResolvedValue([dagCreatedHoursAgo(48.5)]);

    await sweepDags();

    expect(DagModel.dangerousMarkDone).not.toHaveBeenCalled();
    expect(create).toHaveBeenCalledWith("runDagTick", {
      organization: "org_1",
      dagId: "dag_1",
    });
    expect(save).toHaveBeenCalled();
  });
});

describe("runDagTick", () => {
  const markDone = jest.fn();
  const tick = () =>
    runDagTick({
      attrs: { data: { organization: "org_1", dagId: "dag_1" } },
    } as Parameters<typeof runDagTick>[0]);

  beforeEach(() => {
    jest.clearAllMocks();
    // Older than 48 hours, with a breakdown still queued
    const dag = {
      id: "dag_1",
      status: "active",
      dateCreated: new Date(0),
      dateUpdated: new Date(0),
      organization: "org_1",
      nodes: [
        {
          id: "a",
          dependsOn: [],
          type: "experiment-snapshot",
          targetId: "snp_a",
          previousTargetIds: [],
          maxAttempts: 1,
        },
      ],
    };
    jest.mocked(getContextForAgendaJobByOrgId).mockResolvedValue({
      models: { dags: { getById: async () => dag, markDone } },
    } as unknown as Awaited<ReturnType<typeof getContextForAgendaJobByOrgId>>);
    jest
      .mocked(dangerousFindSnapshotStatusesByIds)
      .mockResolvedValue([
        snapshot({ id: "snp_a", status: "queued", runStarted: null }),
      ]);
  });

  it("closes an expired DAG once its queued snapshots are deleted", async () => {
    await tick();

    expect(deleteQueuedSnapshots).toHaveBeenCalledWith(expect.anything(), {
      ids: ["snp_a"],
    });
    expect(markDone).toHaveBeenCalledWith("dag_1");
  });

  it("keeps an expired DAG active when deleting a queued snapshot fails", async () => {
    jest
      .mocked(deleteQueuedSnapshots)
      .mockRejectedValueOnce(new Error("Mongo unavailable"));

    await tick();

    expect(markDone).not.toHaveBeenCalled();
  });

  describe("reading node states", () => {
    const node = (
      id: string,
      type: string,
      dependsOn: string[],
      targetId = `snp_${id}`,
    ) => ({
      id,
      dependsOn,
      type,
      targetId,
      previousTargetIds: [],
      maxAttempts: 1,
    });
    // Not expired, with a queued breakdown waiting on main
    const mockDag = (mainType: string, mainTargetId?: string) =>
      jest.mocked(getContextForAgendaJobByOrgId).mockResolvedValue({
        models: {
          dags: {
            getById: async () => ({
              id: "dag_1",
              status: "active",
              dateCreated: new Date(),
              dateUpdated: new Date(0),
              organization: "org_1",
              nodes: [
                node("main", mainType, [], mainTargetId),
                node("a", "experiment-snapshot", ["main"]),
              ],
            }),
            markDone,
          },
        },
      } as unknown as Awaited<
        ReturnType<typeof getContextForAgendaJobByOrgId>
      >);
    const queuedA = snapshot({
      id: "snp_a",
      status: "queued",
      runStarted: null,
    });

    it("drops what waits on a snapshot that was deleted", async () => {
      mockDag("experiment-snapshot");
      jest
        .mocked(dangerousFindSnapshotStatusesByIds)
        .mockResolvedValue([queuedA]);

      await tick();

      expect(deleteQueuedSnapshots).toHaveBeenCalledWith(expect.anything(), {
        ids: ["snp_a"],
      });
    });

    it("leaves alone a DAG that a newer version gave a node type it does not know", async () => {
      // The unknown node shares its target with a known one, whose state it
      // must not be read as having
      mockDag("from-a-newer-version", "snp_a");
      jest
        .mocked(dangerousFindSnapshotStatusesByIds)
        .mockResolvedValue([snapshot({ id: "snp_a", status: "success" })]);

      await tick();

      expect(deleteQueuedSnapshots).not.toHaveBeenCalled();
      expect(markDone).not.toHaveBeenCalled();
    });
  });

  describe("cleaning up after an update", () => {
    const markComplete = jest.fn();
    const getById = jest.fn();
    const promoteDimensionFindingsEntry = jest.fn();
    const mockDag = (dateCreated: Date, findingsId = "dfnd_1") =>
      jest.mocked(getContextForAgendaJobByOrgId).mockResolvedValue({
        models: {
          dags: {
            getById: async () => ({
              id: "dag_1",
              status: "active",
              dateCreated,
              dateUpdated: dateCreated,
              organization: "org_1",
              nodes: [
                {
                  id: "main",
                  dependsOn: [],
                  type: "experiment-snapshot",
                  targetId: "snp_main",
                  previousTargetIds: [],
                  maxAttempts: 1,
                },
                {
                  id: "a",
                  dependsOn: ["main"],
                  type: "experiment-snapshot",
                  targetId: "snp_a",
                  previousTargetIds: [],
                  maxAttempts: 1,
                },
                {
                  id: "cleanup",
                  dependsOn: ["main", "a"],
                  startsWhenDependencies: "finished",
                  type: "dimension-findings-cleanup",
                  targetId: findingsId,
                  previousTargetIds: [],
                  maxAttempts: 1,
                },
              ],
            }),
            markDone,
          },
          dimensionFindings: {
            markComplete,
            getById,
            promoteDimensionFindingsEntry,
          },
        },
      } as unknown as Awaited<
        ReturnType<typeof getContextForAgendaJobByOrgId>
      >);
    const mockStates = (
      breakdown: Partial<SnapshotRunStatus>,
      completedAt: Date | null,
      findingsId: string | null = "dfnd_1",
    ) => {
      jest
        .mocked(dangerousFindSnapshotStatusesByIds)
        .mockResolvedValue([
          snapshot({ id: "snp_main", status: "success" }),
          snapshot({ id: "snp_a", ...breakdown }),
        ]);
      jest
        .mocked(DimensionFindingsModel.dangerousFindCompletionByIds)
        .mockResolvedValue(
          findingsId === null ? [] : [{ id: findingsId, completedAt }],
        );
    };

    const mockFindings = (dimensions: Record<string, unknown>) =>
      getById.mockImplementation(async (id: string) =>
        id === "dfnd_1" ? { snapshotId: "snp_main", dimensions } : null,
      );

    beforeEach(() => {
      getById.mockResolvedValue(null);
      mockDag(new Date());
    });

    it("publishes rows a breakdown won before closing the document", async () => {
      // The breakdown stored its rows and claimed its snapshot; this tick
      // landed before its own promote could run.
      mockStates({ status: "success" }, null);
      mockFindings({
        dim_country: { status: "prepared", snapshotId: "snp_a" },
      });

      await tick();

      expect(promoteDimensionFindingsEntry).toHaveBeenCalledWith(
        "snp_main",
        "dim_country",
        "snp_a",
      );
      expect(markComplete).toHaveBeenCalledWith("dfnd_1");
    });

    it.each([
      ["finished", new Date()],
      ["expired", new Date(0)],
    ])(
      "computes the missing exposure dimensions of a %s update before completing its findings",
      async (_label, dateCreated) => {
        mockDag(dateCreated);
        mockStates({ status: "success" }, null);

        await tick();

        expect(
          computeMissingDimensionFindingsForExposureDimensions,
        ).toHaveBeenCalledWith(expect.anything(), "dfnd_1");
        expect(
          jest.mocked(computeMissingDimensionFindingsForExposureDimensions).mock
            .invocationCallOrder[0],
        ).toBeLessThan(markComplete.mock.invocationCallOrder[0]);
      },
    );

    it("leaves a prepared entry alone when its breakdown did not succeed", async () => {
      mockStates({ status: "error", error: "Query timed out" }, null);
      mockFindings({
        dim_country: { status: "prepared", snapshotId: "snp_a" },
      });

      await tick();

      expect(promoteDimensionFindingsEntry).not.toHaveBeenCalled();
      expect(markComplete).toHaveBeenCalledWith("dfnd_1");
    });

    it("completes the findings once every snapshot is finished, even one that failed", async () => {
      mockStates({ status: "error", error: "Query timed out" }, null);

      await tick();

      expect(markComplete).toHaveBeenCalledWith("dfnd_1");
      expect(markDone).not.toHaveBeenCalled();
    });

    it("keeps a running snapshot separate from completed findings with the same ID", async () => {
      mockDag(new Date(), "snp_a");
      mockStates({ status: "running" }, new Date(), "snp_a");

      await tick();

      expect(markDone).not.toHaveBeenCalled();
    });

    it("waits while a snapshot is still running", async () => {
      mockStates({ status: "running" }, null);

      await tick();

      expect(markComplete).not.toHaveBeenCalled();
      expect(markDone).not.toHaveBeenCalled();
    });

    it("closes the DAG when its findings were deleted", async () => {
      mockStates({ status: "success" }, null, null);

      await tick();

      expect(markDone).toHaveBeenCalledWith("dag_1");
    });

    it("closes the DAG once the findings are complete", async () => {
      mockStates({ status: "error", error: "Query timed out" }, new Date());

      await tick();

      expect(markComplete).not.toHaveBeenCalled();
      expect(markDone).toHaveBeenCalledWith("dag_1");
    });

    it("completes the findings of an expired DAG before closing it", async () => {
      mockDag(new Date(0));
      mockStates({ status: "running" }, null);

      await tick();

      expect(markComplete).toHaveBeenCalledWith("dfnd_1");
      expect(markDone).toHaveBeenCalledWith("dag_1");
    });
  });

  describe("retrying a failed node", () => {
    const replaceNodeTarget = jest.fn();
    const retry = { id: "snp_retry" } as ExperimentSnapshotInterface;

    beforeEach(() => {
      jest.mocked(getContextForAgendaJobByOrgId).mockResolvedValue({
        models: {
          dags: {
            getById: async () => ({
              id: "dag_1",
              status: "active",
              dateCreated: new Date(),
              dateUpdated: new Date(0),
              organization: "org_1",
              nodes: [
                {
                  id: "a",
                  dependsOn: [],
                  type: "experiment-snapshot",
                  targetId: "snp_a",
                  previousTargetIds: [],
                  maxAttempts: 3,
                },
              ],
            }),
            markDone,
            replaceNodeTarget,
          },
        },
      } as unknown as Awaited<
        ReturnType<typeof getContextForAgendaJobByOrgId>
      >);
      jest
        .mocked(dangerousFindSnapshotStatusesByIds)
        .mockResolvedValue([
          snapshot({ id: "snp_a", status: "error", error: "Query timed out" }),
        ]);
      jest
        .mocked(findSnapshotsByIds)
        .mockResolvedValue([{ id: "snp_a" } as ExperimentSnapshotInterface]);
      jest.mocked(cloneSnapshotAsQueued).mockReturnValue(retry);
    });

    it("stores no retry when another tick already repointed the node", async () => {
      replaceNodeTarget.mockResolvedValue(false);

      await tick();

      expect(replaceNodeTarget).toHaveBeenCalledWith(
        "dag_1",
        expect.objectContaining({ id: "a", targetId: "snp_a" }),
        "snp_retry",
      );
      expect(createExperimentSnapshotModel).not.toHaveBeenCalled();
    });

    it("repoints the node at the retry before storing it", async () => {
      replaceNodeTarget.mockResolvedValue(true);

      await tick();

      expect(createExperimentSnapshotModel).toHaveBeenCalledWith({
        context: expect.anything(),
        data: retry,
      });
      expect(replaceNodeTarget.mock.invocationCallOrder[0]).toBeLessThan(
        jest.mocked(createExperimentSnapshotModel).mock.invocationCallOrder[0],
      );
    });
  });

  describe("starting a queued node", () => {
    beforeEach(() => {
      jest.mocked(getContextForAgendaJobByOrgId).mockResolvedValue({
        models: {
          dags: {
            getById: async () => ({
              id: "dag_1",
              status: "active",
              dateCreated: new Date(),
              dateUpdated: new Date(0),
              organization: "org_1",
              nodes: [
                {
                  id: "main",
                  dependsOn: [],
                  type: "experiment-snapshot",
                  targetId: "snp_main",
                  previousTargetIds: [],
                  maxAttempts: 1,
                },
                {
                  id: "a",
                  dependsOn: ["main"],
                  type: "experiment-snapshot",
                  targetId: "snp_a",
                  previousTargetIds: [],
                  maxAttempts: 3,
                },
              ],
            }),
            markDone,
          },
        },
      } as unknown as Awaited<
        ReturnType<typeof getContextForAgendaJobByOrgId>
      >);
      jest
        .mocked(dangerousFindSnapshotStatusesByIds)
        .mockResolvedValue([
          snapshot({ id: "snp_main", status: "success" }),
          snapshot({ id: "snp_a", status: "queued", runStarted: null }),
        ]);
      jest.mocked(findSnapshotsByIds).mockResolvedValue([
        {
          id: "snp_a",
          experiment: "exp_1",
          status: "queued",
          runnerKind: "incremental-exploratory",
        } as ExperimentSnapshotInterface,
      ]);
      jest
        .mocked(getExperimentById)
        .mockResolvedValue({ id: "exp_1" } as ExperimentInterface);
    });

    it("leaves the snapshot queued when the lock is refused", async () => {
      jest
        .mocked(startQueuedBreakdown)
        .mockRejectedValue(new SnapshotInProgressError("snp_main"));

      await tick();

      expect(startQueuedBreakdown).toHaveBeenCalledWith(
        expect.objectContaining({
          queued: expect.objectContaining({ id: "snp_a" }),
        }),
      );
      expect(deleteQueuedSnapshots).not.toHaveBeenCalled();
      expect(errorQueuedSnapshot).not.toHaveBeenCalled();
    });

    it("deletes a snapshot whose tables a newer update rebuilt", async () => {
      jest
        .mocked(startQueuedBreakdown)
        .mockRejectedValue(new QueuedSnapshotSupersededError("Superseded"));

      await tick();

      expect(deleteQueuedSnapshots).toHaveBeenCalledWith(expect.anything(), {
        ids: ["snp_a"],
      });
      expect(errorQueuedSnapshot).not.toHaveBeenCalled();
    });

    it("records any other failure on the queued snapshot", async () => {
      jest
        .mocked(startQueuedBreakdown)
        .mockRejectedValue(new Error("Could not load data source"));

      await tick();

      expect(errorQueuedSnapshot).toHaveBeenCalledWith(
        expect.anything(),
        "snp_a",
        "Could not load data source",
      );
      expect(deleteQueuedSnapshots).not.toHaveBeenCalled();
    });
  });
});
