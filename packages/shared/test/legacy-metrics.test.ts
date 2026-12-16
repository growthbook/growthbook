import { FactMetricInterface, FunnelStep } from "../types/fact-table";
import { DataSourceType } from "../types/datasource";
import { MetricInterface } from "../types/metric";
import { groupLegacyMetricsIntoFactTables } from "../src/legacy-metrics";

let n = 0;
const options = () => {
  n = 0;
  return {
    datasourceType: "postgres" as const,
    generateFactTableId: () => `ft_${++n}`,
    generateFactMetricId: (m: MetricInterface) => `fact__${m.id}`,
  };
};

function legacy(
  id: string,
  sql: string,
  overrides: Partial<MetricInterface> = {},
): MetricInterface {
  return {
    id,
    organization: "org",
    owner: "me",
    datasource: "ds",
    dateCreated: null,
    dateUpdated: null,
    name: `Metric ${id}`,
    description: "",
    userIdTypes: ["user_id"],
    sql,
    type: "count",
    inverse: false,
    ignoreNulls: false,
    cappingSettings: { type: "", value: 0 },
    windowSettings: {
      type: "conversion",
      delayValue: 0,
      delayUnit: "hours",
      windowValue: 72,
      windowUnit: "hours",
    },
    priorSettings: { override: false, proper: false, mean: 0, stddev: 0.3 },
    queries: [],
    runStarted: null,
    queryFormat: "sql",
    ...overrides,
  };
}

function step(name: string, factTableId: string): FunnelStep {
  return {
    name,
    factTableId,
    rowFilters: [],
    optional: false,
    conversionWindow: null,
  };
}

function migrated(legacyId: string): FactMetricInterface {
  return {
    id: `fact__${legacyId}`,
    organization: "org",
    owner: "me",
    datasource: "ds",
    dateCreated: new Date(),
    dateUpdated: new Date(),
    name: `Fact ${legacyId}`,
    description: "",
    tags: [],
    projects: [],
    inverse: false,
    replaces: [legacyId],
    metricType: "proportion",
    numerator: {
      factTableId: "ftb_old",
      column: "$$distinctUsers",
      rowFilters: [{ column: "e", operator: "=", values: [legacyId] }],
    },
    denominator: null,
    cappingSettings: { type: "", value: 0 },
    windowSettings: {
      type: "conversion",
      delayValue: 0,
      delayUnit: "hours",
      windowValue: 72,
      windowUnit: "hours",
    },
    priorSettings: { override: false, proper: false, mean: 0, stddev: 0.3 },
    maxPercentChange: 0.5,
    minPercentChange: 0.005,
    minSampleSize: 150,
    regressionAdjustmentOverride: false,
    regressionAdjustmentEnabled: false,
    regressionAdjustmentDays: 14,
    quantileSettings: null,
    funnelSettings: null,
  };
}

