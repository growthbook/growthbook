import mongoose from "mongoose";
import { DagInterface, DagNode } from "shared/validators";
import {
  connectTestMongo,
  disconnectTestMongo,
} from "back-end/test/test-helpers";
import { runDagTick, sweepDags } from "back-end/src/jobs/runDags";
import { waitForIndexes } from "back-end/src/models/BaseModel";
import type { Context } from "back-end/src/models/BaseModel";
import {
  DagModel,
  COLLECTION_NAME as DAGS,
} from "back-end/src/models/DagModel";
import {
  ExperimentSignalsModel,
  COLLECTION_NAME as SIGNALS,
} from "back-end/src/models/ExperimentSignalsModel";
import {
  dangerousFindSnapshotStatusesByIds,
  SnapshotRunStatus,
} from "back-end/src/models/ExperimentSnapshotModel";
import { computeSignals } from "back-end/src/services/experimentSignals";
import { getContextForAgendaJobByOrgId } from "back-end/src/services/organizations";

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

jest.mock("back-end/src/models/ExperimentSnapshotModel", () => ({
  dangerousDeleteQueuedSnapshotsByIds: jest.fn(),
  dangerousFindSnapshotStatusesByIds: jest.fn(),
  deleteQueuedSnapshots: jest.fn(),
}));

jest.mock("back-end/src/services/experimentSignals", () => ({
  computeSignals: jest.fn(
    jest.requireActual("back-end/src/services/experimentSignals")
      .computeSignals,
  ),
}));

const context = {
  org: { id: "org_1" },
  populateForeignRefs: jest.fn().mockResolvedValue(undefined),
  foreignRefs: { experiment: new Map([["exp_1", { id: "exp_1" }]]) },
  permissions: { canReadSingleProjectResource: () => true },
  models: {},
} as unknown as Context;

