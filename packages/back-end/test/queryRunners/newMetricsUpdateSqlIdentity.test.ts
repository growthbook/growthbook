import type {
  DataSourceInterface,
  ExposureQuery,
} from "shared/types/datasource";
import type { ExperimentInterface } from "shared/types/experiment";
import type { ExperimentSnapshotSettings } from "shared/types/experiment-snapshot";
import type { ExposureDimensionsForSnapshot } from "shared/validators";
import type { FactMetricInterface } from "shared/types/fact-table";
import type { SegmentInterface } from "shared/types/segment";
import type { ApiReqContext } from "back-end/types/api";
import BigQuery from "back-end/src/integrations/BigQuery";
import Databricks from "back-end/src/integrations/Databricks";
import { getIndexAfterLastGroup } from "back-end/src/queryRunners/experimentQueryNaming";
import {
  generateExperimentResultQuerySql,
  type GenerateResultQuerySql,
  getNewMetricsUpdateReplayLevels,
  getQueriesWithChangedSql,
  replayNewMetricsUpdateLineage,
  type NewMetricsUpdateReplayLevel,
} from "back-end/src/services/experimentResults/plan/newMetricsUpdateSqlIdentity";
import { getSnapshotSettings } from "back-end/src/services/experiments";
import { factMetricFactory } from "back-end/test/factories/FactMetric.factory";
import { factTableFactory } from "back-end/test/factories/FactTable.factory";

jest.mock("back-end/src/enterprise", () => ({
  ...jest.requireActual("back-end/src/enterprise"),
  orgHasPremiumFeature: () => true,
}));

const exposureQuery: ExposureQuery = {
  id: "user_id",
  name: "Exposure",
  description: "",
  query:
    "SELECT user_id, timestamp, experiment_id, variation_id FROM exposures",
  userIdType: "user_id",
  dimensions: [],
};

const orders = factTableFactory.build({
  id: "orders",
  sql: "SELECT user_id, timestamp, amount FROM orders",
  userIdTypes: ["user_id"],
});
const events = factTableFactory.build({
  id: "events",
  sql: "SELECT user_id, timestamp, value FROM events",
  userIdTypes: ["user_id"],
});
const factTableMap = new Map([
  [orders.id, orders],
  [events.id, events],
]);

// Its conversion window lets a run without a cutoff read past its end date.
const revenue = factMetricFactory.build({
  id: "fact_revenue",
  name: "Revenue",
  numerator: { factTableId: "orders", column: "amount" },
  windowSettings: {
    type: "conversion",
    windowValue: 72,
    windowUnit: "hours",
    delayValue: 0,
    delayUnit: "hours",
  },
});
const clicks = factMetricFactory.build({
  id: "fact_clicks",
  name: "Clicks",
  numerator: { factTableId: "events", column: "value" },
});
// On Revenue's fact table, so the two share a query.
const orderCount = factMetricFactory.build({
  id: "fact_order_count",
  name: "Orders",
  numerator: { factTableId: "orders", column: "$$count" },
});

const segment = {
  id: "seg_1",
  name: "Buyers",
  type: "SQL",
  sql: "SELECT user_id, date FROM buyers",
  userIdType: "user_id",
} as SegmentInterface;

// Today's plan, pinned to the base's end date as a cutoff.
const settings: ExperimentSnapshotSettings = {
  dimensions: [],
  metricSettings: [],
  goalMetrics: [],
  secondaryMetrics: [],
  guardrailMetrics: [],
  activationMetric: null,
  defaultMetricPriorSettings: {
    override: false,
    proper: false,
    mean: 0,
    stddev: 1,
  },
  regressionAdjustmentEnabled: false,
  attributionModel: "firstExposure",
  experimentId: "exp_1",
  queryFilter: "",
  segment: "seg_1",
  skipPartialData: false,
  datasourceId: "ds_1",
  exposureQueryId: "user_id",
  exposureQueryIdentifierType: "user_id",
  startDate: new Date("2026-11-01T00:00:00Z"),
  endDate: new Date("2026-11-10T12:00:00Z"),
  endDateIsCutoff: true,
  variations: [
    { id: "0", weight: 0.5 },
    { id: "1", weight: 0.5 },
  ],
};