describe("groupLegacyMetricsIntoFactTables", () => {
  it("groups metrics sharing a FROM clause, each with its own row filters", () => {
    const { groups, errors } = groupLegacyMetricsIntoFactTables(
      [
        legacy(
          "a",
          "SELECT uid AS user_id, ts AS timestamp, amount AS value FROM orders WHERE status = 'paid'",
        ),
        legacy(
          "b",
          "select UID user_id, TS timestamp from ORDERS where status in ('x','y')",
          { type: "binomial" },
        ),
        legacy(
          "c",
          "SELECT uid AS user_id, ts AS timestamp, amount AS value FROM orders WHERE lower(status) = 'paid'",
        ),
      ],
      options(),
    );
    expect(errors).toEqual([]);
    expect(groups).toHaveLength(1);

    const [g1] = groups;
    expect(g1.factTable.id).toBe("ft_1");
    expect(g1.factTable.name).toBe("orders");
    expect(g1.factTable.userIdTypes).toEqual(["user_id"]);
    expect(g1.factTable.sql).toBe(
      "SELECT \n  uid AS user_id,\n  ts AS timestamp,\n  amount,\n  status\nFROM orders",
    );
    expect(g1.factTable.columns?.map((c) => [c.column, c.datatype])).toEqual([
      ["user_id", "string"],
      ["timestamp", "date"],
      ["amount", "number"],
      ["status", ""],
    ]);
    expect(g1.metrics.map((m) => [m.id, m.metricType, m.numerator])).toEqual([
      [
        "fact__a",
        "mean",
        {
          factTableId: "ft_1",
          column: "amount",
          aggregation: "sum",
          rowFilters: [{ operator: "=", column: "status", values: ["paid"] }],
        },
      ],
      [
        "fact__b",
        "proportion",
        {
          factTableId: "ft_1",
          column: "$$distinctUsers",
          rowFilters: [
            { operator: "in", column: "status", values: ["x", "y"] },
          ],
        },
      ],
      // A filter that reads one column stays on its metric as SQL
      [
        "fact__c",
        "mean",
        {
          factTableId: "ft_1",
          column: "amount",
          aggregation: "sum",
          rowFilters: [
            { operator: "sql_expr", values: ["lower(status) = 'paid'"] },
          ],
        },
      ],
    ]);
  });

  it("renames conflicting value columns and rewrites references", () => {
    const { groups } = groupLegacyMetricsIntoFactTables(
      [
        legacy("a", "SELECT user_id, timestamp, amount * 2 AS value FROM t"),
        legacy(
          "b",
          "SELECT user_id, timestamp, qty * 2 AS value FROM t WHERE value > 0",
        ),
      ],
      options(),
    );
    expect(groups).toHaveLength(1);
    // `value` in the WHERE is the source column, not the select alias
    expect(groups[0].factTable.sql).toContain(
      "qty * 2 AS value_2,\n  value AS value_3",
    );
    expect(groups[0].metrics[1].numerator).toMatchObject({
      column: "value_2",
      rowFilters: [{ operator: ">", column: "value_3", values: ["0"] }],
    });
  });

  it("splits on timestamp and user id expressions, and interpolates static template variables", () => {
    const { groups } = groupLegacyMetricsIntoFactTables(
      [
        legacy("a", "SELECT user_id, created_at AS timestamp FROM t", {
          type: "binomial",
        }),
        legacy("b", "SELECT user_id, updated_at AS timestamp FROM t", {
          type: "binomial",
        }),
        legacy("c", "SELECT uid AS user_id, created_at AS timestamp FROM t", {
          type: "binomial",
        }),
        legacy(
          "d",
          "SELECT user_id, created_at AS timestamp FROM t WHERE e = '{{eventName}}'",
          {
            type: "binomial",
            templateVariables: { eventName: "click" },
          },
        ),
      ],
      options(),
    );
    expect(groups).toHaveLength(3);
    expect(groups[0].metrics.map((m) => m.id)).toEqual(["fact__a", "fact__d"]);
    expect(groups[0].metrics[1].numerator.rowFilters).toEqual([
      { operator: "=", column: "e", values: ["click"] },
    ]);
    expect(groups[0].factTable.eventName).toBe("");
  });

  it("keeps the most permissive tableSuffix clause and DISTINCT without splitting groups", () => {
    const { groups } = groupLegacyMetricsIntoFactTables(
      [
        legacy(
          "a",
          "SELECT DISTINCT user_pseudo_id AS user_id, ts AS timestamp FROM `p.d.events_*` WHERE _TABLE_SUFFIX BETWEEN '1' AND '2' AND event_name = 'x'",
          { type: "binomial" },
        ),
        legacy(
          "b",
          "SELECT user_pseudo_id AS user_id, ts AS timestamp FROM `p.d.events_*` WHERE event_name = 'y'",
          { type: "binomial" },
        ),
        legacy(
          "c",
          "SELECT user_pseudo_id AS user_id, ts AS timestamp FROM `p.d.events_*` WHERE (_TABLE_SUFFIX BETWEEN '1' AND '2') OR (_TABLE_SUFFIX BETWEEN 'intraday_1' AND 'intraday_2') OR (_TABLE_SUFFIX BETWEEN '1' AND '2')",
          { type: "binomial" },
        ),
      ],
      { ...options(), datasourceType: "bigquery" },
    );
    expect(groups).toHaveLength(1);
    expect(groups[0].factTable.sql).toBe(
      "SELECT DISTINCT \n  user_pseudo_id AS user_id,\n  ts AS timestamp,\n  event_name\nFROM `p.d.events_*`\nWHERE ((_table_suffix BETWEEN '1' AND '2') OR (_table_suffix BETWEEN 'intraday_1' AND 'intraday_2'))",
    );
    expect(groups[0].metrics.map((m) => m.numerator.rowFilters)).toEqual([
      [{ operator: "=", column: "event_name", values: ["x"] }],
      [{ operator: "=", column: "event_name", values: ["y"] }],
      [],
    ]);
  });

  it("converts binomial denominator chains into funnel metrics", () => {
    const { groups, errors } = groupLegacyMetricsIntoFactTables(
      [
        legacy("view", "SELECT user_id, timestamp FROM t WHERE e = 'view'", {
          type: "binomial",
        }),
        legacy("cart", "SELECT user_id, timestamp FROM t WHERE e = 'cart'", {
          type: "binomial",
          denominator: "view",
          windowSettings: {
            type: "conversion",
            delayValue: 0,
            delayUnit: "hours",
            windowValue: 1,
            windowUnit: "days",
          },
        }),
        legacy("buy", "SELECT user_id, timestamp FROM u", {
          type: "binomial",
          denominator: "cart",
          windowSettings: {
            type: "",
            delayValue: 0,
            delayUnit: "hours",
            windowValue: 0,
            windowUnit: "hours",
          },
        }),
        legacy("rev", "SELECT user_id, timestamp, v AS value FROM u", {
          denominator: "cart",
        }),
        legacy("lb", "SELECT user_id, timestamp FROM u", {
          type: "binomial",
          denominator: "view",
          windowSettings: {
            type: "lookback",
            delayValue: 0,
            delayUnit: "hours",
            windowValue: 7,
            windowUnit: "days",
          },
        }),
      ],
      options(),
    );
    const byId = Object.fromEntries(
      groups.flatMap((g) => g.metrics).map((m) => [m.id, m]),
    );
    expect(byId["fact__buy"]).toMatchObject({
      metricType: "funnel",
      numerator: null,
      denominator: null,
      cappingSettings: { type: "", value: 0 },
      funnelSettings: {
        steps: [
          {
            name: "Metric view",
            factTableId: "ft_1",
            rowFilters: [{ operator: "=", column: "e", values: ["view"] }],
            optional: false,
            conversionWindow: { unit: "hours", value: 72 },
          },
          {
            name: "Metric cart",
            factTableId: "ft_1",
            rowFilters: [{ operator: "=", column: "e", values: ["cart"] }],
            optional: false,
            conversionWindow: { unit: "days", value: 1 },
          },
          {
            name: "Metric buy",
            factTableId: "ft_2",
            rowFilters: [],
            optional: false,
            conversionWindow: null,
          },
        ],
      },
    });
    expect(byId["fact__cart"].funnelSettings?.steps).toHaveLength(2);
    // A funnel replaces only the metric it was converted from
    expect(byId["fact__buy"].replaces).toEqual(["buy"]);
    expect(byId["fact__cart"].replaces).toEqual(["cart"]);
    expect(byId["fact__view"].replaces).toEqual(["view"]);
    expect(errors).toEqual([
      {
        metricId: "rev",
        error:
          "The legacy engine only counted this count metric's value after its denominator's conversion, which a Fact Metric cannot do. Rebuild it by hand as a ratio if that difference is acceptable.",
      },
      {
        metricId: "lb",
        error: "Lookback windows are not supported in funnel steps",
      },
    ]);
  });

  it("reuses a compatible existing fact table", () => {
    const { groups } = groupLegacyMetricsIntoFactTables(
      [
        legacy("a", "SELECT user_id, ts AS timestamp, amt AS value FROM t"),
        legacy("b", "SELECT user_id, ts AS timestamp FROM t WHERE x = 1", {
          type: "binomial",
        }),
        legacy("c", "SELECT user_id, ts AS timestamp, qty AS value FROM t"),
        legacy("d", "SELECT user_id, ts AS timestamp FROM u", {
          type: "binomial",
        }),
      ],
      {
        ...options(),
        existingFactTables: [
          {
            id: "ft_existing",
            sql: "SELECT user_id, anonymous_id, ts AS event_time, amt, x FROM t",
            userIdTypes: ["user_id", "anonymous_id"],
            timestampColumn: "event_time",
          },
          {
            id: "ft_other",
            sql: "SELECT user_id, ts AS timestamp FROM u WHERE y = 2",
            userIdTypes: ["user_id"],
          },
        ],
      },
    );
    // a and b fit the existing table; c adds a conflicting value column so the
    // whole group is new; d's FROM matches but the existing table filters rows
    expect(
      groups.map((g) => [
        g.factTable.id,
        g.existing,
        g.metrics.map((m) => m.id),
      ]),
    ).toEqual([
      ["ft_1", false, ["fact__a", "fact__b", "fact__c"]],
      ["ft_2", false, ["fact__d"]],
    ]);
    const again = groupLegacyMetricsIntoFactTables(
      [
        legacy("a", "SELECT user_id, ts AS timestamp, amt AS value FROM t"),
        legacy("b", "SELECT user_id, ts AS timestamp FROM t WHERE x = 1", {
          type: "binomial",
        }),
      ],
      {
        ...options(),
        existingFactTables: [
          {
            id: "ft_existing",
            sql: "SELECT user_id, anonymous_id, ts AS event_time, amt, x FROM t",
            userIdTypes: ["user_id", "anonymous_id"],
            timestampColumn: "event_time",
          },
        ],
      },
    );
    expect(again.groups).toHaveLength(1);
    expect(again.groups[0].existing).toBe(true);
    expect(again.groups[0].factTable.id).toBe("ft_existing");
    expect(again.groups[0].metrics.map((m) => m.numerator.factTableId)).toEqual(
      ["ft_existing", "ft_existing"],
    );
  });

  it.each([
    ["", false],
    [" WHERE event = 'purchase'", true],
    [" WHERE event = 'refund'", false],
    [" WHERE event = 'purchase' AND country = 'US'", false],
  ])(
    "preserves elevated filters when matching existing SQL: %s",
    (where, reuse) => {
      const sql = "SELECT user_id, ts AS timestamp FROM t";
      const { groups, errors } = groupLegacyMetricsIntoFactTables(
        [
          legacy("purchase", `${sql} WHERE event = 'purchase'`, {
            type: "binomial",
          }),
        ],
        {
          ...options(),
          existingFactTables: [
            {
              id: "ft_existing",
              sql: sql + where,
              userIdTypes: ["user_id"],
            },
          ],
        },
      );
      expect(errors).toEqual([]);
      expect(groups).toHaveLength(1);
      expect(groups[0].existing).toBe(reuse);
      expect(groups[0].factTable.sql).toContain("event = 'purchase'");
      expect(groups[0].metrics[0].numerator.rowFilters).toEqual([]);
    },
  );

  it.each([
    ["COUNT(DISTINCT value)", "string", true],
    ["COUNT(DISTINCT value)", "number", false],
    ["MAX(value)", "string", false],
    ["MAX(value)", "number", true],
  ] as const)(
    "reuses an existing table for %s on a %s column: %s",
    (aggregation, datatype, reuse) => {
      const { groups, errors } = groupLegacyMetricsIntoFactTables(
        [
          legacy("m", "SELECT user_id, timestamp, v AS value FROM t", {
            aggregation,
          }),
        ],
        {
          ...options(),
          existingFactTables: [
            {
              id: "ft_existing",
              name: "Existing",
              sql: "SELECT user_id, timestamp, v FROM t",
              userIdTypes: ["user_id"],
              columns: [
                {
                  column: "v",
                  name: "v",
                  description: "",
                  datatype,
                  numberFormat: "",
                  deleted: false,
                  dateCreated: new Date(),
                  dateUpdated: new Date(),
                },
              ],
            },
          ],
        },
      );
      expect(errors).toEqual([]);
      expect(groups[0].metrics[0].numerator.column).toBe("v");
      expect(groups[0].existing).toBe(reuse);
    },
  );

  it("keeps a count distinct value apart from the same column summed", () => {
    const sql = "SELECT user_id, timestamp, v AS value FROM t";
    const { groups, errors } = groupLegacyMetricsIntoFactTables(
      [
        legacy("cd", sql, { aggregation: "COUNT(DISTINCT value)" }),
        legacy("sum", sql),
        legacy("max", sql, { aggregation: "MAX(value)" }),
      ],
      options(),
    );
    expect(errors).toEqual([]);
    expect(groups).toHaveLength(1);
    expect(groups[0].factTable.sql).toBe(
      "SELECT \n  user_id,\n  timestamp,\n  v,\n  v AS v_2\nFROM t",
    );
    expect(
      groups[0].factTable.columns.map((c) => [c.column, c.datatype]),
    ).toEqual([
      ["user_id", "string"],
      ["timestamp", "date"],
      ["v", "string"],
      ["v_2", "number"],
    ]);
    expect(groups[0].metrics.map((m) => m.numerator.column)).toEqual([
      "v",
      "v_2",
      "v_2",
    ]);
  });

  it("does not deduplicate the rows behind a DISTINCT over aggregated rows", () => {
    const { groups, errors } = groupLegacyMetricsIntoFactTables(
      [
        legacy(
          "n",
          "SELECT DISTINCT user_id, ts AS timestamp, COUNT(*) AS value FROM t GROUP BY user_id, ts",
        ),
      ],
      options(),
    );
    expect(errors).toEqual([]);
    expect(groups[0].factTable.sql).toBe(
      "SELECT \n  user_id,\n  ts AS timestamp\nFROM t",
    );
    expect(groups[0].metrics[0].numerator.column).toBe("$$count");
  });

  it("drops capping and window values the legacy engine ignored", () => {
    const sql = "SELECT user_id, timestamp, v AS value FROM t";
    const { groups, errors } = groupLegacyMetricsIntoFactTables(
      [
        legacy("bin", sql, {
          type: "binomial",
          cappingSettings: { type: "absolute", value: 5 },
        }),
        legacy("zero", sql, {
          cappingSettings: { type: "percentile", value: 0, ignoreZeros: true },
        }),
        legacy("kept", sql, {
          cappingSettings: { type: "percentile", value: 0.99 },
        }),
        legacy("custom", sql, {
          aggregation: "SUM(value)",
          cappingSettings: { type: "percentile", value: 0.99 },
        }),
        legacy("win", sql, {
          windowSettings: {
            type: "",
            delayValue: 2,
            delayUnit: "hours",
            // Stored like this in old documents
            windowValue: null as unknown as number,
            windowUnit: "hours",
          },
        }),
      ],
      options(),
    );
    expect(errors).toEqual([]);
    const byId = Object.fromEntries(
      groups.flatMap((g) => g.metrics).map((m) => [m.id, m]),
    );
    expect(byId["fact__bin"].cappingSettings).toEqual({ type: "", value: 0 });
    expect(byId["fact__zero"].cappingSettings).toEqual({ type: "", value: 0 });
    expect(byId["fact__kept"].cappingSettings).toEqual({
      type: "percentile",
      value: 0.99,
    });
    // A custom SUM is NULL for a user with no rows, which the legacy engine
    // left out of the percentile
    expect(byId["fact__custom"].cappingSettings).toEqual({
      type: "percentile",
      value: 0.99,
      ignoreZeros: true,
    });
    expect(byId["fact__win"].windowSettings).toMatchObject({
      delayValue: 2,
      windowValue: 0,
    });
  });

  it("maps custom aggregations, ratios and ignoreNulls", () => {
    const { groups, errors } = groupLegacyMetricsIntoFactTables(
      [
        legacy("max", "SELECT user_id, timestamp, v AS value FROM t", {
          aggregation: "MAX(value)",
        }),
        legacy("cd", "SELECT user_id, timestamp, v AS value FROM t", {
          aggregation: "COUNT(DISTINCT value)",
        }),
        legacy("cnt", "SELECT user_id, timestamp, v AS value FROM t", {
          aggregation: "COUNT(*)",
        }),
        legacy("cv", "SELECT user_id, timestamp, v AS value FROM t", {
          aggregation: "COUNT(value)",
        }),
        legacy("one", "SELECT user_id, timestamp, v AS value FROM t", {
          aggregation: "1",
        }),
        legacy("num", "SELECT user_id, timestamp, v AS value FROM t", {
          denominator: "den",
        }),
        legacy("den", "SELECT user_id, timestamp, w AS value FROM u"),
        legacy("nn", "SELECT user_id, timestamp, v AS value FROM t", {
          ignoreNulls: true,
        }),
        legacy("nncd", "SELECT user_id, timestamp, v AS value FROM t", {
          ignoreNulls: true,
          aggregation: "COUNT(DISTINCT value)",
        }),
        legacy("nncap", "SELECT user_id, timestamp, v AS value FROM t", {
          ignoreNulls: true,
          cappingSettings: { type: "absolute", value: 5 },
        }),
        legacy("overcap", "SELECT user_id, timestamp, v AS value FROM t", {
          denominator: "nncap",
        }),
        legacy("csum", "SELECT user_id, timestamp, v AS value FROM t", {
          aggregation: "COALESCE(SUM(value), 0)",
        }),
        legacy("bad", "SELECT user_id, timestamp, v AS value FROM t", {
          aggregation: "AVG(value)",
        }),
        legacy("capnum", "SELECT user_id, timestamp, v AS value FROM t", {
          denominator: "capden",
          cappingSettings: { type: "absolute", value: 5 },
        }),
        legacy("capden", "SELECT user_id, timestamp, w AS value FROM u", {
          cappingSettings: { type: "absolute", value: 5, ignoreZeros: false },
        }),
        legacy("overwin", "SELECT user_id, timestamp, v AS value FROM t", {
          denominator: "win",
        }),
        legacy("win", "SELECT user_id, timestamp, w AS value FROM u", {
          windowSettings: {
            type: "conversion",
            delayValue: 0,
            delayUnit: "hours",
            windowValue: 24,
            windowUnit: "hours",
          },
        }),
        legacy("overnn", "SELECT user_id, timestamp, v AS value FROM t", {
          denominator: "nn",
        }),
        legacy("overbad", "SELECT user_id, timestamp, v AS value FROM t", {
          denominator: "bad",
        }),
      ],
      options(),
    );
    const byId = Object.fromEntries(
      groups.flatMap((g) => g.metrics).map((m) => [m.id, m]),
    );
    expect(byId["fact__max"].numerator.aggregation).toBe("max");
    expect(byId["fact__cd"].numerator.aggregation).toBe("count distinct");
    expect(byId["fact__csum"].numerator.aggregation).toBe("sum");
    expect(byId["fact__cnt"].numerator.column).toBe("$$count");
    // Both legacy COUNT forms skip null values.
    expect(byId["fact__cnt"].numerator).toEqual(byId["fact__cv"].numerator);
    expect(byId["fact__cv"].numerator).toMatchObject({
      column: "$$count",
      rowFilters: [{ operator: "not_null", column: "v" }],
    });
    expect(byId["fact__one"]).toMatchObject({
      metricType: "proportion",
      numerator: { column: "$$distinctUsers" },
    });
    expect(byId["fact__num"]).toMatchObject({
      metricType: "ratio",
      numerator: { factTableId: "ft_1", column: "v", aggregation: "sum" },
      denominator: { factTableId: "ft_2", column: "w", aggregation: "sum" },
    });
    expect(byId["fact__nn"]).toMatchObject({
      metricType: "ratio",
      denominator: {
        factTableId: "ft_1",
        column: "$$distinctUsers",
        aggregateFilterColumn: "v",
        aggregateFilter: "!= 0",
      },
    });
    // A distinct count is not a number to compare with 0
    expect(byId["fact__nncd"].denominator).toEqual({
      factTableId: "ft_1",
      column: "$$distinctUsers",
      rowFilters: [
        { operator: "not_null", column: byId["fact__cd"].numerator.column },
      ],
    });
    // One window and cap cover both sides of a ratio, so they have to agree
    expect(byId["fact__capnum"]).toMatchObject({
      metricType: "ratio",
      cappingSettings: { type: "absolute", value: 5 },
    });
    expect(errors).toEqual([
      { metricId: "bad", error: "Unsupported custom aggregation: AVG(value)" },
      {
        metricId: "nncap",
        error: '"Ignore nulls" is not supported together with capping',
      },
      {
        metricId: "overcap",
        error: 'Denominator metric "Metric nncap" could not be converted',
      },
      {
        metricId: "overwin",
        error:
          'Denominator metric "Metric win" has a different conversion window, delay or cap, and a Fact Metric ratio applies one to both sides',
      },
      {
        metricId: "overnn",
        error:
          'Denominator metric "Metric nn" uses "ignore nulls", which is not supported on ratio metrics',
      },
      // Named as the user knows it, not by its id
      {
        metricId: "overbad",
        error: 'Denominator metric "Metric bad" could not be converted',
      },
    ]);
  });

  it("merges metrics whose user id types are a subset or disjoint, but not conflicting", () => {
    const { groups } = groupLegacyMetricsIntoFactTables(
      [
        legacy(
          "both",
          "SELECT uid AS user_id, aid AS anonymous_id, ts AS timestamp FROM t",
          {
            type: "binomial",
            userIdTypes: ["user_id", "anonymous_id"],
          },
        ),
        legacy("user", "SELECT uid AS user_id, ts AS timestamp FROM t", {
          type: "binomial",
        }),
        legacy("device", "SELECT did AS device_id, ts AS timestamp FROM t", {
          type: "binomial",
          userIdTypes: ["device_id"],
        }),
        legacy("other", "SELECT other_id AS user_id, ts AS timestamp FROM t", {
          type: "binomial",
        }),
        legacy(
          "other2",
          "SELECT other_id AS user_id, aid AS anonymous_id, ts AS timestamp FROM t",
          {
            type: "binomial",
            userIdTypes: ["user_id", "anonymous_id"],
          },
        ),
      ],
      options(),
    );
    expect(
      groups.map((g) => [g.factTable.userIdTypes, g.metrics.map((m) => m.id)]),
    ).toEqual([
      [
        ["user_id", "anonymous_id", "device_id"],
        ["fact__both", "fact__user", "fact__device"],
      ],
      [
        ["user_id", "anonymous_id"],
        ["fact__other", "fact__other2"],
      ],
    ]);
    expect(groups[0].factTable.sql).toBe(
      "SELECT \n  uid AS user_id,\n  aid AS anonymous_id,\n  ts AS timestamp,\n  did AS device_id\nFROM t",
    );
  });

  it("accepts qualified and quoted user id columns", () => {
    const { groups, errors } = groupLegacyMetricsIntoFactTables(
      [
        legacy("a", "SELECT e.user_id, e.ts AS timestamp FROM t e", {
          type: "binomial",
        }),
        legacy("b", 'SELECT e."user_id", e.ts AS timestamp FROM t e', {
          type: "binomial",
        }),
      ],
      options(),
    );
    expect(errors).toEqual([]);
    // Same output column name, but different expressions for the id type, so
    // they land in separate tables
    expect(
      groups.map((g) => [g.factTable.userIdTypes, g.factTable.sql]),
    ).toEqual([
      [["user_id"], "SELECT \n  e.user_id,\n  e.ts AS timestamp\nFROM t e"],
      [["user_id"], 'SELECT \n  e."user_id",\n  e.ts AS timestamp\nFROM t e'],
    ]);
  });

  it("flattens additive GROUP BY values and preserves non-additive ones", () => {
    const { groups, errors } = groupLegacyMetricsIntoFactTables(
      [
        legacy(
          "sum",
          "SELECT user_id, DATE(ts) AS timestamp, SUM(amt) AS value FROM t GROUP BY 1, 2",
        ),
        legacy(
          "cnt",
          "SELECT user_id, DATE(ts) AS timestamp, COUNT(*) AS value FROM t GROUP BY 1, 2",
        ),
        legacy(
          "cntx",
          "SELECT user_id, DATE(ts) AS timestamp, COUNT(o.id) AS value FROM t GROUP BY 1, 2",
        ),
        legacy(
          "cd",
          "SELECT user_id, DATE(ts) AS timestamp, COUNT(DISTINCT sess) AS value FROM t GROUP BY 1, 2",
        ),
        legacy(
          "max",
          "SELECT user_id, DATE(ts) AS timestamp, MAX(amt) AS value FROM t GROUP BY 1, 2",
          {
            type: "revenue",
          },
        ),
        legacy(
          "bin",
          "SELECT user_id, DATE(ts) AS timestamp, COUNT(*) AS n FROM t GROUP BY 1, 2",
          {
            type: "binomial",
          },
        ),
        legacy(
          "custom",
          "SELECT user_id, DATE(ts) AS timestamp, SUM(amt) AS value FROM t GROUP BY 1, 2",
          {
            aggregation: "MAX(value)",
          },
        ),
        legacy(
          "mints",
          "SELECT user_id, MIN(ts) AS timestamp FROM t GROUP BY 1",
          { type: "binomial" },
        ),
        legacy(
          "maxts",
          "SELECT user_id, MAX(ts) AS timestamp FROM t GROUP BY 1",
          { type: "binomial" },
        ),
        legacy(
          "maxid",
          "SELECT MAX(user_id) AS user_id, ts AS timestamp FROM t GROUP BY 2",
          { type: "binomial" },
        ),
        legacy(
          "finer",
          "SELECT user_id, DATE(ts) AS timestamp, SUM(amt) AS value FROM t GROUP BY 1, 2, session",
        ),
      ],
      options(),
    );
    expect(errors).toEqual([
      {
        metricId: "maxid",
        error: "Aggregated user id (one row per group) is not supported",
      },
    ]);
    expect(groups[0].metrics.map((m) => m.id)).toContain("fact__finer");
    // What raw rows cannot rebuild keeps its SQL: a custom aggregation over
    // grouped rows, and the first or last event per user
    expect(groups.slice(3).map((g) => g.factTable.sql)).toEqual([
      "SELECT user_id, DATE(ts) AS timestamp, SUM(amt) AS value FROM t GROUP BY 1, 2",
      "SELECT user_id, MIN(ts) AS timestamp FROM t GROUP BY 1",
      "SELECT user_id, MAX(ts) AS timestamp FROM t GROUP BY 1",
    ]);
    expect(groups[0].factTable.sql).toBe(
      "SELECT \n  user_id,\n  date(ts) AS timestamp,\n  amt,\n  o.id\nFROM t",
    );
    const byId = Object.fromEntries(
      groups.flatMap((g) => g.metrics).map((m) => [m.id, m.numerator]),
    );
    expect(byId["fact__sum"]).toMatchObject({
      column: "amt",
      aggregation: "sum",
      rowFilters: [],
    });
    expect(byId["fact__cnt"]).toMatchObject({
      column: "$$count",
      rowFilters: [],
    });
    expect(byId["fact__cntx"]).toMatchObject({
      column: "$$count",
      rowFilters: [{ operator: "not_null", column: "id" }],
    });
    for (const [id, expression] of [
      ["cd", "COUNT(DISTINCT sess)"],
      ["max", "MAX(amt)"],
    ]) {
      const group = groups.find((g) =>
        g.metrics.some((m) => m.id === `fact__${id}`),
      );
      expect(group?.factTable.sql).toBe(
        `SELECT user_id, DATE(ts) AS timestamp, ${expression} AS value FROM t GROUP BY 1, 2`,
      );
      expect(byId[`fact__${id}`]).toMatchObject({
        column: "value",
        aggregation: "sum",
        rowFilters: [],
      });
      expect(
        group?.factTable.columns?.find((c) => c.column === "value"),
      ).toMatchObject({
        datatype: "number",
      });
    }
    expect(byId["fact__bin"]).toMatchObject({ column: "$$distinctUsers" });
    expect(byId["fact__custom"]).toMatchObject({
      column: "value",
      aggregation: "max",
    });
    expect(groups[0].factTable.dedupe).toBeUndefined();
  });

  it.each(["user_id, timestamp, value", "1, 2, 3", "ALL"])(
    "shares deduplication GROUP BY %s with an ungrouped metric",
    (groupBy) => {
      const sql = "SELECT user_id, timestamp, value FROM t";
      const { groups, errors } = groupLegacyMetricsIntoFactTables(
        [legacy("deduped", `${sql} GROUP BY ${groupBy}`), legacy("raw", sql)],
        options(),
      );
      expect(errors).toEqual([]);
      expect(groups).toHaveLength(1);
      expect(groups[0].factTable.sql).toBe(
        "SELECT DISTINCT \n  user_id,\n  timestamp,\n  value\nFROM t",
      );
      expect(groups[0].metrics.map((m) => m.numerator)).toEqual([
        {
          factTableId: "ft_1",
          column: "value",
          aggregation: "sum",
          rowFilters: [],
        },
        {
          factTableId: "ft_1",
          column: "value",
          aggregation: "sum",
          rowFilters: [],
        },
      ]);
    },
  );

  it("drops constant value columns and restores the original value column name", () => {
    const { groups, errors } = groupLegacyMetricsIntoFactTables(
      [
        legacy("one", "SELECT user_id, timestamp, 1 AS value FROM t"),
        legacy("bin", "SELECT user_id, timestamp, 1 AS value FROM t", {
          type: "binomial",
        }),
        legacy("two", "SELECT user_id, timestamp, 2 AS value FROM t"),
        legacy(
          "qualified",
          "SELECT user_id, timestamp, t.amount AS value FROM t",
        ),
        legacy("expr", "SELECT user_id, timestamp, amount * 2 AS value FROM t"),
      ],
      options(),
    );
    expect(errors).toEqual([]);
    expect(groups).toHaveLength(1);
    // The constant column is gone; `t.amount` keeps its own name
    expect(groups[0].factTable.sql).toBe(
      "SELECT \n  user_id,\n  timestamp,\n  2 AS value,\n  t.amount,\n  amount * 2 AS value_2\nFROM t",
    );
    const byId = Object.fromEntries(groups[0].metrics.map((m) => [m.id, m]));
    expect(byId["fact__one"]).toMatchObject({
      metricType: "mean",
      numerator: { column: "$$count" },
    });
    expect(byId["fact__one"].numerator.aggregation).toBeUndefined();
    expect(byId["fact__bin"].numerator).toMatchObject({
      column: "$$distinctUsers",
    });
    // Only a constant 1 is a row count
    expect(byId["fact__two"].numerator).toMatchObject({
      column: "value",
      aggregation: "sum",
    });
    expect(byId["fact__qualified"].numerator).toMatchObject({
      column: "amount",
      aggregation: "sum",
    });
    expect(byId["fact__expr"].numerator).toMatchObject({
      column: "value_2",
      aggregation: "sum",
    });
  });

  it("makes Fact Table names unique against existing tables", () => {
    const { groups } = groupLegacyMetricsIntoFactTables(
      [
        legacy("a", "SELECT user_id, ts AS timestamp FROM orders", {
          type: "binomial",
        }),
        legacy("b", "SELECT user_id, created AS timestamp FROM orders", {
          type: "binomial",
        }),
        legacy("c", "SELECT user_id, updated AS timestamp FROM orders", {
          type: "binomial",
        }),
      ],
      {
        ...options(),
        existingFactTables: [
          {
            id: "ftb_1",
            name: "Orders",
            sql: "SELECT user_id, other AS timestamp FROM orders",
            userIdTypes: ["user_id"],
          },
          {
            id: "ftb_2",
            name: "orders (2)",
            sql: "SELECT user_id, another AS timestamp FROM orders",
            userIdTypes: ["user_id"],
          },
        ],
      },
    );
    // "orders" and "orders (2)" are taken, case-insensitively
    expect(groups.map((g) => g.factTable.name)).toEqual([
      "orders (3)",
      "orders (4)",
      "orders (5)",
    ]);
  });

  it("allows any metric type as an intermediate funnel step", () => {
    const { groups, errors } = groupLegacyMetricsIntoFactTables(
      [
        // Legacy never read an intermediate step's value, only whether the
        // user had a row, so a count metric mid-chain is a faithful gate
        legacy("spend", "SELECT user_id, timestamp, v AS value FROM t"),
        legacy("cart", "SELECT user_id, timestamp FROM t WHERE e = 'cart'", {
          type: "binomial",
          denominator: "spend",
        }),
        legacy("buy", "SELECT user_id, timestamp FROM t WHERE e = 'buy'", {
          type: "binomial",
          denominator: "cart",
        }),
        // The final metric's value IS used by legacy, so a funnel would lose it
        legacy("rev", "SELECT user_id, timestamp, v AS value FROM t", {
          type: "revenue",
          denominator: "cart",
        }),
      ],
      options(),
    );
    const byId = Object.fromEntries(
      groups.flatMap((g) => g.metrics).map((m) => [m.id, m]),
    );
    expect(byId["fact__buy"]).toMatchObject({
      metricType: "funnel",
      // A metric-level window would also cap each step from exposure
      windowSettings: { type: "", windowValue: 0 },
    });
    expect(byId["fact__buy"].funnelSettings?.steps.map((s) => s.name)).toEqual([
      "Metric spend",
      "Metric cart",
      "Metric buy",
    ]);
    // Each Fact Metric replaces only the metric it was converted from
    expect(byId["fact__buy"].replaces).toEqual(["buy"]);
    expect(errors).toEqual([
      {
        metricId: "rev",
        error:
          "The legacy engine only counted this revenue metric's value after its denominator's conversion, which a Fact Metric cannot do. Rebuild it by hand as a ratio if that difference is acceptable.",
      },
    ]);
  });

  it("refuses a non-binomial metric over a binomial denominator", () => {
    const rev = legacy("rev", "SELECT user_id, timestamp, v AS value FROM t", {
      type: "revenue",
      denominator: "cart",
    });
    const cart = (overrides: Partial<MetricInterface> = {}) =>
      legacy("cart", "SELECT user_id, timestamp FROM t WHERE e = 'cart'", {
        type: "binomial",
        ...overrides,
      });
    const view = legacy("view", "SELECT user_id, timestamp FROM t", {
      type: "binomial",
    });
    // A ratio would also count the revenue from before the user reached the
    // cart: over one step, a chain of them, or one migrated in an earlier run
    const refused = [
      {
        metricId: "rev",
        error:
          "The legacy engine only counted this revenue metric's value after its denominator's conversion, which a Fact Metric cannot do. Rebuild it by hand as a ratio if that difference is acceptable.",
      },
    ];
    expect(
      groupLegacyMetricsIntoFactTables([cart(), rev], options()).errors,
    ).toEqual(refused);
    expect(
      groupLegacyMetricsIntoFactTables(
        [view, cart({ denominator: "view" }), rev],
        options(),
      ).errors,
    ).toEqual(refused);
    expect(
      groupLegacyMetricsIntoFactTables([rev], {
        ...options(),
        getMigratedFactMetric: (id) =>
          id === "cart" ? migrated("cart") : undefined,
      }).errors,
    ).toEqual(refused);
  });

  it("rebuilds a funnel from a denominator migrated in an earlier run", () => {
    const { groups, errors } = groupLegacyMetricsIntoFactTables(
      [
        legacy("buy", "SELECT user_id, timestamp FROM t WHERE e = 'buy'", {
          type: "binomial",
          denominator: "cart",
        }),
      ],
      {
        ...options(),
        getMigratedFactMetric: (id) =>
          id === "cart" ? migrated("cart") : undefined,
      },
    );
    expect(errors).toEqual([]);
    const buy = groups.flatMap((g) => g.metrics)[0];
    expect(buy).toMatchObject({ metricType: "funnel" });
    expect(buy.funnelSettings?.steps).toEqual([
      {
        name: "Fact cart",
        factTableId: "ftb_old",
        rowFilters: [{ column: "e", operator: "=", values: ["cart"] }],
        optional: false,
        conversionWindow: { unit: "hours", value: 72 },
      },
      expect.objectContaining({ name: "Metric buy", factTableId: "ft_1" }),
    ]);
  });

  it("extends a funnel that was itself migrated in an earlier run", () => {
    const { groups, errors } = groupLegacyMetricsIntoFactTables(
      [
        legacy("buy", "SELECT user_id, timestamp FROM t", {
          type: "binomial",
          denominator: "cart",
        }),
      ],
      {
        ...options(),
        getMigratedFactMetric: (id) =>
          id === "cart"
            ? {
                ...migrated("cart"),
                metricType: "funnel" as const,
                numerator: null,
                funnelSettings: {
                  steps: [
                    step("Fact view", "ftb_a"),
                    step("Fact cart", "ftb_old"),
                  ],
                },
              }
            : undefined,
      },
    );
    expect(errors).toEqual([]);
    const buy = groups.flatMap((g) => g.metrics)[0];
    expect(buy.funnelSettings?.steps.map((s) => s.name)).toEqual([
      "Fact view",
      "Fact cart",
      "Metric buy",
    ]);
  });

  it("uses a migrated non-binomial denominator as a ratio denominator", () => {
    const { groups, errors } = groupLegacyMetricsIntoFactTables(
      [
        legacy("rev", "SELECT user_id, timestamp, v AS value FROM t", {
          type: "revenue",
          denominator: "orders",
        }),
      ],
      {
        ...options(),
        getMigratedFactMetric: (id) =>
          id === "orders"
            ? { ...migrated("orders"), metricType: "mean" as const }
            : undefined,
      },
    );
    expect(errors).toEqual([]);
    const rev = groups.flatMap((g) => g.metrics)[0];
    expect(rev).toMatchObject({
      metricType: "ratio",
      denominator: { factTableId: "ftb_old", column: "$$distinctUsers" },
    });
  });

  it("still fails when a denominator has no Fact Metric to rebuild from", () => {
    const { groups, errors } = groupLegacyMetricsIntoFactTables(
      [
        legacy("buy", "SELECT user_id, timestamp FROM t", {
          type: "binomial",
          denominator: "cart",
        }),
      ],
      options(),
    );
    expect(groups).toHaveLength(0);
    expect(errors).toEqual([
      {
        metricId: "buy",
        error: 'Denominator metric "cart" could not be converted',
      },
    ]);
  });

  it("rejects a migrated denominator that is itself a ratio", () => {
    const { errors } = groupLegacyMetricsIntoFactTables(
      [
        legacy("rev", "SELECT user_id, timestamp, v AS value FROM t", {
          type: "revenue",
          denominator: "orders",
        }),
      ],
      {
        ...options(),
        getMigratedFactMetric: (id) =>
          id === "orders"
            ? { ...migrated("orders"), metricType: "ratio" as const }
            : undefined,
      },
    );
    expect(errors).toEqual([
      {
        metricId: "rev",
        error: "Nested denominators are only supported for binomial funnels",
      },
    ]);
  });

  it("drops owner ids that are no longer organization members", () => {
    const { groups, errors } = groupLegacyMetricsIntoFactTables(
      [
        legacy("gone", "SELECT user_id, timestamp FROM t", {
          type: "binomial",
          owner: "u_gone",
        }),
        legacy("here", "SELECT user_id, ts AS timestamp FROM t", {
          type: "binomial",
          owner: "u_here",
        }),
        legacy("name", "SELECT user_id, created AS timestamp FROM t", {
          type: "binomial",
          owner: "Someone Legacy",
        }),
      ],
      { ...options(), isKnownOwner: (id) => id === "u_here" },
    );
    expect(errors).toEqual([]);
    const byId = Object.fromEntries(
      groups.flatMap((g) => g.metrics).map((m) => [m.id, m.owner]),
    );
    expect(byId["fact__gone"]).toBe("");
    expect(byId["fact__here"]).toBe("u_here");
    // Emails and display names are left alone; only ids are validated
    expect(byId["fact__name"]).toBe("Someone Legacy");
  });

  it("skips metrics whose definition is synced from elsewhere", () => {
    const { groups, errors } = groupLegacyMetricsIntoFactTables(
      [
        legacy("cfg", "SELECT user_id, timestamp FROM t", {
          type: "binomial",
          managedBy: "config",
        }),
        legacy("api", "SELECT user_id, timestamp FROM t", {
          type: "binomial",
          managedBy: "api",
        }),
        legacy("ok", "SELECT user_id, timestamp FROM t", { type: "binomial" }),
      ],
      options(),
    );
    expect(groups).toHaveLength(1);
    expect(groups[0].metrics.map((m) => m.id)).toEqual(["fact__ok"]);
    expect(errors).toEqual([
      {
        metricId: "cfg",
        error: "Defined in config.yml; migrate it there instead",
      },
      {
        metricId: "api",
        error: "Managed by the API; migrate it in the system that syncs it",
      },
    ]);
  });

  it("ignores identifier types the Data Source does not define", () => {
    const { groups, errors } = groupLegacyMetricsIntoFactTables(
      [
        legacy("a", "SELECT user_id, device_id, timestamp FROM t", {
          type: "binomial",
          userIdTypes: ["user_id", "device_id"],
        }),
        legacy("b", "SELECT device_id, timestamp FROM t", {
          type: "binomial",
          userIdTypes: ["device_id"],
        }),
      ],
      { ...options(), userIdTypes: ["user_id", "anonymous_id"] },
    );
    expect(groups[0].factTable.userIdTypes).toEqual(["user_id"]);
    expect(groups[0].factTable.sql).toBe(
      "SELECT \n  user_id,\n  device_id,\n  timestamp\nFROM t",
    );
    expect(errors).toEqual([
      {
        metricId: "b",
        error:
          "None of the metric's identifier types (device_id) are defined on the Data Source",
      },
    ]);
  });

  it("drops user id types the SQL does not select", () => {
    const { groups, errors } = groupLegacyMetricsIntoFactTables(
      [
        legacy("a", "SELECT anonymous_id, timestamp FROM t", {
          type: "binomial",
          userIdTypes: ["anonymous_id", "user_id"],
        }),
        legacy("b", "SELECT device_id, timestamp FROM t", {
          type: "binomial",
          userIdTypes: ["anonymous_id", "user_id"],
        }),
      ],
      options(),
    );
    expect(groups[0].factTable.userIdTypes).toEqual(["anonymous_id"]);
    expect(errors).toEqual([
      {
        metricId: "b",
        error: "SQL does not select any user id column (anonymous_id, user_id)",
      },
    ]);
  });

  it("converts query-builder metrics through synthesized SQL", () => {
    const { groups, errors } = groupLegacyMetricsIntoFactTables(
      [
        legacy("bin", "", {
          queryFormat: "builder",
          type: "binomial",
          table: "events",
          userIdTypes: ["user_id", "anonymous_id"],
          userIdColumns: { user_id: "uid" },
          conditions: [{ column: "event", operator: "=", value: "it's" }],
        }),
        legacy("cnt", "", {
          queryFormat: "builder",
          table: "events",
          timestampColumn: "ts",
          userIdColumns: { user_id: "uid" },
        }),
        legacy("rev", "", {
          queryFormat: "builder",
          type: "revenue",
          table: "public.events",
          column: "amount",
          userIdColumns: { user_id: "uid" },
          conditions: [{ column: "event", operator: "~", value: "^buy" }],
        }),
        legacy("js", "", {
          queryFormat: "builder",
          type: "binomial",
          table: "events",
          conditions: [{ column: "event", operator: "=>", value: "x" }],
        }),
      ],
      { ...options(), defaultSchema: "public" },
    );
    expect(errors).toEqual([
      { metricId: "js", error: "Custom javascript conditions are not SQL" },
    ]);
    expect(
      groups.map((g) => [g.factTable.sql, g.metrics.map((m) => m.id)]),
    ).toEqual([
      [
        "SELECT \n  uid AS user_id,\n  anonymous_id,\n  received_at AS timestamp,\n  amount,\n  event\nFROM public.events",
        ["fact__bin", "fact__rev"],
      ],
      [
        "SELECT \n  uid AS user_id,\n  ts AS timestamp\nFROM public.events",
        ["fact__cnt"],
      ],
    ]);
    const byId = Object.fromEntries(
      groups.flatMap((g) => g.metrics).map((m) => [m.id, m]),
    );
    expect(byId["fact__bin"].numerator).toMatchObject({
      column: "$$distinctUsers",
      rowFilters: [{ operator: "=", column: "event", values: ["it's"] }],
    });
    expect(byId["fact__cnt"].numerator).toMatchObject({ column: "$$count" });
    // An operator with no typed filter still reads one column
    expect(byId["fact__rev"].numerator).toMatchObject({
      column: "amount",
      aggregation: "max",
      rowFilters: [{ operator: "sql_expr", values: ["event ~ '^buy'"] }],
    });
  });

  it("reports unconvertible metrics without blocking the batch", () => {
    const { groups, errors } = groupLegacyMetricsIntoFactTables(
      [
        legacy("ok", "SELECT user_id, timestamp FROM t", { type: "binomial" }),
        legacy("cte", "WITH x AS (SELECT 1) SELECT user_id, timestamp FROM x"),
        legacy("nots", "SELECT user_id, v AS value FROM t"),
        legacy("nouid", "SELECT anonymous_id, timestamp FROM t", {
          type: "binomial",
        }),
        legacy("noval", "SELECT user_id, timestamp FROM t"),
        legacy("builder", "", { queryFormat: "builder" }),
      ],
      options(),
    );
    expect(groups).toHaveLength(1);
    expect(errors.map((e) => e.metricId)).toEqual([
      "cte",
      "nots",
      "nouid",
      "noval",
      "builder",
    ]);
  });

  it("elevates filters shared by every metric and names tables after them", () => {
    const { groups } = groupLegacyMetricsIntoFactTables(
      [
        legacy(
          "a",
          "SELECT user_pseudo_id AS user_id, ts AS timestamp FROM `p.d.events` WHERE event_name = 'orders' AND e.status = 'paid'",
          { type: "binomial" },
        ),
        legacy(
          "b",
          "SELECT user_pseudo_id AS user_id, ts AS timestamp, v AS value FROM `p.d.events` WHERE e.status IN ('paid', 'refunded') AND event_name = 'orders'",
        ),
        legacy(
          "c",
          "SELECT user_pseudo_id AS user_id, created AS timestamp FROM `p.d.events` WHERE event_name = 'orders'",
          { type: "binomial" },
        ),
        legacy(
          "d",
          "SELECT user_id, ts AS timestamp FROM (SELECT * FROM x) sub",
          {
            type: "binomial",
            name: "Subquery metric",
          },
        ),
      ],
      { ...options(), datasourceType: "bigquery" },
    );
    expect(groups.map((g) => [g.factTable.name, g.factTable.sql])).toEqual([
      [
        "events - orders",
        "SELECT \n  user_pseudo_id AS user_id,\n  ts AS timestamp,\n  v,\n  e.status\nFROM `p.d.events`\nWHERE (event_name = 'orders')",
      ],
      [
        "events - orders (2)",
        "SELECT \n  user_pseudo_id AS user_id,\n  created AS timestamp\nFROM `p.d.events`\nWHERE (event_name = 'orders')",
      ],
      [
        "Subquery metric",
        "SELECT \n  user_id,\n  ts AS timestamp\nFROM (SELECT * FROM x) sub",
      ],
    ]);
    expect(groups[0].metrics.map((m) => m.numerator.rowFilters)).toEqual([
      [{ operator: "=", column: "status", values: ["paid"] }],
      [{ operator: "in", column: "status", values: ["paid", "refunded"] }],
    ]);
    expect(groups[0].factTable.columns?.map((c) => c.column)).toEqual([
      "user_id",
      "timestamp",
      "v",
      "status",
    ]);
  });

  it("copies metric settings and derives fact table metadata", () => {
    const { groups } = groupLegacyMetricsIntoFactTables(
      [
        legacy("a", "SELECT user_id, timestamp, v AS value FROM t", {
          type: "revenue",
          tags: ["x"],
          projects: ["p1"],
          inverse: true,
          status: "archived",
          regressionAdjustmentEnabled: true,
          managedBy: "admin",
        }),
        legacy("b", "SELECT user_id, timestamp FROM t", {
          type: "binomial",
          tags: ["y"],
          projects: ["p2"],
        }),
      ],
      options(),
    );
    const [g] = groups;
    expect(g.factTable).toMatchObject({
      tags: ["x", "y"],
      projects: ["p1", "p2"],
      organization: "org",
      datasource: "ds",
    });
    expect(
      g.factTable.columns?.find((c) => c.column === "v")?.numberFormat,
    ).toBe("currency");
    expect(g.metrics[0]).toMatchObject({
      inverse: true,
      archived: true,
      regressionAdjustmentEnabled: true,
      managedBy: "admin",
      tags: ["x"],
      projects: ["p1"],
    });
    expect(g.metrics[1].managedBy).toBe("");
  });

  it("keeps CTEs in the fact table SQL and in the grouping key", () => {
    const cte = "WITH a AS (SELECT uid, ts FROM b)";
    const other = "WITH a AS (SELECT uid, ts FROM c)";
    const tail = "SELECT uid AS user_id, ts AS timestamp FROM a WHERE x = 'y'";
    const { groups, errors } = groupLegacyMetricsIntoFactTables(
      [
        legacy("m1", `${cte} ${tail}`, { type: "binomial" }),
        legacy("m2", `${cte} ${tail}`, { type: "binomial" }),
        legacy("m3", `${other} ${tail}`, { type: "binomial" }),
      ],
      options(),
    );
    expect(errors).toEqual([]);
    expect(groups).toHaveLength(2);
    expect(groups[0].metrics.map((m) => m.id)).toEqual([
      "fact__m1",
      "fact__m2",
    ]);
    expect(groups[0].factTable.sql).toBe(
      `${cte}\nSELECT \n  uid AS user_id,\n  ts AS timestamp\nFROM a\nWHERE (x = 'y')`,
    );
    expect(groups[1].factTable.sql.startsWith(other)).toBe(true);
  });

  it("wraps a set operation as the fact table row source", () => {
    const sql =
      "SELECT a AS user_id, b AS timestamp FROM t WHERE x = 1 UNION ALL SELECT c AS user_id, d AS timestamp FROM v";
    const { groups, errors } = groupLegacyMetricsIntoFactTables(
      [legacy("m1", sql, { type: "binomial" })],
      options(),
    );
    expect(errors).toEqual([]);
    expect(groups[0].factTable.sql).toBe(
      `SELECT \n  user_id,\n  timestamp\nFROM (${sql}) u`,
    );
    expect(groups[0].factTable.columns?.map((c) => c.column)).toEqual([
      "user_id",
      "timestamp",
    ]);
    // The branch filters are already applied inside, so none are re-applied
    expect(groups[0].metrics[0].numerator.rowFilters ?? []).toEqual([]);
  });

  it("keeps SELECT * SQL verbatim and assumes the legacy column names", () => {
    const { groups, errors } = groupLegacyMetricsIntoFactTables(
      [
        legacy("m1", "SELECT * FROM t WHERE a = 'b'", {
          userIdTypes: ["user_id", "anonymous_id"],
          aggregation: "COUNT(value)",
        }),
        legacy("m2", "SELECT * FROM t WHERE a = 'c'", { type: "binomial" }),
      ],
      options(),
    );
    expect(errors).toEqual([]);
    // Different filters live inside the SQL, so the two cannot share a table
    expect(groups).toHaveLength(2);
    expect(groups[0].factTable.sql).toBe("SELECT * FROM t WHERE a = 'b'");
    expect(groups[0].factTable.columns?.map((c) => c.column)).toEqual([
      "user_id",
      "anonymous_id",
      "timestamp",
      "value",
    ]);
    expect(groups[0].factTable.userIdTypes).toEqual([
      "user_id",
      "anonymous_id",
    ]);
    // COUNT(value) skips nulls, and verbatim SQL has no WHERE to elevate it to
    expect(groups[0].metrics[0].numerator.rowFilters).toEqual([
      { operator: "not_null", column: "value" },
    ]);
    expect(groups[1].factTable.sql).toBe("SELECT * FROM t WHERE a = 'c'");
    // A binomial metric needs no value column
    expect(groups[1].factTable.columns?.map((c) => c.column)).toEqual([
      "user_id",
      "timestamp",
    ]);
  });
});

