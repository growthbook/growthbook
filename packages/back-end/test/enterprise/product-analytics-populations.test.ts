import type { ExplorationConfig } from "shared/validators";
import type { DataSourceInterface } from "shared/types/datasource";
import { ExperimentModel } from "back-end/src/models/ExperimentModel";
import {
  canReadExplorationPopulation,
  resolveExperimentExposurePopulation,
} from "back-end/src/enterprise/services/product-analytics-populations";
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
    },
  ],
});

const savedPopulationConfig = metricConfig({
  populationId: "pop_1",
  unit: "user_id",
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
      await canReadExplorationPopulation(contextReading(["proj_experiment"]), {
        config: experimentPopulation,
      }),
    ).toBe(true);
  });

  it("refuses a caller who can't read the experiment's Project", async () => {
    expect(
      await canReadExplorationPopulation(contextReading(["proj_other"]), {
        config: experimentPopulation,
      }),
    ).toBe(false);
  });

  it("doesn't look for an experiment when there is no experiment population", async () => {
    const context = contextReading([]);
    expect(
      await canReadExplorationPopulation(context, { config: metricConfig() }),
    ).toBe(true);
    expect(
      await canReadExplorationPopulation(context, {
        config: savedPopulationConfig,
      }),
    ).toBe(true);
  });

  it("checks the experiment a saved Population resolved to when the exploration ran", async () => {
    const ranOnExperiment = {
      config: savedPopulationConfig,
      populationExperimentId: "exp_pop",
    };
    expect(
      await canReadExplorationPopulation(
        contextReading(["proj_experiment"]),
        ranOnExperiment,
      ),
    ).toBe(true);
    expect(
      await canReadExplorationPopulation(
        contextReading(["proj_other"]),
        ranOnExperiment,
      ),
    ).toBe(false);
  });
});

describe("resolveExperimentExposurePopulation", () => {
  const datasource = {
    id: "ds_1",
    type: "postgres",
    settings: {
      queries: {
        exposure: [
          {
            id: "user_id",
            name: "Logged-in users",
            userIdType: "user_id",
            query:
              "SELECT user_id, timestamp, experiment_id, variation_id FROM viewed",
            dimensions: [],
          },
        ],
      },
    },
  } as unknown as DataSourceInterface;

  beforeAll(async () => {
    await connectTestMongo();
    await ExperimentModel.collection.insertOne({
      id: "exp_filtered",
      organization: ORG,
      project: "proj_experiment",
      name: "Checkout layout, no bots",
      trackingKey: "checkout-layout-filtered",
      datasource: "ds_1",
      exposureQueryId: "user_id",
      queryFilter: "e.is_bot = false",
      phases: [{ name: "Main", dateStarted: new Date("2026-01-01") }],
      variations: [],
    });
  });
  afterAll(disconnectTestMongo);

  it("applies the experiment's Custom SQL filter to its members", async () => {
    const resolved = await resolveExperimentExposurePopulation(
      contextReading(["proj_experiment"]),
      {
        unit: "user_id",
        steps: [
          {
            source: {
              type: "experimentExposure",
              experimentId: "exp_filtered",
            },
          },
        ],
      },
      datasource,
    );
    expect(resolved.membersSql).toContain("e.is_bot = false");
    expect(resolved.cacheKey.queryFilter).toBe("e.is_bot = false");
  });
});