// A manual full update has no cutoff and was planned at its end date. It
// generated its SQL a few seconds later.
const BASE_SQL_GENERATED_AT = new Date(settings.endDate.getTime() + 3_000);

// A full update with Revenue, then a new-metrics update that added Clicks.
const levels: NewMetricsUpdateReplayLevel[] = [
  {
    snapshotId: "snp_base",
    metricSettings: [{ id: revenue.id }],
    clusterLevelMetricIds: [],
    newMetricIds: null,
    endDateIsCutoff: false,
    plannedAt: settings.endDate,
  },
  {
    snapshotId: "snp_refresh",
    metricSettings: [{ id: revenue.id }, { id: clicks.id }],
    clusterLevelMetricIds: [],
    newMetricIds: [clicks.id],
    endDateIsCutoff: true,
    plannedAt: new Date("2026-11-10T15:00:00Z"),
  },
];
// The queries a new-metrics update of snp_refresh compares: the groups it
// would copy and the units table each of them reads.
const comparedQueryNames = ["group_0", "group_1", "snp_base", "snp_refresh"];

const integrations = {
  BigQuery: (datasource: object) =>
    // @ts-expect-error -- the integration only reads `.datasource` here
    new BigQuery("", { type: "bigquery", ...datasource }),
  Databricks: (datasource: object) =>
    // @ts-expect-error -- the integration only reads `.datasource` here
    new Databricks("", { type: "databricks", ...datasource }),
};

type Variant = {
  dialect?: keyof typeof integrations;
  exposureSql?: string;
  segmentSql?: string;
  metrics?: FactMetricInterface[];
  settings?: Partial<ExperimentSnapshotSettings>;
};

function makeGenerator({
  dialect = "BigQuery",
  exposureSql = exposureQuery.query,
  segmentSql = segment.sql,
  metrics = [revenue, clicks],
}: Variant): GenerateResultQuerySql {
  const integration = integrations[dialect]({
    settings: {
      queries: { exposure: [{ ...exposureQuery, query: exposureSql }] },
      pipelineSettings: {
        allowWriting: true,
        mode: "ephemeral",
        writeDataset: "gb_tmp",
        writeDatabase: "gb_project",
        unitsTableDeletion: true,
      },
    },
  });
  const context = {
    org: { id: "org_1", settings: {} },
    models: {
      segments: { getById: async () => ({ ...segment, sql: segmentSql }) },
    },
  } as unknown as ApiReqContext;
  return ({ settings, queryParentId, scope }) =>
    generateExperimentResultQuerySql(
      context,
      {
        snapshotType: "standard",
        snapshotSettings: settings,
        variationNames: ["Control", "Treatment"],
        metricMap: new Map(metrics.map((m) => [m.id, m])),
        factTableMap,
        queryParentId,
        experimentQueryMetadata: null,
      },
      integration,
      scope,
    );
}

/**
 * The SQL each run stored when it ran, seconds after it was planned. The
 * replay runs today.
 */
async function storedSql(variant: Variant = {}): Promise<Map<string, string>> {
  const generate = makeGenerator(variant);
  const runSettings = { ...settings, ...variant.settings };
  jest.useFakeTimers({ now: BASE_SQL_GENERATED_AT, doNotFake: ["nextTick"] });
  const base = await generate({
    settings: {
      ...runSettings,
      endDateIsCutoff: false,
      plannedAt: settings.endDate,
      metricSettings: levels[0].metricSettings,
    },
    queryParentId: levels[0].snapshotId,
  }).finally(() => jest.useRealTimers());
  const refresh = await generate({
    settings: {
      ...runSettings,
      plannedAt: new Date("2026-11-10T15:00:00Z"),
      metricSettings: levels[1].metricSettings,
    },
    queryParentId: levels[1].snapshotId,
    scope: {
      metricIds: new Set(levels[1].newMetricIds),
      firstGroupIndex: getIndexAfterLastGroup([...base.keys()]),
    },
  });
  return new Map([...base, ...refresh]);
}

