import { ObjectId } from "mongodb";
import mongoose from "mongoose";
import { clearCache } from "@growthbook/growthbook";
import {
  DEFAULT_DIMENSION_FINDINGS_SETTINGS,
  getPendingDimensionFindingsEntry,
} from "shared/enterprise";
import { DagNode } from "shared/validators";
import { DimensionFindingsModel } from "back-end/src/enterprise/models/DimensionFindingsModel";
import { experimentSnapshotDagNodeHandler } from "back-end/src/services/experimentSnapshotDagNode";
import { retryDagNode } from "back-end/src/services/dagRetries";
import { SNAPSHOT_CANCELLED_ERROR } from "back-end/src/services/snapshotCancellation";
import { ExperimentIncrementalRefreshExploratoryQueryRunner } from "back-end/src/queryRunners/ExperimentIncrementalRefreshExploratoryQueryRunner";
import { encryptParams } from "back-end/src/services/datasource";
import { queueDagTick, RUN_DAG_TICK } from "back-end/src/services/dagTicks";
import { destroyGrowthBookClient } from "back-end/src/services/growthbook";
import { getAgendaInstance } from "back-end/src/services/queueing";
import { runDagTick, sweepDags } from "back-end/src/jobs/runDags";
import { COLLECTION_NAME } from "back-end/src/models/DagModel";
import {
  createExperimentSnapshotModel,
  deleteQueuedSnapshots,
  errorSnapshotIfStillRunning,
  findSnapshotsByIds,
  dangerousFindSnapshotStatusesByIds,
  startQueuedSnapshot,
} from "back-end/src/models/ExperimentSnapshotModel";
import { getContextForAgendaJobByOrgId } from "back-end/src/services/organizations";
import { getCollection } from "back-end/src/util/mongo.util";
import { findAgendaJobs } from "back-end/test/agenda-helpers";
import { snapshotFactory } from "back-end/test/factories/Snapshot.factory";
import {
  connectTestMongo,
  disconnectTestMongo,
} from "back-end/test/test-helpers";
import type { ApiReqContext } from "back-end/types/api";

const organization = "org_1";
let context: ApiReqContext;

beforeAll(async () => {
  await connectTestMongo();
  await mongoose.model("ExperimentSnapshot").init();
  await getCollection("organizations").insertOne({
    id: organization,
    name: "Org",
    ownerEmail: "",
    url: "",
    dateCreated: new Date(),
    members: [],
    invites: [],
    settings: {},
  });
  context = await getContextForAgendaJobByOrgId(organization);
}, 60000);
afterAll(async () => {
  destroyGrowthBookClient();
  await clearCache();
  await disconnectTestMongo();
});

function snapshotNode(
  id: string,
  targetId: string,
  dependsOn: string[] = [],
): DagNode {
  return {
    id,
    targetId,
    dependsOn,
    type: "experiment-snapshot",
    previousTargetIds: [],
    maxAttempts: 1,
  };
}

function cleanupNode(targetId: string): DagNode {
  return {
    id: "cleanup",
    type: "dimension-findings-cleanup",
    dependsOn: ["main"],
    startsWhenDependencies: "finished",
    targetId,
    previousTargetIds: [],
    maxAttempts: 1,
  };
}

async function tick(dagId: string) {
  await runDagTick({
    attrs: { data: { organization, dagId } },
  } as Parameters<typeof runDagTick>[0]);
  return context.models.dags.getById(dagId);
}

async function createExperimentWithDatasource(experiment: string) {
  const datasource = `ds_${experiment}`;
  await getCollection("datasources").insertOne({
    id: datasource,
    organization,
    name: "Warehouse",
    type: "postgres",
    params: encryptParams({}),
    settings: {},
    projects: [],
  });
  await getCollection("experiments").insertOne({
    id: experiment,
    organization,
    datasource,
    variations: [],
    tags: [],
    phases: [],
  });
  return datasource;
}

