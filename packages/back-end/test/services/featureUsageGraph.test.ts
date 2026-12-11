import {
  bigQueryDialect,
  clickHouseDialect,
  mssqlDialect,
  postgresDialect,
} from "shared/dialects";
import { DataSourceInterface } from "shared/types/datasource";
import { OrganizationInterface } from "shared/types/organization";
import { buildManagedWarehouseFeatureUsageQuery } from "shared/util";
import {
  DEFAULT_FEATURE_USAGE_LIVE_REFRESH,
  FeatureUsageResultInterface,
  readFeatureUsageLiveRefresh,
} from "shared/validators";
import { getFeatureUsageGraphQuery } from "back-end/src/integrations/sql/queries/feature-usage-graph-query";
import {
  FEATURE_USAGE_QUERY_FAILED,
  getFeatureUsageDateRange,
  getFeatureUsageGraph,
  getFeatureUsageCacheMinutes,
  getFeatureUsageQueryHash,
  isFeatureDiagnosticsEnabled,
  sumEnvironments,
} from "back-end/src/services/featureUsageGraph";
import {
  readFeatureUsageRows,
  storeFeatureUsageRows,
} from "back-end/src/models/FeatureUsageResultModel";
import { ReqContext } from "back-end/types/request";
import SqlIntegration from "back-end/src/integrations/SqlIntegration";

const now = new Date("2026-11-30T15:42:10Z");
const range = {
  start: new Date("2026-11-01T00:00:00Z"),
  end: now,
};

function bigQueryDatasource(
  settings: DataSourceInterface["settings"],
): DataSourceInterface {
  return {
    id: "ds_1",
    name: "Warehouse",
    description: "",
    organization: "org_1",
    dateCreated: null,
    dateUpdated: null,
    params: "",
    type: "bigquery",
    settings,
  };
}

describe("getFeatureUsageDateRange", () => {
  beforeAll(() => {
    jest.useFakeTimers();
    jest.setSystemTime(now);
  });
  afterAll(() => jest.useRealTimers());

  it("covers the past hour by minute, starting on a whole minute", () => {
    expect(getFeatureUsageDateRange("1h")).toEqual({
      start: new Date("2026-11-30T14:43:00Z"),
      end: now,
      bucket: "minute",
    });
  });

  it("covers the past 24 hours by hour", () => {
    expect(getFeatureUsageDateRange("1d")).toEqual({
      start: new Date("2026-11-29T15:42:10Z"),
      end: now,
      bucket: "hour",
    });
  });

  it("starts 7 days at UTC midnight 6 days ago, by day", () => {
    expect(getFeatureUsageDateRange("7d")).toEqual({
      start: new Date("2026-11-24T00:00:00Z"),
      end: now,
      bucket: "day",
    });
  });

  it("starts 30 days at UTC midnight 29 days ago", () => {
    expect(getFeatureUsageDateRange("30d").start).toEqual(
      new Date("2026-11-01T00:00:00Z"),
    );
  });
});

