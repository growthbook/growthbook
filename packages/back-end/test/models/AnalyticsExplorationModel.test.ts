import mongoose from "mongoose";
import { OrganizationInterface } from "shared/types/organization";
import { DataSourceInterface } from "shared/types/datasource";
import type { ExplorationConfig } from "shared/validators";
import { DEFAULT_EXPLORE_STATE } from "shared/enterprise";
import { ReqContextClass } from "back-end/src/services/context";
import {
  connectTestMongo,
  disconnectTestMongo,
} from "back-end/test/test-helpers";

const DAY_MS = 24 * 3600 * 1000;

const org: OrganizationInterface = {
  id: "org_1",
  url: "",
  dateCreated: new Date(),
  name: "Test org",
  ownerEmail: "test@test.com",
  members: [],
  invites: [],
  settings: { productAnalyticsResultRetentionEnabled: true },
};

const sqlConfig: ExplorationConfig = {
  ...DEFAULT_EXPLORE_STATE,
  datasource: "ds_1",
  type: "sql",
  chartType: "table",
  dimensions: [],
  dataset: {
    type: "sql",
    sql: "SELECT email FROM users",
    timestampColumn: null,
    columnTypes: { email: "string" },
    values: [],
  },
};

let context: ReqContextClass;

async function seedExploration(dateCreated: Date) {
  const doc = await context.models.analyticsExplorations.create({
    datasource: "ds_1",
    configHash: "",
    valueHashes: [],
    config: sqlConfig,
    result: { rows: [] },
    dateStart: "",
    dateEnd: "",
    runStarted: null,
    status: "success",
    queries: [],
  });
  await mongoose
    .connection!.db!.collection("analyticsexploration")
    .updateOne({ id: doc.id }, { $set: { dateCreated } });
  return doc.id;
}

describe("AnalyticsExplorationModel.findLatestByConfig", () => {
  beforeAll(async () => {
    await connectTestMongo();
    context = new ReqContextClass({
      org,
      auditUser: { type: "api_key", apiKey: "key_test" },
      role: "admin",
    });
    context.foreignRefs.datasource.set("ds_1", {
      id: "ds_1",
      projects: [],
    } as unknown as DataSourceInterface);
  }, 60000);

  afterAll(disconnectTestMongo);

  afterEach(async () => {
    await mongoose
      .connection!.db!.collection("analyticsexploration")
      .deleteMany({});
  });

  it("does not serve a result past the retention window", async () => {
    await seedExploration(new Date(Date.now() - 31 * DAY_MS));

    expect(
      await context.models.analyticsExplorations.findLatestByConfig(sqlConfig),
    ).toBeNull();
  });

  it("hides a result past the retention window from reads by id", async () => {
    const id = await seedExploration(new Date(Date.now() - 31 * DAY_MS));

    expect(await context.models.analyticsExplorations.getById(id)).toBeNull();
  });

  it("serves an old result to an org that has not opted in", async () => {
    const otherContext = new ReqContextClass({
      org: { ...org, settings: {} },
      auditUser: { type: "api_key", apiKey: "key_test" },
      role: "admin",
    });
    otherContext.foreignRefs.datasource.set("ds_1", {
      id: "ds_1",
      projects: [],
    } as unknown as DataSourceInterface);
    const id = await seedExploration(new Date(Date.now() - 31 * DAY_MS));

    expect(
      await otherContext.models.analyticsExplorations.getById(id),
    ).not.toBeNull();
    const found =
      await otherContext.models.analyticsExplorations.findLatestByConfig(
        sqlConfig,
      );
    expect(found?.id).toBe(id);
  });

  it("serves a result within the retention window", async () => {
    const id = await seedExploration(new Date(Date.now() - 29 * DAY_MS));

    const found =
      await context.models.analyticsExplorations.findLatestByConfig(sqlConfig);
    expect(found?.id).toBe(id);
  });
});
