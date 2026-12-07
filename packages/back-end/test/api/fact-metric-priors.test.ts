import mongoose from "mongoose";
import request from "supertest";
import type { OrganizationInterface } from "shared/types/organization";
import { ReqContextClass } from "back-end/src/services/context";
import { factTableFactory } from "back-end/test/factories/FactTable.factory";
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
  await mongoose.connection
    .db!.collection("datasources")
    .insertOne({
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
