import {
  ExplorationConfig,
  draftExplorationMetricValidator,
  explorationConfigValidator,
  internalExplorationConfigValidator,
} from "shared/validators";
import { FactTableInterface } from "shared/types/fact-table";
import { DataSourceInterface } from "shared/types/datasource";
import { ReqContext } from "back-end/types/request";
import { getSourceIntegrationObject } from "back-end/src/services/datasource";
import SqlIntegration from "back-end/src/integrations/SqlIntegration";
import { getDataSourceById } from "back-end/src/models/DataSourceModel";
import { getFactTablesByIds } from "back-end/src/models/FactTableModel";
import { FactMetricModel } from "back-end/src/models/FactMetricModel";
import { ExperimentModel } from "back-end/src/models/ExperimentModel";
import { runProductAnalyticsExploration } from "back-end/src/enterprise/services/product-analytics";
import { BadRequestError, NotFoundError } from "back-end/src/util/errors";
import { ProductAnalyticsExplorationQueryRunner } from "back-end/src/queryRunners/ProductAnalyticsExplorationQueryRunner";
import {
  connectTestMongo,
  disconnectTestMongo,
} from "back-end/test/test-helpers";

jest.mock("back-end/src/models/DataSourceModel", () => ({
  getDataSourceById: jest.fn(),
}));

jest.mock("back-end/src/models/FactTableModel", () => ({
  getFactTable: jest.fn(),
  getFactTablesByIds: jest.fn(),
}));

jest.mock("back-end/src/models/FactMetricModel", () => ({
  FactMetricModel: { validateFactMetric: jest.fn() },
}));

const getDataSourceByIdMock = jest.mocked(getDataSourceById);
const getFactTablesByIdsMock = jest.mocked(getFactTablesByIds);

const makeConfig = (
  datasetOverrides: Partial<
    Extract<ExplorationConfig["dataset"], { type: "funnel" }>
  > = {},
): ExplorationConfig => ({
  type: "funnel",
  datasource: "ds_1",
  dimensions: [],
  chartType: "bar",
  dateRange: {
    predefined: "last30Days",
    lookbackValue: null,
    lookbackUnit: null,
    startDate: null,
    endDate: null,
  },
  dataset: {
    type: "funnel",
    unit: "user_id",
    steps: [
      {
        name: "Step 1",
        factTableId: "ft_1",
        rowFilters: [],
        optional: false,
        conversionWindow: null,
      },
      {
        name: "Step 2",
        factTableId: "ft_2",
        rowFilters: [],
        optional: false,
        conversionWindow: null,
      },
    ],
    ...datasetOverrides,
  },
});

const makePermissions = () => ({
  canRunProductAnalyticsExplorationQueries: jest.fn(() => true),
  canCreateFactMetric: jest.fn(() => true),
  throwPermissionError: jest.fn(() => {
    throw new Error("permission denied");
  }),
});

const makeFactTable = (
  id: string,
  userIdTypes: string[] = ["user_id"],
): FactTableInterface =>
  ({
    id,
    datasource: "ds_1",
    userIdTypes,
  }) as FactTableInterface;

