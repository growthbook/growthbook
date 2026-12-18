import { clearCache } from "@growthbook/growthbook";
import {
  DEFAULT_DIMENSION_FINDINGS_SETTINGS,
  getPendingDimensionFindingsEntry,
} from "shared/enterprise";
import { DagNode } from "shared/validators";
import { DimensionFindingsModel } from "back-end/src/enterprise/models/DimensionFindingsModel";
import { experimentSnapshotDagNodeHandler } from "back-end/src/services/experimentSnapshotDagNode";
import { encryptParams } from "back-end/src/services/datasource";
import { RUN_DAG_TICK } from "back-end/src/services/dagTicks";
import { destroyGrowthBookClient } from "back-end/src/services/growthbook";
import { getAgendaInstance } from "back-end/src/services/queueing";
import { runDagTick } from "back-end/src/jobs/runDags";
import { COLLECTION_NAME } from "back-end/src/models/DagModel";
import {
  createExperimentSnapshotModel,
  findSnapshotsByIds,
  dangerousFindSnapshotStatusesByIds,
} from "back-end/src/models/ExperimentSnapshotModel";
import { getContextForAgendaJobByOrgId } from "back-end/src/services/organizations";
import { getCollection } from "back-end/src/util/mongo.util";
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
});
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

describe("runDagTick with stored targets", () => {
  it("shares a pending wakeup across blocked breakdowns without spending attempts", async () => {
    const experiment = "exp_locked";
    const datasource = "ds_locked";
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
      phases: [],
    });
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
      getAgendaInstance().jobs({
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
    const wakeups = await getAgendaInstance().jobs({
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
    const wakeups = await getAgendaInstance().jobs({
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
  const result = await experimentSnapshotDagNodeHandler.actions.retry({
    context,
    dag,
    node: dag.nodes[0],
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

  const agenda = getAgendaInstance();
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

    const wakeups = await agenda.jobs({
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
