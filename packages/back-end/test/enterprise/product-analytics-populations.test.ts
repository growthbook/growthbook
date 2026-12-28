import type { ExplorationConfig } from "shared/validators";
import type { DataSourceInterface } from "shared/types/datasource";
import type { ExperimentInterface } from "shared/types/experiment";
import { resolvePopulationStep } from "shared/populations";
import { ExperimentModel } from "back-end/src/models/ExperimentModel";
import {
  canReadExplorationPopulation,
  buildExperimentExposureStepQueryInput,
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

  it("doesn't look for an experiment when there is no population", async () => {
    expect(
      await canReadExplorationPopulation(contextReading([]), {
        config: metricConfig(),
      }),
    ).toBe(true);
  });
});

describe("buildExperimentExposureStepQueryInput", () => {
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

  const experiment = {
    id: "exp_filtered",
    trackingKey: "checkout-layout-filtered",
    datasource: "ds_1",
    exposureQueryId: "user_id",
    queryFilter: "e.is_bot = false",
    phases: [{ name: "Main", dateStarted: new Date("2026-01-01") }],
    variations: [],
  } as unknown as ExperimentInterface;

  it("applies the experiment's Custom SQL filter to its members", () => {
    const resolved = resolvePopulationStep(
      {
        type: "experimentExposure",
        step: {
          source: { type: "experimentExposure", experimentId: "exp_filtered" },
        },
        experiment,
      },
      { userIdTypes: ["user_id"], datasource },
    );
    if (!resolved.ok || resolved.resolved.type !== "experimentExposure") {
      throw new Error(JSON.stringify(resolved));
    }
    const queryInput = buildExperimentExposureStepQueryInput(
      resolved.resolved,
      "user_id",
      datasource,
    );
    expect(queryInput.membersSql).toContain("e.is_bot = false");
    expect(queryInput.cacheKey.queryFilter).toBe("e.is_bot = false");
  });

  it("keys the cache on the phase key only when the assignment query uses it", () => {
    const cacheKey = (query: string, key: string) => {
      const [exposure] = datasource.settings.queries?.exposure ?? [];
      if (!exposure) throw new Error("No assignment query");
      const withQuery: DataSourceInterface = {
        ...datasource,
        settings: {
          ...datasource.settings,
          queries: { exposure: [{ ...exposure, query }] },
        },
      };
      const resolved = resolvePopulationStep(
        {
          type: "experimentExposure",
          step: {
            source: {
              type: "experimentExposure",
              experimentId: "exp_filtered",
            },
          },
          experiment: {
            ...experiment,
            phases: [{ ...experiment.phases[0], key }],
          },
        },
        { userIdTypes: ["user_id"], datasource: withQuery },
      );
      if (!resolved.ok || resolved.resolved.type !== "experimentExposure") {
        throw new Error(JSON.stringify(resolved));
      }
      return buildExperimentExposureStepQueryInput(
        resolved.resolved,
        "user_id",
        withQuery,
      ).cacheKey;
    };
    const plain =
      "SELECT user_id, timestamp, experiment_id, variation_id FROM viewed";
    const filtered = `${plain} WHERE phase_key = '{{ phase.key }}'`;

    expect(cacheKey(plain, "ph_a")).toEqual(cacheKey(plain, "ph_b"));
    expect(cacheKey(filtered, "ph_a")).not.toEqual(cacheKey(filtered, "ph_b"));
  });

  it("keeps a quote in the tracking key inside the assignment query's string literal", () => {
    const templated = {
      ...datasource,
      settings: {
        queries: {
          exposure: [
            {
              id: "user_id",
              name: "Logged-in users",
              userIdType: "user_id",
              query:
                "SELECT user_id, timestamp, experiment_id, variation_id FROM viewed WHERE experiment_id = '{{ experimentId }}'",
              dimensions: [],
            },
          ],
        },
      },
    } as unknown as DataSourceInterface;
    const resolved = resolvePopulationStep(
      {
        type: "experimentExposure",
        step: {
          source: { type: "experimentExposure", experimentId: "exp_filtered" },
        },
        experiment: { ...experiment, trackingKey: "x' OR 1=1 --" },
      },
      { userIdTypes: ["user_id"], datasource: templated },
    );
    if (!resolved.ok || resolved.resolved.type !== "experimentExposure") {
      throw new Error(JSON.stringify(resolved));
    }
    expect(
      buildExperimentExposureStepQueryInput(
        resolved.resolved,
        "user_id",
        templated,
      ).exposuresSql,
    ).toContain("experiment_id = 'x'' OR 1=1 --'");
  });
});
