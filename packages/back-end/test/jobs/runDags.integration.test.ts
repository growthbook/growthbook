import { DagNode } from "shared/validators";
import { runDagTick } from "back-end/src/jobs/runDags";
import { COLLECTION_NAME } from "back-end/src/models/DagModel";
import {
  createExperimentSnapshotModel,
  findSnapshotsByIds,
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
afterAll(disconnectTestMongo);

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