async function createBreakdownDag(status: "queued" | "success") {
  const snapshot = await createExperimentSnapshotModel({
    context,
    data: snapshotFactory.build({
      organization,
      status,
      runnerKind: "incremental-exploratory",
    }),
  });
  // An accidental start must error on the missing datasource instead of
  // deleting the snapshot because its experiment or runner is missing.
  await getCollection("experiments").insertOne({
    id: snapshot.experiment,
    organization,
    datasource: snapshot.settings.datasourceId,
    variations: [],
    phases: [],
  });
  const dag = await context.models.dags.create({
    status: "active",
    nodes: [
      snapshotNode("main", "snp_missing"),
      snapshotNode("a", snapshot.id, ["main"]),
    ],
  });
  return { dag, snapshot };
}

it.each([
  { title: "reuses a tick that is waiting", lockedAt: null, expected: 1 },
  {
    title: "queues a tick while another is running",
    lockedAt: new Date(),
    expected: 2,
  },
])("sweep $title", async ({ lockedAt, expected }) => {
  const { dag } = await createBreakdownDag("queued");
  const ticks = { name: RUN_DAG_TICK, "data.dagId": dag.id };
  await queueDagTick(organization, dag.id);
  await getCollection("agendaJobs").updateOne(ticks, { $set: { lockedAt } });

  await sweepDags();
  await sweepDags();

  expect(await findAgendaJobs(ticks)).toHaveLength(expected);
});

it("lets only one of two workers claim a queued breakdown", async () => {
  const { snapshot } = await createBreakdownDag("queued");

  const claims = await Promise.all([
    startQueuedSnapshot(context, snapshot.id),
    startQueuedSnapshot(context, snapshot.id),
  ]);

  expect(claims.filter(Boolean)).toMatchObject([
    { id: snapshot.id, status: "running" },
  ]);
});

it("clears only the queued snapshots of the given experiment and phase", async () => {
  const create = (
    experiment: string,
    phase: number,
    status: "queued" | "running" | "success" | "error",
  ) =>
    createExperimentSnapshotModel({
      context,
      data: snapshotFactory.build({ organization, experiment, phase, status }),
    });
  const queued = await create("exp_clear", 1, "queued");
  const kept = [
    await create("exp_clear", 1, "running"),
    await create("exp_clear", 1, "success"),
    await create("exp_clear", 1, "error"),
    await create("exp_clear", 0, "queued"),
    await create("exp_other", 1, "queued"),
  ].map(({ id }) => id);

  await deleteQueuedSnapshots(context, { experiment: "exp_clear", phase: 1 });

  const remaining = await findSnapshotsByIds(context, [queued.id, ...kept]);
  expect(remaining.map(({ id }) => id).sort()).toEqual(kept.sort());
});