describe("groupLegacyMetricsIntoFactTables SQL fidelity", () => {
  const convert = (
    metrics: MetricInterface[],
    datasourceType: DataSourceType = "postgres",
  ) =>
    groupLegacyMetricsIntoFactTables(metrics, { ...options(), datasourceType });

  it("names the columns it adds so that a query can read them", () => {
    const metrics = (param: string) => [
      legacy(
        "docs",
        `SELECT user_id, ts AS timestamp, "totalPrice" AS value FROM e WHERE "Status" = 'paid' AND (SELECT value.string_value FROM UNNEST(params) WHERE key = '${param}') = '/docs'`,
      ),
      legacy("all", "SELECT user_id, ts AS timestamp, 1 AS value FROM e"),
    ];
    // Unquoted, a name with capitals is not the quoted column it came from
    const { groups, errors } = convert(metrics("Page_Location"));
    expect(errors).toEqual([]);
    expect(groups.map((g) => g.factTable.sql)).toEqual([
      'SELECT \n  user_id,\n  ts AS timestamp,\n  "totalPrice" AS totalprice,\n  "Status" AS status,\n  (SELECT value.string_value FROM UNNEST(params) WHERE key = \'Page_Location\') AS filter_page_location\nFROM e',
    ]);
    expect(groups[0].metrics[0].numerator).toMatchObject({
      column: "totalprice",
      rowFilters: [
        { operator: "=", column: "status", values: ["paid"] },
        { operator: "sql_expr", values: ["filter_page_location = '/docs'"] },
      ],
    });
    // Read back, the table is the one these metrics need
    const again = groupLegacyMetricsIntoFactTables(metrics("Page_Location"), {
      ...options(),
      existingFactTables: [
        {
          id: "ft_existing",
          sql: groups[0].factTable.sql,
          userIdTypes: ["user_id"],
          columns: [{ column: "totalprice", datatype: "number" }],
        },
      ],
    });
    expect(again.groups.map((g) => g.existing)).toEqual([true]);
  });

  it("gives every fact table column a usable name", () => {
    const { groups, errors } = convert([
      legacy(
        "m1",
        "SELECT user_id, timestamp, price * o.qty AS value, LOWER(email), 1 FROM orders o",
        { type: "revenue" },
      ),
    ]);
    expect(errors).toEqual([]);
    expect(groups[0].factTable.sql).toBe(
      "SELECT \n  user_id,\n  timestamp,\n  price * o.qty AS value,\n  lower(email) AS expr_4,\n  1 AS expr_5\nFROM orders o",
    );
    expect(groups[0].metrics[0].numerator).toMatchObject({
      column: "value",
      aggregation: "sum",
    });
  });

  it("keeps a query with LIMIT as written, in a table of its own", () => {
    const limited =
      "SELECT user_id, ts AS timestamp, amount AS value, LOWER(x) FROM t WHERE a = 1 ORDER BY ts LIMIT 100";
    const { groups, errors } = convert([
      legacy("m1", `${limited}; -- sample`, { type: "revenue" }),
      legacy("m2", "SELECT user_id, ts AS timestamp FROM t", {
        type: "binomial",
      }),
    ]);
    expect(errors).toEqual([]);
    expect(groups.map((g) => g.factTable.sql)).toEqual([
      limited,
      "SELECT \n  user_id,\n  ts AS timestamp\nFROM t",
    ]);
    expect(groups[0].factTable.columns?.map((c) => c.column)).toEqual([
      "user_id",
      "timestamp",
      "value",
    ]);
    // The filter stays inside the SQL
    expect(groups[0].metrics[0].numerator).toMatchObject({
      column: "value",
      aggregation: "sum",
      rowFilters: [],
    });
  });

  it("matches identifier types the way the warehouse matches columns", () => {
    const camel = legacy("m1", "SELECT userId, ts AS timestamp FROM t", {
      type: "binomial",
      userIdTypes: ["userId"],
    });
    const { groups, errors } = convert([camel]);
    expect(errors).toEqual([]);
    expect(groups[0].factTable.userIdTypes).toEqual(["userId"]);
    expect(groups[0].factTable.sql).toBe(
      "SELECT \n  userid AS userId,\n  ts AS timestamp\nFROM t",
    );
    // ClickHouse columns are case-sensitive, so only the exact name counts
    expect(
      convert(
        [{ ...camel, sql: "SELECT userid, ts AS timestamp FROM t" }],
        "clickhouse",
      ).errors,
    ).toHaveLength(1);
  });

  it("elevates a shared filter however each metric spells it", () => {
    const { groups } = convert([
      legacy("a", "SELECT user_id, timestamp FROM t WHERE event = 'x'", {
        type: "binomial",
      }),
      legacy("b", "SELECT user_id, timestamp FROM t WHERE 'x' = event", {
        type: "binomial",
      }),
      legacy("c", "SELECT user_id, timestamp FROM t WHERE event IN ('x')", {
        type: "binomial",
      }),
    ]);
    expect(groups.map((g) => g.factTable.sql)).toEqual([
      "SELECT \n  user_id,\n  timestamp\nFROM t\nWHERE (event = 'x')",
    ]);
    expect(groups[0].metrics.map((m) => m.numerator?.rowFilters)).toEqual([
      [],
      [],
      [],
    ]);
  });

  it("gives a metric that multiplies rows a table of its own", () => {
    const { groups, errors } = convert(
      [
        legacy(
          "items",
          "SELECT user_id, timestamp, arrayJoin(item_prices) AS value FROM orders",
          { type: "revenue" },
        ),
        legacy(
          "item_count",
          "SELECT user_id, timestamp, arrayJoin(item_prices) AS value FROM orders",
          { aggregation: "COUNT(value)" },
        ),
        legacy(
          "revenue",
          "SELECT user_id, timestamp, total AS value FROM orders",
          { type: "revenue" },
        ),
      ],
      "clickhouse",
    );
    expect(errors).toEqual([]);
    // Sharing would count each order's total once per item
    expect(
      groups.map((g) => [g.factTable.sql, g.metrics.map((m) => m.id)]),
    ).toEqual([
      [
        "SELECT \n  user_id,\n  timestamp,\n  arrayJoin(item_prices) AS value\nFROM orders",
        ["fact__items", "fact__item_count"],
      ],
      [
        "SELECT \n  user_id,\n  timestamp,\n  total\nFROM orders",
        ["fact__revenue"],
      ],
    ]);
    // COUNT(value) reads the one arrayJoin instead of calling it again
    expect(groups[0].metrics[1].numerator.rowFilters).toEqual([
      { operator: "not_null", column: "value" },
    ]);
  });

  it("applies a runtime date range to every metric in the table", () => {
    const select =
      "SELECT user_id, ts AS timestamp, amount AS value FROM orders";
    const range = "ts >= '{{startDate}}' AND ts <= '{{endDate}}'";
    const { groups, errors } = convert([
      legacy("ranged", `${select} WHERE ${range} AND status = 'paid'`),
      legacy("forgot", select),
    ]);
    expect(errors).toEqual([]);
    expect(groups).toHaveLength(1);
    expect(groups[0].factTable.sql).toBe(
      "SELECT \n  user_id,\n  ts AS timestamp,\n  amount,\n  status\nFROM orders\nWHERE (ts <= '{{endDate}}')\n  AND (ts >= '{{startDate}}')",
    );
    // No typed filter carries the variable into a date comparison
    expect(groups[0].metrics.map((m) => m.numerator.rowFilters)).toEqual([
      [{ operator: "=", column: "status", values: ["paid"] }],
      [],
    ]);

    // Differently written ranges still share, and none is narrowed
    const mixed = convert([
      legacy("ranged", `${select} WHERE ${range}`),
      legacy("open", `${select} WHERE dt >= '{{startYear}}{{startMonth}}'`),
    ]);
    expect(mixed.groups.map((g) => g.factTable.sql)).toEqual([
      "SELECT \n  user_id,\n  ts AS timestamp,\n  amount\nFROM orders\nWHERE (((ts <= '{{endDate}}') AND (ts >= '{{startDate}}')) OR ((dt >= '{{startYear}}{{startMonth}}')))",
    ]);
  });

  it("keeps a filter that mentions the date window on the metric that wrote it", () => {
    const select =
      "SELECT user_id, ts AS timestamp, amount AS value FROM orders";
    const range = "ts >= '{{startDate}}'";
    const filters = [
      // A cohort, not a window
      `user_id IN (SELECT user_id FROM signups WHERE ts >= '{{startDate}}')`,
      // Events of two kinds, the second only inside the window
      `kind = 'a' OR kind = 'b' AND ${range}`,
      // Rows from before the window
      `created < '{{startDate}}'`,
      // Stops short of the window's end
      `ts BETWEEN '{{startDate}}' AND now() - INTERVAL '3 days'`,
      // Starts inside the window
      `ts >= '{{startDate}}'::timestamp + INTERVAL '5 hours'`,
    ];
    for (const filter of filters) {
      const { groups, errors } = convert([
        legacy("plain", select),
        legacy("ranged", `${select} WHERE ${range}`),
        legacy("filtered", `${select} WHERE (${filter}) AND ${range}`),
      ]);
      expect(errors).toEqual([]);
      // Sharing would hand the filter to the others, or OR it away
      expect(
        groups.map((g) => [
          g.metrics.map((m) => m.id),
          g.factTable.sql.split("\nWHERE ")[1],
        ]),
      ).toEqual([
        [["fact__plain", "fact__ranged"], `(${range})`],
        [["fact__filtered"], `(${filter})\n  AND (${range})`],
      ]);
    }
  });

  it("keeps a comparison no typed filter repeats exactly as a SQL row filter", () => {
    const select =
      "SELECT user_id, ts AS timestamp, amount AS value FROM orders o";
    const { groups, errors } = convert([
      legacy("early", `${select} WHERE o.created <= '2024-01-15'`),
      legacy("late", `${select} WHERE '2024-01-15' < o.created`),
      legacy("sku", `${select} WHERE sku NOT LIKE 'test_%'`),
      legacy("all", select),
    ]);
    expect(errors).toEqual([]);
    // One table: each condition is still that metric's own
    expect(groups.map((g) => g.factTable.sql)).toEqual([
      "SELECT \n  user_id,\n  ts AS timestamp,\n  amount,\n  o.created,\n  sku\nFROM orders o",
    ]);
    expect(groups[0].metrics.map((m) => m.numerator.rowFilters)).toEqual([
      [{ operator: "sql_expr", values: ["created <= '2024-01-15'"] }],
      [{ operator: "sql_expr", values: ["'2024-01-15' < created"] }],
      [{ operator: "sql_expr", values: ["sku NOT LIKE 'test_%'"] }],
      [],
    ]);

    // Shared by every metric, it moves into the table like any other filter
    const shared = convert([
      legacy("a", `${select} WHERE o.created <= '2024-01-15'`),
      legacy("b", `${select} WHERE o.created <= '2024-01-15'`),
    ]);
    expect(shared.groups[0].factTable.sql.split("\n").pop()).toBe(
      "WHERE (o.created <= '2024-01-15')",
    );
    expect(shared.groups[0].metrics.map((m) => m.numerator.rowFilters)).toEqual(
      [[], []],
    );
  });

  it("keeps a counted DISTINCT metric apart from columns it did not select", () => {
    const { groups, errors } = convert([
      legacy(
        "orders",
        "SELECT DISTINCT user_id, ts AS timestamp, 1 AS value FROM order_items",
      ),
      legacy(
        "revenue",
        "SELECT user_id, ts AS timestamp, price AS value FROM order_items",
        { type: "revenue" },
      ),
      legacy("buyers", "SELECT user_id, ts AS timestamp FROM order_items", {
        type: "binomial",
      }),
    ]);
    expect(errors).toEqual([]);
    // With `price` in its table, "orders" would count once per distinct price
    expect(
      groups.map((g) => [g.factTable.sql, g.metrics.map((m) => m.id)]),
    ).toEqual([
      [
        "SELECT DISTINCT \n  user_id,\n  ts AS timestamp\nFROM order_items",
        ["fact__orders", "fact__buyers"],
      ],
      [
        "SELECT \n  user_id,\n  ts AS timestamp,\n  price\nFROM order_items",
        ["fact__revenue"],
      ],
    ]);

    // A proportion is the same however many rows a user has, so it shares
    const proportion = convert([
      legacy(
        "buyers",
        "SELECT DISTINCT user_id, ts AS timestamp FROM order_items",
        { type: "binomial" },
      ),
      legacy(
        "revenue",
        "SELECT user_id, ts AS timestamp, price AS value FROM order_items",
        { type: "revenue" },
      ),
    ]);
    expect(proportion.groups).toHaveLength(1);

    // The same goes for a fact table that already exists
    const reused = (sql: string) =>
      groupLegacyMetricsIntoFactTables(
        [
          legacy(
            "orders",
            "SELECT DISTINCT user_id, ts AS timestamp, 1 AS value FROM order_items",
          ),
        ],
        {
          ...options(),
          existingFactTables: [
            { id: "ft_existing", sql, userIdTypes: ["user_id"] },
          ],
        },
      ).groups.map((g) => g.existing);
    const table = "SELECT DISTINCT user_id, ts AS timestamp";
    expect(reused(`${table} FROM order_items`)).toEqual([true]);
    expect(reused(`${table}, price FROM order_items`)).toEqual([false]);
  });

  it("keeps a counted DISTINCT metric's many-valued filter in its table", () => {
    const select = "SELECT DISTINCT user_id, DATE(ts) AS timestamp";
    const { groups, errors } = convert([
      legacy(
        "days",
        `${select}, 1 AS value FROM events WHERE event IN ('buy', 'refund')`,
      ),
      legacy("buys", `${select}, 1 AS value FROM events WHERE event = 'buy'`),
      legacy("any", `${select} FROM events WHERE event IN ('buy', 'refund')`, {
        type: "binomial",
      }),
    ]);
    expect(errors).toEqual([]);
    // As a row filter, `event` would join the DISTINCT columns and a day with
    // both events would count twice, so the filter has to be the table's. A
    // binomial metric counts users either way
    expect(
      groups.map((g) => [
        g.factTable.sql,
        g.metrics.map((m) => [m.id, m.numerator.rowFilters]),
      ]),
    ).toEqual([
      [
        "SELECT DISTINCT \n  user_id,\n  date(ts) AS timestamp\nFROM events\nWHERE (event IN ('buy', 'refund'))",
        [
          ["fact__days", []],
          ["fact__any", []],
        ],
      ],
      [
        "SELECT DISTINCT \n  user_id,\n  date(ts) AS timestamp\nFROM events\nWHERE (event = 'buy')",
        [["fact__buys", []]],
      ],
    ]);
    // Created that way, the table is found again
    const again = groupLegacyMetricsIntoFactTables(
      [
        legacy(
          "days",
          `${select}, 1 AS value FROM events WHERE event IN ('buy', 'refund')`,
        ),
      ],
      {
        ...options(),
        existingFactTables: [
          {
            id: "ftb_days",
            sql: groups[0].factTable.sql,
            userIdTypes: ["user_id"],
          },
        ],
      },
    );
    expect(again.groups.map((g) => g.existing)).toEqual([true]);
  });

  it("keeps a column that may not compare out of a DISTINCT table", () => {
    const tables = (distinct: string, where: (value: string) => string) =>
      convert(
        ["pro", "team"].map((value) =>
          legacy(
            value,
            `SELECT ${distinct}user_id, ts AS timestamp FROM events WHERE ${where(value)}`,
            { type: "binomial" },
          ),
        ),
        "bigquery",
      ).groups.map((g) => g.factTable.sql);
    const json = (value: string) => `json_value(props, '$.plan') = '${value}'`;
    const shared = (distinct: string, column: string) => [
      `SELECT ${distinct}\n  user_id,\n  ts AS timestamp,\n  ${column}\nFROM events`,
    ];

    expect(tables("", json)).toEqual(shared("", "props"));
    // `props` may be a JSON document, which BigQuery cannot compare
    expect(tables("DISTINCT ", json)).toEqual(
      ["pro", "team"].map(
        (value) =>
          `SELECT DISTINCT \n  user_id,\n  ts AS timestamp\nFROM events\nWHERE (${json(value)})`,
      ),
    );
    // Text can be compared
    expect(
      tables(
        "DISTINCT ",
        (value) => `regexp_contains(lower(plan), r'${value}')`,
      ),
    ).toEqual(shared("DISTINCT ", "plan"));
  });

  it("gives a predicate on any other variable a table of its own", () => {
    const select =
      "SELECT user_id, ts AS timestamp, amount AS value FROM orders";
    const { groups, errors } = convert([
      legacy("tagged", `${select} WHERE exp = '{{experimentId}}'`),
      legacy("all", select),
    ]);
    expect(errors).toEqual([]);
    // Sharing would limit every order metric to the experiment's rows
    expect(
      groups.map((g) => [
        g.factTable.sql.split("\n").pop(),
        g.metrics.map((m) => [m.id, m.numerator.rowFilters]),
      ]),
    ).toEqual([
      ["WHERE (exp = '{{experimentId}}')", [["fact__tagged", []]]],
      ["FROM orders", [["fact__all", []]]],
    ]);
  });

  it("reuses an existing fact table only when it has the metric's date range", () => {
    const select =
      "SELECT user_id, ts AS timestamp, amount AS value FROM orders";
    const table = "SELECT user_id, ts AS timestamp, amount FROM orders";
    const existing = (sql: string) =>
      groupLegacyMetricsIntoFactTables(
        [
          legacy("ranged", `${select} WHERE ts >= '{{startDate}}'`),
          legacy("forgot", select),
        ],
        {
          ...options(),
          existingFactTables: [
            { id: "ft_existing", sql, userIdTypes: ["user_id"] },
          ],
        },
      ).groups.map((g) => g.existing);
    expect(existing(`${table} WHERE ts >= '{{startDate}}'`)).toEqual([true]);
    // Reusing this one would scan the whole table for "ranged"
    expect(existing(table)).toEqual([false]);

    // A table built for several ranges takes a metric with any one of them
    const other = legacy("other", `${select} WHERE dt >= '{{startYear}}'`);
    const [built] = groupLegacyMetricsIntoFactTables(
      [legacy("ranged", `${select} WHERE ts >= '{{startDate}}'`), other],
      options(),
    ).groups;
    expect(built.factTable.sql).toContain(" OR ");
    expect(existing(built.factTable.sql)).toEqual([true]);
    // But not one with a range it was not built for
    expect(
      existing(
        `${table} WHERE (((dt >= '{{startYear}}')) OR ((d2 >= '{{startYear}}')))`,
      ),
    ).toEqual([false]);
  });

  it.each([
    [
      "HAVING",
      "SELECT user_id, DATE(ts) AS timestamp, SUM(amt) AS value FROM t GROUP BY 1, 2 HAVING SUM(amt) > 10",
    ],
    [
      "a window function",
      "SELECT user_id, ts AS timestamp, ROW_NUMBER() OVER (PARTITION BY user_id ORDER BY ts) AS value FROM t",
    ],
    [
      "a grouped value that raw rows do not add up to",
      "SELECT user_id, DATE(ts) AS timestamp, MIN(amt) AS value FROM t GROUP BY 1, 2",
    ],
    ["a wildcard beside other columns", "SELECT t.*, amt * 2 AS value FROM t"],
  ])("keeps SQL with %s as written, in a table of its own", (_, sql) => {
    const flat = legacy(
      "flat",
      "SELECT user_id, ts AS timestamp, amt AS value FROM t",
    );
    const { groups, errors } = convert([
      legacy("m1", sql),
      flat,
      legacy("m2", sql, { aggregation: "MAX(value)" }),
    ]);
    expect(errors).toEqual([]);
    expect(
      groups.map((g) => [
        g.factTable.sql,
        g.metrics.map((m) => [m.numerator.column, m.numerator.aggregation]),
      ]),
    ).toEqual([
      [
        sql,
        [
          ["value", "sum"],
          ["value", "max"],
        ],
      ],
      [
        "SELECT \n  user_id,\n  ts AS timestamp,\n  amt\nFROM t",
        [["amt", "sum"]],
      ],
    ]);
    expect(groups[0].factTable.columns?.map((c) => c.column).sort()).toEqual([
      "timestamp",
      "user_id",
      "value",
    ]);
    // A later run finds the table it made
    const again = groupLegacyMetricsIntoFactTables([legacy("m3", sql)], {
      ...options(),
      existingFactTables: [
        { id: "ft_existing", sql, userIdTypes: ["user_id"] },
      ],
    });
    expect(again.groups.map((g) => g.factTable.id)).toEqual(["ft_existing"]);
  });

  it("still rejects SQL kept as written that does not name what the metric reads", () => {
    const { errors } = convert([
      legacy(
        "m1",
        "SELECT user_id, DATE(ts) AS timestamp, MIN(amt) FROM t GROUP BY 1, 2",
      ),
      legacy("m2", "SELECT user_id, MIN(ts) FROM t GROUP BY 1", {
        type: "binomial",
      }),
    ]);
    expect(errors).toEqual([
      { metricId: "m1", error: "SQL does not select a value column" },
      { metricId: "m2", error: "SQL does not select a timestamp column" },
    ]);
  });

  it("ignores the value a binomial metric's SQL aggregates", () => {
    const { groups, errors } = convert([
      legacy(
        "cnt",
        "SELECT user_id, DATE(ts) AS timestamp, COUNT(order_id) AS value FROM t GROUP BY 1, 2",
        { type: "binomial" },
      ),
      legacy(
        "max",
        "SELECT user_id, DATE(ts) AS timestamp, MAX(amt) AS value FROM t GROUP BY 1, 2",
        { type: "binomial" },
      ),
    ]);
    expect(errors).toEqual([]);
    // Any row converts the user, so neither needs a filter or its own table
    expect(groups.map((g) => g.factTable.sql)).toEqual([
      "SELECT \n  user_id,\n  date(ts) AS timestamp\nFROM t",
    ]);
    expect(groups[0].metrics.map((m) => m.numerator)).toEqual([
      { factTableId: "ft_1", column: "$$distinctUsers", rowFilters: [] },
      { factTableId: "ft_1", column: "$$distinctUsers", rowFilters: [] },
    ]);
  });

  it("drops the statement terminator from SQL kept verbatim", () => {
    const { groups } = convert([
      legacy("m1", "SELECT * FROM t WHERE a = ';';\n", { type: "binomial" }),
    ]);
    expect(groups[0].factTable.sql).toBe("SELECT * FROM t WHERE a = ';'");
  });
});
