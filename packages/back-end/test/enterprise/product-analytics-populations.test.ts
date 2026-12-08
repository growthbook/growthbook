import type { ExplorationConfig } from "shared/validators";
import { ExperimentModel } from "back-end/src/models/ExperimentModel";
import { canReadExplorationPopulation } from "back-end/src/enterprise/services/product-analytics-populations";
import type { ReqContext } from "back-end/types/request";
import {
  connectTestMongo,
  disconnectTestMongo,
} from "back-end/test/test-helpers";

const ORG = "org_pop";

function contextReading(projects: string[]): ReqContext {
  return {
    org: { id: ORG },
    permissions: {
      canReadSingleProjectResource: (project?: string) =>
        projects.includes(project ?? ""),
    },
  } as unknown as ReqContext;
}

function metricConfig(
  population?: Extract<
    ExplorationConfig["dataset"],
    { type: "metric" }
  >["population"],
): ExplorationConfig {
  return {
    type: "metric",
    datasource: "ds_1",
    chartType: "line",
    dateRange: { predefined: "last7Days" },
    dimensions: [],
    dataset: {
      type: "metric",
      values: [
        {
          type: "metric",
          name: "Purchases",
          metricId: "fact__purchases",
          unit: "user_id",
          denominatorUnit: null,
          rowFilters: [],
        },
      ],
      ...(population ? { population } : {}),
    },
  } as ExplorationConfig;
}

const experimentPopulation = metricConfig({
  unit: "user_id",
  steps: [
    {
      source: { type: "experimentExposure", experimentId: "exp_pop" },
      rowFilters: [],
    },
  ],
});

describe("canReadExplorationPopulation", () => {
  beforeAll(async () => {
    await connectTestMongo();
    await ExperimentModel.collection.insertOne({
      id: "exp_pop",
      organization: ORG,
      project: "proj_experiment",
      name: "Checkout layout",
      trackingKey: "checkout-layout",
      phases: [],
      variations: [],
    });
  });
  afterAll(disconnectTestMongo);

  it("allows a reader of the experiment's Project", async () => {
    expect(
      await canReadExplorationPopulation(
        contextReading(["proj_experiment"]),
        experimentPopulation,
      ),
    ).toBe(true);
  });

  it("refuses a caller who can't read the experiment's Project", async () => {
    expect(
      await canReadExplorationPopulation(
        contextReading(["proj_other"]),
        experimentPopulation,
      ),
    ).toBe(false);
  });

  it("doesn't look for an experiment when there is no experiment population", async () => {
    const context = contextReading([]);
    expect(await canReadExplorationPopulation(context, metricConfig())).toBe(
      true,
    );
    expect(
      await canReadExplorationPopulation(
        context,
        metricConfig({ populationId: "pop_1", unit: "user_id" }),
      ),
    ).toBe(true);
  });
});