describe("runDagTick with stored targets", () => {
  it("shares a pending wakeup across blocked breakdowns without spending attempts", async () => {
    const experiment = "exp_locked";
    const datasource = await createExperimentWithDatasource(experiment);
    await context.models.incrementalRefresh.acquireLock({
      experimentId: experiment,
      phase: 0,
      snapshotId: "snp_writer",
      legacyExperimentSettingsHash: "hash",
    });
    const nodes: DagNode[] = [];
    for (const dimension of ["country", "device"]) {
      const snapshot = await createExperimentSnapshotModel({
        context,
        data: snapshotFactory.build({
          organization,
          experiment,
          dimension,
          status: "queued",
          runnerKind: "incremental-exploratory",
          settings: { datasourceId: datasource },
        }),
      });
      nodes.push(snapshotNode(dimension, snapshot.id));
    }
    const dag = await context.models.dags.create({ status: "active", nodes });
    const pending = () =>
      findAgendaJobs({
        name: RUN_DAG_TICK,
        "data.dagId": dag.id,
        nextRunAt: { $ne: null },
      });

    const before = Date.now();
    await tick(dag.id);
    const jobs = await pending();
    expect(jobs).toHaveLength(1);
    const runAt = jobs[0].attrs.nextRunAt;
    expect(runAt?.getTime()).toBeGreaterThanOrEqual(before + 10_000);
    expect(runAt?.getTime()).toBeLessThanOrEqual(Date.now() + 10_000);

    expect(await tick(dag.id)).toMatchObject({ status: "active", nodes });
    expect((await pending()).map((job) => job.attrs.nextRunAt)).toEqual([
      runAt,
    ]);

    getAgendaInstance().define(RUN_DAG_TICK, runDagTick);
    await jobs[0].run();
    const next = await pending();
    expect(next).toHaveLength(1);
    expect(next[0].attrs._id).not.toEqual(jobs[0].attrs._id);

    // The sweep gives a tick that is still running a due date again.
    await getCollection("agendaJobs").updateOne(
      { _id: new ObjectId(next[0].attrs._id) },
      { $set: { lockedAt: new Date(), nextRunAt: new Date() } },
    );
    await tick(dag.id);
    expect(await pending()).toHaveLength(2);
    expect(
      await dangerousFindSnapshotStatusesByIds(
        nodes.map((node) => node.targetId),
      ),
    ).toMatchObject([{ status: "queued" }, { status: "queued" }]);
  });

  it("drops a queued breakdown when its parent snapshot is missing", async () => {
    const { dag, snapshot } = await createBreakdownDag("queued");

    await tick(dag.id);

    expect(await findSnapshotsByIds(context, [snapshot.id])).toEqual([]);
  });

  it.each(["queued", "success"] as const)(
    "leaves a %s breakdown and its DAG alone when its parent type is unknown",
    async (status) => {
      const { dag, snapshot } = await createBreakdownDag(status);
      // A newer writer can reuse a snapshot ID for a different target type.
      await getCollection(COLLECTION_NAME).updateOne(
        { id: dag.id },
        {
          $set: {
            "nodes.0.type": "from-a-newer-version",
            "nodes.0.targetId": snapshot.id,
          },
        },
      );

      expect(await tick(dag.id)).toMatchObject({ status: "active" });
      expect(await findSnapshotsByIds(context, [snapshot.id])).toMatchObject([
        { status },
      ]);
    },
  );

  it("keeps a running snapshot separate from completed findings with the same ID", async () => {
    const data = snapshotFactory.build({
      organization,
      status: "running",
      runStarted: new Date(),
    });
    await createExperimentSnapshotModel({ context, data });
    await context.models.dimensionFindings.dangerousCreateBypassPermission({
      id: data.id,
      experiment: data.experiment,
      phase: data.phase,
      snapshotId: data.id,
      completedAt: new Date(),
      settings: { fdrHigh: 0.01, fdrSome: 0.05 },
      dimensions: {},
    });
    const dag = await context.models.dags.create({
      status: "active",
      nodes: [snapshotNode("main", data.id), cleanupNode(data.id)],
    });

    expect(await tick(dag.id)).toMatchObject({ status: "active" });
  });

  it("queues a closing tick when findings cleanup finishes without a runner", async () => {
    const snapshot = await createExperimentSnapshotModel({
      context,
      data: snapshotFactory.build({ organization, status: "success" }),
    });
    const findings =
      await context.models.dimensionFindings.dangerousCreateBypassPermission({
        experiment: snapshot.experiment,
        phase: snapshot.phase,
        snapshotId: snapshot.id,
        completedAt: null,
        settings: DEFAULT_DIMENSION_FINDINGS_SETTINGS,
        dimensions: {},
      });
    const dag = await context.models.dags.create({
      status: "active",
      nodes: [snapshotNode("main", snapshot.id), cleanupNode(findings.id)],
    });
    await tick(dag.id);
    const wakeups = await findAgendaJobs({
      name: RUN_DAG_TICK,
      "data.dagId": dag.id,
    });
    expect(wakeups).toHaveLength(1);
    expect(wakeups[0].attrs.nextRunAt?.getTime()).toBeLessThanOrEqual(
      Date.now(),
    );
    await runDagTick(wakeups[0] as Parameters<typeof runDagTick>[0]);
    expect(await context.models.dags.getById(dag.id)).toMatchObject({
      status: "done",
    });
  });

  it("closes the DAG when the snapshot succeeded and its findings are missing", async () => {
    const snapshot = await createExperimentSnapshotModel({
      context,
      data: snapshotFactory.build({ organization, status: "success" }),
    });
    const dag = await context.models.dags.create({
      status: "active",
      nodes: [snapshotNode("main", snapshot.id), cleanupNode("dfnd_missing")],
    });

    expect(await tick(dag.id)).toMatchObject({ status: "done" });
  });
});

