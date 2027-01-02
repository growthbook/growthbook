import mongoose from "mongoose";
import request from "supertest";
import { OrganizationInterface } from "shared/types/organization";
import { ReqContextClass } from "back-end/src/services/context";
import { encryptParams } from "back-end/src/services/datasource";
import { factMetricFactory } from "back-end/test/factories/FactMetric.factory";
import { factTableFactory } from "back-end/test/factories/FactTable.factory";
import { setupApp } from "./api.setup";

jest.mock("back-end/src/services/postgres", () => ({
  runPostgresQuery: jest.fn().mockResolvedValue({ rows: [] }),
}));

const org = {
  id: "org_analysis",
  name: "Analysis",
  ownerEmail: "owner@example.com",
  url: "",
  dateCreated: new Date("2026-01-01"),
  invites: [],
  members: [
    {
      id: "u_admin",
      role: "admin",
      limitAccessByEnvironment: false,
      environments: [],
    },
  ],
  settings: {},
} as unknown as OrganizationInterface;

const { app, setReqContext } = setupApp();

const collection = (name: string) => mongoose.connection.db!.collection(name);

const analyze = (body?: Record<string, unknown>) =>
  request(app)
    .post("/api/v1/fact-metrics/fact__revenue/analysis")
    .set("Authorization", "Bearer foo")
    .send(body);

beforeEach(async () => {
  setReqContext(
    new ReqContextClass({
      org,
      auditUser: { type: "api_key", apiKey: "key_admin" },
      role: "admin",
    }),
  );
  await collection("datasources").insertOne({
    id: "ds_1",
    organization: org.id,
    name: "Warehouse",
    type: "postgres",
    params: encryptParams({
      host: "localhost",
      port: 5432,
      user: "user",
      password: "password",
      database: "db",
      defaultSchema: "",
      ssl: false,
    }),
    projects: [],
    settings: {},
  });
  await collection("facttables").insertOne(
    factTableFactory.build({
      id: "ft_orders",
      organization: org.id,
      datasource: "ds_1",
      sql: "SELECT user_id, timestamp, value FROM orders",
    }),
  );
  await collection("factmetrics").insertOne(
    factMetricFactory.build({
      id: "fact__revenue",
      organization: org.id,
      datasource: "ds_1",
      numerator: { factTableId: "ft_orders", column: "value" },
    }),
  );
});

afterEach(async () => {
  await Promise.all(
    ["datasources", "facttables", "factmetrics"].map((name) =>
      collection(name).deleteMany({}),
    ),
  );
});

describe("POST /api/v1/fact-metrics/:id/analysis", () => {
  it("defaults to the fact table population without a premium plan", async () => {
    const res = await analyze({ lookbackDays: 90 });
    expect(res.body).toMatchObject({
      metricAnalysis: { settings: { populationType: "factTable" } },
    });
  });

  it("still requires a premium plan for segment populations", async () => {
    const res = await analyze({
      populationType: "segment",
      populationId: "seg_1",
    });
    expect(res.status).toBe(400);
    expect(res.body.message).toBe(
      "Custom metric populations are a premium feature",
    );
  });

  it("returns query ids that lead to the SQL", async () => {
    const analysis = await analyze({ populationType: "factTable" });
    expect(analysis.body).toMatchObject({
      metricAnalysis: { queryIds: [expect.any(String)] },
    });

    const [id] = analysis.body.metricAnalysis.queryIds;
    const res = await request(app)
      .get(`/api/v1/queries/${id}`)
      .set("Authorization", "Bearer foo");
    expect(res.body.query).toMatchObject({
      id,
      queryType: "metricAnalysis",
      query: expect.stringMatching(/FROM\s+orders/),
    });
  });
});