describe("runProductAnalyticsExploration funnel validation", () => {
  const create = jest.fn();
  const context = {
    permissions: makePermissions(),
    models: {
      analyticsExplorations: {
        findLatestByConfig: jest.fn(),
        create,
      },
    },
  } as unknown as ReqContext;

  beforeEach(() => {
    jest.clearAllMocks();
    getDataSourceByIdMock.mockResolvedValue({
      id: "ds_1",
      type: "postgres",
    });
  });

  it.each([
    {
      name: "fewer than two steps",
      config: makeConfig({ steps: [makeConfig().dataset.steps[0]] }),
      error: "Funnels require at least two steps",
    },
    {
      name: "a missing unit",
      config: makeConfig({ unit: null }),
      error: "Funnel unit is required",
    },
    {
      name: "a step without a fact table",
      config: makeConfig({
        steps: [
          makeConfig().dataset.steps[0],
          { ...makeConfig().dataset.steps[1], factTableId: "" },
        ],
      }),
      error: "Funnel steps require fact tables",
    },
  ])(
    "rejects $name before creating an exploration",
    async ({ config, error }) => {
      getFactTablesByIdsMock.mockResolvedValue([
        makeFactTable("ft_1"),
        makeFactTable("ft_2"),
      ]);

      await expect(
        runProductAnalyticsExploration(context, config, { cache: "never" }),
      ).rejects.toThrow(error);
      expect(create).not.toHaveBeenCalled();
    },
  );

  it("rejects a unit unavailable on a step's fact table before creating an exploration", async () => {
    getFactTablesByIdsMock.mockResolvedValue([
      makeFactTable("ft_1"),
      makeFactTable("ft_2", ["anonymous_id"]),
    ]);

    await expect(
      runProductAnalyticsExploration(context, makeConfig(), {
        cache: "never",
      }),
    ).rejects.toThrow(
      'Funnel unit "user_id" must exist on every step\'s fact table',
    );
    expect(create).not.toHaveBeenCalled();
  });

  it.each(["SELECT 1 AS n INTO t", "SELECT 1 AS n IN{{! a }}TO t"])(
    "rejects the SQL dataset %s before creating an exploration",
    async (sql) => {
      const config: ExplorationConfig = {
        ...makeConfig(),
        type: "sql",
        dataset: {
          type: "sql",
          sql,
          timestampColumn: null,
          columnTypes: {},
          values: [],
        },
      };

      await expect(
        runProductAnalyticsExploration(context, config, { cache: "never" }),
      ).rejects.toThrow("INTO");
      expect(create).not.toHaveBeenCalled();
    },
  );

  it("checks a SQL dataset again when it builds the query", () => {
    const integration = getSourceIntegrationObject(context, {
      id: "ds_1",
      type: "postgres",
    } as DataSourceInterface);
    const config: ExplorationConfig = {
      ...makeConfig(),
      type: "sql",
      dataset: {
        type: "sql",
        sql: "SELECT 1 AS n IN{{! a }}TO t",
        timestampColumn: null,
        columnTypes: {},
        values: [],
      },
    };

    expect(() =>
      (integration as SqlIntegration).getProductAnalyticsQuery(config, {
        factTableMap: new Map(),
        metricMap: new Map(),
        population: null,
      }),
    ).toThrow("INTO");
  });

  it("records an error on the exploration when its queries fail to start", async () => {
    const exploration = {
      id: "ae_1",
      config: makeConfig(),
      queries: [],
      status: "running",
    };
    const startContext = {
      org: { id: "org_1" },
      permissions: makePermissions(),
      models: {
        factMetrics: { getByIds: jest.fn(async () => []) },
        analyticsExplorations: {
          findLatestByConfig: jest.fn(),
          getConfigHashes: jest.fn(() => ({
            generalSettingsHash: "hash",
            valueHashes: [],
          })),
          create: jest.fn(async () => exploration),
          getById: jest.fn(async () => exploration),
          update: jest.fn(async (existing, updates) => ({
            ...existing,
            ...updates,
          })),
        },
      },
    } as unknown as ReqContext;
    jest
      .spyOn(ProductAnalyticsExplorationQueryRunner.prototype, "startQueries")
      .mockRejectedValueOnce(new Error("Unknown column"));
    getFactTablesByIdsMock.mockResolvedValue([
      makeFactTable("ft_1"),
      makeFactTable("ft_2"),
    ]);

    const result = await runProductAnalyticsExploration(
      startContext,
      makeConfig(),
      { cache: "never" },
    );

    expect(result?.status).toBe("error");
    expect(result?.error).toBe("Error starting queries: Unknown column");
  });
});