it.each([
  [1, 10_000],
  [2, 30_000],
  [3, 45_000],
  [4, 45_000],
])(
  "schedules retry %i for %i ms after creation",
  async (retryNumber, delay) => {
    const failed = await createExperimentSnapshotModel({
      context,
      data: snapshotFactory.build({
        organization,
        status: "error",
        error: "Timeout",
      }),
    });
    const dag = await context.models.dags.create({
      status: "active",
      nodes: [
        {
          ...snapshotNode("a", failed.id),
          previousTargetIds: Array.from(
            { length: retryNumber - 1 },
            (_, i) => `snp_prior_${i}`,
          ),
          maxAttempts: 5,
        },
      ],
    });

    const current = await tick(dag.id);
    if (!current) throw new Error("Missing DAG after retry");
    const [retry] = await findSnapshotsByIds(context, [
      current.nodes[0].targetId,
    ]);
    const wakeups = await findAgendaJobs({
      name: RUN_DAG_TICK,
      "data.dagId": dag.id,
    });
    expect(wakeups).toHaveLength(1);
    expect(wakeups[0].attrs.nextRunAt).toEqual(
      new Date(retry.dateCreated.getTime() + delay),
    );
  },
);

it("keeps the original deadline when two workers recover the same retry", async () => {
  const failed = await createExperimentSnapshotModel({
    context,
    data: snapshotFactory.build({
      organization,
      status: "error",
      error: "Timeout",
    }),
  });
  const retry = snapshotFactory.build({
    organization,
    experiment: failed.experiment,
    status: "queued",
    retryOf: failed.id,
    dateCreated: new Date(Date.now() - 5_000),
  });
  const dag = await context.models.dags.create({
    status: "active",
    nodes: [
      {
        ...snapshotNode("a", retry.id),
        previousTargetIds: ["snp_original", failed.id],
        retryPending: true,
        maxAttempts: 3,
      },
    ],
  });
  // The first worker inserts after the second has already read the reservation.
  await createExperimentSnapshotModel({ context, data: retry });
  const result = await retryDagNode({
    context,
    dag,
    node: dag.nodes[0],
    handler: experimentSnapshotDagNodeHandler,
  });
  expect(result).toEqual({
    deferredUntil: new Date(retry.dateCreated.getTime() + 30_000),
  });
});

