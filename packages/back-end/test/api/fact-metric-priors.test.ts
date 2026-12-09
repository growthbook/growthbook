import mongoose from "mongoose";
import request from "supertest";
import type { OrganizationInterface } from "shared/types/organization";
import { selectMetricPrior } from "shared/experiments";
import { ReqContextClass } from "back-end/src/services/context";
import { factTableFactory } from "back-end/test/factories/FactTable.factory";
import {
  getExperimentById,
  getPhasePriorDecisions,
  pinSnapshotPriors,
  updateExperiment,
} from "back-end/src/models/ExperimentModel";
import {
  asKey,
  keyDoc,
  org,
  EXP_ID,
  seedOrg,
  insertExperiment,
} from "./scheduledStart.fixture";
import { setupApp } from "./api.setup";

const { app, setReqContext } = setupApp();

it("publishes a fitted history, reads it back and only allows appending later versions", async () => {
  const date = new Date("2026-11-02");
  const org: OrganizationInterface = {
    id: "org_fitted_priors",
    name: "Fitted priors",
    url: "",
    ownerEmail: "owner@example.com",
    dateCreated: date,
    members: [],
    invites: [],
    settings: {},
  };
  const key = "test-key";
  setReqContext(
    new ReqContextClass({
      org,
      auditUser: { type: "api_key", apiKey: key },
      role: "admin",
      apiKey: key,
      apiKeyData: {
        id: "key_admin",
        key,
        organization: org.id,
        dateCreated: date,
        dateUpdated: date,
        secret: true,
        role: "admin",
        limitAccessByEnvironment: false,
        environments: [],
      },
    }),
  );
  const table = factTableFactory.build({
    organization: org.id,
    owner: "",
    columns: [
      {
        column: "value",
        name: "Value",
        description: "",
        numberFormat: "",
        datatype: "number",
        deleted: false,
        dateCreated: date,
        dateUpdated: date,
      },
    ],
  });
  await mongoose.connection.db!.collection("facttables").insertOne(table);
  await mongoose.connection.db!.collection("datasources").insertOne({
    id: table.datasource,
    organization: org.id,
    name: "Test",
    type: "postgres",
    projects: [],
    settings: {},
    params: "",
    dateCreated: date,
    dateUpdated: date,
  });
  const fit = {
    effectiveFrom: "2026-11-02",
    fitCutoff: "2026-11-01",
    components: [{ weight: 1, mean: 0, stddev: 0.02 }],
  };
  const customPrior = { type: "normalMixture", versions: [fit] };
  const url = "/api/v1/fact-metrics";
  const create = await request(app)
    .post(url)
    .set("Authorization", "Bearer test-key")
    .send({
      name: "Value",
      metricType: "mean",
      numerator: { factTableId: table.id, column: "value", aggregation: "sum" },
      customPrior,
    });
  expect(create.body).toMatchObject({ factMetric: { customPrior } });
  const metricUrl = `${url}/${create.body.factMetric.id}`;
  const update = (value: unknown) =>
    request(app)
      .post(metricUrl)
      .set("Authorization", "Bearer test-key")
      .send({ customPrior: value });
  const withdrawn = {
    type: "normalMixture",
    versions: [fit, { effectiveFrom: "2026-12-02", withdrawn: true }],
  };
  expect((await update(withdrawn)).body).toMatchObject({
    factMetric: { customPrior: withdrawn },
  });
  for (const versions of [
    [fit],
    [
      { ...fit, components: [{ weight: 1, mean: 0, stddev: 0.3 }] },
      withdrawn.versions[1],
    ],
    [...withdrawn.versions, { effectiveFrom: "2026-11-15", withdrawn: true }],
  ]) {
    const response = await update({ type: "normalMixture", versions });
    expect(response.status).toBeGreaterThanOrEqual(400);
    expect(response.body.message).toMatch(/immutable/i);
  }
  const read = await request(app)
    .get(metricUrl)
    .set("Authorization", "Bearer test-key");
  expect(read.body).toMatchObject({ factMetric: { customPrior: withdrawn } });
});

it("allows bandit weights to be saved after a scheduling update to the same phase", async () => {
  await seedOrg();
  const context = asKey(keyDoc("bandit_editor", "admin"));
  await insertExperiment({ type: "multi-armed-bandit" });
  const experiment = await getExperimentById(context, EXP_ID);
  if (!experiment) throw new Error("Missing experiment");
  await updateExperiment({
    context,
    experiment,
    changes: { lastSnapshotAttempt: new Date() },
  });
  const phases = [{ ...experiment.phases[0], variationWeights: [0.25, 0.75] }];
  await updateExperiment({ context, experiment, changes: { phases } });
  const saved = await getExperimentById(context, EXP_ID);
  expect(saved?.phases[0].variationWeights).toEqual([0.25, 0.75]);
});