describe("the experiment signals node of an update's DAG", () => {
  const dags = () => mongoose.connection.db!.collection(DAGS);
  const signals = () => mongoose.connection.db!.collection(SIGNALS);

  const node = (id: string, overrides: Partial<DagNode>): DagNode => ({
    id,
    dependsOn: ["main"],
    type: "experiment-snapshot",
    targetId: `snp_${id}`,
    previousTargetIds: [],
    maxAttempts: 1,
    ...overrides,
  });

  async function seed(dateCreated = new Date()) {
    const dag: DagInterface = {
      id: "dag_1",
      organization: "org_1",
      dateCreated,
      dateUpdated: dateCreated,
      status: "active",
      nodes: [
        node("main", { dependsOn: [] }),
        node("a", {}),
        node("b", {}),
        node("signals", {
          dependsOn: ["a", "b"],
          type: "experiment-signals",
          targetId: "sig_1",
          maxAttempts: 2,
          startWhen: "any-succeeded",
        }),
      ],
    };
    await dags().insertOne({ ...dag });
    await signals().insertOne({
      id: "sig_1",
      organization: "org_1",
      dateCreated,
      dateUpdated: dateCreated,
      experiment: "exp_1",
      phase: 0,
      snapshotId: "snp_main",
      status: "queued",
    });
  }

  const setBreakdowns = (a: SnapshotRunStatus["status"], b = a) =>
    jest.mocked(dangerousFindSnapshotStatusesByIds).mockResolvedValue(
      Object.entries({ main: "success" as const, a, b }).map(
        ([id, status]) => ({
          id: `snp_${id}`,
          status,
          error: status === "error" ? "Query timed out" : null,
          runStarted: new Date(),
          queryCount: 1,
        }),
      ),
    );

  const tick = () =>
    runDagTick({
      attrs: { data: { organization: "org_1", dagId: "dag_1" } },
    } as Parameters<typeof runDagTick>[0]);
  const ticks = async (count: number) => {
    for (let i = 0; i < count; i++) await tick();
  };

  const getSignals = () =>
    signals()
      .find({}, { projection: { _id: 0, id: 1, status: 1, error: 1 } })
      .toArray();
  const getDag = () => dags().findOne({ id: "dag_1" });

  beforeAll(async () => {
    await connectTestMongo();
  }, 60000);

  afterAll(async () => {
    await disconnectTestMongo();
  });

  beforeEach(async () => {
    jest.clearAllMocks();
    context.models = {
      dags: new DagModel(context),
      experimentSignals: new ExperimentSignalsModel(context),
    } as unknown as Context["models"];
    jest
      .mocked(getContextForAgendaJobByOrgId)
      .mockResolvedValue(
        context as unknown as Awaited<
          ReturnType<typeof getContextForAgendaJobByOrgId>
        >,
      );
    await waitForIndexes();
  });

  afterEach(async () => {
    await dags().deleteMany({});
    await signals().deleteMany({});
  });

  it("waits while a breakdown is still running", async () => {
    await seed();
    setBreakdowns("success", "running");

    await tick();

    expect(computeSignals).not.toHaveBeenCalled();
    expect(await getSignals()).toEqual([{ id: "sig_1", status: "queued" }]);
  });

  it("computes the signals once every breakdown succeeded, then closes the DAG", async () => {
    await seed();
    setBreakdowns("success");

    await ticks(2);

    expect(await getSignals()).toEqual([{ id: "sig_1", status: "success" }]);
    expect(await getDag()).toMatchObject({ status: "done" });
  });

  it("still computes the signals when one breakdown failed", async () => {
    await seed();
    setBreakdowns("success", "error");

    await ticks(2);

    expect(await getSignals()).toEqual([{ id: "sig_1", status: "success" }]);
    expect(await getDag()).toMatchObject({ status: "done" });
  });

  it("drops the node, with its document, when every breakdown failed", async () => {
    await seed();
    setBreakdowns("error");

    await ticks(2);

    expect(computeSignals).not.toHaveBeenCalled();
    expect(await getSignals()).toEqual([]);
    expect(await getDag()).toMatchObject({ status: "done" });
  });

  it("retries a failed computation once, on the same document", async () => {
    await seed();
    setBreakdowns("success");
    jest
      .mocked(computeSignals)
      .mockRejectedValueOnce(new Error("Could not load the breakdowns"));

    await tick();
    expect(await getSignals()).toEqual([
      { id: "sig_1", status: "error", error: "Could not load the breakdowns" },
    ]);

    await tick();
    expect(await getSignals()).toEqual([{ id: "sig_1", status: "queued" }]);
    expect((await getDag())?.nodes[3]).toMatchObject({
      targetId: "sig_1",
      previousTargetIds: ["sig_1"],
    });

    await ticks(2);
    expect(await getSignals()).toEqual([{ id: "sig_1", status: "success" }]);
    expect(await getDag()).toMatchObject({ status: "done" });
  });

  it("gives up after the second failed computation", async () => {
    await seed();
    setBreakdowns("success");
    jest.mocked(computeSignals).mockRejectedValue(new Error("Still failing"));

    await ticks(5);

    expect(computeSignals).toHaveBeenCalledTimes(2);
    expect(await getSignals()).toEqual([
      { id: "sig_1", status: "error", error: "Still failing" },
    ]);
    expect(await getDag()).toMatchObject({ status: "done" });
  });

  it("gives up on a document it cannot read, such as one of a deleted experiment", async () => {
    await seed();
    await signals().updateOne({}, { $set: { experiment: "exp_deleted" } });
    setBreakdowns("success");

    await ticks(5);

    expect(await getSignals()).toEqual([
      expect.objectContaining({ id: "sig_1", status: "error" }),
    ]);
    expect(await getDag()).toMatchObject({ status: "done" });
  });

  it("deletes a document still queued when the DAG is closed at 48 hours", async () => {
    await seed(new Date(Date.now() - 48.5 * 60 * 60 * 1000));
    setBreakdowns("running");

    await tick();

    expect(await getSignals()).toEqual([]);
    expect(await getDag()).toMatchObject({ status: "done" });
  });

  it("deletes a document still queued when the sweep closes a DAG without a tick", async () => {
    await seed(new Date(Date.now() - 49.5 * 60 * 60 * 1000));
    setBreakdowns("running");

    await sweepDags();

    expect(await getSignals()).toEqual([]);
    expect(await getDag()).toMatchObject({ status: "done" });
  });
});
