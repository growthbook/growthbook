import {
  ExplorationConfig,
  FactTablePopulationStep,
  PopulationStep,
  draftExplorationMetricValidator,
  explorationConfigValidator,
  internalExplorationConfigValidator,
} from "shared/validators";
import {
  bigQueryDialect,
  postgresDialect,
  snowflakeDialect,
} from "shared/dialects";
import { attachPopulationStepSource } from "shared/populations";
import {
  FactMetricInterface,
  FactTableInterface,
} from "shared/types/fact-table";
import { DataSourceInterface } from "shared/types/datasource";
import { ReqContext } from "back-end/types/request";
import { getSourceIntegrationObject } from "back-end/src/services/datasource";
import SqlIntegration from "back-end/src/integrations/SqlIntegration";
import { getDataSourceById } from "back-end/src/models/DataSourceModel";
import { getFactTablesByIds } from "back-end/src/models/FactTableModel";
import { FactMetricModel } from "back-end/src/models/FactMetricModel";
import { runProductAnalyticsExploration } from "back-end/src/enterprise/services/product-analytics";
import { BadRequestError, NotFoundError } from "back-end/src/util/errors";
import { ProductAnalyticsExplorationQueryRunner } from "back-end/src/queryRunners/ProductAnalyticsExplorationQueryRunner";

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