async function getChangedQueries(stored: Variant, today: Variant) {
  return getQueriesWithChangedSql({
    queryNames: comparedQueryNames,
    storedSql: await storedSql(stored),
    todaysSql: await replayNewMetricsUpdateLineage({
      levels,
      settings: { ...settings, ...today.settings },
      generateResultQuerySql: makeGenerator(today),
    }),
  });
}

describe("comparing a pipeline-mode lineage's generated SQL", () => {
  it.each([
    { dialect: "BigQuery" as const, skipPartialData: false },
    { dialect: "BigQuery" as const, skipPartialData: true },
    { dialect: "Databricks" as const, skipPartialData: false },
    { dialect: "Databricks" as const, skipPartialData: true },
  ])(
    "regenerates the same $dialect SQL for an unchanged lineage whose base had no cutoff, with skipPartialData $skipPartialData",
    async ({ dialect, skipPartialData }) => {
      const unchanged = { dialect, settings: { skipPartialData } };
      const stored = await storedSql(unchanged);

      expect(stored.get("group_0")).toContain("growthbook_tmp_units_snp_base");
      expect(stored.get("group_1")).toContain(
        "growthbook_tmp_units_snp_refresh",
      );
      expect(stored.get("snp_base")).toContain("CREATE");
      expect(await getChangedQueries(unchanged, unchanged)).toEqual([]);
    },
  );

  it.each(["BigQuery", "Databricks"] as const)(
    "with skipPartialData, counts the base's conversion windows back from its stored clock in %s",
    async (dialect) => {
      const stored = await storedSql({
        dialect,
        settings: { skipPartialData: true },
      });
      // Revenue's 72 hour window, back from the base's planning clock.
      expect(stored.get("group_0")).toMatch(/2026-11-07[ T]12:00:00/);
    },
  );

  it.each([
    {
      name: "the exposure query",
      change: { exposureSql: `${exposureQuery.query} WHERE 1=1` },
    },
    {
      name: "the segment",
      change: { segmentSql: `${segment.sql} WHERE 1=1` },
    },
  ])(
    "catches a change to $name only through the units table queries",
    async ({ change }) => {
      expect(await getChangedQueries({}, change)).toEqual([
        "snp_base",
        "snp_refresh",
      ]);
    },
  );

  it("catches a row filter added to a copied metric in its group", async () => {
    const filtered = {
      ...revenue,
      numerator: {
        ...revenue.numerator,
        rowFilters: [{ operator: "sql_expr" as const, values: ["amount > 0"] }],
      },
    };
    expect(
      await getChangedQueries({}, { metrics: [filtered, clicks] }),
    ).toEqual(["group_0"]);
  });

  it("ignores a renamed metric", async () => {
    expect(
      await getChangedQueries(
        {},
        { metrics: [{ ...revenue, name: "Revenue (renamed)" }, clicks] },
      ),
    ).toEqual([]);
  });

  it("catches skipPartialData turned off since the copied runs", async () => {
    expect(
      await getChangedQueries(
        { settings: { skipPartialData: true } },
        { settings: { skipPartialData: false } },
      ),
    ).toEqual(["group_0", "group_1"]);
  });

  it("with skipPartialData, catches a conversion window that only moves the exposure cutoff", async () => {
    const run = {
      settings: {
        skipPartialData: true,
        attributionModel: "experimentDuration" as const,
      },
    };
    const shorter = {
      ...revenue,
      windowSettings: { ...revenue.windowSettings, windowValue: 71 },
    };
    expect(
      await getChangedQueries(run, { ...run, metrics: [shorter, clicks] }),
    ).toEqual(["group_0"]);
  });
});

