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
  dateCreated: minutesAgo(1),
  runStarted: minutesAgo(1),
  queryCount: 0,
  ...overrides,
});

describe("getExperimentSnapshotNodeState", () => {
  it("reports an ordinary queued snapshot and a successful one", () => {
    expect(
      getExperimentSnapshotNodeState(
        snapshot({ status: "queued", runStarted: null, dateCreated: now }),
        now,
      ),
    ).toEqual({ status: "queued", deferred: false });
    expect(
      getExperimentSnapshotNodeState(snapshot({ status: "success" }), now),
    ).toEqual({
      status: "success",
    });
  });

  it.each([
    [1, 10_000],
    [2, 30_000],
    [3, 45_000],
    [4, 45_000],
  ])("holds retry %i for exactly %i ms", (retryNumber, delay) => {
    const state = (age: number) =>
      getExperimentSnapshotNodeState(
        snapshot({
          status: "queued",
          runStarted: null,
          dateCreated: new Date(now.getTime() - age),
        }),
        now,
        retryNumber,
      );
    expect(state(delay - 1)).toEqual({ status: "queued", deferred: true });
    expect(state(delay)).toEqual({ status: "queued", deferred: false });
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
    n.id === "a"
      ? { status: "queued", deferred: false }
      : { status: "success" };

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

  it("finishes storing a reserved retry instead of closing the DAG", () => {
    const dag = {
      dateCreated: minutesAgo(5),
      nodes: [
        node("main", []),
        {
          ...node("a", ["main"]),
          targetId: "snp_retry",
          previousTargetIds: ["snp_a"],
          maxAttempts: 3,
          retryPending: true as const,
        },
      ],
    };
    const states = new Map<string, DagNodeState>([
      ["snp_main", { status: "success" }],
    ]);

    expect(
      getActions(
        dag,
        (node) => states.get(node.targetId) ?? { status: "missing" },
        now,
      ),
    ).toEqual([{ type: "retry", nodeId: "a" }]);

    states.set("snp_retry", { status: "queued", deferred: false });
    expect(
      getActions(
        dag,
        (node) => states.get(node.targetId) ?? { status: "missing" },
        now,
      ),
    ).toEqual([{ type: "start", nodeId: "a" }]);
  });
});

describe("sweepDags", () => {
  const save = jest.fn();
  const unique = jest.fn();
  const create = jest.fn(() => ({ unique, schedule: jest.fn(), save }));
  const dagCreatedHoursAgo = (hours: number): DagInterface => ({
    id: "dag_1",
    organization: "org_1",
    status: "active",
    dateCreated: new Date(Date.now() - hours * 60 * 60 * 1000),
    dateUpdated: new Date(),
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
  });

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
    expect(unique).toHaveBeenCalledWith({
      organization: "org_1",
      dagId: "dag_1",
    });
    expect(save).toHaveBeenCalled();
  });
});

