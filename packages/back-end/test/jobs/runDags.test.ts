import { DagInterface, DagNode } from "shared/validators";
import { ExperimentInterface } from "shared/types/experiment";
import { ExperimentSnapshotInterface } from "shared/types/experiment-snapshot";
import {
  getActions,
  getExperimentSignalsNodeState,
  getExperimentSnapshotNodeState,
  runDagTick,
  sweepDags,
} from "back-end/src/jobs/runDags";
import { DagModel } from "back-end/src/models/DagModel";
import { getExperimentById } from "back-end/src/models/ExperimentModel";
import { DagNodeState } from "back-end/src/services/dags";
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
  it("reads a deleted snapshot as missing", () => {
    expect(getExperimentSnapshotNodeState(undefined, now)).toEqual({
      status: "missing",
    });
  });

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

describe("getExperimentSignalsNodeState", () => {
  it("reads a deleted document as missing and any failure as retryable", () => {
    expect(getExperimentSignalsNodeState(undefined)).toEqual({
      status: "missing",
    });
    expect(getExperimentSignalsNodeState("queued")).toEqual({
      status: "queued",
    });
    expect(getExperimentSignalsNodeState("success")).toEqual({
      status: "success",
    });
    expect(getExperimentSignalsNodeState("error")).toEqual({
      status: "error",
      retryable: true,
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
  const states = new Map<string, DagNodeState>([
    ["snp_main", { status: "success" }],
    ["snp_a", { status: "queued" }],
  ]);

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