it("keeps phase decisions across REST insertion and deletion and reselects on start corrections", async () => {
  await seedOrg();
  const context = asKey(keyDoc("prior_editor", "admin"));
  setReqContext(context);
  const november = new Date("2026-11-10");
  const october = new Date("2026-10-20");
  const main = { name: "Main", dateStarted: november };
  const first = { name: "Earlier", dateStarted: october };
  await insertExperiment({
    phases: [{ ...main, variationWeights: [0.5, 0.5], coverage: 1 }],
  });
  const id = "fact__messages";
  const oldMetric = "fact__already_analyzed";
  const definition = {
    type: "normalMixture" as const,
    versions: [
      {
        effectiveFrom: "2026-11-02",
        fitCutoff: "2026-11-01",
        components: [{ weight: 1, mean: 0, stddev: 0.02 }],
      },
    ],
  };
  const decide = async (i: number) => {
    const exp = await getExperimentById(context, EXP_ID);
    if (!exp) throw new Error("Missing experiment");
    const phase = exp.phases[i];
    const bindings = await getPhasePriorDecisions(
      context,
      EXP_ID,
      i,
      [id, oldMetric],
      phase,
    );
    const result = selectMetricPrior(
      definition,
      {
        phaseStart: phase.dateStarted,
        exposureQueryId: "assigned",
        experimentType: "standard",
      },
      bindings.get(id),
    );
    return { bindings, result, phase };
  };
  const publish = async (i: number) => {
    const { phase, result } = await decide(i);
    await pinSnapshotPriors(
      org.id,
      EXP_ID,
      i,
      phase.dateStarted,
      [{ metric: id, selection: result }],
      phase.priorPhaseKey,
    );
  };
  const replace = async (phases: (typeof main)[]) => {
    const response = await request(app)
      .post(`/api/v1/experiments/${EXP_ID}`)
      .set("Authorization", "Bearer test")
      .send({ phases });
    expect(response.body).toMatchObject({ experiment: { id: EXP_ID } });
    expect(
      response.body.experiment.phases.every(
        (p: object) => !("priorPhaseKey" in p),
      ),
    ).toBe(true);
  };
  await mongoose.connection.db!.collection("experimentsnapshots").insertOne({
    id: "pre_feature",
    status: "success",
    results: [
      {
        name: "",
        srm: 1,
        variations: [0, 1].map(() => ({
          users: 100,
          metrics: { [oldMetric]: { users: 100, cr: 0.2, value: 20 } },
        })),
      },
    ],
    experiment: EXP_ID,
    organization: org.id,
    phase: 0,
    type: "standard",
    dimension: null,
    settings: {
      startDate: november,
      phase: { index: "0" },
      metricSettings: [{ id: oldMetric }],
    },
  });
  await publish(0);
  await replace([first, main]);
  const earlier = await decide(0);
  expect(earlier.bindings.size).toBe(0);
  expect(earlier.result).toEqual({ skipped: "noVersion" });
  const beforeRemoval = await getExperimentById(context, EXP_ID);
  if (!beforeRemoval) throw new Error("Missing experiment");
  const moved = await decide(1);
  expect(moved.bindings.get(id)).toMatchObject({ version: "2026-11-02" });
  expect(moved.bindings.get(oldMetric)).toEqual({
    skipped: "previouslyUnadjusted",
  });
  await publish(0);
  expect((await decide(0)).result).toEqual({ skipped: "noVersion" });
  await replace([main]);
  expect((await decide(0)).bindings.get(id)).toMatchObject({
    version: "2026-11-02",
  });
  await replace([{ ...main, dateStarted: october }]);
  expect((await decide(0)).bindings.size).toBe(0);
  expect((await decide(0)).result).toEqual({ skipped: "noVersion" });
  await publish(0);
  await replace([main]);
  await expect(
    updateExperiment({
      context,
      experiment: beforeRemoval,
      changes: { phases: [beforeRemoval.phases[1]] },
    }),
  ).rejects.toThrow(/updated concurrently/);
  const corrected = await decide(0);
  expect(corrected.bindings.size).toBe(0);
  expect(corrected.result).toMatchObject({ prior: { version: "2026-11-02" } });
  await expect(
    pinSnapshotPriors(
      org.id,
      EXP_ID,
      0,
      november,
      [{ metric: id, selection: moved.result }],
      moved.phase.priorPhaseKey,
    ),
  ).rejects.toThrow(/refresh/i);

  // Two phases can have the same start. Only the original has a saved fit.
  await publish(0);
  const twin = { ...main, name: "Parallel" };
  await replace([twin, main]);
  expect((await decide(0)).bindings.size).toBe(0);
  expect((await decide(1)).bindings.get(id)).toMatchObject({
    version: "2026-11-02",
  });
  await replace([main, twin]);
  expect((await decide(0)).bindings.get(id)).toMatchObject({
    version: "2026-11-02",
  });
  expect((await decide(1)).bindings.size).toBe(0);
  await replace([main, main]);
  expect((await decide(0)).bindings.size).toBe(0);
  expect((await decide(1)).bindings.size).toBe(0);
});