describe("draft metric explorations", () => {
  const draftMetric = draftExplorationMetricValidator.parse({
    name: "Revenue per user",
    description: "",
    owner: "",
    tags: [],
    projects: [],
    datasource: "ds_1",
    inverse: false,
    metricType: "mean",
    numerator: {
      factTableId: "ft_1",
      column: "revenue",
      aggregation: "sum",
      rowFilters: [],
    },
    denominator: null,
    funnelSettings: null,
    quantileSettings: null,
    cappingSettings: { type: "", value: 0 },
    windowSettings: {
      type: "conversion",
      windowValue: 3,
      windowUnit: "days",
      delayValue: 0,
      delayUnit: "hours",
    },
    priorSettings: { override: false, proper: false, mean: 0, stddev: 1 },
    maxPercentChange: 0.5,
    minPercentChange: 0.01,
    minSampleSize: 100,
    regressionAdjustmentOverride: false,
    regressionAdjustmentEnabled: false,
    regressionAdjustmentDays: 14,
  });
  const config: ExplorationConfig = {
    ...makeConfig(),
    type: "metric",
    chartType: "bigNumber",
    dataset: {
      type: "metric",
      values: [
        {
          type: "metric",
          metricId: "fact__preview",
          name: "Revenue",
          unit: "user_id",
          denominatorUnit: null,
          rowFilters: [],
          draftMetric,
        },
      ],
    },
  };
  const getByIds = jest.fn(async () => []);
  const create = jest.fn();
  const findLatestByConfig = jest.fn();
  const permissions = makePermissions();
  const context = {
    org: { id: "org_1" },
    permissions,
    models: {
      factMetrics: { getByIds },
      populations: {
        getById: jest.fn(async () => ({
          id: "pop_1",
          datasource: "ds_1",
          userIdTypes: ["user_id"],
          steps: [
            {
              source: { type: "factTable", factTableId: "ft_1" },
              rowFilters: [],
            },
          ],
        })),
      },
      analyticsExplorations: {
        create,
        findLatestByConfig,
        getConfigHashes: jest.fn(() => {
          throw new Error("query boundary");
        }),
      },
    },
  } as unknown as ReqContext;

  beforeEach(() => {
    jest.clearAllMocks();
    getDataSourceByIdMock.mockResolvedValue({ id: "ds_1", type: "postgres" });
    getFactTablesByIdsMock.mockResolvedValue([makeFactTable("ft_1")]);
    jest.mocked(FactMetricModel.validateFactMetric).mockResolvedValue();
    permissions.canRunProductAnalyticsExplorationQueries.mockReturnValue(true);
    permissions.canCreateFactMetric.mockReturnValue(true);
  });
  const internal = { cache: "never", allowDraftMetrics: true } as const;

  it("rejects a draft with a population", async () => {
    const testConfig = structuredClone(config);
    if (testConfig.dataset.type !== "metric")
      throw new Error("Expected metric");
    testConfig.dataset.population = { populationId: "pop_1", unit: "user_id" };
    const run = runProductAnalyticsExploration(context, testConfig, {
      ...internal,
      cache: "preferred",
    });
    await expect(run).rejects.toThrow(BadRequestError);
    await expect(run).rejects.toThrow(
      "Metrics with populations require a saved metric.",
    );
    expect(create).not.toHaveBeenCalled();
  });

  it("uses and validates the unsaved calculation without loading a saved metric", async () => {
    await expect(
      runProductAnalyticsExploration(context, config, internal),
    ).rejects.toThrow("query boundary");
    expect(getByIds).toHaveBeenCalledWith([]);
    expect(FactMetricModel.validateFactMetric).toHaveBeenCalledWith(
      expect.objectContaining({
        id: "fact__preview",
        organization: "org_1",
        metricType: "mean",
        numerator: draftMetric.numerator,
      }),
      null,
      expect.any(Map),
      context,
    );
    expect(getFactTablesByIdsMock).toHaveBeenCalledWith(context, ["ft_1"]);
  });

  it("turns metric validation failures into a BadRequestError before creating a query", async () => {
    jest
      .mocked(FactMetricModel.validateFactMetric)
      .mockRejectedValueOnce(new Error("Could not find numerator fact table"));
    const run = runProductAnalyticsExploration(context, config, internal);
    await expect(run).rejects.toThrow(BadRequestError);
    await expect(run).rejects.toThrow("Could not find numerator fact table");
    expect(create).not.toHaveBeenCalled();
  });

  it("rejects without run-queries permission before the cache or any warehouse query", async () => {
    permissions.canRunProductAnalyticsExplorationQueries.mockReturnValue(false);
    await expect(
      runProductAnalyticsExploration(context, config, {
        cache: "preferred",
        allowDraftMetrics: true,
      }),
    ).rejects.toThrow("permission denied");
    expect(findLatestByConfig).not.toHaveBeenCalled();
    expect(FactMetricModel.validateFactMetric).not.toHaveBeenCalled();
    expect(create).not.toHaveBeenCalled();
  });

  it("rejects a draft the user could not save as a fact metric", async () => {
    permissions.canCreateFactMetric.mockReturnValue(false);
    await expect(
      runProductAnalyticsExploration(context, config, internal),
    ).rejects.toThrow("permission denied");
    expect(FactMetricModel.validateFactMetric).not.toHaveBeenCalled();
    expect(create).not.toHaveBeenCalled();
  });

  it("ignores drafts from callers that do not opt in", async () => {
    await expect(
      runProductAnalyticsExploration(context, config, { cache: "never" }),
    ).rejects.toThrow("Metric not found: fact__preview");
    expect(FactMetricModel.validateFactMetric).not.toHaveBeenCalled();
  });

  it("keeps draftMetric out of the public validator only", () => {
    const publicValue = explorationConfigValidator.parse(config).dataset;
    const internalValue =
      internalExplorationConfigValidator.parse(config).dataset;
    expect(
      publicValue.type === "metric" && publicValue.values[0],
    ).not.toHaveProperty("draftMetric");
    expect(
      internalValue.type === "metric" && internalValue.values[0].draftMetric,
    ).toEqual(draftMetric);
  });
});

