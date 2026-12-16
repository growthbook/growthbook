import mongoose from "mongoose";
import omit from "lodash/omit";
import { Response } from "express";
import { OrganizationInterface } from "shared/types/organization";
import { ColumnInterface } from "shared/types/fact-table";
import { ReqContextClass } from "back-end/src/services/context";
import { AuthRequest } from "back-end/src/types/AuthRequest";
import { refreshColumns } from "back-end/src/services/factTableColumns";
import {
  MigrateLegacyMetricsResponse,
  postMigrateLegacyMetrics,
} from "back-end/src/routers/legacy-metrics/legacy-metrics.controller";
import {
  MigrateLegacyMetricsBody,
  migrateLegacyMetricsValidator,
} from "back-end/src/routers/legacy-metrics/legacy-metrics.validators";
import { factMetricFactory } from "../factories/FactMetric.factory";
import { setupApp } from "./api.setup";

// The warehouse is external: it reports the types of the columns the SQL returns
jest.mock("back-end/src/services/factTableColumns", () => ({
  ...jest.requireActual("back-end/src/services/factTableColumns"),
  refreshColumns: jest.fn(),
}));

const org = {
  id: "org_legacy_migrate",
  name: "Legacy Migrate",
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

const factTable = {
  id: "ftb_orders",
  name: "Orders",
  description: "",
  owner: "",
  projects: [],
  tags: [],
  datasource: "ds_migrate",
  userIdTypes: ["user_id"],
  sql: "SELECT user_id, timestamp, order_id FROM orders",
  eventName: "",
  columns: [{ column: "order_id", datatype: "string" as const }],
};

function metric(id: string, legacyId: string) {
  const props = omit(
    factMetricFactory.build({
      id,
      datasource: factTable.datasource,
      owner: "",
      numerator: {
        factTableId: factTable.id,
        column: "order_id",
        aggregation: "count distinct",
      },
    }),
    ["organization", "dateCreated", "dateUpdated"],
  );
  return {
    ...props,
    funnelSettings: null,
    compoundSettings: null,
    replaces: [legacyId],
  };
}

describe("POST /legacy-metrics/migrate", () => {
  setupApp();

  async function migrate(groups: MigrateLegacyMetricsBody["groups"]) {
    const res = { status: jest.fn(), json: jest.fn() };
    res.status.mockReturnValue(res);
    const req = {
      organization: org,
      userId: "u_admin",
      email: "u_admin@example.com",
      name: "u_admin",
      teams: [],
      body: { archive: false, groups },
    } as unknown as AuthRequest<MigrateLegacyMetricsBody>;
    await postMigrateLegacyMetrics(req, res as unknown as Response);
    return res.json.mock.calls[0][0] as MigrateLegacyMetricsResponse;
  }

  // setupApp empties every collection after each test
  beforeEach(async () => {
    await mongoose.connection.db!.collection("datasources").insertOne({
      id: factTable.datasource,
      organization: org.id,
      name: "Warehouse",
      type: "postgres",
      params: "",
      projects: [],
      settings: {},
      dateCreated: new Date(),
      dateUpdated: new Date(),
    });
    const column = (name: string, datatype: ColumnInterface["datatype"]) => ({
      column: name,
      name,
      description: "",
      datatype,
      numberFormat: "" as const,
      deleted: false,
      dateCreated: new Date(),
      dateUpdated: new Date(),
    });
    jest.mocked(refreshColumns).mockResolvedValue({
      columns: [
        column("user_id", "number"),
        column("timestamp", "date"),
        column("order_id", "number"),
      ],
      topValuesUpdates: [],
      needsBackgroundRefresh: false,
    });
  });

  it("only accepts the fact table fields the conversion produces", () => {
    const body = (extra: Record<string, unknown>) => ({
      archive: false,
      groups: [
        { factTable: { ...factTable, ...extra }, existing: false, metrics: [] },
      ],
    });
    expect(migrateLegacyMetricsValidator.safeParse(body({})).success).toBe(
      true,
    );
    expect(
      migrateLegacyMetricsValidator.safeParse(
        body({
          aggregatedFactTableSettings: {
            idTypes: ["user_id"],
            updateTime: { time: "02:00", timezone: "UTC" },
            lookbackWindow: 3,
          },
        }),
      ).success,
    ).toBe(false);
    expect(
      migrateLegacyMetricsValidator.safeParse(
        body({ timestampColumn: "order_id" }),
      ).success,
    ).toBe(false);
  });

  it("creates a count distinct metric on a column the warehouse types as a number", async () => {
    const { results } = await migrate([
      {
        factTable,
        existing: false,
        metrics: [metric("fact__earlier", "met_earlier")],
      },
    ]);
    expect(results[0].errors).toEqual([]);
    expect(results[0].created).toEqual(["fact__earlier"]);

    const stored = await mongoose.connection
      .db!.collection("facttables")
      .findOne({ id: factTable.id });
    expect(
      Object.fromEntries(
        stored?.columns.map((c: ColumnInterface) => [c.column, c.datatype]),
      ),
    ).toEqual({ user_id: "number", timestamp: "date", order_id: "string" });
  });

  it("only repoints metric groups to the metrics in the batch", async () => {
    await migrate([
      {
        factTable,
        existing: false,
        metrics: [metric("fact__earlier", "met_earlier")],
      },
    ]);
    // A group that still holds a legacy metric migrated in an earlier run
    const context = new ReqContextClass({
      org,
      auditUser: { type: "api_key", apiKey: "key_test" },
      role: "admin",
    });
    const group = await context.models.metricGroups.create({
      name: "Checkout",
      description: "",
      projects: [],
      datasource: factTable.datasource,
      metrics: ["met_earlier", "met_now"],
    });

    const { results, metricGroupsUpdated } = await migrate([
      {
        factTable,
        existing: true,
        metrics: [metric("fact__now", "met_now")],
      },
    ]);
    expect(results[0].errors).toEqual([]);
    expect(metricGroupsUpdated).toBe(1);
    expect(
      (await context.models.metricGroups.getById(group.id))?.metrics,
    ).toEqual(["met_earlier", "fact__now"]);
  });
});