describe("getFeatureUsageGraphQuery", () => {
  const datasource = bigQueryDatasource({
    queries: {
      featureUsage: [
        {
          id: "fuq",
          query: "SELECT * FROM evals WHERE ts > '{{startDate}}'",
          columnMapping: {
            timestampColumn: "ts",
            featureKeyColumn: "flag",
            valueColumn: "val",
            environmentColumn: "env",
          },
        },
      ],
    },
  });

  const sql = getFeatureUsageGraphQuery(bigQueryDialect, datasource, {
    feature: "my-flag",
    ...range,
    bucket: "day",
  });

  it("counts by the mapped value column per bucket", () => {
    expect(sql).toMatch(/COUNT\(\*\) AS evaluations/);
    expect(sql).toMatch(/val AS v\b/);
  });

  it("keeps the most common values and marks the rest as other", () => {
    expect(sql).toMatch(/__topValues AS/);
    expect(sql).toMatch(/LIMIT\s+19/);
    expect(sql).toMatch(/ELSE 1\s+END\s+AS\s+is_other/);
  });

  it("filters on the mapped feature key and timestamp", () => {
    expect(sql).toMatch(/flag = 'my-flag'/);
    expect(sql).toMatch(/ts >= /);
    expect(sql).toMatch(/ts <= /);
  });

  it("counts every environment, grouped by environment", () => {
    expect(sql).toMatch(/cast\(env as string\) AS e\b/i);
    expect(sql).toMatch(/GROUP BY\s+t,\s*e,/);
    expect(sql).not.toMatch(/\bIN\s*\('/);
  });

  it("fills in the query's start date", () => {
    expect(sql).not.toMatch(/\{\{startDate\}\}/);
  });

  it("groups by value source and rule ID only when they're mapped", () => {
    expect(sql).not.toMatch(/rule_id\s*AS\s*r\b/);
    const withRules = getFeatureUsageGraphQuery(
      bigQueryDialect,
      bigQueryDatasource({
        queries: {
          featureUsage: [
            {
              id: "fuq",
              query: "SELECT * FROM evals",
              columnMapping: {
                sourceColumn: "src",
                ruleIdColumn: "rule",
              },
              columns: [
                { column: "src", datatype: "string" },
                { column: "rule", datatype: "number" },
              ],
            },
          ],
        },
      }),
      { feature: "my-flag", ...range, bucket: "day" },
    );
    expect(withRules).toMatch(/src AS s\b/);
    // A numeric rule ID is grouped as text
    expect(withRules).toMatch(/CAST\(rule AS STRING\) AS r\b/i);
    expect(withRules).toMatch(/GROUP BY\s+t,\s*e,\s*v,\s*s,\s*r/);
  });

  it("reads a stored column by the name it was stored with", () => {
    const upperSql = getFeatureUsageGraphQuery(
      bigQueryDialect,
      bigQueryDatasource({
        queries: {
          featureUsage: [
            {
              id: "fuq",
              query: "SELECT * FROM evals",
              columns: [
                { column: "Value", datatype: "json" },
                { column: "Environment", datatype: "string" },
              ],
            },
          ],
        },
      }),
      { feature: "f", ...range, bucket: "day" },
    );
    expect(upperSql).toMatch(/TO_JSON_STRING\(Value\) AS v\b/);
    expect(upperSql).toMatch(/Environment AS e\b/);
  });

  it("quotes a stored mixed-case name where unquoted names fold to lowercase", () => {
    const pgSql = getFeatureUsageGraphQuery(
      postgresDialect,
      bigQueryDatasource({
        queries: {
          featureUsage: [
            {
              id: "fuq",
              query: 'SELECT x AS "Value" FROM evals',
              columns: [{ column: "Value", datatype: "json" }],
            },
          ],
        },
      }),
      { feature: "f", ...range, bucket: "day" },
    );
    expect(pgSql).toMatch(/"Value"/);
  });

  it("casts a non-string value column to text", () => {
    const numberSql = getFeatureUsageGraphQuery(
      bigQueryDialect,
      bigQueryDatasource({
        queries: {
          featureUsage: [
            {
              id: "fuq",
              query: "SELECT * FROM evals",
              columnMapping: {
                timestampColumn: "ts",
                featureKeyColumn: "flag",
                valueColumn: "val",
              },
              columns: [{ column: "val", datatype: "number" }],
            },
          ],
        },
      }),
      { feature: "f", ...range, bucket: "day" },
    );
    expect(numberSql).toMatch(/cast\(val as string\) AS v\b/i);
  });

  it("limits top values with the dialect's own syntax", () => {
    const mssqlSql = getFeatureUsageGraphQuery(mssqlDialect, datasource, {
      feature: "f",
      ...range,
      bucket: "day",
    });
    expect(mssqlSql).toMatch(/TOP\s+19/);
    expect(mssqlSql).not.toMatch(/LIMIT/);
  });

  it("groups a JSON value column as text", () => {
    const jsonSql = getFeatureUsageGraphQuery(
      bigQueryDialect,
      bigQueryDatasource({
        queries: {
          featureUsage: [
            {
              id: "fuq",
              query: "SELECT * FROM evals",
              columnMapping: {
                timestampColumn: "ts",
                featureKeyColumn: "flag",
                valueColumn: "val",
              },
              columns: [{ column: "val", datatype: "json" }],
            },
          ],
        },
      }),
      { feature: "f", ...range, bucket: "day" },
    );
    expect(jsonSql).toMatch(/TO_JSON_STRING\(val\) AS v\b/);
  });

  it("fails without a feature usage query", () => {
    expect(() =>
      getFeatureUsageGraphQuery(bigQueryDialect, bigQueryDatasource({}), {
        feature: "f",
        ...range,
        bucket: "day",
      }),
    ).toThrow();
  });
});

describe("getFeatureUsageGraphQuery on a Managed Warehouse", () => {
  it("reads the feature_usage table through its built query", () => {
    const settings = { userIdTypes: [{ userIdType: "user_id" }] };
    const sql = getFeatureUsageGraphQuery(
      clickHouseDialect,
      {
        ...bigQueryDatasource({
          ...settings,
          queries: {
            featureUsage: [buildManagedWarehouseFeatureUsageQuery(settings)],
          },
        }),
        type: "growthbook_clickhouse",
      },
      {
        feature: "my-flag",
        start: new Date("2026-11-29T15:00:00Z"),
        end: now,
        bucket: "hour",
      },
    );
    expect(sql).toMatch(/FROM\s+feature_usage/);
    expect(sql).toMatch(/__topValues/);
    expect(sql).toMatch(/feature = 'my-flag'/);
    expect(sql).toMatch(/environment AS e\b/);
  });
});

describe("getFeatureUsageGraphQuery without optional columns", () => {
  const sql = getFeatureUsageGraphQuery(
    bigQueryDialect,
    bigQueryDatasource({
      queries: {
        featureUsage: [
          {
            id: "fuq",
            query: "SELECT ts, flag FROM evals",
            columnMapping: { timestampColumn: "ts", featureKeyColumn: "flag" },
            columns: [
              { column: "ts", datatype: "date" },
              { column: "flag", datatype: "string" },
            ],
          },
        ],
      },
    }),
    {
      feature: "f",
      ...range,
      bucket: "day",
    },
  );

  it("counts every evaluation as one series", () => {
    expect(sql).not.toMatch(/__topValues/);
  });

  it("types the placeholder value, so Redshift can group by it", () => {
    expect(sql).toMatch(/cast\('All evaluations' as string\) AS v\b/i);
  });

  it("groups every environment together", () => {
    expect(sql).toMatch(/cast\(''\s+as string\) AS e\b/i);
  });

  it("reads no optional column when the query's columns weren't stored", () => {
    const legacySql = getFeatureUsageGraphQuery(
      bigQueryDialect,
      bigQueryDatasource({
        queries: {
          featureUsage: [{ id: "fuq", query: "SELECT * FROM evals" }],
        },
      }),
      {
        feature: "f",
        ...range,
        bucket: "day",
      },
    );
    expect(legacySql).toMatch(/'All evaluations' as string\) AS v\b/i);
    expect(legacySql).toMatch(/cast\(''\s+as string\) AS e\b/i);
  });
});

describe("sumEnvironments", () => {
  const rows = [
    { t: "2026-11-30", environment: "production", value: "on", evaluations: 5 },
    { t: "2026-11-30", environment: "staging", value: "on", evaluations: 2 },
    { t: "2026-11-30", environment: "dev", value: "on", evaluations: 1 },
    { t: "2026-11-30", environment: "staging", value: "off", evaluations: 3 },
  ];

  it("adds up the picked environments", () => {
    expect(sumEnvironments(rows, ["production", "staging"])).toEqual([
      { t: "2026-11-30", value: "on", evaluations: 7 },
      { t: "2026-11-30", value: "off", evaluations: 3 },
    ]);
  });

  it("adds up every environment when none are picked", () => {
    expect(sumEnvironments(rows, [])).toEqual([
      { t: "2026-11-30", value: "on", evaluations: 8 },
      { t: "2026-11-30", value: "off", evaluations: 3 },
    ]);
  });

  it("leaves out rows with no environment when environments are picked", () => {
    expect(
      sumEnvironments(
        [...rows, { t: "2026-11-30", value: "on", evaluations: 4 }],
        ["production"],
      ),
    ).toEqual([{ t: "2026-11-30", value: "on", evaluations: 5 }]);
  });
});

describe("getFeatureUsageGraph with picked environments", () => {
  const rows = [
    { t: "2026-11-30", environment: "production", value: "on", evaluations: 5 },
    { t: "2026-11-30", value: "on", evaluations: 4 },
  ];
  const graph = (columnMapping: Record<string, string>) => {
    const datasource = bigQueryDatasource({
      queries: {
        featureUsage: [
          { id: "fuq_1", query: "SELECT * FROM evals", columnMapping },
        ],
      },
    });
    const saved: FeatureUsageResultInterface = {
      id: "fur_1",
      organization: "org_1",
      dateCreated: now,
      dateUpdated: now,
      feature: "my-flag",
      datasource: "ds_1",
      range: "30d",
      bucket: "day",
      start: range.start,
      ...storeFeatureUsageRows(rows),
      queryHash: getFeatureUsageQueryHash(datasource),
      ranAt: new Date(),
      expiresAt: new Date(Date.now() + 60_000),
    };
    // The result hasn't expired, so it's reused without running the query
    const context = {
      org: { id: "org_1", settings: {} },
      models: { featureUsageResults: { getLatest: async () => saved } },
    } as ReqContext;
    return getFeatureUsageGraph(
      context,
      { id: "my-flag", project: "" },
      datasource,
      { environments: ["production"], range: "30d" },
    );
  };

  it("leaves out rows with an empty environment", async () => {
    const response = await graph({ environmentColumn: "env" });
    expect(response.result?.rows).toEqual([
      { t: "2026-11-30", value: "on", evaluations: 5 },
    ]);
  });

  it("counts every row when there's no environment column", async () => {
    const response = await graph({});
    expect(response.result?.rows).toEqual([
      { t: "2026-11-30", value: "on", evaluations: 9 },
    ]);
  });
});

describe("getFeatureUsageGraph for the past hour", () => {
  it("doesn't query when the feature usage query has live refresh off", async () => {
    const datasource = bigQueryDatasource({
      queries: {
        featureUsage: [{ id: "fuq_1", query: "SELECT * FROM evals" }],
      },
    });
    // Returns before reading saved results or the warehouse
    const context = { org: { id: "org_1", settings: {} } } as ReqContext;
    await expect(
      getFeatureUsageGraph(
        context,
        { id: "my-flag", project: "" },
        datasource,
        { environments: [], range: "1h" },
      ),
    ).resolves.toEqual({
      result: null,
      error: "Live refresh is off for this Data Source's feature usage query.",
      liveRefresh: DEFAULT_FEATURE_USAGE_LIVE_REFRESH,
    });
  });
});

describe("getFeatureUsageGraph after a failed query", () => {
  it("sends a general message instead of the warehouse's error", async () => {
    const datasource = bigQueryDatasource({
      queries: {
        featureUsage: [{ id: "fuq_1", query: "SELECT * FROM evals" }],
      },
    });
    const saved: FeatureUsageResultInterface = {
      id: "fur_1",
      organization: "org_1",
      dateCreated: now,
      dateUpdated: now,
      feature: "my-flag",
      datasource: "ds_1",
      range: "30d",
      bucket: "day",
      start: range.start,
      values: [],
      rows: [],
      queryHash: getFeatureUsageQueryHash(datasource),
      error: "Syntax error: Unexpected identifier SELEC at [1:1]",
      failedAt: new Date(),
      expiresAt: new Date(Date.now() + 60_000),
    };
    // The failure hasn't expired, so it's reused without running the query
    const context = {
      org: { id: "org_1", settings: {} },
      models: { featureUsageResults: { getLatest: async () => saved } },
    } as ReqContext;
    const response = await getFeatureUsageGraph(
      context,
      { id: "my-flag", project: "" },
      datasource,
      { environments: [], range: "30d" },
    );
    expect(response.error).toBe(FEATURE_USAGE_QUERY_FAILED);
    expect(JSON.stringify(response)).not.toMatch(/SELEC/);
  });
});

describe("getFeatureUsageGraph after the cache time is shortened", () => {
  afterEach(() => jest.restoreAllMocks());

  it("runs the query when the saved result is older than the new cache time", async () => {
    const datasource = bigQueryDatasource({
      queries: {
        featureUsage: [
          { id: "fuq_1", query: "SELECT * FROM evals", cacheMinutes: 15 },
        ],
      },
    });
    // Saved 30 minutes ago while the cache time was 1 day
    const ranAt = new Date(Date.now() - 30 * 60 * 1000);
    const saved: FeatureUsageResultInterface = {
      id: "fur_1",
      organization: "org_1",
      dateCreated: ranAt,
      dateUpdated: ranAt,
      feature: "my-flag",
      datasource: "ds_1",
      range: "30d",
      bucket: "day",
      start: range.start,
      ...storeFeatureUsageRows([
        { t: "2026-11-29", value: "on", evaluations: 1 },
      ]),
      queryHash: getFeatureUsageQueryHash(datasource),
      ranAt,
      expiresAt: new Date(ranAt.getTime() + 24 * 60 * 60 * 1000),
    };
    // The warehouse is the external service here
    const fresh = [{ t: "2026-11-30", value: "on", evaluations: 7 }];
    const runQuery = jest
      .spyOn(SqlIntegration.prototype, "runFeatureUsageGraphQuery")
      .mockResolvedValue(fresh);
    const context = {
      org: { id: "org_1", settings: {} },
      models: {
        featureUsageResults: {
          getLatest: async () => saved,
          save: async () => ({
            ...saved,
            ...storeFeatureUsageRows(fresh),
            ranAt: new Date(),
          }),
        },
      },
    } as ReqContext;
    const response = await getFeatureUsageGraph(
      context,
      { id: "my-flag", project: "" },
      datasource,
      { environments: [], range: "30d" },
    );
    expect(runQuery).toHaveBeenCalledTimes(1);
    expect(response.result?.rows).toEqual([
      { t: "2026-11-30", value: "on", evaluations: 7 },
    ]);
  });
});

describe("getFeatureUsageGraph saving results", () => {
  afterEach(() => jest.restoreAllMocks());

  const run = async (queryOptions: { cacheMinutes?: number }) => {
    const datasource = bigQueryDatasource({
      queries: {
        featureUsage: [
          { id: "fuq_1", query: "SELECT * FROM evals", ...queryOptions },
        ],
      },
    });
    const rows = [{ t: "2026-11-30", value: "on", evaluations: 7 }];
    // The warehouse is the external service here
    jest
      .spyOn(SqlIntegration.prototype, "runFeatureUsageGraphQuery")
      .mockResolvedValue(rows);
    const save = jest.fn(async () => {
      throw new Error("not saved in this test");
    });
    const context = {
      org: { id: "org_1", settings: {} },
      models: {
        featureUsageResults: { getLatest: async () => null, save },
      },
    } as ReqContext;
    const response = await getFeatureUsageGraph(
      context,
      { id: "my-flag", project: "" },
      datasource,
      { environments: [], range: "30d" },
    );
    return { response, save };
  };

  it("returns the rows without saving them when the cache time is 0", async () => {
    const { response, save } = await run({ cacheMinutes: 0 });
    expect(save).not.toHaveBeenCalled();
    expect(response.result?.rows).toEqual([
      { t: "2026-11-30", value: "on", evaluations: 7 },
    ]);
  });
});

describe("readFeatureUsageLiveRefresh", () => {
  it("keeps the keys it can read and defaults the rest", () => {
    expect(
      readFeatureUsageLiveRefresh({ withData: 10000, withoutData: 30000 }),
    ).toEqual({ withData: 10000, withoutData: 30000, unfocused: 60000 });
  });

  it("keeps 0, which turns polling off", () => {
    expect(readFeatureUsageLiveRefresh({ withData: 0 }).withData).toBe(0);
  });

  it("defaults a key under a second", () => {
    expect(readFeatureUsageLiveRefresh({ withData: 50 }).withData).toBe(5000);
  });
});

describe("getFeatureUsageCacheMinutes", () => {
  it("uses the Data Source's cache time when it sets one", () => {
    expect(getFeatureUsageCacheMinutes({ cacheMinutes: 15 })).toBe(15);
  });

  it("keeps 0, which means results aren't saved", () => {
    expect(getFeatureUsageCacheMinutes({ cacheMinutes: 0 })).toBe(0);
  });

  it("uses the server default when the Data Source sets none or a bad value", () => {
    expect(getFeatureUsageCacheMinutes({})).toBe(60);
    expect(getFeatureUsageCacheMinutes({ cacheMinutes: -5 })).toBe(60);
    expect(getFeatureUsageCacheMinutes(undefined)).toBe(60);
  });
});

describe("isFeatureDiagnosticsEnabled on self-hosted", () => {
  const org = (settings: OrganizationInterface["settings"]) =>
    ({ id: "org_1", settings }) as OrganizationInterface;

  it("is on when the org setting is unset", () => {
    expect(isFeatureDiagnosticsEnabled(org({}))).toBe(true);
  });

  it("follows the org setting", () => {
    expect(
      isFeatureDiagnosticsEnabled(org({ enableFeatureDiagnostics: false })),
    ).toBe(false);
  });
});

describe("storeFeatureUsageRows", () => {
  it("saves each value once and reads the rows back unchanged", () => {
    const big = JSON.stringify({ payload: "x".repeat(2000) });
    const rows = [
      {
        t: "2026-11-29",
        environment: "production",
        value: big,
        evaluations: 3,
      },
      { t: "2026-11-30", environment: "staging", value: big, evaluations: 2 },
      {
        t: "2026-11-30",
        environment: "production",
        value: "{}",
        evaluations: 1,
      },
    ];
    const stored = storeFeatureUsageRows(rows);
    expect(stored.values).toEqual([big, "{}"]);
    expect(JSON.stringify(stored).length).toBeLessThan(big.length + 500);
    expect(readFeatureUsageRows(stored)).toEqual(rows);
  });
});

describe("getFeatureUsageQueryHash", () => {
  const query = {
    id: "fuq",
    query: "SELECT * FROM evals",
    columnMapping: { timestampColumn: "ts", featureKeyColumn: "flag" },
  };
  const hash = getFeatureUsageQueryHash(
    bigQueryDatasource({ queries: { featureUsage: [query] } }),
  );

  it("changes when the mapping changes", () => {
    expect(
      getFeatureUsageQueryHash(
        bigQueryDatasource({
          queries: {
            featureUsage: [
              {
                ...query,
                columnMapping: {
                  ...query.columnMapping,
                  valueColumn: "val",
                },
              },
            ],
          },
        }),
      ),
    ).not.toEqual(hash);
  });

  it("changes when the SQL changes", () => {
    expect(
      getFeatureUsageQueryHash(
        bigQueryDatasource({
          queries: { featureUsage: [{ ...query, query: "SELECT 1" }] },
        }),
      ),
    ).not.toEqual(hash);
  });
});