describe("metric dataset population validation", () => {
  const population = { populationId: "pop_1", unit: "user_id" };
  const savedPopulation = {
    id: "pop_1",
    datasource: "ds_1",
    userIdTypes: ["user_id"],
    steps: [
      { source: { type: "factTable", factTableId: "ft_1" }, rowFilters: [] },
    ],
  };
  const getPopulationById = jest.fn();
  const metric = {
    id: "fact_1",
    datasource: "ds_1",
    metricType: "proportion",
    numerator: { factTableId: "ft_1", column: "$$distinctUsers" },
  };
  const config: ExplorationConfig = {
    ...makeConfig(),
    type: "metric",
    chartType: "bigNumber",
    dataset: {
      type: "metric",
      values: [
        {
          type: "metric",
          metricId: "fact_1",
          name: "Converted",
          rowFilters: [],
          unit: "user_id",
          denominatorUnit: null,
        },
      ],
      population,
    },
  };
  const findLatestByConfig = jest.fn();
  const create = jest.fn();
  const permissions = makePermissions();
  const context = {
    permissions,
    models: {
      factMetrics: { getByIds: jest.fn(async () => [metric]) },
      populations: { getById: getPopulationById },
      analyticsExplorations: { findLatestByConfig, create },
    },
  } as unknown as ReqContext;
  beforeEach(() => {
    jest.clearAllMocks();
    permissions.canRunProductAnalyticsExplorationQueries.mockReturnValue(true);
    getDataSourceByIdMock.mockResolvedValue({ id: "ds_1", type: "postgres" });
    getFactTablesByIdsMock.mockResolvedValue([
      { ...makeFactTable("ft_1"), columns: [] },
    ]);
    findLatestByConfig.mockResolvedValue(null);
    getPopulationById.mockResolvedValue(savedPopulation);
  });
  const run = (c = config) =>
    runProductAnalyticsExploration(context, c, { cache: "required" });
  // Validation runs with the metric load after a cache miss.
  const runUncached = (c = config) =>
    runProductAnalyticsExploration(context, c, { cache: "never" });
  it("keys the cache lookup on the saved Population's definition", async () => {
    await expect(run()).resolves.toBeNull();
    expect(findLatestByConfig.mock.calls[0][0]).toEqual(config);
    expect(findLatestByConfig.mock.calls[0][1]).toMatchObject({
      population: { ...savedPopulation.steps[0], unit: "user_id" },
    });
    const testConfig = structuredClone(config);
    if (testConfig.dataset.type !== "metric")
      throw new Error("Expected metric dataset");
    testConfig.dataset.population = { ...population, populationId: "pop_2" };
    await run(testConfig);
    expect(findLatestByConfig.mock.calls[1][0]).toEqual(testConfig);
    expect(findLatestByConfig.mock.calls[0][0]).toEqual(config);
  });
  it("rejects an incompatible fact table before creating an exploration", async () => {
    const testConfig = structuredClone(config);
    if (testConfig.dataset.type !== "metric")
      throw new Error("Expected metric dataset");
    getPopulationById.mockResolvedValue({
      ...savedPopulation,
      steps: [
        { source: { type: "factTable", factTableId: "other" }, rowFilters: [] },
      ],
    });
    const result = runUncached();
    await expect(result).rejects.toThrow(BadRequestError);
    await expect(result).rejects.toThrow("same Fact Table");
    expect(getPopulationById).toHaveBeenCalledWith("pop_1");
    expect(create).not.toHaveBeenCalled();
  });
  it("rejects a Population that doesn't exist or can't be read", async () => {
    getPopulationById.mockResolvedValue(null);
    const result = runUncached();
    await expect(result).rejects.toThrow(NotFoundError);
    await expect(result).rejects.toThrow("Population pop_1 not found.");
    expect(create).not.toHaveBeenCalled();
  });
  it("never serves cached results for a missing Population", async () => {
    getPopulationById.mockResolvedValue(null);
    await expect(run()).rejects.toThrow("Population pop_1 not found.");
    expect(findLatestByConfig).not.toHaveBeenCalled();
  });
  it("never serves cached results for a Population that no longer fits", async () => {
    getPopulationById.mockResolvedValue({
      ...savedPopulation,
      userIdTypes: ["anonymous_id"],
    });
    const result = run();
    await expect(result).rejects.toThrow(BadRequestError);
    await expect(result).rejects.toThrow(
      "The Population doesn't support the identifier type",
    );
    expect(findLatestByConfig).not.toHaveBeenCalled();
  });
  it("rejects the request when any metric is incompatible with the population", async () => {
    const retention = {
      ...metric,
      id: "fact_2",
      name: "Returning users",
      metricType: "retention",
    };
    const getByIds = context.models.factMetrics.getByIds as jest.Mock;
    getByIds.mockResolvedValueOnce([metric, retention]);
    const testConfig = structuredClone(config);
    if (testConfig.dataset.type !== "metric")
      throw new Error("Expected metric dataset");
    testConfig.dataset.values.push({
      ...testConfig.dataset.values[0],
      metricId: retention.id,
      name: "Returning users",
    });
    const result = runUncached(testConfig);
    await expect(result).rejects.toThrow(BadRequestError);
    await expect(result).rejects.toThrow(
      'Metric "Returning users" can\'t be combined with a Population.',
    );
    // Metrics and Fact Tables are loaded once, together.
    expect(getByIds).toHaveBeenCalledTimes(1);
    expect(getByIds).toHaveBeenCalledWith(["fact_1", "fact_2"]);
    expect(getFactTablesByIdsMock).toHaveBeenCalledTimes(1);
    expect(create).not.toHaveBeenCalled();
  });
  it("checks datasource query permission even for cache-only requests", async () => {
    permissions.canRunProductAnalyticsExplorationQueries.mockReturnValue(false);
    await expect(run()).rejects.toThrow("permission denied");
    expect(findLatestByConfig).not.toHaveBeenCalled();
  });

  describe("with a saved Population defined by an experiment", () => {
    const steps = [
      {
        source: {
          type: "experimentExposure" as const,
          experimentId: "exp_1",
          variationIds: ["var_treatment"],
        },
      },
    ];
    const experimentContext = {
      org: { id: "org_1" },
      permissions: { ...permissions, canReadSingleProjectResource: () => true },
      models: {
        factMetrics: { getByIds: jest.fn(async () => [metric]) },
        populations: { getById: getPopulationById },
        analyticsExplorations: {
          findLatestByConfig,
          create,
          getConfigHashes: () => ({
            generalSettingsHash: "hash",
            valueHashes: [],
          }),
        },
      },
    } as unknown as ReqContext;

    beforeAll(async () => {
      await connectTestMongo();
      await ExperimentModel.collection.insertOne({
        id: "exp_1",
        organization: "org_1",
        project: "",
        name: "Checkout layout",
        trackingKey: "checkout-layout",
        datasource: "ds_1",
        exposureQueryId: "user_id",
        phases: [{ name: "Main", dateStarted: new Date("2026-01-01") }],
        variations: [
          { id: "var_control", key: "0", name: "Control" },
          { id: "var_treatment", key: "1", name: "Treatment" },
        ],
      });
    });
    afterAll(disconnectTestMongo);
    beforeEach(() => {
      getPopulationById.mockResolvedValue({ ...savedPopulation, steps });
      getDataSourceByIdMock.mockResolvedValue({
        id: "ds_1",
        type: "postgres",
        settings: {
          queries: {
            exposure: [
              {
                id: "user_id",
                name: "Logged-in users",
                userIdType: "user_id",
                query: "SELECT * FROM viewed_experiment",
                dimensions: [],
              },
            ],
          },
        },
      });
    });

    it("keys the cache lookup as the same experiment chosen in the exploration would", async () => {
      await runProductAnalyticsExploration(experimentContext, config, {
        cache: "required",
      });
      const adHoc = structuredClone(config);
      if (adHoc.dataset.type !== "metric")
        throw new Error("Expected metric dataset");
      adHoc.dataset.population = { unit: "user_id", steps };
      await runProductAnalyticsExploration(experimentContext, adHoc, {
        cache: "required",
      });

      const [saved, chosenInExploration] = findLatestByConfig.mock.calls.map(
        (call) => call[1].population,
      );
      expect(saved).toMatchObject({
        unit: "user_id",
        phase: { index: 0, name: "Main" },
        cacheKey: { trackingKey: "checkout-layout", variationKeys: ["1"] },
      });
      expect(saved).toEqual(chosenInExploration);
    });

    it("records the experiment on the exploration it creates", async () => {
      create.mockRejectedValueOnce(new Error("query boundary"));
      await expect(
        runProductAnalyticsExploration(experimentContext, config, {
          cache: "never",
        }),
      ).rejects.toThrow("query boundary");
      expect(create).toHaveBeenCalledWith(
        expect.objectContaining({ populationExperimentId: "exp_1" }),
      );
    });
  });
});
