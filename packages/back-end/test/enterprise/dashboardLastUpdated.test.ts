import mongoose from "mongoose";
import type { MetricExplorationBlockInterface } from "shared/enterprise";
import type { OrganizationInterface } from "shared/types/organization";
import type { MetricExplorationConfig } from "shared/validators";
import { oldestExplorationRunStarted } from "back-end/src/enterprise/services/dashboards";
import { ReqContextClass } from "back-end/src/services/context";
import {
  connectTestMongo,
  disconnectTestMongo,
} from "back-end/test/test-helpers";

const ORG = {
  id: "org_dashboard_last_updated",
  name: "Dashboard Last Updated Test",
  ownerEmail: "test@test.com",
  url: "",
  dateCreated: new Date(),
  members: [],
  settings: {},
} as unknown as OrganizationInterface;

const DATASOURCE_ID = "ds_dashboard_last_updated";

const config: MetricExplorationConfig = {
  type: "metric",
  datasource: DATASOURCE_ID,
  chartType: "line",
  dateRange: { predefined: "last7Days" },
  dimensions: [],
  dataset: {
    type: "metric",
    values: [
      {
        type: "metric",
        name: "Revenue",
        metricId: "fact__rev",
        unit: "user_id",
        denominatorUnit: null,
        rowFilters: [],
      },
    ],
  },
};

const block = (
  explorerAnalysisId: string,
  comparison?: Pick<
    MetricExplorationBlockInterface,
    "comparison" | "comparisonExplorerAnalysisId"
  >,
): MetricExplorationBlockInterface => ({
  organization: ORG.id,
  id: `dshblk_${explorerAnalysisId}`,
  uid: `uid_${explorerAnalysisId}`,
  type: "metric-exploration",
  title: "Revenue",
  description: "",
  explorerAnalysisId,
  config,
  ...comparison,
});

describe("oldestExplorationRunStarted (when a new dashboard's results were computed)", () => {
  let context: ReqContextClass;

  beforeAll(async () => {
    await connectTestMongo();
    // An exploration is readable only through its data source.
    await mongoose.connection.collection("datasources").insertOne({
      id: DATASOURCE_ID,
      organization: ORG.id,
      name: "Warehouse",
      type: "postgres",
      params: "",
      projects: [],
      settings: {},
      dateCreated: new Date(),
      dateUpdated: new Date(),
    });
  }, 60000);

  afterAll(async () => {
    await disconnectTestMongo();
  });

  beforeEach(() => {
    context = new ReqContextClass({
      org: ORG,
      auditUser: { type: "api_key", apiKey: "key_test" },
      role: "admin",
    });
  });

  const ranExploration = async (
    runStarted: Date,
    status: "running" | "success" | "error" = "success",
  ) => {
    const { id } = await context.models.analyticsExplorations.create({
      datasource: DATASOURCE_ID,
      configHash: "hash",
      valueHashes: [],
      config,
      result: { rows: [] },
      dateStart: "2026-11-01",
      dateEnd: "2026-11-07",
      runStarted,
      status,
      error: null,
      queries: [],
    });
    return id;
  };

  it("returns when the block's exploration ran", async () => {
    const id = await ranExploration(new Date("2026-12-01T10:00:00.000Z"));

    expect(await oldestExplorationRunStarted(context, [block(id)], {})).toEqual(
      new Date("2026-12-01T10:00:00.000Z"),
    );
  });

  it("returns undefined for a block that has never run", async () => {
    expect(
      await oldestExplorationRunStarted(context, [block("")], {}),
    ).toBeUndefined();
  });

  it("returns the older of two blocks' results", async () => {
    const newer = await ranExploration(new Date("2026-12-02T10:00:00.000Z"));
    const older = await ranExploration(new Date("2026-11-30T08:00:00.000Z"));

    expect(
      await oldestExplorationRunStarted(
        context,
        [block(newer), block(older)],
        {},
      ),
    ).toEqual(new Date("2026-11-30T08:00:00.000Z"));
  });

  it("ignores an exploration that did not succeed", async () => {
    const ok = await ranExploration(new Date("2026-12-02T10:00:00.000Z"));
    const failed = await ranExploration(
      new Date("2026-11-30T08:00:00.000Z"),
      "error",
    );

    expect(
      await oldestExplorationRunStarted(
        context,
        [block(ok), block(failed)],
        {},
      ),
    ).toEqual(new Date("2026-12-02T10:00:00.000Z"));
  });

  it("returns the comparison's result when it is older", async () => {
    const primary = await ranExploration(new Date("2026-12-02T10:00:00.000Z"));
    const comparison = await ranExploration(
      new Date("2026-11-30T08:00:00.000Z"),
    );

    expect(
      await oldestExplorationRunStarted(
        context,
        [
          block(primary, {
            comparison: { enabled: true },
            comparisonExplorerAnalysisId: comparison,
          }),
        ],
        {},
      ),
    ).toEqual(new Date("2026-11-30T08:00:00.000Z"));
  });

  it("ignores the comparison's result when comparison is off", async () => {
    const primary = await ranExploration(new Date("2026-12-02T10:00:00.000Z"));
    const comparison = await ranExploration(
      new Date("2026-11-30T08:00:00.000Z"),
    );

    expect(
      await oldestExplorationRunStarted(
        context,
        [
          block(primary, {
            comparison: { enabled: false },
            comparisonExplorerAnalysisId: comparison,
          }),
        ],
        {},
      ),
    ).toEqual(new Date("2026-12-02T10:00:00.000Z"));
  });
});