it("recovers a reserved retry after a worker crash and waits before starting it", async () => {
  const failed = snapshotFactory.build({
    organization,
    status: "error",
    error: "Warehouse unavailable",
  });
  const dependent = snapshotFactory.build({
    organization,
    experiment: failed.experiment,
    status: "queued",
    dimension: "country",
  });
  await createExperimentSnapshotModel({ context, data: failed });
  await createExperimentSnapshotModel({ context, data: dependent });
  const findingsId = "dfnd_1";
  await context.models.dimensionFindings.dangerousCreateBypassPermission({
    id: findingsId,
    experiment: failed.experiment,
    phase: failed.phase,
    snapshotId: failed.id,
    completedAt: null,
    settings: DEFAULT_DIMENSION_FINDINGS_SETTINGS,
    dimensions: { country: getPendingDimensionFindingsEntry() },
  });
  const dags = context.models.dags;
  const dag = await dags.create({
    status: "active",
    nodes: [
      { ...snapshotNode("main", failed.id), maxAttempts: 3 },
      snapshotNode("country", dependent.id, ["main"]),
      { ...cleanupNode(findingsId), dependsOn: ["main", "country"] },
    ],
  });
  // The worker died between reserving the retry and inserting its snapshot.
  const retryId = "snp_retry";
  expect(await dags.reserveRetry(dag.id, dag.nodes[0], retryId)).toBe(true);

  const data = { organization, dagId: dag.id };

  for (let i = 0; i < 2; i++) {
    const current = await tick(dag.id);
    expect(current?.status).toBe("active");
    expect(current?.nodes[0]).toEqual({
      ...dag.nodes[0],
      targetId: retryId,
      previousTargetIds: [failed.id],
    });
    expect(await dangerousFindSnapshotStatusesByIds([retryId])).toMatchObject([
      { id: retryId, status: "queued" },
    ]);
    expect(
      await dangerousFindSnapshotStatusesByIds([dependent.id]),
    ).toMatchObject([{ id: dependent.id, status: "queued" }]);
    expect(
      await DimensionFindingsModel.dangerousFindCompletionByIds([findingsId]),
    ).toEqual([{ id: findingsId, completedAt: null }]);

    const wakeups = await findAgendaJobs({
      name: RUN_DAG_TICK,
      "data.dagId": dag.id,
    });
    expect(wakeups).toHaveLength(1);
    expect(wakeups[0].attrs.data).toEqual(data);
    const [retry] = await findSnapshotsByIds(context, [retryId]);
    expect(wakeups[0].attrs.nextRunAt).toEqual(
      new Date(retry.dateCreated.getTime() + 10_000),
    );
  }
});

it("spends no further attempt on a retry cancelled while its start was failing", async () => {
  const experiment = "exp_cancelled";
  const datasourceId = await createExperimentWithDatasource(experiment);
  const source = await createExperimentSnapshotModel({
    context,
    data: snapshotFactory.build({
      organization,
      experiment,
      status: "success",
      runnerKind: "incremental-full",
    }),
  });
  await context.models.incrementalRefresh.acquireLock({
    experimentId: experiment,
    phase: 0,
    snapshotId: source.id,
    legacyExperimentSettingsHash: "hash",
  });
  await getCollection("incrementalrefresh").updateOne(
    { experimentId: experiment },
    { $set: { materializedBySnapshotId: source.id } },
  );
  await context.models.incrementalRefresh.releaseLock(experiment, source.id);
  const retry = await createExperimentSnapshotModel({
    context,
    data: snapshotFactory.build({
      organization,
      experiment,
      status: "queued",
      type: "exploratory",
      dimension: "country",
      runnerKind: "incremental-exploratory",
      settings: { datasourceId },
      sourceSnapshotId: source.id,
      retryOf: "snp_failed",
      dateCreated: new Date(Date.now() - 60_000),
    }),
  });
  const node = {
    ...snapshotNode("country", retry.id),
    previousTargetIds: ["snp_failed"],
    maxAttempts: 3,
  };
  const dag = await context.models.dags.create({
    status: "active",
    nodes: [node],
  });
  const startAnalysis = jest
    .spyOn(
      ExperimentIncrementalRefreshExploratoryQueryRunner.prototype,
      "startAnalysis",
    )
    .mockImplementation(async () => {
      await errorSnapshotIfStillRunning(
        context,
        retry.id,
        { error: SNAPSHOT_CANCELLED_ERROR },
        "cancelled",
        { concludedBy: "cancel" },
      );
      throw new Error("Could not plan the queries");
    });

  await tick(dag.id);
  expect(startAnalysis).toHaveBeenCalledTimes(1);
  startAnalysis.mockRestore();

  expect(await findSnapshotsByIds(context, [retry.id])).toMatchObject([
    { status: "error", error: SNAPSHOT_CANCELLED_ERROR },
  ]);
  expect(await tick(dag.id)).toMatchObject({ status: "done", nodes: [node] });
});