// Every Fact Table a Population names exists, so only the check under test fails.
const populationSources = {
  loadFactTables: async (steps: FactTablePopulationStep[]) =>
    steps.map((step) => makeFactTable(step.source.factTableId)),
  loadStepSources: async (steps: PopulationStep[]) =>
    steps.map((step) =>
      attachPopulationStepSource(step, {
        getFactTable: makeFactTable,
        getExperiment: () => null,
      }),
    ),
};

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

  it("keeps template syntax in an experiment Population's SQL as text in the query", () => {
    const integration = getSourceIntegrationObject(context, {
      id: "ds_1",
      type: "postgres",
    } as DataSourceInterface);

    const factTable = {
      id: "ft_1",
      name: "Events",
      datasource: "ds_1",
      userIdTypes: ["user_id"],
      sql: "SELECT * FROM events",
      filters: [],
      columns: [
        { column: "timestamp", datatype: "date" },
        { column: "user_id", datatype: "string" },
      ],
    } as unknown as FactTableInterface;
    const metric = {
      id: "fact__purchasers",
      datasource: "ds_1",
      name: "Purchasers",
      metricType: "proportion",
      numerator: {
        factTableId: factTable.id,
        column: "$$distinctUsers",
        rowFilters: [],
      },
      denominator: null,
      cappingSettings: { type: "", value: 0 },
      quantileSettings: null,
    } as unknown as FactMetricInterface;
    const config: ExplorationConfig = {
      ...makeConfig(),
      type: "metric",
      chartType: "bigNumber",
      showAs: "total",
      dataset: {
        type: "metric",
        values: [
          {
            type: "metric",
            metricId: metric.id,
            name: metric.name,
            unit: "user_id",
            denominatorUnit: null,
            rowFilters: [],
          },
        ],
      },
    };

    const { sql } = (integration as SqlIntegration).getProductAnalyticsQuery(
      config,
      {
        factTableMap: new Map([[factTable.id, factTable]]),
        metricMap: new Map([[metric.id, metric]]),
        population: {
          membership: "sinceQualified",
          source: { type: "experimentExposure", experimentId: "exp_1" },
          unit: "user_id",
          exposuresSql: "SELECT * FROM exposures",
          membersSql:
            "SELECT e.user_id AS gb_member_unit_id FROM _population_exposures e WHERE e.experiment_id = 'checkout-{{startDate}}'",
          cacheKey: {},
          phase: {
            index: 0,
            name: "Main",
            startDate: "2026-08-30T00:00:00.000Z",
            endDate: null,
          },
        },
      },
    );

    expect(sql).toContain("e.experiment_id = 'checkout-{{startDate}}'");
  });

  describe("values picked in an exploration", () => {
    const factTable = {
      id: "ft_1",
      name: "Events",
      datasource: "ds_1",
      userIdTypes: ["user_id"],
      sql: "SELECT * FROM events",
      filters: [],
      columns: [
        { column: "timestamp", datatype: "date" },
        { column: "user_id", datatype: "string" },
        { column: "country", datatype: "string" },
        { column: "page", datatype: "string" },
      ],
    } as unknown as FactTableInterface;
    const dialects = {
      postgres: postgresDialect,
      bigquery: bigQueryDialect,
      snowflake: snowflakeDialect,
    };
    const pinned = (value: string): ExplorationConfig["dimensions"] => [
      { dimensionType: "static", column: "country", values: [value] },
    ];
    const slice = (
      name: string,
      filterValue: string,
    ): ExplorationConfig["dimensions"] => [
      {
        dimensionType: "slice",
        slices: [
          {
            name,
            filters: [
              { operator: "=", column: "country", values: [filterValue] },
            ],
          },
        ],
      },
    ];
    const factTableConfig = (
      dimensions: ExplorationConfig["dimensions"],
    ): ExplorationConfig => ({
      ...makeConfig(),
      type: "fact_table",
      dimensions,
      dataset: {
        type: "fact_table",
        factTableId: "ft_1",
        values: [
          {
            type: "fact_table",
            name: "Events",
            valueType: "count",
            valueColumn: null,
            unit: null,
            rowFilters: [],
          },
        ],
      },
    });
    const funnelConfig = (
      dimensions: ExplorationConfig["dimensions"],
    ): ExplorationConfig => {
      const step = {
        name: "Step",
        factTableId: "ft_1",
        rowFilters: [],
        optional: false,
        conversionWindow: null,
      };
      return { ...makeConfig({ steps: [step, step] }), dimensions };
    };
    const journeyConfig = (
      dataset: Partial<
        Extract<ExplorationConfig["dataset"], { type: "journey" }>
      >,
      dimensions: ExplorationConfig["dimensions"] = [],
    ): ExplorationConfig => ({
      ...makeConfig(),
      type: "journey",
      dimensions,
      dataset: {
        type: "journey",
        factTableId: "ft_1",
        unit: "user_id",
        stepColumns: ["page"],
        anchorStepValues: ["home"],
        direction: "forward",
        rowFilters: [],
        path: [],
        lookaheadDepth: 1,
        optionsPerStep: [5],
        ...dataset,
      },
    });
    const getSql = (
      type: keyof typeof dialects,
      config: ExplorationConfig,
      table = factTable,
    ) =>
      (
        getSourceIntegrationObject(context, {
          id: "ds_1",
          type,
          settings: {},
        } as DataSourceInterface) as SqlIntegration
      ).getProductAnalyticsQuery(config, {
        factTableMap: new Map([[table.id, table]]),
        metricMap: new Map(),
        population: null,
      }).sql;

    const configs: Record<string, (value: string) => ExplorationConfig> = {
      "pinned value": (value) => factTableConfig(pinned(value)),
      "slice name": (value) => factTableConfig(slice(value, "US")),
      "funnel pinned value": (value) => funnelConfig(pinned(value)),
      "journey pinned value": (value) => journeyConfig({}, pinned(value)),
      "journey starting step": (value) =>
        journeyConfig({ anchorStepValues: [value] }),
      "journey path step": (value) => journeyConfig({ path: [{ value }] }),
      "journey step group": (value) =>
        journeyConfig({ stepGroups: [{ column: "page", pattern: value }] }),
    };
    const values = ["{{startDate}}", "{{name}}", "it's {{}}", "a\\{{{b}}} \\"];

    describe.each(Object.keys(dialects) as (keyof typeof dialects)[])(
      "on %s",
      (type) => {
        const dialect = dialects[type];

        it.each(
          Object.keys(configs).flatMap((place) =>
            values.map((value) => [place, value]),
          ),
        )("keeps a %s of %j as written", (place, value) => {
          expect(getSql(type, configs[place](value))).toContain(
            `'${dialect.escapeStringLiteral(value)}'`,
          );
        });

        it.each(values)(
          "matches a journey step group of %j as written",
          (v) => {
            const sql = getSql(type, configs["journey step group"](`${v}/*`));
            expect(sql).toContain(dialect.globMatch("", `${v}/*`).trim());
          },
        );
      },
    );

    it.each([
      ["CONCAT(`region_vc`, '-x')", "(CONCAT((UPPER(country)), '-x'))"],
      [
        `IF(country = "us", "region_vc", "other")`,
        `(IF(country = "us", "region_vc", "other"))`,
      ],
    ])(
      "filters a pinned virtual column %s with the warehouse's quotes",
      (sql, expression) => {
        const table = {
          ...factTable,
          columns: [
            ...factTable.columns,
            {
              column: "region_vc",
              datatype: "string",
              isVirtual: true,
              sql: "UPPER(country)",
            },
            { column: "label_vc", datatype: "string", isVirtual: true, sql },
          ],
        } as FactTableInterface;
        const config = factTableConfig([
          { dimensionType: "static", column: "label_vc", values: ["a"] },
        ]);
        expect(getSql("bigquery", config, table)).toContain(
          `${expression} IN ('a')`,
        );
      },
    );

    it("still compiles templates written in filters", () => {
      const config = factTableConfig(slice("Recent", "{{startYear}}"));
      config.dateRange = {
        ...config.dateRange,
        predefined: "customDateRange",
        startDate: "2026-01-01T00:00:00.000Z",
        endDate: "2026-01-31T00:00:00.000Z",
      };
      expect(getSql("postgres", config)).toContain("country = '2026'");
    });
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
        ...populationSources,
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
      populations: {
        getById: getPopulationById,
        ...populationSources,
      },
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
});
