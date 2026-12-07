import {
  bigQueryDialect,
  clickHouseDialect,
  mssqlDialect,
  postgresDialect,
} from "shared/dialects";
import { DataSourceInterface } from "shared/types/datasource";
import { buildManagedWarehouseFeatureUsageQuery } from "shared/util";
import { getFeatureUsageGraphQuery } from "back-end/src/integrations/sql/queries/feature-usage-graph-query";
import {
  getFeatureUsageDateRange,
  getFeatureUsageGraph,
  getFeatureUsageQueryHash,
} from "back-end/src/services/featureUsageGraph";
import { ReqContext } from "back-end/types/request";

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
    environments: ["production"],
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

  it("filters on the mapped feature key, timestamp and environment", () => {
    expect(sql).toMatch(/flag = 'my-flag'/);
    expect(sql).toMatch(/ts >= /);
    expect(sql).toMatch(/ts <= /);
    expect(sql).toMatch(/env IN \('production'\)/);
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
      { feature: "my-flag", environments: [], ...range, bucket: "day" },
    );
    expect(withRules).toMatch(/src AS s\b/);
    // A numeric rule ID is grouped as text
    expect(withRules).toMatch(/CAST\(rule AS STRING\) AS r\b/i);
    expect(withRules).toMatch(/GROUP BY\s+t,\s*v,\s*s,\s*r/);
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
      { feature: "f", environments: ["production"], ...range, bucket: "day" },
    );
    expect(upperSql).toMatch(/TO_JSON_STRING\(Value\) AS v\b/);
    expect(upperSql).toMatch(/Environment IN \('production'\)/);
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
      { feature: "f", environments: [], ...range, bucket: "day" },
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
      { feature: "f", environments: [], ...range, bucket: "day" },
    );
    expect(numberSql).toMatch(/cast\(val as string\) AS v\b/i);
  });

  it("limits top values with the dialect's own syntax", () => {
    const mssqlSql = getFeatureUsageGraphQuery(mssqlDialect, datasource, {
      feature: "f",
      environments: [],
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
      { feature: "f", environments: [], ...range, bucket: "day" },
    );
    expect(jsonSql).toMatch(/TO_JSON_STRING\(val\) AS v\b/);
  });

  it("fails without a feature usage query", () => {
    expect(() =>
      getFeatureUsageGraphQuery(bigQueryDialect, bigQueryDatasource({}), {
        feature: "f",
        environments: [],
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
        environments: ["production"],
        start: new Date("2026-11-29T15:00:00Z"),
        end: now,
        bucket: "hour",
      },
    );
    expect(sql).toMatch(/FROM\s+feature_usage/);
    expect(sql).toMatch(/__topValues/);
    expect(sql).toMatch(/feature = 'my-flag'/);
    expect(sql).toMatch(/environment IN \('production'\)/);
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
      environments: ["production"],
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

  it("ignores the environment filter", () => {
    expect(sql).not.toMatch(/\bIN\s*\(/);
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
        environments: ["production"],
        ...range,
        bucket: "day",
      },
    );
    expect(legacySql).toMatch(/'All evaluations' as string\) AS v\b/i);
    expect(legacySql).not.toMatch(/\bIN\s*\(/);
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
    const context = {} as ReqContext;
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
    });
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
