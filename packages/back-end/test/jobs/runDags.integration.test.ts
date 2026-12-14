import { clearCache } from "@growthbook/growthbook";
import type { Job } from "agenda";
import mongoose from "mongoose";
import {
  DEFAULT_DIMENSION_FINDINGS_SETTINGS,
  getPendingDimensionFindingsEntry,
} from "shared/enterprise";
import {
  COLLECTION_NAME,
  DimensionFindingsModel,
} from "back-end/src/enterprise/models/DimensionFindingsModel";
import { runDagTick } from "back-end/src/jobs/runDags";
import {
  createExperimentSnapshotModel,
  dangerousFindSnapshotStatusesByIds,
} from "back-end/src/models/ExperimentSnapshotModel";
import { createOrganization } from "back-end/src/models/OrganizationModel";
import { RUN_DAG_TICK } from "back-end/src/services/dagTicks";
import { destroyGrowthBookClient } from "back-end/src/services/growthbook";
import { getContextForAgendaJobByOrgId } from "back-end/src/services/organizations";
import { getAgendaInstance } from "back-end/src/services/queueing";
import { snapshotFactory } from "back-end/test/factories/Snapshot.factory";
import {
  connectTestMongo,
  disconnectTestMongo,
} from "back-end/test/test-helpers";

beforeAll(connectTestMongo, 60000);
afterAll(async () => {
  destroyGrowthBookClient();
  await clearCache();
  await disconnectTestMongo();
});

it("recovers a reserved retry after a worker crash and waits before starting it", async () => {
  const { id: organization } = await createOrganization({
    email: "dag@example.test",
    userId: "user_1",
    name: "DAG retries",
  });
  const context = await getContextForAgendaJobByOrgId(organization);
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
  await mongoose.connection.collection(COLLECTION_NAME).insertOne({
    id: findingsId,
    organization,
    experiment: failed.experiment,
    phase: failed.phase,
    snapshotId: failed.id,
    dateCreated: new Date(),
    dateUpdated: new Date(),
    completedAt: null,
    settings: DEFAULT_DIMENSION_FINDINGS_SETTINGS,
    dimensions: { country: getPendingDimensionFindingsEntry() },
  });
  const dags = context.models.dags;
  const dag = await dags.create({
    status: "active",
    nodes: [
      {
        id: "main",
        type: "experiment-snapshot",
        targetId: failed.id,
        dependsOn: [],
        previousTargetIds: [],
        maxAttempts: 3,
      },
      {
        id: "country",
        type: "experiment-snapshot",
        targetId: dependent.id,
        dependsOn: ["main"],
        previousTargetIds: [],
        maxAttempts: 1,
      },
      {
        id: "cleanup",
        type: "dimension-findings-cleanup",
        targetId: findingsId,
        dependsOn: ["main", "country"],
        startsWhenDependencies: "finished",
        previousTargetIds: [],
        maxAttempts: 1,
      },
    ],
  });

  // The worker died between reserving the retry and inserting its snapshot.
  const retryId = "snp_retry";
  expect(await dags.reserveRetry(dag.id, dag.nodes[0], retryId)).toBe(true);

  const agenda = getAgendaInstance();
  const data = { organization, dagId: dag.id };
  const job = agenda.create(RUN_DAG_TICK, data) as Job<typeof data>;
  for (let i = 0; i < 2; i++) {
    await runDagTick(job);
    const current = await dags.getById(dag.id);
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
    expect(wakeups[0].attrs.nextRunAt?.getTime()).toBeGreaterThan(Date.now());
  }
});