describe("a run whose snapshot has no dimensions of its own", () => {
  const sqlWith = (
    planned?: Pick<ExposureDimensionsForSnapshot, "unitsQuery" | "healthQuery">,
  ) =>
    makeGenerator({})({
      settings: {
        ...settings,
        metricSettings: levels[0].metricSettings,
        exposureDimensions: planned && { ...planned, postStratification: [] },
      },
      queryParentId: "snp_base",
    });

  it("splits its units table and traffic query by the dimensions planned on its settings", async () => {
    const sql = await sqlWith({
      unitsQuery: [{ id: "country", slices: ["US"] }],
      healthQuery: [{ id: "browser", slices: ["chrome"] }],
    });
    expect(sql.get("snp_base")).toContain("dim_exp_country");
    expect(sql.get("snp_base")).not.toContain("dim_exp_browser");
    expect(sql.get("traffic")).toContain("dim_exp_browser");
  });

  it("runs the traffic query the planner asked for, whatever its dimensions", async () => {
    const sql = await sqlWith({ unitsQuery: [], healthQuery: [] });
    expect(sql.get("traffic")).not.toContain("dim_exp_");
  });

  it.each([undefined, { unitsQuery: [], healthQuery: null }])(
    "writes no dimension to its units table and runs no traffic query when none was planned, as for a report: %o",
    async (planned) => {
      const sql = await sqlWith(planned);
      expect(sql.get("snp_base")).not.toContain("dim_exp_");
      expect(sql.has("traffic")).toBe(false);
    },
  );
});

describe("a lineage with a metric removed from the experiment since", () => {
  // snp_base ran Revenue and Orders in one query; snp_refresh dropped Orders,
  // which had been removed, and added Clicks. Today's update adds another.
  const lineage = [
    {
      id: "snp_base",
      metricSettings: [{ id: revenue.id }, { id: orderCount.id }],
      clusterLevelMetricIds: [],
      updateScope: undefined,
    },
    {
      id: "snp_refresh",
      metricSettings: [{ id: revenue.id }, { id: clicks.id }],
      clusterLevelMetricIds: [],
      updateScope: {
        kind: "new_metrics" as const,
        parentSnapshotId: "snp_base",
        queriedMetricIds: [clicks.id],
        base: {
          dateCreated: settings.endDate,
          runStarted: null,
          cutoffDate: settings.endDate,
        },
      },
    },
  ].map(({ id, metricSettings, clusterLevelMetricIds, updateScope }) => ({
    id,
    type: "standard" as const,
    updateScope,
    queries: [],
    settings: {
      metricSettings,
      clusterLevelMetricIds,
      endDateIsCutoff: true,
      goalMetrics: [],
      guardrailMetrics: [],
    },
  }));
  const todaysPlan = {
    ...settings,
    metricSettings: [{ id: revenue.id }, { id: clicks.id }],
  };
  const replayLevels = getNewMetricsUpdateReplayLevels({
    lineage,
    planned: { ...todaysPlan, clusterLevelMetricIds: undefined },
  });

  // The SQL each run stored, generated from its own entries.
  async function storedSql(): Promise<Map<string, string>> {
    const generate = makeGenerator({ metrics: [revenue, orderCount, clicks] });
    const base = await generate({
      settings: {
        ...settings,
        metricSettings: lineage[0].settings.metricSettings,
      },
      queryParentId: "snp_base",
    });
    const refresh = await generate({
      settings: {
        ...settings,
        metricSettings: lineage[1].settings.metricSettings,
      },
      queryParentId: "snp_refresh",
      scope: { metricIds: new Set([clicks.id]), firstGroupIndex: 1 },
    });
    return new Map([...base, ...refresh]);
  }

  async function changedQueries(todaysMetrics: FactMetricInterface[]) {
    const stored = await storedSql();
    // Revenue and Orders shared the base's only query.
    expect([...stored.keys()].filter((n) => n.startsWith("group_"))).toEqual([
      "group_0",
      "group_1",
    ]);
    return getQueriesWithChangedSql({
      queryNames: ["group_0", "group_1", "snp_base", "snp_refresh"],
      storedSql: stored,
      todaysSql: await replayNewMetricsUpdateLineage({
        levels: replayLevels,
        settings: todaysPlan,
        generateResultQuerySql: makeGenerator({ metrics: todaysMetrics }),
      }),
    });
  }

  it("replays it with the level's own entry and cluster level, and every other metric with today's", () => {
    const planned = {
      metricSettings: [
        { id: revenue.id, computedSettings: { today: true } },
        { id: clicks.id },
      ] as unknown as ExperimentSnapshotSettings["metricSettings"],
      clusterLevelMetricIds: [clicks.id],
      skipPartialData: false,
    };

    const [base, refresh] = getNewMetricsUpdateReplayLevels({
      lineage: [
        {
          ...lineage[0],
          settings: {
            ...lineage[0].settings,
            clusterLevelMetricIds: [orderCount.id],
          },
        },
        lineage[1],
      ],
      planned,
    });

    expect(base.metricSettings).toEqual([
      planned.metricSettings[0],
      { id: orderCount.id },
    ]);
    expect(base.clusterLevelMetricIds).toEqual([clicks.id, orderCount.id]);
    expect(refresh.metricSettings).toEqual(planned.metricSettings);
    expect(refresh.clusterLevelMetricIds).toEqual([clicks.id]);
  });

  it("regenerates the query it shared with a metric still copied", async () => {
    expect(await changedQueries([revenue, orderCount, clicks])).toEqual([]);
  });

  it("still catches an edit to the metric still copied", async () => {
    const filtered = {
      ...revenue,
      numerator: {
        ...revenue.numerator,
        rowFilters: [{ operator: "sql_expr" as const, values: ["amount > 0"] }],
      },
    };
    expect(await changedQueries([filtered, orderCount, clicks])).toEqual([
      "group_0",
    ]);
  });

  it.each([
    {
      name: "edited",
      metrics: [
        revenue,
        {
          ...orderCount,
          numerator: { ...orderCount.numerator, column: "amount" },
        },
        clicks,
      ],
    },
    { name: "deleted", metrics: [revenue, clicks] },
  ])(
    "catches the removed metric $name since, whose shared query can't be regenerated",
    async ({ metrics }) => {
      expect(await changedQueries(metrics)).toEqual(["group_0"]);
    },
  );
});

