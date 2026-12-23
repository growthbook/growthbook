import mongoose from "mongoose";
import request from "supertest";
import { Response } from "express";
import { ApiKeyInterface } from "shared/types/apikey";
import { OrganizationInterface } from "shared/types/organization";
import { ReqContextClass } from "back-end/src/services/context";
import { postFactTable } from "back-end/src/routers/fact-table/fact-table.controller";
import { setupApp } from "./api.setup";

const organization: OrganizationInterface = {
  id: "org_fact_table_create",
  name: "Fact Table create",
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
  settings: { environments: [] },
};

const { app, setReqContext } = setupApp();

const collection = (name: string) => mongoose.connection.db!.collection(name);

beforeEach(async () => {
  const apiKeyData: ApiKeyInterface = {
    id: "key_test",
    key: "test-key",
    organization: organization.id,
    dateCreated: new Date("2026-01-01"),
    dateUpdated: new Date("2026-01-01"),
    secret: true,
    role: "admin",
    limitAccessByEnvironment: false,
    environments: [],
  };
  setReqContext(
    new ReqContextClass({
      org: organization,
      auditUser: { type: "api_key", apiKey: "test-key" },
      role: "admin",
      apiKey: "test-key",
      apiKeyData,
    }),
  );

  const now = new Date();
  await collection("datasources").insertMany(
    [
      { id: "ds_mixpanel", name: "Mixpanel", type: "mixpanel" },
      { id: "ds_pg", name: "Warehouse", type: "postgres" },
    ].map((ds) => ({
      ...ds,
      organization: organization.id,
      params: "",
      projects: [],
      settings: {},
      dateCreated: now,
      dateUpdated: now,
    })),
  );
});

afterEach(async () => {
  await collection("datasources").deleteMany({
    organization: organization.id,
  });
  await collection("facttables").deleteMany({
    organization: organization.id,
  });
});

const createFactTable = (datasource: string) =>
  request(app)
    .post("/api/v1/fact-tables")
    .set("Authorization", "Bearer foo")
    .send({ name: "Events", datasource, userIdTypes: [], sql: "SELECT 1" });

describe("POST /api/v1/fact-tables", () => {
  it("rejects a Data Source that doesn't use SQL", async () => {
    const response = await createFactTable("ds_mixpanel");

    expect(response.status).toBe(400);
    expect(response.body.message).toBe(
      "Fact Tables need a SQL Data Source. Mixpanel doesn't use SQL.",
    );
    expect(
      await collection("facttables").countDocuments({
        datasource: "ds_mixpanel",
      }),
    ).toBe(0);
  });

  it("creates a Fact Table on a SQL Data Source", async () => {
    const response = await createFactTable("ds_pg");

    expect(response.status).toBe(200);
    expect(
      await collection("facttables").countDocuments({ datasource: "ds_pg" }),
    ).toBe(1);
  });
});

describe("POST /api/v1/bulk-import/facts", () => {
  const message =
    "Fact Tables need a SQL Data Source. Mixpanel doesn't use SQL.";
  const importFactTable = (dryRun: boolean) =>
    request(app)
      .post("/api/v1/bulk-import/facts")
      .set("Authorization", "Bearer foo")
      .send({
        dryRun,
        factTables: [
          {
            id: "ftb_events",
            data: {
              name: "Events",
              datasource: "ds_mixpanel",
              userIdTypes: [],
              sql: "SELECT 1",
            },
          },
        ],
      });

  it.each([
    { dryRun: true, status: 200 },
    { dryRun: false, status: 400 },
  ])(
    "reports a new Fact Table on a Data Source that doesn't use SQL (dryRun: $dryRun)",
    async ({ dryRun, status }) => {
      const response = await importFactTable(dryRun);

      expect(response.status).toBe(status);
      expect(response.body.errors).toEqual([
        { resourceType: "factTable", id: "ftb_events", message },
      ]);
      expect(
        await collection("facttables").countDocuments({
          organization: organization.id,
        }),
      ).toBe(0);
    },
  );
});

describe("app Fact Table create", () => {
  it("rejects a Data Source that doesn't use SQL", async () => {
    const res = { status: jest.fn(), json: jest.fn() };
    res.status.mockReturnValue(res);
    const req = {
      organization,
      userId: "u_admin",
      email: "admin@example.com",
      name: "Admin",
      teams: [],
      body: {
        name: "Events",
        datasource: "ds_mixpanel",
        userIdTypes: [],
        sql: "SELECT 1",
      },
    } as unknown as Parameters<typeof postFactTable>[0];

    await expect(
      postFactTable(req, res as unknown as Response),
    ).rejects.toThrow(
      "Fact Tables need a SQL Data Source. Mixpanel doesn't use SQL.",
    );
    expect(
      await collection("facttables").countDocuments({
        organization: organization.id,
      }),
    ).toBe(0);
  });
});