describe("runDagTick", () => {
  const unique = jest.fn();
  const save = jest.fn();
  const schedule = jest.fn();
  const create = jest.fn(() => ({ unique, schedule, save }));
  const markDone = jest.fn();
  const tick = () =>
    runDagTick({
      attrs: { data: { organization: "org_1", dagId: "dag_1" } },
    } as Parameters<typeof runDagTick>[0]);

  beforeEach(() => {
    jest.clearAllMocks();
    jest.mocked(getAgendaInstance).mockReturnValue({
      create,
    } as unknown as ReturnType<typeof getAgendaInstance>);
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
      models: { dags: { getActiveById: async () => dag, markDone } },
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
    expect(markDone).toHaveBeenCalledWith(
      expect.objectContaining({ id: "dag_1" }),
    );
  });

  it("keeps an expired DAG active when deleting a queued snapshot fails", async () => {
    jest
      .mocked(deleteQueuedSnapshots)
      .mockRejectedValueOnce(new Error("Mongo unavailable"));

    await tick();

    expect(markDone).not.toHaveBeenCalled();
  });

  describe("cleaning up after an update", () => {
    const markComplete = jest.fn();
    const getById = jest.fn();
    const promoteDimensionFindingsEntry = jest.fn();
    const mockDag = (dateCreated: Date) =>
      jest.mocked(getContextForAgendaJobByOrgId).mockResolvedValue({
        models: {
          dags: {
            getActiveById: async () => ({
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
                  targetId: "dfnd_1",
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
    ) => {
      jest
        .mocked(dangerousFindSnapshotStatusesByIds)
        .mockResolvedValue([
          snapshot({ id: "snp_main", status: "success" }),
          snapshot({ id: "snp_a", ...breakdown }),
        ]);
      jest
        .mocked(DimensionFindingsModel.dangerousFindCompletionByIds)
        .mockResolvedValue([{ id: "dfnd_1", completedAt }]);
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

    it("waits while a snapshot is still running", async () => {
      mockStates({ status: "running", runStarted: new Date() }, null);

      await tick();

      expect(markComplete).not.toHaveBeenCalled();
      expect(markDone).not.toHaveBeenCalled();
    });

    it("closes the DAG once the findings are complete", async () => {
      mockStates({ status: "error", error: "Query timed out" }, new Date());

      await tick();

      expect(markComplete).not.toHaveBeenCalled();
      expect(markDone).toHaveBeenCalledWith(
        expect.objectContaining({ id: "dag_1" }),
      );
    });

    it("completes the findings of an expired DAG before closing it", async () => {
      mockDag(new Date(0));
      mockStates({ status: "running", runStarted: new Date() }, null);

      await tick();

      expect(markComplete).toHaveBeenCalledWith("dfnd_1");
      expect(markDone).toHaveBeenCalledWith(
        expect.objectContaining({ id: "dag_1" }),
      );
    });
  });

  describe("retrying a failed node", () => {
    const reserveRetry = jest.fn();
    const endRetryReservation = jest.fn();
    const retry = {
      id: "snp_retry",
      dateCreated: now,
    } as ExperimentSnapshotInterface;
    const msUntilScheduled = () =>
      (schedule.mock.calls[0][0] as Date).getTime() - Date.now();

    beforeEach(() => {
      jest.mocked(getContextForAgendaJobByOrgId).mockResolvedValue({
        models: {
          dags: {
            getActiveById: async () => ({
              id: "dag_1",
              organization: "org_1",
              status: "active",
              dateCreated: new Date(),
              dateUpdated: new Date(0),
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
            reserveRetry,
            endRetryReservation,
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
      reserveRetry.mockResolvedValue(false);

      await tick();

      expect(reserveRetry).toHaveBeenCalledWith(
        "dag_1",
        expect.objectContaining({ id: "a", targetId: "snp_a" }),
        "snp_retry",
      );
      expect(createExperimentSnapshotModel).not.toHaveBeenCalled();
    });

    it("repoints the node at the retry before storing it", async () => {
      reserveRetry.mockResolvedValue(true);
      endRetryReservation.mockResolvedValue(true);

      await tick();

      expect(createExperimentSnapshotModel).toHaveBeenCalledWith({
        context: expect.anything(),
        data: retry,
      });
      expect(reserveRetry.mock.invocationCallOrder[0]).toBeLessThan(
        jest.mocked(createExperimentSnapshotModel).mock.invocationCallOrder[0],
      );
    });

    it("keeps the retry when the DAG is still active once it is stored", async () => {
      reserveRetry.mockResolvedValue(true);
      endRetryReservation.mockResolvedValue(true);

      await tick();

      expect(endRetryReservation).toHaveBeenCalledWith(
        "dag_1",
        "a",
        "snp_retry",
      );
      expect(
        jest.mocked(createExperimentSnapshotModel).mock.invocationCallOrder[0],
      ).toBeLessThan(endRetryReservation.mock.invocationCallOrder[0]);
      expect(deleteQueuedSnapshots).not.toHaveBeenCalled();
    });

    it("queues a tick of its own when the first retry becomes eligible", async () => {
      reserveRetry.mockResolvedValue(true);
      endRetryReservation.mockResolvedValue(true);

      await tick();

      expect(create).toHaveBeenCalledWith("runDagTick", {
        organization: "org_1",
        dagId: "dag_1",
      });
      expect(unique).not.toHaveBeenCalled();
      expect(save).toHaveBeenCalledTimes(1);
      expect(schedule).toHaveBeenCalledWith(new Date(now.getTime() + 10_000));
    });

    it("deletes the retry when the DAG was closed before it was stored", async () => {
      reserveRetry.mockResolvedValue(true);
      endRetryReservation.mockResolvedValue(false);

      await tick();

      expect(deleteQueuedSnapshots).toHaveBeenCalledWith(expect.anything(), {
        ids: ["snp_retry"],
      });
      expect(create).not.toHaveBeenCalled();
    });

    it("keeps a retry that another tick stored first", async () => {
      reserveRetry.mockResolvedValue(true);
      endRetryReservation.mockResolvedValue(true);
      jest
        .mocked(createExperimentSnapshotModel)
        .mockRejectedValueOnce(
          Object.assign(new Error("Duplicate key"), { code: 11000 }),
        );

      await tick();

      expect(endRetryReservation).toHaveBeenCalledWith(
        "dag_1",
        "a",
        "snp_retry",
      );
      expect(deleteQueuedSnapshots).not.toHaveBeenCalled();
    });

    describe("that a tick reserved and did not store", () => {
      beforeEach(() => {
        jest.mocked(getContextForAgendaJobByOrgId).mockResolvedValue({
          models: {
            dags: {
              getActiveById: async () => ({
                id: "dag_1",
                organization: "org_1",
                status: "active",
                dateCreated: new Date(),
                nodes: [
                  {
                    id: "a",
                    dependsOn: [],
                    type: "experiment-snapshot",
                    targetId: "snp_reserved",
                    previousTargetIds: ["snp_a"],
                    maxAttempts: 3,
                    retryPending: true,
                  },
                ],
              }),
              markDone,
              reserveRetry,
              endRetryReservation,
            },
          },
        } as unknown as Awaited<
          ReturnType<typeof getContextForAgendaJobByOrgId>
        >);
        jest.mocked(dangerousFindSnapshotStatusesByIds).mockResolvedValue([]);
        endRetryReservation.mockResolvedValue(true);
      });

      it("stores it from the failed attempt under the reserved ID", async () => {
        await tick();

        expect(findSnapshotsByIds).toHaveBeenCalledWith(expect.anything(), [
          "snp_a",
        ]);
        expect(reserveRetry).not.toHaveBeenCalled();
        expect(createExperimentSnapshotModel).toHaveBeenCalledWith(
          expect.objectContaining({
            data: expect.objectContaining({ id: "snp_reserved" }),
          }),
        );
        expect(endRetryReservation).toHaveBeenCalledWith(
          "dag_1",
          "a",
          "snp_reserved",
        );
        expect(markDone).not.toHaveBeenCalled();
        expect(save).toHaveBeenCalledTimes(1);
        expect(schedule).toHaveBeenCalledWith(new Date(now.getTime() + 10_000));
      });

      it("ends the reservation when the failed attempt is gone", async () => {
        jest.mocked(findSnapshotsByIds).mockResolvedValue([]);

        await tick();

        expect(createExperimentSnapshotModel).not.toHaveBeenCalled();
        expect(endRetryReservation).toHaveBeenCalledWith(
          "dag_1",
          "a",
          "snp_reserved",
        );
        expect(save).toHaveBeenCalledTimes(1);
        expect(msUntilScheduled()).toBeLessThanOrEqual(0);
      });
    });
  });

  describe("starting a queued node", () => {
    beforeEach(() => {
      jest.mocked(getContextForAgendaJobByOrgId).mockResolvedValue({
        models: {
          dags: {
            getActiveById: async () => ({
              id: "dag_1",
              organization: "org_1",
              status: "active",
              dateCreated: new Date(),
              dateUpdated: new Date(0),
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

    describe("whose retry reservation was left behind", () => {
      const endRetryReservation = jest.fn();

      beforeEach(() => {
        jest.mocked(getContextForAgendaJobByOrgId).mockResolvedValue({
          models: {
            dags: {
              getActiveById: async () => ({
                id: "dag_1",
                organization: "org_1",
                status: "active",
                dateCreated: new Date(),
                nodes: [
                  {
                    id: "a",
                    dependsOn: [],
                    type: "experiment-snapshot",
                    targetId: "snp_a",
                    previousTargetIds: ["snp_failed"],
                    maxAttempts: 3,
                    retryPending: true,
                  },
                ],
              }),
              markDone,
              endRetryReservation,
            },
          },
        } as unknown as Awaited<
          ReturnType<typeof getContextForAgendaJobByOrgId>
        >);
        jest
          .mocked(dangerousFindSnapshotStatusesByIds)
          .mockResolvedValue([
            snapshot({ id: "snp_a", status: "queued", runStarted: null }),
          ]);
        jest.mocked(startQueuedBreakdown).mockResolvedValue({
          waitForResults: () => new Promise(() => {}),
        } as Awaited<ReturnType<typeof startQueuedBreakdown>>);
      });

      it("ends the reservation before starting the run", async () => {
        endRetryReservation.mockResolvedValue(true);

        await tick();

        expect(endRetryReservation).toHaveBeenCalledWith("dag_1", "a", "snp_a");
        expect(endRetryReservation.mock.invocationCallOrder[0]).toBeLessThan(
          jest.mocked(startQueuedBreakdown).mock.invocationCallOrder[0],
        );
      });

      it("starts nothing when the DAG was closed meanwhile", async () => {
        endRetryReservation.mockResolvedValue(false);

        await tick();

        expect(startQueuedBreakdown).not.toHaveBeenCalled();
      });
    });

    it("rechecks the queued snapshot in ten seconds when the lock is refused", async () => {
      const before = Date.now();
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
      expect(save).toHaveBeenCalledTimes(1);
      const [runAt] = schedule.mock.calls[0];
      expect(runAt.getTime()).toBeGreaterThanOrEqual(before + 10_000);
      expect(runAt.getTime()).toBeLessThanOrEqual(Date.now() + 10_000);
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

    it.each([true, false])(
      "wakes the DAG after a start failure (snapshot still queued: %s)",
      async (stillQueued) => {
        jest.mocked(errorQueuedSnapshot).mockResolvedValue(stillQueued);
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
        expect(save).toHaveBeenCalledTimes(1);
      },
    );

    describe("once the run it started is over", () => {
      const settled = () => new Promise((resolve) => setImmediate(resolve));

      const startRunThatEnds = (waitForResults: () => Promise<void>) =>
        jest.mocked(startQueuedBreakdown).mockResolvedValue({
          waitForResults,
        } as Awaited<ReturnType<typeof startQueuedBreakdown>>);

      it("queues no tick while the run is in progress", async () => {
        startRunThatEnds(() => new Promise(() => {}));

        await tick();
        await settled();

        expect(create).not.toHaveBeenCalled();
      });

      it("queues a tick of its own, which a running tick cannot absorb", async () => {
        startRunThatEnds(async () => {});

        await tick();
        await settled();

        expect(create).toHaveBeenCalledWith("runDagTick", {
          organization: "org_1",
          dagId: "dag_1",
        });
        expect(unique).not.toHaveBeenCalled();
        expect(save).toHaveBeenCalledTimes(1);
      });

      it("queues a tick after a run that failed", async () => {
        startRunThatEnds(async () => {
          throw new Error("Query failed");
        });

        await tick();
        await settled();

        expect(save).toHaveBeenCalledTimes(1);
      });
    });
  });
});