describe("a legacy experiment with no assignment query id", () => {
  it("generates its units table from the default query of its user id type", async () => {
    const datasource = {
      id: "ds_1",
      type: "bigquery",
      settings: {
        queries: {
          exposure: [
            { ...exposureQuery, query: "SELECT * FROM user_exposures" },
            {
              ...exposureQuery,
              id: "anonymous_id",
              userIdType: "anonymous_id",
              query: "SELECT * FROM anonymous_exposures",
            },
          ],
        },
        pipelineSettings: {
          allowWriting: true,
          mode: "ephemeral",
          writeDataset: "gb_tmp",
          writeDatabase: "gb_project",
          unitsTableDeletion: true,
        },
      },
    } as unknown as DataSourceInterface;
    const experiment = {
      id: "exp_1",
      datasource: "ds_1",
      exposureQueryId: "",
      userIdType: "user",
      goalMetrics: [revenue.id],
      secondaryMetrics: [],
      guardrailMetrics: [],
      variations: [
        { id: "0", key: "0", name: "Control" },
        { id: "1", key: "1", name: "Treatment" },
      ],
      phases: [
        {
          dateStarted: settings.startDate,
          variations: [
            { id: "0", status: "active" },
            { id: "1", status: "active" },
          ],
          variationWeights: [0.5, 0.5],
          coverage: 1,
        },
      ],
    } as unknown as ExperimentInterface;
    const snapshotSettings = getSnapshotSettings({
      experiment,
      phaseIndex: 0,
      dimension: null,
      regressionAdjustmentEnabled: false,
      orgPriorSettings: undefined,
      settingsForSnapshotMetrics: [],
      metricMap: new Map([[revenue.id, revenue]]),
      factTableMap,
      metricGroups: [],
      datasource,
    });
    const sql = await generateExperimentResultQuerySql(
      {
        org: { id: "org_1", settings: {} },
        models: { segments: { getById: async () => null } },
      } as unknown as ApiReqContext,
      {
        snapshotType: "standard",
        snapshotSettings,
        variationNames: ["Control", "Treatment"],
        metricMap: new Map([[revenue.id, revenue]]),
        factTableMap,
        queryParentId: "snp_legacy",
        experimentQueryMetadata: null,
      },
      // @ts-expect-error -- the integration only reads `.datasource` here
      new BigQuery("", datasource),
    );
    expect(sql.get("snp_legacy")).toContain("user_exposures");
    expect(sql.get("snp_legacy")).not.toContain("anonymous_exposures");
  });
});
