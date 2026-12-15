import { format } from "shared/sql";
import { MetricInterface } from "shared/types/metric";
import {
  ColumnRef,
  FactMetricInterface,
  FactMetricType,
  MetricCappingSettings,
  RowFilter,
} from "shared/types/fact-table";
import {
  DataSourceInterface,
  DataSourceType,
  ExposureQuery,
} from "shared/types/datasource";
import { DimensionInterface } from "shared/types/dimension";
import { Dimension, UserDimension } from "shared/types/integrations";
import { SegmentInterface } from "shared/types/segment";
import { SqlDialect } from "shared/types/sql";
import { getRowFilterSQL } from "shared/experiments";
import { buildUnitsQuerySettingsFromSnapshot } from "shared/util";
import {
  bigQueryDialect,
  mysqlDialect,
  clickHouseDialect,
  snowflakeDialect,
  redshiftDialect,
  databricksDialect,
  mssqlDialect,
  postgresDialect,
  prestoDialect,
  verticaDialect,
  adobeExperiencePlatformQueryServiceDialect,
} from "shared/dialects";
import { getInformationSchemaColumns } from "back-end/src/services/informationSchema";
import { getSourceIntegrationObject } from "back-end/src/services/datasource";
import type SqlIntegration from "back-end/src/integrations/SqlIntegration";
import Snowflake from "back-end/src/integrations/Snowflake";
import BigQuery from "back-end/src/integrations/BigQuery";
import { addCaseWhenTimeFilter } from "back-end/src/integrations/sql/clauses/add-case-when-time-filter";
import { getAggregateMetricColumnLegacyMetrics } from "back-end/src/integrations/sql/columns/aggregate-metric-column-legacy-metrics";
import { getMaxHoursToConvert } from "back-end/src/integrations/sql/dates/max-hours-to-convert";
import { getFactMetricCTE } from "back-end/src/integrations/sql/ctes/fact-metric-cte";
import { getExperimentFactMetricsQuery } from "back-end/src/integrations/sql/queries/experiment-fact-metrics-query";
import {
  MAX_ROWS_CLUSTER_UNITS_QUERY,
  N_STAR_VALUES,
} from "back-end/src/services/experimentQueries/constants";
import { getFeatureEvalDiagnosticsQuery } from "back-end/src/integrations/sql/queries/feature-eval-diagnostics-query";
import { getExperimentExposuresQuery } from "back-end/src/integrations/sql/queries/experiment-exposures-query";
import { factMetricFactory } from "./factories/FactMetric.factory";
import { factTableFactory } from "./factories/FactTable.factory";

describe("bigquery integration", () => {
  it("builds the correct aggregate metric column", () => {
    const baseMetric: MetricInterface = {
      datasource: "",
      dateCreated: new Date(),
      dateUpdated: new Date(),
      description: "",
      id: "",
      ignoreNulls: false,
      inverse: false,
      name: "",
      organization: "",
      owner: "",
      queries: [],
      runStarted: null,
      type: "binomial",
      userIdColumns: {
        user_id: "user_id",
        anonymous_id: "anonymous_id",
      },
      windowSettings: {
        type: "conversion",
        windowUnit: "hours",
        windowValue: 72,
        delayUnit: "hours",
        delayValue: 0,
      },
      priorSettings: {
        override: false,
        proper: false,
        mean: 0,
        stddev: 0.1,
      },
      cappingSettings: {
        type: "",
        value: 0,
      },
      userIdTypes: ["anonymous_id", "user_id"],
    };

    const customNumberAggMetric: MetricInterface = {
      ...baseMetric,
      ...{
        type: "count",
        queryFormat: "sql",
        aggregation: "33",
      },
    };
    const customCountAgg: MetricInterface = {
      ...baseMetric,
      ...{
        type: "count",
        queryFormat: "sql",
        aggregation: "COUNT(*) / (5 + COUNT(*))",
      },
    };
    const normalSqlMetric: MetricInterface = {
      ...baseMetric,
      ...{
        type: "count",
        queryFormat: "sql",
      },
    };
    // builder metrics not tested

    expect(
      addCaseWhenTimeFilter(bigQueryDialect, {
        col: "val",
        metric: normalSqlMetric,
        overrideConversionWindows: false,
        endDate: new Date(),
        metricTimestampColExpr: "m.timestamp",
        exposureTimestampColExpr: "d.timestamp",
      }).replace(/\s+/g, " "),
    ).toEqual(
      "(CASE WHEN m.timestamp >= d.timestamp AND m.timestamp <= DATETIME_ADD(d.timestamp, INTERVAL 72 HOUR) THEN val ELSE NULL END)",
    );

    const date = new Date();
    const endDateFilter = `AND m.timestamp <= ${bigQueryDialect.toTimestamp(
      date,
    )}`;
    expect(
      addCaseWhenTimeFilter(bigQueryDialect, {
        col: "val",
        metric: normalSqlMetric,
        overrideConversionWindows: true,
        endDate: date,
        metricTimestampColExpr: "m.timestamp",
        exposureTimestampColExpr: "d.timestamp",
      }).replace(/\s+/g, " "),
    ).toEqual(
      `(CASE WHEN m.timestamp >= d.timestamp ${endDateFilter} THEN val ELSE NULL END)`,
    );

    expect(
      getAggregateMetricColumnLegacyMetrics(bigQueryDialect, {
        metric: customNumberAggMetric,
      }),
    ).toEqual("(CASE WHEN value IS NOT NULL THEN 33 ELSE 0 END)");
    expect(
      getAggregateMetricColumnLegacyMetrics(bigQueryDialect, {
        metric: customCountAgg,
      }),
    ).toEqual("COUNT(value) / (5 + COUNT(value))");
    expect(
      getAggregateMetricColumnLegacyMetrics(bigQueryDialect, {
        metric: normalSqlMetric,
      }),
    ).toEqual("SUM(COALESCE(value, 0))");
  });
  it("correctly picks date windows", () => {
    const baseMetric: MetricInterface = {
      datasource: "",
      dateCreated: new Date(),
      dateUpdated: new Date(),
      description: "",
      id: "",
      ignoreNulls: false,
      inverse: false,
      name: "",
      organization: "",
      owner: "",
      queries: [],
      runStarted: null,
      type: "binomial",
      userIdColumns: {
        user_id: "user_id",
        anonymous_id: "anonymous_id",
      },
      windowSettings: {
        type: "conversion",
        windowUnit: "hours",
        windowValue: 72,
        delayUnit: "hours",
        delayValue: 0,
      },
      cappingSettings: {
        type: "",
        value: 0,
      },
      priorSettings: {
        override: false,
        proper: false,
        mean: 0,
        stddev: 0.1,
      },
      userIdTypes: ["anonymous_id", "user_id"],
    };

    const numeratorMetric: MetricInterface = {
      ...baseMetric,
      windowSettings: {
        type: "conversion",
        windowUnit: "hours",
        windowValue: 24,
        delayUnit: "hours",
        delayValue: -4,
      },
    };
    const denominatorCountMetric: MetricInterface = {
      ...baseMetric,
      type: "count",

      windowSettings: {
        type: "conversion",
        windowUnit: "hours",
        windowValue: 1,
        delayUnit: "hours",
        delayValue: 0,
      },
    };
    const denominatorBinomialMetric: MetricInterface = {
      ...baseMetric,
      windowSettings: {
        type: "conversion",
        windowUnit: "hours",
        windowValue: 1,
        delayUnit: "hours",
        delayValue: 0,
      },
    };
    const activationMetric: MetricInterface = {
      ...baseMetric,
      windowSettings: {
        type: "conversion",
        windowUnit: "hours",
        windowValue: 72,
        delayUnit: "hours",
        delayValue: 0,
      },
    };

    // standard metric
    expect(getMaxHoursToConvert(false, [numeratorMetric], null)).toEqual(20);

    // funnel metric
    expect(
      getMaxHoursToConvert(
        true,
        [denominatorBinomialMetric].concat([numeratorMetric]),
        null,
      ),
    ).toEqual(21);

    // ratio metric
    expect(
      getMaxHoursToConvert(
        false,
        [denominatorCountMetric].concat([numeratorMetric]),
        null,
      ),
    ).toEqual(20);

    // ratio metric activated
    expect(
      getMaxHoursToConvert(
        false,
        [denominatorCountMetric].concat([numeratorMetric]),
        activationMetric,
      ),
    ).toEqual(92);
  });

  it("escape single quotes and backslash correctly", () => {
    expect(bigQueryDialect.escapeStringLiteral(`test\\'string`)).toEqual(
      `test\\\\\\'string`,
    );
  });

  it("escapes backslash and single quotes for MySQL", () => {
    expect(mysqlDialect.escapeStringLiteral(`test\\'string`)).toEqual(
      `test\\\\''string`,
    );
  });

  it("escapes backslash and single quotes for ClickHouse", () => {
    expect(clickHouseDialect.escapeStringLiteral(`test\\'string`)).toEqual(
      `test\\\\''string`,
    );
  });

  it("escapes backslash and single quotes for Snowflake", () => {
    expect(snowflakeDialect.escapeStringLiteral(`test\\'string`)).toEqual(
      `test\\\\''string`,
    );
  });

  it("escapes backslash and single quotes for Redshift", () => {
    expect(redshiftDialect.escapeStringLiteral(`test\\'string`)).toEqual(
      `test\\\\''string`,
    );
  });

  describe("ClickHouse jsonExtract JSON path quoting", () => {
    it("backtick-quotes a native-JSON key that isn't a safe identifier", () => {
      const sql = clickHouseDialect.jsonExtract(
        "attributes",
        "company id",
        false,
      );
      expect(sql).toContain("attributes.`company id`::Nullable(String)");
      // Fallback (String column) branch still passes the raw key as a literal.
      expect(sql).toContain("JSONExtractString(attributes, 'company id')");
    });

    it("leaves a safe identifier key unquoted", () => {
      const sql = clickHouseDialect.jsonExtract(
        "attributes",
        "company_id",
        false,
      );
      expect(sql).toContain("attributes.company_id::Nullable(String)");
    });

    it("quotes the key in the numeric branch too", () => {
      const sql = clickHouseDialect.jsonExtract(
        "attributes",
        "company id",
        true,
      );
      expect(sql).toContain(
        "toFloat64OrNull(attributes.`company id`::Nullable(String))",
      );
    });

    it("escapes backticks within a key", () => {
      const sql = clickHouseDialect.jsonExtract("attributes", "a`b", false);
      expect(sql).toContain("attributes.`a``b`::Nullable(String)");
    });
  });

  describe("LIKE row filters with real dialects", () => {
    const factTable = factTableFactory.build({
      columns: [
        {
          column: "event_name",
          datatype: "string",
          dateCreated: new Date(),
          dateUpdated: new Date(),
          description: "",
          numberFormat: "",
          name: "Event Name",
          deleted: false,
        },
      ],
    });

    const likeSQL = (dialect: SqlDialect, value: string) =>
      getRowFilterSQL({
        factTable,
        rowFilter: {
          column: "event_name",
          operator: "starts_with",
          values: [value],
        },
        escapeStringLiteral: dialect.escapeStringLiteral,
        jsonExtract: dialect.jsonExtract,
        evalBoolean: dialect.evalBoolean,
        stringMatch: dialect.stringMatch,
      });

    it("emits a valid BigQuery pattern with no ESCAPE clause", () => {
      expect(likeSQL(bigQueryDialect, "foo_bar")).toEqual(
        String.raw`(event_name LIKE 'foo\\_bar%')`,
      );
    });

    it("emits a valid ClickHouse pattern with no ESCAPE clause", () => {
      expect(likeSQL(clickHouseDialect, "foo_bar")).toEqual(
        String.raw`(event_name LIKE 'foo\\_bar%')`,
      );
    });

    it("emits a Snowflake pattern with a doubled-backslash ESCAPE clause", () => {
      expect(likeSQL(snowflakeDialect, "foo_bar")).toEqual(
        String.raw`(event_name LIKE 'foo\\_bar%' ESCAPE '\\')`,
      );
    });

    it("emits a Redshift pattern with a doubled-backslash ESCAPE clause", () => {
      expect(likeSQL(redshiftDialect, "foo_bar")).toEqual(
        String.raw`(event_name LIKE 'foo\\_bar%' ESCAPE '\\')`,
      );
    });

    it("matches a literal backslash on Redshift", () => {
      expect(likeSQL(redshiftDialect, String.raw`a\b`)).toEqual(
        String.raw`(event_name LIKE 'a\\\\b%' ESCAPE '\\')`,
      );
    });

    it("emits a valid MySQL pattern with no ESCAPE clause", () => {
      expect(likeSQL(mysqlDialect, "foo_bar")).toEqual(
        String.raw`(event_name LIKE 'foo\\_bar%')`,
      );
    });

    it("emits a valid Databricks pattern with no ESCAPE clause", () => {
      expect(likeSQL(databricksDialect, "foo_bar")).toEqual(
        String.raw`(event_name LIKE 'foo\\_bar%')`,
      );
    });

    it("emits a valid Adobe Experience Platform Query Service pattern with no ESCAPE clause", () => {
      expect(
        likeSQL(adobeExperiencePlatformQueryServiceDialect, "foo_bar"),
      ).toEqual(String.raw`(event_name LIKE 'foo\\_bar%')`);
    });

    it("emits a valid Postgres pattern with no ESCAPE clause", () => {
      expect(likeSQL(postgresDialect, "foo_bar")).toEqual(
        String.raw`(event_name LIKE 'foo\_bar%')`,
      );
    });

    it("emits a valid Vertica pattern with no ESCAPE clause", () => {
      expect(likeSQL(verticaDialect, "foo_bar")).toEqual(
        String.raw`(event_name LIKE 'foo\_bar%')`,
      );
    });

    it("brackets wildcards for SQL Server instead of an ESCAPE clause", () => {
      expect(likeSQL(mssqlDialect, "foo_bar")).toEqual(
        `(event_name LIKE 'foo[_]bar%')`,
      );
    });

    it("brackets the [ metacharacter for SQL Server", () => {
      expect(likeSQL(mssqlDialect, "a[b")).toEqual(
        `(event_name LIKE 'a[[]b%')`,
      );
    });

    it("leaves ] bare for SQL Server", () => {
      expect(likeSQL(mssqlDialect, "a]b[c")).toEqual(
        `(event_name LIKE 'a]b[[]c%')`,
      );
    });
  });

  function trimLeadingWhitespace(str: string) {
    return str
      .split("\n")
      .map((line) => line.trimStart())
      .join("\n");
  }

  // ===== FACT METRIC TESTS =====
  it("generates basic fact metric CTE for mean metric", () => {
    const factTable = factTableFactory.build();
    const factMetric = factMetricFactory.build({
      metricType: "mean",
      numerator: {
        factTableId: factTable.id,
        column: "value",
        aggregation: "sum",
      },
    });

    const startDate = new Date("2023-01-01");
    const endDate = new Date("2023-01-31");

    const result = getFactMetricCTE(bigQueryDialect, {
      metricsWithIndices: [{ metric: factMetric, index: 0 }],
      factTable,
      baseIdType: "user_id",
      idJoinMap: {},
      startDate,
      endDate,
    });

    expect(trimLeadingWhitespace(result)).toEqual(
      "-- Fact Table (Test Fact Table)\n" +
        "SELECT\n" +
        "user_id as user_id,\n" +
        "CAST(m.timestamp as DATETIME) as timestamp,\n" +
        "-- Test Fact Metric\n" +
        "m.value as m0_value\n" +
        "FROM(\n" +
        "SELECT user_id, anonymous_id, timestamp, value FROM events\n" +
        ") m\n" +
        "\n" +
        "WHERE m.timestamp >= '2023-01-01 00:00:00' AND m.timestamp <= '2023-01-31 00:00:00'\n" +
        "",
    );
  });

  it("uses the fact table's timestamp column and aliases it to timestamp", () => {
    const factTable = factTableFactory.build({
      sql: "SELECT user_id, anonymous_id, event_time, value FROM events",
      timestampColumn: "event_time",
    });
    const factMetric = factMetricFactory.build({
      metricType: "mean",
      numerator: {
        factTableId: factTable.id,
        column: "value",
        aggregation: "sum",
      },
    });

    const result = getFactMetricCTE(bigQueryDialect, {
      metricsWithIndices: [{ metric: factMetric, index: 0 }],
      factTable,
      baseIdType: "user_id",
      idJoinMap: {},
      startDate: new Date("2023-01-01"),
      endDate: new Date("2023-01-31"),
    });

    expect(result).toContain("CAST(m.event_time as DATETIME) as timestamp");
    expect(result).toContain(
      "WHERE m.event_time >= '2023-01-01 00:00:00' AND m.event_time <= '2023-01-31 00:00:00'",
    );
    expect(result).not.toContain("m.timestamp");
  });

  it("maps identifier columns and aliases them back to the id type", () => {
    const factTable = factTableFactory.build({
      sql: "SELECT userId, anonId, props, timestamp, value FROM events",
      userIdColumns: { user_id: "userId", anonymous_id: "anonId" },
    });
    const factMetric = factMetricFactory.build({
      metricType: "mean",
      numerator: {
        factTableId: factTable.id,
        column: "value",
        aggregation: "sum",
      },
    });

    const params = {
      metricsWithIndices: [{ metric: factMetric, index: 0 }],
      factTable,
      startDate: new Date("2023-01-01"),
      endDate: new Date("2023-01-31"),
    };

    // Base id type is on the fact table: select the mapped column directly.
    const result = getFactMetricCTE(bigQueryDialect, {
      ...params,
      baseIdType: "user_id",
      idJoinMap: {},
    });
    expect(result).toContain("userId as user_id");
    expect(result).not.toContain("user_id as user_id");

    // Base id type isn't on the fact table: join on the mapped column instead.
    const joined = getFactMetricCTE(bigQueryDialect, {
      ...params,
      baseIdType: "device_id",
      idJoinMap: { anonymous_id: "__identities" },
    });
    expect(joined).toContain(
      "JOIN __identities i ON (i.anonymous_id = m.anonId)",
    );

    // A mapped virtual column inlines its expression in the identifier position.
    const virtual = getFactMetricCTE(bigQueryDialect, {
      ...params,
      factTable: factTableFactory.build({
        id: factTable.id,
        sql: "SELECT userId, anonId, timestamp, value FROM events",
        userIdColumns: { user_id: "combined_id" },
        columns: [
          {
            column: "combined_id",
            name: "combined_id",
            description: "",
            datatype: "string",
            numberFormat: "",
            deleted: false,
            dateCreated: new Date(0),
            dateUpdated: new Date(0),
            isVirtual: true,
            sql: "COALESCE(userId, anonId)",
          },
        ],
      }),
      baseIdType: "user_id",
      idJoinMap: {},
    });
    // No alias prefix here: the expression sits directly in the SELECT over
    // the fact table subquery, same as the plain mapped column above.
    expect(virtual).toContain("(COALESCE(userId, anonId)) as user_id");
    expect(virtual).toContain("m.value as m0_value");
  });

  it("substitutes {{experimentId}} in fact table SQL when experimentId is provided", () => {
    const factTable = factTableFactory.build({
      sql: "SELECT user_id, timestamp, value FROM events WHERE sample_type = CONCAT('experiment:', '{{experimentId}}')",
    });
    const factMetric = factMetricFactory.build({
      metricType: "mean",
      numerator: {
        factTableId: factTable.id,
        column: "value",
        aggregation: "sum",
      },
    });

    const startDate = new Date("2023-01-01");
    const endDate = new Date("2023-01-31");

    const result = getFactMetricCTE(bigQueryDialect, {
      metricsWithIndices: [{ metric: factMetric, index: 0 }],
      factTable,
      baseIdType: "user_id",
      idJoinMap: {},
      startDate,
      endDate,
      experimentId: "my-experiment",
    });

    expect(result).toContain(
      "WHERE sample_type = CONCAT('experiment:', 'my-experiment')",
    );

    // Outside experiment context, falls back to '%' so the variable is still
    // valid (e.g. for `LIKE '{{experimentId}}'` patterns or column introspection).
    const resultNoExperiment = getFactMetricCTE(bigQueryDialect, {
      metricsWithIndices: [{ metric: factMetric, index: 0 }],
      factTable,
      baseIdType: "user_id",
      idJoinMap: {},
      startDate,
      endDate,
    });

    expect(resultNoExperiment).toContain(
      "WHERE sample_type = CONCAT('experiment:', '%')",
    );
  });

  it("substitutes {{phase.index}} in fact table SQL when phase is provided", () => {
    const factTable = factTableFactory.build({
      sql: "SELECT user_id, timestamp, value FROM events WHERE phase_index = '{{phase.index}}'",
    });
    const factMetric = factMetricFactory.build({
      metricType: "mean",
      numerator: {
        factTableId: factTable.id,
        column: "value",
        aggregation: "sum",
      },
    });

    const startDate = new Date("2023-01-01");
    const endDate = new Date("2023-01-31");

    const result = getFactMetricCTE(bigQueryDialect, {
      metricsWithIndices: [{ metric: factMetric, index: 0 }],
      factTable,
      baseIdType: "user_id",
      idJoinMap: {},
      startDate,
      endDate,
      phase: { index: "2" },
    });

    expect(result).toContain("WHERE phase_index = '2'");
  });

  it("substitutes {{customFields.*}} in fact table SQL when custom fields are provided", () => {
    const factTable = factTableFactory.build({
      sql: "SELECT user_id, timestamp, value FROM events WHERE region = {{sqlstring customFields.region}}",
    });
    const factMetric = factMetricFactory.build({
      metricType: "mean",
      numerator: {
        factTableId: factTable.id,
        column: "value",
        aggregation: "sum",
      },
    });

    const startDate = new Date("2023-01-01");
    const endDate = new Date("2023-01-31");

    const result = getFactMetricCTE(bigQueryDialect, {
      metricsWithIndices: [{ metric: factMetric, index: 0 }],
      factTable,
      baseIdType: "user_id",
      idJoinMap: {},
      startDate,
      endDate,
      customFields: { region: "north-america" },
    });

    expect(result).toContain("WHERE region = 'north-america'");
  });

  it("generates CTE with metric filters in where clause if all metrics have filters", () => {
    const factTableWithFilters = factTableFactory.build({
      filters: [
        {
          id: "filter1",
          dateCreated: new Date("2023-01-01"),
          dateUpdated: new Date("2023-01-01"),
          name: "Test Filter",
          description: "A test filter",
          value: "event_type = 'purchase'",
        },
      ],
    });

    // regular filter
    const factMetric = factMetricFactory.build({
      numerator: {
        factTableId: factTableWithFilters.id,
        column: "value",
        aggregation: "sum",
        rowFilters: [
          {
            operator: "saved_filter",
            values: ["filter1"],
          },
        ],
      },
    });
    // inline filter
    const factMetric2 = factMetricFactory.build({
      numerator: {
        factTableId: factTableWithFilters.id,
        column: "value",
        aggregation: "sum",
        rowFilters: [
          {
            operator: "=",
            column: "country",
            values: ["UK"],
          },
        ],
      },
    });

    const startDate = new Date("2023-01-01");
    const endDate = new Date("2023-01-31");

    const result = getFactMetricCTE(bigQueryDialect, {
      metricsWithIndices: [factMetric, factMetric2].map((metric, index) => ({
        metric,
        index,
      })),
      factTable: factTableWithFilters,
      baseIdType: "user_id",
      idJoinMap: {},
      startDate,
      endDate,
      addFiltersToWhere: true,
    });

    expect(trimLeadingWhitespace(result)).toEqual(
      "-- Fact Table (Test Fact Table)\n" +
        "SELECT\n" +
        "user_id as user_id,\n" +
        "CAST(m.timestamp as DATETIME) as timestamp,\n" +
        "-- Test Fact Metric\n" +
        "CASE WHEN ((event_type = 'purchase')) THEN m.value ELSE NULL END as m0_value,\n" +
        "-- Test Fact Metric\n" +
        "CASE WHEN ((country = 'UK')) THEN m.value ELSE NULL END as m1_value\n" +
        "FROM(\n" +
        "SELECT user_id, anonymous_id, timestamp, value FROM events\n" +
        ") m\n" +
        "\n" +
        "WHERE m.timestamp >= '2023-01-01 00:00:00' AND m.timestamp <= '2023-01-31 00:00:00' AND ((event_type = 'purchase')\nOR\n(country = 'UK'))\n" +
        "",
    );

    // fact metric with no filter
    const factMetric3 = factMetricFactory.build({
      numerator: {
        factTableId: factTableWithFilters.id,
        column: "value",
        aggregation: "sum",
      },
    });

    const result2 = getFactMetricCTE(bigQueryDialect, {
      metricsWithIndices: [factMetric, factMetric2, factMetric3].map(
        (metric, index) => ({ metric, index }),
      ),
      factTable: factTableWithFilters,
      baseIdType: "user_id",
      idJoinMap: {},
      startDate,
      endDate,
      addFiltersToWhere: true,
    });

    // Has no filters since there is a metric missing a filter
    expect(trimLeadingWhitespace(result2)).toEqual(
      "-- Fact Table (Test Fact Table)\n" +
        "SELECT\n" +
        "user_id as user_id,\n" +
        "CAST(m.timestamp as DATETIME) as timestamp,\n" +
        "-- Test Fact Metric\n" +
        "CASE WHEN ((event_type = 'purchase')) THEN m.value ELSE NULL END as m0_value,\n" +
        "-- Test Fact Metric\n" +
        "CASE WHEN ((country = 'UK')) THEN m.value ELSE NULL END as m1_value,\n" +
        "-- Test Fact Metric\n" +
        "m.value as m2_value\n" +
        "FROM(\n" +
        "SELECT user_id, anonymous_id, timestamp, value FROM events\n" +
        ") m\n" +
        "\n" +
        "WHERE m.timestamp >= '2023-01-01 00:00:00' AND m.timestamp <= '2023-01-31 00:00:00'\n" +
        "",
    );
  });

  it("generates CTE without duplicate metric filters if they are the same", () => {
    const factTableWithFilters = factTableFactory.build({
      filters: [
        {
          id: "filter1",
          dateCreated: new Date("2023-01-01"),
          dateUpdated: new Date("2023-01-01"),
          name: "Test Filter",
          description: "A test filter",
          value: "event_type = 'purchase'",
        },
      ],
    });
    const factMetric1 = factMetricFactory.build({
      numerator: {
        factTableId: factTableWithFilters.id,
        column: "value",
        aggregation: "sum",
        rowFilters: [
          {
            operator: "saved_filter",
            values: ["filter1"],
          },
        ],
      },
    });
    const factMetric2 = factMetricFactory.build({
      numerator: {
        factTableId: factTableWithFilters.id,
        column: "value2",
        aggregation: "sum",
        rowFilters: [
          {
            operator: "saved_filter",
            values: ["filter1"],
          },
        ],
      },
    });

    const startDate = new Date("2023-01-01");
    const endDate = new Date("2023-01-31");

    const result = getFactMetricCTE(bigQueryDialect, {
      metricsWithIndices: [factMetric1, factMetric2].map((metric, index) => ({
        metric,
        index,
      })),
      factTable: factTableWithFilters,
      baseIdType: "user_id",
      idJoinMap: {},
      startDate,
      endDate,
      addFiltersToWhere: true,
    });

    expect(trimLeadingWhitespace(result)).toEqual(
      "-- Fact Table (Test Fact Table)\n" +
        "SELECT\n" +
        "user_id as user_id,\n" +
        "CAST(m.timestamp as DATETIME) as timestamp,\n" +
        "-- Test Fact Metric\n" +
        "CASE WHEN ((event_type = 'purchase')) THEN m.value ELSE NULL END as m0_value,\n" +
        "-- Test Fact Metric\n" +
        "CASE WHEN ((event_type = 'purchase')) THEN m.value2 ELSE NULL END as m1_value\n" +
        "FROM(\n" +
        "SELECT user_id, anonymous_id, timestamp, value FROM events\n" +
        ") m\n" +
        "\n" +
        "WHERE m.timestamp >= '2023-01-01 00:00:00' AND m.timestamp <= '2023-01-31 00:00:00' AND (event_type = 'purchase')\n" +
        "",
    );
  });

  it("generates CTE with metric filters for a ratio metric where two filters are applied", () => {
    const factTableWithFilters = factTableFactory.build({
      filters: [
        {
          id: "filter1",
          dateCreated: new Date("2023-01-01"),
          dateUpdated: new Date("2023-01-01"),
          name: "Conversion Filter",
          description: "Filter for conversions",
          value: "event_type = 'purchase'",
        },
        {
          id: "filter2",
          dateCreated: new Date("2023-01-01"),
          dateUpdated: new Date("2023-01-01"),
          name: "Session Filter",
          description: "Filter for sessions",
          value: "event_type = 'session_start'",
        },
      ],
    });

    const ratioMetric = factMetricFactory.build({
      metricType: "ratio",
      numerator: {
        factTableId: factTableWithFilters.id,
        column: "conversions",
        aggregation: "sum",
        rowFilters: [
          {
            operator: "saved_filter",
            values: ["filter1"],
          },
        ],
      },
      denominator: {
        factTableId: factTableWithFilters.id,
        column: "sessions",
        aggregation: "sum",
        rowFilters: [
          {
            operator: "saved_filter",
            values: ["filter2"],
          },
        ],
      },
    });

    const startDate = new Date("2023-01-01");
    const endDate = new Date("2023-01-31");

    const result = getFactMetricCTE(bigQueryDialect, {
      metricsWithIndices: [{ metric: ratioMetric, index: 0 }],
      factTable: factTableWithFilters,
      baseIdType: "user_id",
      idJoinMap: {},
      startDate,
      endDate,
      addFiltersToWhere: true,
    });

    expect(trimLeadingWhitespace(result)).toEqual(
      "-- Fact Table (Test Fact Table)\n" +
        "SELECT\n" +
        "user_id as user_id,\n" +
        "CAST(m.timestamp as DATETIME) as timestamp,\n" +
        "-- Test Fact Metric\n" +
        "CASE WHEN ((event_type = 'purchase')) THEN m.conversions ELSE NULL END as m0_value,\n" +
        "-- Test Fact Metric (denominator)\n" +
        "CASE WHEN ((event_type = 'session_start')) THEN m.sessions ELSE NULL END as m0_denominator\n" +
        "FROM(\n" +
        "SELECT user_id, anonymous_id, timestamp, value FROM events\n" +
        ") m\n" +
        "\n" +
        "WHERE m.timestamp >= '2023-01-01 00:00:00' AND m.timestamp <= '2023-01-31 00:00:00' AND ((event_type = 'purchase')\nOR\n(event_type = 'session_start'))\n" +
        "",
    );
  });

  it("generates CTE without metric filters in where clause if a numerator or a denominator has no filter", () => {
    const factTableWithFilters = factTableFactory.build({
      filters: [
        {
          id: "filter1",
          dateCreated: new Date("2023-01-01"),
          dateUpdated: new Date("2023-01-01"),
          name: "Conversion Filter",
          description: "Filter for conversions",
          value: "event_type = 'purchase'",
        },
      ],
    });
    const ratioMetricWithDenominatorNoFilter = factMetricFactory.build({
      metricType: "ratio",
      numerator: {
        factTableId: factTableWithFilters.id,
        column: "conversions",
        aggregation: "sum",
        rowFilters: [
          {
            operator: "saved_filter",
            values: ["filter1"],
          },
        ],
      },
      denominator: {
        factTableId: factTableWithFilters.id,
        column: "sessions",
        aggregation: "sum",
        // No filter
        rowFilters: [],
      },
    });

    const startDate = new Date("2023-01-01");
    const endDate = new Date("2023-01-31");

    const result = getFactMetricCTE(bigQueryDialect, {
      metricsWithIndices: [
        { metric: ratioMetricWithDenominatorNoFilter, index: 0 },
      ],
      factTable: factTableWithFilters,
      baseIdType: "user_id",
      idJoinMap: {},
      startDate,
      endDate,
      addFiltersToWhere: true,
    });

    // Has no filters since there is a denominator missing a filter
    expect(trimLeadingWhitespace(result)).toEqual(
      "-- Fact Table (Test Fact Table)\n" +
        "SELECT\n" +
        "user_id as user_id,\n" +
        "CAST(m.timestamp as DATETIME) as timestamp,\n" +
        "-- Test Fact Metric\n" +
        "CASE WHEN ((event_type = 'purchase')) THEN m.conversions ELSE NULL END as m0_value,\n" +
        "-- Test Fact Metric (denominator)\n" +
        "m.sessions as m0_denominator\n" +
        "FROM(\n" +
        "SELECT user_id, anonymous_id, timestamp, value FROM events\n" +
        ") m\n" +
        "\n" +
        "WHERE m.timestamp >= '2023-01-01 00:00:00' AND m.timestamp <= '2023-01-31 00:00:00'\n" +
        "",
    );

    const ratioMetricWithNumeratorNoFilter = factMetricFactory.build({
      metricType: "ratio",
      numerator: {
        factTableId: factTableWithFilters.id,
        column: "conversions",
        aggregation: "sum",
        rowFilters: [],
      },
      denominator: {
        factTableId: factTableWithFilters.id,
        column: "sessions",
        aggregation: "sum",
        rowFilters: [
          {
            operator: "saved_filter",
            values: ["filter1"],
          },
        ],
      },
    });

    const result2 = getFactMetricCTE(bigQueryDialect, {
      metricsWithIndices: [
        { metric: ratioMetricWithNumeratorNoFilter, index: 0 },
      ],
      factTable: factTableWithFilters,
      baseIdType: "user_id",
      idJoinMap: {},
      startDate,
      endDate,
      addFiltersToWhere: true,
    });

    // Has no filters since there is a numerator missing a filter
    expect(trimLeadingWhitespace(result2)).toEqual(
      "-- Fact Table (Test Fact Table)\n" +
        "SELECT\n" +
        "user_id as user_id,\n" +
        "CAST(m.timestamp as DATETIME) as timestamp,\n" +
        "-- Test Fact Metric\n" +
        "m.conversions as m0_value,\n" +
        "-- Test Fact Metric (denominator)\n" +
        "CASE WHEN ((event_type = 'purchase')) THEN m.sessions ELSE NULL END as m0_denominator\n" +
        "FROM(\n" +
        "SELECT user_id, anonymous_id, timestamp, value FROM events\n" +
        ") m\n" +
        "\n" +
        "WHERE m.timestamp >= '2023-01-01 00:00:00' AND m.timestamp <= '2023-01-31 00:00:00'\n" +
        "",
    );
  });
});

describe("full fact metric experiment query - bigquery", () => {
  let bqIntegration: BigQuery;

  // Empty exposureQueryId resolves to lookup id "anonymous_id" in getExposureQuery.
  // Real config avoids jest.spyOn on the module export (non-configurable under @swc/jest).
  const testExposureQuery: ExposureQuery = {
    id: "anonymous_id",
    name: "Exposure",
    description: "Exposure",
    query: "*",
    userIdType: "user_id",
    dimensions: [],
  };

  beforeEach(() => {
    // @ts-expect-error -- context not needed for test
    bqIntegration = new BigQuery("", {
      type: "bigquery",
      settings: {
        queries: {
          exposure: [testExposureQuery],
        },
      },
    });
  });

  // Create test fact tables
  const ordersFactTable = factTableFactory.build({
    id: "orders",
    name: "Orders Fact Table",
    sql: "*",
    filters: [
      {
        id: "orders.mobile",
        dateCreated: new Date("2023-01-01"),
        dateUpdated: new Date("2023-01-01"),
        name: "Mobile App Orders",
        description: "Filter for mobile app orders",
        value: "app = 'mobile'",
      },
    ],
  });

  const eventsFactTable = factTableFactory.build({
    id: "events",
    name: "Events Fact Table",
    sql: "*",
    filters: [
      {
        id: "events.mobile",
        dateCreated: new Date("2023-01-01"),
        dateUpdated: new Date("2023-01-01"),
        name: "Mobile App Events",
        description: "Filter for mobile app events",
        value: "app = 'mobile'",
      },
    ],
  });

  const cappingTypes: MetricCappingSettings["type"][] = [
    "",
    "percentile",
    "absolute",
  ];
  const aggregationTypes: ColumnRef["aggregation"][] = [
    "sum",
    "count distinct",
    "max",
  ];

  const inlineFilters: (RowFilter | undefined)[] = [
    undefined,
    {
      column: "type",
      operator: "=",
      values: ["discount"],
    },
  ];

  const filters: (RowFilter | undefined)[] = [
    undefined,
    {
      operator: "saved_filter",
      values: ["orders.mobile"],
    },
  ];
  const aggregateFilters: {
    aggregateFilter: ColumnRef["aggregateFilter"];
    aggregateFilterColumn: ColumnRef["aggregateFilterColumn"];
  }[] = [
    { aggregateFilter: undefined, aggregateFilterColumn: undefined },
    {
      aggregateFilter: ">= 3",
      aggregateFilterColumn: "qty",
    },
  ];
  const columns: ColumnRef["column"][] = [
    "amount",
    "$$count",
    "$$distinctUsers",
    "$$distinctDates",
  ];
  const binomialColumns: ColumnRef["column"][] = ["$$distinctUsers"];
  const quantileSettings: FactMetricInterface["quantileSettings"][] = [
    {
      type: "unit",
      quantile: 0.9,
      ignoreZeros: false,
    },
    { type: "unit", quantile: 0.9, ignoreZeros: true },
    { type: "event", quantile: 0.9, ignoreZeros: false },
    { type: "event", quantile: 0.9, ignoreZeros: true },
  ];
  const windowSettings: FactMetricInterface["windowSettings"][] = [
    {
      type: "",
      delayValue: 0,
      delayUnit: "hours",
      windowValue: 0,
      windowUnit: "hours",
    },
    {
      type: "conversion",
      windowUnit: "hours",
      windowValue: 72,
      delayUnit: "hours",
      delayValue: -24,
    },
    {
      type: "lookback",
      delayValue: 0,
      delayUnit: "hours",
      windowValue: 2,
      windowUnit: "days",
    },
  ];
  const retentionWindowSettings: FactMetricInterface["windowSettings"][] = [
    {
      type: "",
      delayValue: 6,
      delayUnit: "days",
      windowValue: 0,
      windowUnit: "days",
    },
  ];
  const regressionAdjustmentSettings: {
    regressionAdjustmentEnabled: boolean;
    regressionAdjustmentDays: number;
  }[] = [
    {
      regressionAdjustmentEnabled: false,
      regressionAdjustmentDays: 0,
    },
    {
      regressionAdjustmentEnabled: true,
      regressionAdjustmentDays: 4,
    },
  ];

  function generateFactMetrics(): FactMetricInterface[] {
    const metrics: FactMetricInterface[] = [];

    // Type-safe metric generators for each metric type
    const generators = {
      mean: () => {
        for (const cappingType of cappingTypes) {
          for (const aggregationType of aggregationTypes) {
            for (const column of columns) {
              for (const inlineFilter of inlineFilters) {
                for (const filter of filters) {
                  for (const windowSetting of windowSettings) {
                    for (const regressionSetting of regressionAdjustmentSettings) {
                      const metric = createMetric({
                        metricType: "mean",
                        cappingType,
                        aggregationType,
                        column,
                        inlineFilter,
                        filter,
                        windowSetting,
                        regressionSetting,
                      });
                      metrics.push(metric);
                    }
                  }
                }
              }
            }
          }
        }
      },

      quantile: () => {
        for (const quantileSetting of quantileSettings) {
          const quantileAggregationTypes =
            quantileSetting?.type === "event" ? [undefined] : aggregationTypes;
          for (const aggregationType of quantileAggregationTypes) {
            const quantileColumns =
              quantileSetting?.type === "event" ? ["amount"] : columns;
            for (const column of quantileColumns) {
              for (const windowSetting of windowSettings) {
                const metric = createMetric({
                  metricType: "quantile",
                  cappingType: undefined,
                  aggregationType,
                  column,
                  inlineFilter: undefined,
                  filter: undefined,
                  windowSetting,
                  regressionSetting: undefined,
                  quantileSetting,
                });
                metrics.push(metric);
              }
            }
          }
        }
      },

      proportion: () => {
        for (const column of binomialColumns) {
          for (const inlineFilter of inlineFilters) {
            for (const filter of filters) {
              for (const aggregateFilter of aggregateFilters) {
                for (const windowSetting of windowSettings) {
                  for (const regressionSetting of regressionAdjustmentSettings) {
                    const metric = createMetric({
                      metricType: "proportion",
                      column,
                      inlineFilter,
                      filter,
                      windowSetting,
                      regressionSetting,
                      aggregateFilter: aggregateFilter.aggregateFilter,
                      aggregateFilterColumn:
                        aggregateFilter.aggregateFilterColumn,
                    });
                    metrics.push(metric);
                  }
                }
              }
            }
          }
        }
      },

      ratio: () => {
        // aggregate filter on numerator not represented
        // also skipping filters for ratio metrics
        for (const cappingType of cappingTypes) {
          // skip absolute capping
          if (cappingType === "absolute") {
            continue;
          }
          for (const aggregationType of aggregationTypes) {
            // skip max aggregation type
            if (aggregationType === "max") {
              continue;
            }
            for (const column of columns) {
              for (const windowSetting of windowSettings) {
                for (const regressionSetting of regressionAdjustmentSettings) {
                  for (const denominatorColumn of columns) {
                    for (const denominatorAggregation of aggregationTypes) {
                      const metric = createMetric({
                        metricType: "ratio",
                        cappingType,
                        aggregationType,
                        column,
                        inlineFilter: undefined,
                        filter: undefined,
                        windowSetting,
                        regressionSetting,
                        denominatorColumn,
                        denominatorAggregation,
                      });
                      metrics.push(metric);
                    }
                  }

                  // cross cross table ratio with only one denominator/aggregation combo
                  const metric = createMetric({
                    metricType: "ratio",
                    cappingType,
                    aggregationType,
                    column,
                    inlineFilter: undefined,
                    filter: undefined,
                    windowSetting,
                    regressionSetting,
                    denominatorColumn: "$$count",
                    denominatorAggregation: undefined,
                    denominatorFactTableId: "events",
                  });
                  metrics.push(metric);
                }
              }
            }
          }
        }
      },

      // retention is mostly just special proportion metrics
      // so there are fewer combinations of tests here to
      // keep the overall set down
      retention: () => {
        for (const column of binomialColumns) {
          for (const inlineFilter of inlineFilters) {
            for (const filter of filters) {
              for (const aggregateFilter of aggregateFilters) {
                for (const windowSetting of retentionWindowSettings) {
                  // skip combined filters
                  if (filter && inlineFilter) {
                    continue;
                  }
                  // skip aggregate filters with pre-defined filters
                  if (aggregateFilter.aggregateFilter && filter) {
                    continue;
                  }
                  const metric = createMetric({
                    metricType: "retention",
                    column,
                    inlineFilter,
                    filter,
                    windowSetting,
                    aggregateFilter: aggregateFilter.aggregateFilter,
                    aggregateFilterColumn:
                      aggregateFilter.aggregateFilterColumn,
                  });
                  metrics.push(metric);
                }
              }
            }
          }
        }
      },
    };

    // Execute all generators
    generators.mean();
    generators.quantile();
    generators.proportion();
    generators.ratio();
    generators.retention();

    return metrics;
  }

  function createMetric(config: {
    metricType: FactMetricType;
    cappingType?: MetricCappingSettings["type"];
    aggregationType?: ColumnRef["aggregation"];
    column: string;
    inlineFilter?: RowFilter | undefined;
    filter?: RowFilter | undefined;
    windowSetting?: FactMetricInterface["windowSettings"];
    regressionSetting?: {
      regressionAdjustmentEnabled: boolean;
      regressionAdjustmentDays: number;
    };
    quantileSetting?: FactMetricInterface["quantileSettings"];
    denominatorColumn?: string;
    denominatorAggregation?: ColumnRef["aggregation"];
    denominatorFactTableId?: string;
    aggregateFilter?: ColumnRef["aggregateFilter"];
    aggregateFilterColumn?: ColumnRef["aggregateFilterColumn"];
  }): FactMetricInterface {
    const {
      metricType,
      cappingType,
      aggregationType,
      column,
      inlineFilter,
      filter,
      windowSetting,
      regressionSetting,
      quantileSetting,
      denominatorColumn,
      denominatorAggregation,
      aggregateFilter,
      aggregateFilterColumn,
      denominatorFactTableId,
    } = config;

    // Generate unique ID based on all settings
    const idParts = [
      `type_${metricType}`,
      cappingType ? `cap_${cappingType}` : "cap_none",
      `agg_${aggregationType?.replace(" ", "_") ?? "none"}`,
      `col_${column.replace("$$", "special_")}`,
      inlineFilter ? `inline_${inlineFilter.column}` : "inline_none",
      filter ? `filter_${filter.values?.[0].split(".")[1]}` : "filter_none",
      windowSetting?.type ? `window_${windowSetting.type}` : "window_none",
      regressionSetting?.regressionAdjustmentEnabled
        ? `regadj_${regressionSetting.regressionAdjustmentDays}d`
        : "regadj_none",
      aggregateFilter
        ? `aggfilter_${aggregateFilter.replace(/[<>=\s]/g, "_")}`
        : "aggfilter_none",
      aggregateFilterColumn
        ? `aggfiltercol_${aggregateFilterColumn}`
        : "aggfiltercol_none",
    ];

    // Add quantile-specific ID parts
    if (quantileSetting) {
      idParts.push(
        `quant_${quantileSetting.type}_${quantileSetting.quantile}_${quantileSetting.ignoreZeros ? "ignoreZeros" : "includeZeros"}`,
      );
    }

    // Add ratio-specific ID parts
    if (denominatorColumn && denominatorAggregation) {
      idParts.push(
        `denom_${denominatorAggregation?.replace(" ", "_")}_${denominatorColumn.replace("$$", "special_")}`,
      );
    }

    if (denominatorFactTableId) {
      idParts.push(`denom_facttable_${denominatorFactTableId}`);
    }

    const id = idParts.join("__");

    // Build base metric configuration
    const baseConfig: Partial<FactMetricInterface> = {
      id,
      name: `Generated Metric: ${metricType} (${aggregationType || "sum"} ${column})`,
      metricType,
      numerator: {
        factTableId: "orders",
        column: column,
        aggregation: aggregationType || "sum",
        rowFilters: [
          ...(inlineFilter ? [inlineFilter] : []),
          ...(filter ? [filter] : []),
        ],
        aggregateFilter,
        aggregateFilterColumn,
      },
      cappingSettings: {
        type: (cappingType || "") as MetricCappingSettings["type"],
        value:
          cappingType === "percentile"
            ? 0.95
            : cappingType === "absolute"
              ? 1000
              : 0,
        ignoreZeros: false,
      },
      windowSettings: windowSetting || {
        type: "",
        delayValue: 0,
        delayUnit: "hours",
        windowValue: 0,
        windowUnit: "hours",
      },
      regressionAdjustmentEnabled:
        regressionSetting?.regressionAdjustmentEnabled || false,
      regressionAdjustmentDays:
        regressionSetting?.regressionAdjustmentDays || 0,
    };

    // Handle metric type specific configurations
    if (metricType === "ratio") {
      // Ratio metrics need a denominator
      return factMetricFactory.build({
        ...baseConfig,
        denominator: {
          factTableId: denominatorFactTableId || "orders",
          column: denominatorColumn || "amount",
          aggregation: denominatorAggregation || "sum",
        },
      });
    } else if (metricType === "quantile") {
      // Quantile metrics need quantileSettings
      return factMetricFactory.build({
        ...baseConfig,
        quantileSettings: quantileSetting || {
          type: "unit",
          quantile: 0.9,
          ignoreZeros: false,
        },
      });
    } else if (metricType === "proportion" || metricType === "retention") {
      // Proportion and retention metrics should use $$count column if not already specified
      return factMetricFactory.build({
        ...baseConfig,
        numerator: {
          ...baseConfig.numerator,
          column:
            column === "$$count" || column === "$$distinctUsers"
              ? column
              : "$$count",
          aggregation: "sum",
        } as ColumnRef,
      });
    } else {
      // Mean and other metrics
      return factMetricFactory.build(baseConfig);
    }
  }

  const factTableMap = new Map([
    [ordersFactTable.id, ordersFactTable],
    [eventsFactTable.id, eventsFactTable],
  ]);

  const metricsToTest = generateFactMetrics();

  it("generates all metrics", () => {
    expect(metricsToTest.map((m) => m.id)).toMatchSnapshot();
  });

  it.each(metricsToTest)(
    "generated fact metric SQL is correct for $id",
    (metric) => {
      const startDate = new Date("2023-01-01");
      const endDate = new Date("2023-01-31");

      const settings = {
        manual: false,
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
          stddev: 0,
        },
        regressionAdjustmentEnabled: true,
        attributionModel: "firstExposure" as const,
        experimentId: "",
        queryFilter: "",
        segment: "",
        // TODO
        skipPartialData: false,
        datasourceId: "",
        exposureQueryId: "",
        startDate,
        endDate,
        variations: [],
      };

      const sql = getExperimentFactMetricsQuery(
        bigQueryDialect,
        bqIntegration.datasource,
        {
          settings,
          unitsSource: "exposureQuery",
          unitsSettings: buildUnitsQuerySettingsFromSnapshot(settings, {
            query: testExposureQuery.query,
            identifierType: testExposureQuery.userIdType,
          }),
          activationMetric: null,
          dimensions: [],
          segment: null,
          metrics: [metric],
          factTableMap,
        },
      );

      // Normalize SQL for consistency
      const normalizedSql = sql.replace(/\s+/g, " ").trim();

      expect(format(normalizedSql, "bigquery")).toMatchSnapshot();
    },
  );
});

describe("quantile grid array packing is BigQuery-only", () => {
  // The array-packed quantile grid is gated entirely on
  // dialect.hasArrayQuantileGrid(). This drives two distinct behaviors:
  //   1. SQL generation — getExperimentFactMetricsQuery emits ONE array column
  //      (m0_quantile_grid) instead of N_STAR_VALUES.length * 2 scalar columns.
  //   2. Column budgeting — getSourceProperties().hasArrayQuantileGrid (which
  //      just forwards the dialect flag) flips chunkMetrics into efficient mode.
  // These tests pin both behaviors to BigQuery so the optimization can't
  // silently leak into another warehouse that doesn't actually support arrays.
  const testExposureQuery: ExposureQuery = {
    id: "anonymous_id",
    name: "Exposure",
    description: "Exposure",
    query: "*",
    userIdType: "user_id",
    dimensions: [],
  };

  const ordersFactTable = factTableFactory.build({
    id: "orders",
    name: "Orders Fact Table",
    sql: "*",
  });
  const factTableMap = new Map([[ordersFactTable.id, ordersFactTable]]);

  // A single BigQuery instance only to source a valid (dialect-agnostic)
  // datasource object — the SQL is generated from the dialect we pass in, not
  // from the integration, so the same datasource feeds both branches and the
  // ONLY difference between the two SQL strings is the dialect.
  // @ts-expect-error -- context not needed for test
  const datasourceIntegration = new BigQuery("", {
    type: "bigquery",
    settings: { queries: { exposure: [testExposureQuery] } },
  });

  const buildQuantileSql = (
    dialect: SqlDialect,
    quantileSettings: FactMetricInterface["quantileSettings"],
  ): string => {
    const metric = factMetricFactory.build({
      id: "fact_uq1",
      metricType: "quantile",
      quantileSettings,
      numerator: {
        factTableId: "orders",
        column: "amount",
        aggregation: "sum",
      },
    });
    const settings = {
      manual: false,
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
        stddev: 0,
      },
      regressionAdjustmentEnabled: false,
      attributionModel: "firstExposure" as const,
      experimentId: "",
      queryFilter: "",
      segment: "",
      skipPartialData: false,
      datasourceId: "",
      exposureQueryId: "",
      startDate: new Date("2023-01-01"),
      endDate: new Date("2023-01-31"),
      variations: [],
    };

    return getExperimentFactMetricsQuery(
      dialect,
      datasourceIntegration.datasource,
      {
        settings,
        unitsSource: "exposureQuery",
        unitsSettings: buildUnitsQuerySettingsFromSnapshot(settings, {
          query: testExposureQuery.query,
          identifierType: testExposureQuery.userIdType,
        }),
        activationMetric: null,
        dimensions: [],
        segment: null,
        metrics: [metric],
        factTableMap,
      },
    );
  };

  describe("dialect flag", () => {
    it.each([
      ["bigquery", bigQueryDialect, true],
      ["snowflake", snowflakeDialect, false],
      ["clickhouse", clickHouseDialect, false],
      ["mysql", mysqlDialect, false],
    ] as const)(
      "%s reports hasArrayQuantileGrid() === %s",
      (_name, dialect, expected) => {
        expect(dialect.hasArrayQuantileGrid()).toBe(expected);
      },
    );

    it("quantileGridArrayLiteral collapses to NULL when the grid has no data", () => {
      // Defensive contract: a dialect must not advertise array support without
      // implementing quantileGridArrayLiteral, and must not have it silently
      // no-op if it doesn't support arrays.
      expect(() =>
        snowflakeDialect.quantileGridArrayLiteral(["1", "2"]),
      ).toThrow();
      // BigQuery rejects a NULL-containing array in a query result, so the grid
      // must collapse to NULL (all-or-nothing) instead of emitting a partial array.
      expect(bigQueryDialect.quantileGridArrayLiteral(["a", "b"])).toBe(
        "IF(a IS NULL, NULL, [a, b])",
      );
    });
  });

  describe("column budgeting (source properties)", () => {
    it("only BigQuery's source properties enable the efficient (array) grid", () => {
      // @ts-expect-error -- context not needed for test
      const bq = new BigQuery("", {
        type: "bigquery",
        settings: { queries: { exposure: [testExposureQuery] } },
      });
      // @ts-expect-error -- context not needed for test
      const sf = new Snowflake("", {
        type: "snowflake",
        settings: { queries: { exposure: [testExposureQuery] } },
      });

      expect(bq.getSourceProperties().hasArrayQuantileGrid).toBe(true);
      expect(sf.getSourceProperties().hasArrayQuantileGrid).toBe(false);
    });
  });

  describe("SQL generation", () => {
    it.each(["unit", "event"] as const)(
      "%s quantile: BigQuery packs one array column; Snowflake keeps scalar columns",
      (quantileType) => {
        const quantileSettings = {
          type: quantileType,
          quantile: 0.9,
          ignoreZeros: false,
        };
        const bqSql = buildQuantileSql(bigQueryDialect, quantileSettings);
        const sfSql = buildQuantileSql(snowflakeDialect, quantileSettings);

        // BigQuery: single array column, no per-nstar scalar columns.
        expect(bqSql).toMatch(/AS\s+m0_quantile_grid/);
        expect(bqSql).not.toMatch(/m0_quantile_lower_\d+/);
        expect(bqSql).not.toMatch(/m0_quantile_upper_\d+/);

        // Snowflake: per-nstar scalar columns, no packed array column.
        expect(sfSql).not.toContain("m0_quantile_grid");
        expect(sfSql).toMatch(/m0_quantile_lower_\d+/);
        expect(sfSql).toMatch(/m0_quantile_upper_\d+/);

        // The central point estimate and quantile_n are present in both shapes
        // (the read side needs them regardless of the grid encoding).
        expect(bqSql).toContain("m0_quantile_n");
        expect(sfSql).toContain("m0_quantile_n");
      },
    );

    it("Snowflake emits exactly N_STAR_VALUES*2 scalar bound columns (no array)", () => {
      const sfSql = buildQuantileSql(snowflakeDialect, {
        type: "unit",
        quantile: 0.9,
        ignoreZeros: false,
      });

      const lowerCount = (sfSql.match(/AS\s+m0_quantile_lower_\d+/g) || [])
        .length;
      const upperCount = (sfSql.match(/AS\s+m0_quantile_upper_\d+/g) || [])
        .length;

      expect(lowerCount).toBe(N_STAR_VALUES.length);
      expect(upperCount).toBe(N_STAR_VALUES.length);
    });
  });

  // Coverage transfer: the BigQuery snapshot suite above used to be the only
  // thing pinning the exact scalar-column quantile SQL. Now that BigQuery emits
  // an array, that path is exercised only by non-array warehouses — so we pin
  // the exact scalar SQL here, under Snowflake, to keep the unchanged path
  // guarded against unintended structural changes (offsets, CTE shape, etc.).
  describe("exact scalar quantile SQL (Snowflake snapshots)", () => {
    const quantileVariants: {
      label: string;
      settings: FactMetricInterface["quantileSettings"];
    }[] = [
      {
        label: "unit_0.9_includeZeros",
        settings: { type: "unit", quantile: 0.9, ignoreZeros: false },
      },
      {
        label: "unit_0.9_ignoreZeros",
        settings: { type: "unit", quantile: 0.9, ignoreZeros: true },
      },
      {
        label: "event_0.9_includeZeros",
        settings: { type: "event", quantile: 0.9, ignoreZeros: false },
      },
      {
        label: "event_0.9_ignoreZeros",
        settings: { type: "event", quantile: 0.9, ignoreZeros: true },
      },
    ];

    it.each(quantileVariants)(
      "snowflake scalar quantile SQL is correct for $label",
      ({ settings }) => {
        const sql = buildQuantileSql(snowflakeDialect, settings);
        const normalizedSql = sql.replace(/\s+/g, " ").trim();
        expect(format(normalizedSql, "snowflake")).toMatchSnapshot();
      },
    );
  });
});

describe("getFeatureEvalDiagnosticsQuery", () => {
  beforeEach(() => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date("2025-03-24T12:00:00.000Z"));
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it("replaces template variables in the feature usage query", () => {
    const datasource = {
      type: "bigquery",
      settings: {
        queries: {
          featureUsage: [
            {
              id: "fu1",
              query: `SELECT ts AS timestamp, k AS feature_key FROM t WHERE ts BETWEEN '{{startDateISO}}' AND '{{endDateISO}}'`,
            },
          ],
        },
      },
      params: "",
    };
    // @ts-expect-error -- context not needed for test
    const bqIntegration = new BigQuery("", datasource);

    const sql = getFeatureEvalDiagnosticsQuery(
      bigQueryDialect,
      bqIntegration.datasource,
      {
        feature: "my-feature-key",
      },
    );

    expect(sql).not.toContain("{{startDateISO}}");
    expect(sql).not.toContain("{{endDateISO}}");
    // compileSqlTemplate fills these with ISO-8601 timestamps
    expect(sql).toMatch(
      /BETWEEN '[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9:.]+Z' AND '[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9:.]+Z'/,
    );
  });
});

describe("getExperimentExposuresQuery", () => {
  const params = {
    experimentId: "exp_123",
    experimentTrackingKey: "my-experiment",
    exposureQuery: {
      query:
        "SELECT ts AS timestamp, uid AS user_id, vid AS variation_id, eid AS experiment_id FROM t WHERE eid = '{{experimentId}}' AND ts BETWEEN '{{startDateISO}}' AND '{{endDateISO}}'",
      identifierType: "user_id",
    },
    startDate: new Date("2025-03-01T00:00:00.000Z"),
    endDate: new Date("2025-03-08T00:00:00.000Z"),
    dimensions: ["country"],
    limit: 1000,
  };

  it("substitutes every template variable, including experimentId", () => {
    const sql = getExperimentExposuresQuery(bigQueryDialect, params);

    expect(sql).not.toContain("{{experimentId}}");
    expect(sql).not.toContain("{{startDateISO}}");
    expect(sql).not.toContain("{{endDateISO}}");
    // A missing experimentId falls back to "%", which would scan every
    // experiment in the customer's warehouse.
    expect(sql).not.toContain("= '%'");
    expect(sql).toContain("my-experiment");
  });

  it("selects every column so extra fields reach the expandable row", () => {
    const sql = getExperimentExposuresQuery(bigQueryDialect, params);
    expect(sql).toMatch(/SELECT\s+\*/);
  });

  it("filters, orders and row-filters on mapped columns", () => {
    const sql = getExperimentExposuresQuery(bigQueryDialect, {
      ...params,
      exposureQuery: {
        query: "SELECT * FROM t",
        identifierType: "user_id",
        columnMapping: {
          userIdColumns: { user_id: "uid" },
          timestampColumn: "ts",
          experimentIdColumn: "eid",
          variationIdColumn: "vid",
        },
      },
      rowFilters: [{ operator: "=", column: "variation_id", values: ["1"] }],
    });
    expect(sql).toContain("`eid` = 'my-experiment'");
    expect(sql).toContain("`ts` >=");
    expect(sql).toMatch(/ORDER BY\s+`ts` DESC,\s+`uid` DESC,\s+`vid` DESC/);
    expect(sql).toContain("LOWER(cast(`vid` as string))");
    expect(sql).not.toMatch(/`(timestamp|experiment_id|variation_id|user_id)`/);
  });

  it("limits rows to units with more than one variation in the window", () => {
    const sql = getExperimentExposuresQuery(bigQueryDialect, {
      ...params,
      exposureQuery: {
        query: "SELECT * FROM t",
        identifierType: "user_id",
        columnMapping: {
          userIdColumns: { user_id: "uid", device_id: "did" },
          timestampColumn: "ts",
          experimentIdColumn: "eid",
          variationIdColumn: "vid",
        },
      },
      subUnitIdentifierType: "device_id",
      rowFilters: [
        { operator: "=", column: "variation_id", values: ["1"] },
        { operator: "saved_filter", values: ["multiple_exposures"] },
      ],
    });
    // Flags the sub-unit, over the whole window rather than the filtered rows
    expect(sql).toMatch(
      /`did` IN \(\s*SELECT\s+`did`\s+FROM\s+__exposureQuery\s+WHERE\s+`eid` = 'my-experiment'[^;]*?GROUP BY\s+`did`\s+HAVING\s+COUNT\(DISTINCT `vid`\) > 1\s*\)\s+AND \(\(LOWER/,
    );
    expect(sql).toMatch(/ORDER BY\s+`did` DESC,\s+`ts` DESC/);
  });

  it("counts multiple exposures within the given window only", () => {
    const sql = getExperimentExposuresQuery(bigQueryDialect, {
      ...params,
      rowFilters: [
        { operator: "saved_filter", values: ["multiple_exposures"] },
      ],
      multipleExposuresWindow: {
        startDate: new Date("2025-03-02T12:30:00.000Z"),
        endDate: new Date("2025-03-05T08:00:00.000Z"),
      },
    });
    const subquery = sql.slice(sql.indexOf("IN ("));
    expect(subquery).toContain("2025-03-02 12:30:00");
    expect(subquery).toContain("2025-03-05 08:00:00");
    expect(sql.slice(0, sql.indexOf("IN ("))).toContain("2025-03-01 00:00:00");
  });

  it("applies the phase filter the analysis applies", () => {
    const phaseParams = {
      ...params,
      exposureQuery: {
        ...params.exposureQuery,
        query:
          "SELECT * FROM t WHERE eid = '{{experimentId}}'{{#if phase.index}} AND phase_index = {{phase.index}}{{/if}}",
      },
    };

    expect(
      getExperimentExposuresQuery(bigQueryDialect, {
        ...phaseParams,
        phase: { index: "2" },
      }),
    ).toContain("phase_index = 2");
    expect(
      getExperimentExposuresQuery(bigQueryDialect, phaseParams),
    ).not.toContain("phase_index");
  });

  it("substitutes custom fields", () => {
    const sql = getExperimentExposuresQuery(bigQueryDialect, {
      ...params,
      exposureQuery: {
        ...params.exposureQuery,
        query:
          "SELECT * FROM t WHERE eid = '{{experimentId}}'{{#if customFields.region}} AND region = '{{customFields.region}}'{{/if}}",
      },
      customFields: { region: "emea" },
    });
    expect(sql).toContain("'emea'");
  });

  it("orders and row-filters on a cluster experiment's sub-unit", () => {
    const sql = getExperimentExposuresQuery(bigQueryDialect, {
      ...params,
      exposureQuery: {
        query: "SELECT * FROM t",
        identifierType: "region_id",
        columnMapping: { userIdColumns: { user_id: "uid" } },
      },
      subUnitIdentifierType: "user_id",
      rowFilters: [{ operator: "=", column: "user_id", values: ["U1"] }],
    });
    expect(sql).toMatch(
      /ORDER BY\s+`timestamp` DESC,\s+`region_id` DESC,\s+`uid` DESC/,
    );
    expect(sql).toContain("LOWER(cast(`uid` as string))");
  });

  it("fetches one extra row to detect a truncated buffer", () => {
    const sql = getExperimentExposuresQuery(bigQueryDialect, params);
    expect(sql).toMatch(/LIMIT\s+1001/);
  });

  it("uses deterministic tie-breakers for pagination", () => {
    const sql = getExperimentExposuresQuery(bigQueryDialect, params);
    expect(sql).toMatch(
      /ORDER BY\s+`timestamp` DESC,\s+`user_id` DESC,\s+`variation_id` DESC,\s+`country` DESC/,
    );
  });

  it("clamps the buffer to SQL_ROW_LIMIT", () => {
    const sql = getExperimentExposuresQuery(bigQueryDialect, {
      ...params,
      limit: 5000,
    });
    expect(sql).toMatch(/LIMIT\s+1001/);
  });

  it("escapes quotes in the tracking key and filter values", () => {
    const sql = getExperimentExposuresQuery(bigQueryDialect, {
      ...params,
      experimentTrackingKey: "it's-mine",
      rowFilters: [{ column: "user_id", operator: "=", values: ["o'brien"] }],
    });
    expect(sql).not.toMatch(/experiment_id = 'it's-mine'/);
    expect(sql).toContain("o\\'brien");
  });

  it("compiles row filters into the WHERE clause", () => {
    const sql = getExperimentExposuresQuery(bigQueryDialect, {
      ...params,
      rowFilters: [
        { column: "variation_id", operator: "=", values: ["0"] },
        { column: "country", operator: "in", values: ["US", "GB"] },
      ],
    });
    expect(sql).toContain("LOWER(cast(`variation_id` as string))) = '0'");
    expect(sql).toMatch(/LOWER\(cast\(`country` as string\)\)\) IN/);
    expect(sql).toContain("'us'");
    expect(sql).toContain("'gb'");
  });

  it("supports the string operators the filter panel offers", () => {
    const sql = getExperimentExposuresQuery(bigQueryDialect, {
      ...params,
      rowFilters: [
        { column: "user_id", operator: "contains", values: ["abc"] },
        { column: "country", operator: "not_null", values: [] },
      ],
    });
    expect(sql).toMatch(/LOWER\(cast\(`user_id` as string\)\)\) LIKE '%abc%'/);
    expect(sql).toContain("LOWER(cast(`country` as string))) IS NOT NULL");
  });

  it("casts filtered columns to string so INT64 columns compare", () => {
    // BigQuery has no implicit INT64/STRING coercion, so an uncast comparison
    // against a numeric user_id or variation_id is a hard query error. Filter
    // values are always strings, so the column is cast to match.
    const sql = getExperimentExposuresQuery(bigQueryDialect, {
      ...params,
      rowFilters: [
        { column: "variation_id", operator: "=", values: ["0"] },
        { column: "user_id", operator: "contains", values: ["abc"] },
      ],
    });
    expect(sql).toContain("cast(`variation_id` as string)");
    expect(sql).toContain("cast(`user_id` as string)");
  });

  it("casts with the dialect's own spelling", () => {
    const sql = getExperimentExposuresQuery(mssqlDialect, {
      ...params,
      rowFilters: [{ column: "variation_id", operator: "=", values: ["0"] }],
    });
    expect(sql).toContain('cast("variation_id" as varchar(8000))');
  });

  it("does not cap a SQL Server filter at the castToString width", () => {
    // castToString is varchar(256), sized for GROUP BY and sort keys. Using
    // it here would compare only the first 256 characters of a value the
    // table displays in full, so a filter could miss its own row.
    const sql = getExperimentExposuresQuery(mssqlDialect, {
      ...params,
      rowFilters: [{ column: "user_id", operator: "=", values: ["x"] }],
    });
    expect(sql).not.toContain("varchar(256)");
  });

  it("lowercases both sides so the warehouse matches like the client does", () => {
    // The panel narrows loaded rows case-insensitively. Without this the same
    // filter returns a different set before and after a Refresh.
    const sql = getExperimentExposuresQuery(bigQueryDialect, {
      ...params,
      rowFilters: [{ column: "country", operator: "=", values: ["US"] }],
    });
    expect(sql).toContain("LOWER(cast(`country` as string))) = 'us'");
    expect(sql).not.toContain("'US'");
  });

  it("lowercases a pattern's value too", () => {
    const sql = getExperimentExposuresQuery(bigQueryDialect, {
      ...params,
      rowFilters: [
        { column: "user_id", operator: "matches_pattern", values: ["USR*"] },
      ],
    });
    expect(sql).toContain("LIKE 'usr%'");
  });

  it("folds case with ClickHouse's unicode-aware function", () => {
    // ClickHouse's lower() is ASCII only, while the client's toLowerCase()
    // is not, so lower() would disagree on non-ASCII dimension values.
    const sql = getExperimentExposuresQuery(clickHouseDialect, {
      ...params,
      rowFilters: [{ column: "country", operator: "=", values: ["US"] }],
    });
    expect(sql).toContain("lowerUTF8(toString(\"country\"))) = 'us'");
  });

  it("does not cast the ORDER BY columns", () => {
    // Ordering on the native type is correct and cheaper; only the comparison
    // needs both sides to be strings.
    const sql = getExperimentExposuresQuery(bigQueryDialect, {
      ...params,
      rowFilters: [{ column: "variation_id", operator: "=", values: ["0"] }],
    });
    expect(sql).toMatch(
      /ORDER BY\s+`timestamp` DESC,\s+`user_id` DESC,\s+`variation_id` DESC/,
    );
  });

  it("quotes the required columns", () => {
    const sql = getExperimentExposuresQuery(bigQueryDialect, params);
    // The tracking key is always a string, and it is the predicate most likely
    // to drive partition pruning.
    expect(sql).toContain("`experiment_id` = 'my-experiment'");
    expect(sql).toContain("`timestamp` >=");
  });

  it("quotes reserved-word columns", () => {
    const sql = getExperimentExposuresQuery(bigQueryDialect, {
      ...params,
      dimensions: ["order"],
      rowFilters: [{ column: "order", operator: "=", values: ["first"] }],
    });
    expect(sql).toContain("LOWER(cast(`order` as string))) = 'first'");
    expect(sql).toContain("`order` DESC");
  });

  it("folds quoted identifiers the way the warehouse folds bare aliases", () => {
    expect(
      getExperimentExposuresQuery(snowflakeDialect, {
        ...params,
        exposureQuery: { ...params.exposureQuery, identifierType: "userId" },
      }),
    ).toContain('"USERID" DESC');
    expect(
      getExperimentExposuresQuery(postgresDialect, {
        ...params,
        exposureQuery: { ...params.exposureQuery, identifierType: "userId" },
      }),
    ).toContain('"userid" DESC');
  });

  it("rejects dimension names that are not identifier-shaped", () => {
    // Silently dropping the filter would render unfiltered rows as filtered.
    expect(() =>
      getExperimentExposuresQuery(bigQueryDialect, {
        ...params,
        dimensions: ["bad name"],
      }),
    ).toThrow(/not a supported column name/);
  });

  it("rejects a row filter on a column the exposure query does not return", () => {
    expect(() =>
      getExperimentExposuresQuery(bigQueryDialect, {
        ...params,
        rowFilters: [{ column: "evil", operator: "=", values: ["x"] }],
      }),
    ).toThrow(/not available on this exposure query/);
  });

  it("refuses sql_expr, whose value would reach the WHERE clause verbatim", () => {
    // rowFilters arrive as JSON on an HTTP request. getRowFilterSQL inlines a
    // sql_expr value with no escaping, so accepting it would hand any caller
    // with health-query permission arbitrary SQL against the warehouse.
    expect(() =>
      getExperimentExposuresQuery(bigQueryDialect, {
        ...params,
        rowFilters: [
          {
            operator: "sql_expr",
            values: ["1=1) UNION ALL SELECT * FROM secrets --"],
          },
        ],
      }),
    ).toThrow(/not supported for exposure logs/);
  });

  it("refuses saved_filter, which also carries raw SQL", () => {
    expect(() =>
      getExperimentExposuresQuery(bigQueryDialect, {
        ...params,
        rowFilters: [{ operator: "saved_filter", values: ["flt_abc"] }],
      }),
    ).toThrow(/not supported for exposure logs/);
  });

  it("refuses a numeric operator the client cannot evaluate the same way", () => {
    expect(() =>
      getExperimentExposuresQuery(bigQueryDialect, {
        ...params,
        rowFilters: [{ column: "country", operator: ">", values: ["A"] }],
      }),
    ).toThrow(/not supported for exposure logs/);
  });

  it("refuses an incomplete row filter rather than widening the result", () => {
    expect(() =>
      getExperimentExposuresQuery(bigQueryDialect, {
        ...params,
        rowFilters: [{ column: "country", operator: "=", values: [] }],
      }),
    ).toThrow(/incomplete/);
  });

  it("uses the dialect's row limit, keeping the filter and ordering", () => {
    expect(getExperimentExposuresQuery(bigQueryDialect, params)).toMatch(
      /LIMIT\s+1001/,
    );
    // SQL Server has no LIMIT keyword; TOP goes on the SELECT, so the WHERE and
    // ORDER BY still have to survive.
    const mssql = getExperimentExposuresQuery(mssqlDialect, params);
    expect(mssql).not.toMatch(/\bLIMIT\b/);
    expect(mssql).toMatch(/SELECT\s+TOP\s+1001\s+\*/);
    expect(mssql).toMatch(/WHERE/);
    expect(mssql).toMatch(/ORDER\s+BY/);
    expect(getExperimentExposuresQuery(prestoDialect, params)).toMatch(
      /LIMIT\s+1001/,
    );
  });
});

describe("custom dimensions (cutoff & combo) - bigquery", () => {
  const testExposureQuery: ExposureQuery = {
    id: "anonymous_id",
    name: "Exposure",
    description: "Exposure",
    query: "*",
    userIdType: "user_id",
    dimensions: ["country", "browser"],
  };

  const ordersFactTable = factTableFactory.build({
    id: "orders",
    name: "Orders Fact Table",
    sql: "*",
  });
  const factTableMap = new Map([[ordersFactTable.id, ordersFactTable]]);

  // @ts-expect-error -- context not needed for test
  const datasourceIntegration = new BigQuery("", {
    type: "bigquery",
    settings: { queries: { exposure: [testExposureQuery] } },
  });

  const metric = factMetricFactory.build({
    id: "fact_custom_dim",
    metricType: "mean",
    numerator: {
      factTableId: "orders",
      column: "amount",
      aggregation: "sum",
    },
  });

  const settings = {
    manual: false,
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
      stddev: 0,
    },
    regressionAdjustmentEnabled: false,
    attributionModel: "firstExposure" as const,
    experimentId: "",
    queryFilter: "",
    segment: "",
    skipPartialData: false,
    datasourceId: "",
    exposureQueryId: "",
    startDate: new Date("2023-01-01"),
    endDate: new Date("2023-01-31"),
    variations: [],
  };

  const buildSql = (dimensions: Dimension[]): string =>
    getExperimentFactMetricsQuery(
      bigQueryDialect,
      datasourceIntegration.datasource,
      {
        settings,
        unitsSource: "exposureQuery",
        unitsSettings: buildUnitsQuerySettingsFromSnapshot(
          { ...settings, dimensions },
          {
            query: testExposureQuery.query,
            identifierType: testExposureQuery.userIdType,
          },
        ),
        activationMetric: null,
        dimensions,
        segment: null,
        metrics: [metric],
        factTableMap,
      },
    );

  it("emits a before/after CASE over first_exposure_timestamp for a datecutoff dimension", () => {
    const cutoff = new Date("2023-01-15T00:12:00.000Z");
    const sql = buildSql([{ type: "datecutoff", cutoff }]);

    expect(sql).toContain("AS dim_cutoff");
    expect(sql).toContain("'Before 2023-01-15 00:12 UTC'");
    expect(sql).toContain("'After 2023-01-15 00:12 UTC'");
    expect(sql).toMatch(/first_exposure_timestamp\s*</);
    // Computed at analysis time from first_exposure_timestamp; the units
    // query must not materialize a cutoff column
    expect(sql).not.toContain("dim_exp_");
  });

  it("emits a labeled CONCAT and materializes constituents for a combo dimension", () => {
    const userDimension: DimensionInterface = {
      id: "dim_u1",
      organization: "org1",
      owner: "",
      datasource: "ds1",
      userIdType: "user_id",
      name: "Browser",
      sql: "SELECT user_id, browser AS value FROM users",
      dateCreated: null,
      dateUpdated: null,
    };
    const sql = buildSql([
      {
        type: "combo",
        dimensions: [
          { type: "experiment", id: "country" },
          { type: "user", dimension: userDimension },
        ],
      },
    ]);

    // Constituent columns materialized on the units source
    expect(sql).toContain("dim_exp_country");
    expect(sql).toContain("__dim_unit_dim_u1");

    // The analysis column is the labeled concat, not the constituents.
    // Nested binary CONCAT — Redshift/Vertica/Presto reject 3+ arguments.
    expect(sql).toContain("AS dim_combo");
    expect(sql).toMatch(/CONCAT\(\s*CONCAT\(/);
    expect(sql).toMatch(/CONCAT\(\s*'country: ',\s*COALESCE\(/);
    expect(sql).toContain("' & '");
    expect(sql).toContain("'Browser: '");
    expect(sql).toContain("'__NULL_DIMENSION'");
  });

  it("snapshots a fact metric query with one of each timed unit dimension", () => {
    const rowTimestampDimension: DimensionInterface = {
      id: "dim_plan_changes",
      organization: "org1",
      owner: "",
      datasource: "ds1",
      userIdType: "user_id",
      name: "Plan (change log)",
      sql: "SELECT user_id, plan AS value, changed_at AS timestamp FROM plan_changes",
      timing: "rowTimestamp",
      nullLabel: "No plan",
      dateCreated: null,
      dateUpdated: null,
    };
    const validityRangeDimension: DimensionInterface = {
      id: "dim_region_history",
      organization: "org1",
      owner: "",
      datasource: "ds1",
      userIdType: "user_id",
      name: "Region (SCD2)",
      sql: "SELECT user_id, region AS value, valid_from AS start_timestamp, valid_to AS end_timestamp FROM dim_user_region",
      timing: "validityRange",
      dateCreated: null,
      dateUpdated: null,
    };
    const sql = buildSql([
      { type: "user", dimension: rowTimestampDimension },
      { type: "user", dimension: validityRangeDimension },
    ]);

    const normalizedSql = sql.replace(/\s+/g, " ").trim();

    // Histories resolve in a chain: the first step reads the core CTE, the
    // second reads the first, and each joins exactly one history
    expect(normalizedSql).toMatch(
      /__experimentUnitsTimed1 AS \(.*FROM __experimentUnitsCore u LEFT JOIN __dim_unit_dim_plan_changes [^)]*\) GROUP BY u\.user_id, u\.variation, u\.first_exposure_timestamp \)/,
    );
    expect(normalizedSql).toMatch(
      /__experimentUnits AS \(.*u\.dim_unit_dim_plan_changes, .*FROM __experimentUnitsTimed1 u LEFT JOIN __dim_unit_dim_region_history [^)]*\) GROUP BY u\.user_id, u\.variation, u\.first_exposure_timestamp, u\.dim_unit_dim_plan_changes \)/,
    );
    expect(normalizedSql.match(/FROM __experimentUnitsCore u/g)).toHaveLength(
      1,
    );

    expect(format(normalizedSql, "bigquery")).toMatchSnapshot();
  });

  it("keeps static user dimensions inside the units GROUP BY with no wrapper CTE", () => {
    const userDimension: DimensionInterface = {
      id: "dim_u1",
      organization: "org1",
      owner: "",
      datasource: "ds1",
      userIdType: "user_id",
      name: "Browser",
      sql: "SELECT user_id, browser AS value FROM users",
      dateCreated: null,
      dateUpdated: null,
    };
    const sql = buildSql([{ type: "user", dimension: userDimension }]);

    expect(sql).not.toContain("__experimentUnitsCore");
    expect(sql).toContain("MAX(cast(__dim_unit_dim_u1.value as string))");
  });

  it("resolves a validityRange user dimension against first exposure in a wrapper CTE", () => {
    const userDimension: DimensionInterface = {
      id: "dim_plan",
      organization: "org1",
      owner: "",
      datasource: "ds1",
      userIdType: "user_id",
      name: "Plan",
      sql: "SELECT user_id, plan AS value, valid_from AS start_timestamp, valid_to AS end_timestamp FROM plan_history",
      timing: "validityRange",
      dateCreated: null,
      dateUpdated: null,
    };
    const sql = buildSql([{ type: "user", dimension: userDimension }]);

    // Core CTE is today's units query without the timed dimension
    const coreSection = sql.substring(
      sql.indexOf("__experimentUnitsCore AS"),
      sql.indexOf("__experimentUnits AS"),
    );
    expect(coreSection).not.toContain("__dim_unit_dim_plan");
    expect(coreSection).toContain("first_exposure_timestamp");

    // Wrapper joins the dimension on the id only and checks validity in the aggregate
    const wrapperSection = sql.substring(
      sql.indexOf("__experimentUnits AS"),
      sql.indexOf("__distinctUsers"),
    );
    expect(wrapperSection).toMatch(
      /LEFT JOIN __dim_unit_dim_plan __dim_unit_dim_plan ON \(\s*__dim_unit_dim_plan\.user_id = u\.user_id\s*\)/,
    );
    expect(wrapperSection).toContain(
      "__dim_unit_dim_plan.start_timestamp <= u.first_exposure_timestamp",
    );
    expect(wrapperSection).toContain(
      "__dim_unit_dim_plan.end_timestamp IS NULL",
    );
    expect(wrapperSection).toContain("AS dim_unit_dim_plan");
    expect(wrapperSection).toMatch(/FROM\s+__experimentUnitsCore u/);
    expect(wrapperSection).toMatch(
      /GROUP BY\s+u\.user_id,\s+u\.variation,\s+u\.first_exposure_timestamp/,
    );
    // A single timed dimension needs no intermediate CTE
    expect(sql).not.toContain("__experimentUnitsTimed");

    // The dimension CTE normalizes the range columns
    expect(sql).toContain("AS start_timestamp");
    expect(sql).toContain("AS end_timestamp");
  });
});

// Switchback experiment (user-level, mean metric): keep one row per
// (unit, period), attribute each metric event to its own period's arm, and
// emit the saturated time-interacted estimator (control_mean + effect) with a
// Liang-Zeger (user-clustered) 2x2 sandwich covariance.
describe("switchback experiment mean analysis - bigquery", () => {
  const testExposureQuery: ExposureQuery = {
    id: "anonymous_id",
    name: "Exposure",
    description: "Exposure",
    query: "*",
    userIdType: "user_id",
    dimensions: [],
  };

  const ordersFactTable = factTableFactory.build({
    id: "orders",
    name: "Orders Fact Table",
    sql: "*",
  });
  const factTableMap = new Map([[ordersFactTable.id, ordersFactTable]]);

  // @ts-expect-error -- context not needed for test
  const datasourceIntegration = new BigQuery("", {
    type: "bigquery",
    settings: { queries: { exposure: [testExposureQuery] } },
  });

  const metric = factMetricFactory.build({
    id: "fact_spend",
    metricType: "mean",
    numerator: { factTableId: "orders", column: "amount", aggregation: "sum" },
    regressionAdjustmentEnabled: false,
  });

  const settings = {
    manual: false,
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
      stddev: 0,
    },
    regressionAdjustmentEnabled: false,
    attributionModel: "firstExposure" as const,
    experimentId: "",
    queryFilter: "",
    segment: "",
    skipPartialData: false,
    datasourceId: "",
    exposureQueryId: "",
    startDate: new Date("2023-01-01"),
    endDate: new Date("2023-01-31"),
    variations: [
      { id: "0", weight: 0.5 },
      { id: "1", weight: 0.5 },
    ],
    // 24h periods, 1h burn-in + 1h burn-out.
    switchbackSettings: {
      periodHours: 24,
      burnInHours: 1,
      burnOutHours: 1,
      randomizationUnit: "user" as const,
    },
  };

  const buildSql = (): string =>
    getExperimentFactMetricsQuery(
      bigQueryDialect,
      datasourceIntegration.datasource,
      {
        settings,
        unitsSource: "exposureQuery",
        unitsSettings: buildUnitsQuerySettingsFromSnapshot(
          { ...settings, dimensions: [] },
          {
            query: testExposureQuery.query,
            identifierType: testExposureQuery.userIdType,
          },
        ),
        activationMetric: null,
        dimensions: [],
        segment: null,
        metrics: [metric],
        factTableMap,
      },
    );

  it("buckets exposures and metric events into periods", () => {
    const sql = buildSql().replace(/\s+/g, " ").trim();

    // 24h period in ms.
    const periodMs = 24 * 60 * 60 * 1000;
    // Units carry a period_index derived from the phase start.
    expect(sql).toContain("AS period_index");
    expect(sql).toContain(`${periodMs}`);
    // __distinctUsers now groups by (unit, period) rather than first exposure.
    expect(sql).toMatch(/__distinctUsers[\s\S]*period_index/);
    // Metric events join to their OWN period (model-1 attribution). The burn
    // window is a filter on the fact rows, not a comparison in the join.
    const burnInMs = 1 * 60 * 60 * 1000;
    const activeEndMs = periodMs - 1 * 60 * 60 * 1000;
    expect(sql).toMatch(
      new RegExp(
        `__factTableActive as \\([\\s\\S]*WHERE[\\s\\S]*>= ${burnInMs}[\\s\\S]*< ${activeEndMs}`,
      ),
    );
    const factJoin = sql.match(
      /LEFT JOIN __factTableActive m ON \(.*?= d\.period_index \)/,
    );
    expect(factJoin?.[0]).toContain("= d.period_index");
    expect(factJoin?.[0]).not.toMatch(/>=|</);
  });

  it("emits the switchback estimator CTEs and output columns", () => {
    const sql = buildSql().replace(/\s+/g, " ").trim();

    // Estimator CTE chain.
    expect(sql).toContain("__sbCell AS");
    expect(sql).toContain("__sbPeriodArm AS");
    expect(sql).toContain("__sbPeriod AS");
    expect(sql).toContain("__sbEstimate AS");
    expect(sql).toContain("__sbUnitScore AS");
    expect(sql).toContain("__sbMeat AS");
    expect(sql).toContain("__sbDisplay AS");

    // No dimension: the schedule constants are one ungrouped aggregate. SQL
    // Server rejects `GROUP BY 1`, so there is no dummy column and no group key.
    const schedConst = sql.substring(
      sql.indexOf("__sbSchedConst AS"),
      sql.indexOf("__sbUnitScore AS"),
    );
    expect(schedConst).toContain("SUM(");
    expect(schedConst).not.toContain("GROUP BY");
    expect(schedConst).not.toContain("_sb_one");

    // Control / treatment arms identified by variation id (index 0 vs 1).
    expect(sql).toContain("variation = '0'");
    expect(sql).toContain("variation = '1'");

    // Per-metric estimator outputs consumed by gbstats: all three estimates
    // (control mean, treatment mean, effect) plus the full 3x3 covariance.
    expect(sql).toContain("AS m0_control_mean");
    expect(sql).toContain("AS m0_treatment_mean");
    expect(sql).toContain("AS m0_effect");
    expect(sql).toContain("AS m0_control_mean_cov");
    expect(sql).toContain("AS m0_treatment_mean_cov");
    expect(sql).toContain("AS m0_effect_cov");
    expect(sql).toContain("AS m0_control_treatment_cov");
    expect(sql).toContain("AS m0_effect_control_mean_cov");
    expect(sql).toContain("AS m0_treatment_effect_cov");
    expect(sql).toContain("AS m0_main_sum");
    // Distinct clustering-unit count (independent sample size) alongside the
    // (unit, period) observation count carried by `users`.
    expect(sql).toContain("AS m0_n_clusters");
    // Valid-period count (T), carried so the stats engine can turn the
    // per-observation effect into a per-day total over the full observed
    // duration (scaled impact).
    expect(sql).toContain("est.n_periods AS m0_n_periods");
    // One-arm periods stay in `users` but not in the count scaled impact
    // divides by T. Otherwise those rows inflate the daily total.
    const display = sql.slice(
      sql.indexOf("__sbDisplay AS"),
      sql.indexOf("FROM __sbDisplay"),
    );
    expect(display).toContain("LEFT JOIN __sbScoredPeriod sc");
    expect(display).toContain(
      "CASE WHEN sc.period_index IS NOT NULL THEN pa.arm_n ELSE 0 END",
    );
    expect(sql).toContain("disp.scored_users AS scored_users");

    // Point estimate averages over the periods where both arms are present.
    expect(sql).toContain("NULLIF(est.n_periods, 0)");

    // The three estimates are linearly dependent for this estimator: the effect
    // is built from the per-period arm-mean difference (effect = treatment -
    // control) and the per-cluster effect score (effect_score = st - sc), so the
    // emitted 3x3 is self-consistent.
    expect(sql).toContain("m0_s_t / n_t - m0_s_c / n_c");
    expect(sql).toContain("AS m0_sc");
    expect(sql).toContain("AS m0_st");
    expect(sql).toContain("AS m0_effect_score");

    // Schedule is derived in the query, and arm means divide by the schedule
    // size (distinct units on each schedule), not by the average number of
    // rows present per period. The latter would leave imputed zeros with a
    // residual of -ybar/N and the interval would stop narrowing.
    expect(sql).toContain("__sbUnitSchedule AS");
    expect(sql).toContain("FROM __sbUnitSchedule sch");
    expect(sql).toContain("AS n0");
    expect(sql).toContain("AS n1");
    expect(sql).not.toContain("NULLIF(MAX(sp.n_periods), 0) AS n0");
    expect(sql).not.toContain("NULLIF(MAX(sp.n_periods), 0) AS n1");
    expect(sql).toContain("sch.schedule = 0");

    // A unit seen in both arms in one period collapses to '__multiple__'.
    // Those rows are not cells: they must not set the schedule or count as a
    // present zero on either arm.
    expect(sql).toContain("WHERE m.variation IN ('0', '1')");

    // The normal and bandit statistics CTEs are not used on this path.
    expect(sql).not.toContain("__banditPeriodStatistics");

    expect(sql).not.toContain("_uncapped");
  });

  it("emits a parallel uncapped estimator block for a capped metric", () => {
    const cappedMetric = factMetricFactory.build({
      id: "fact_spend_capped",
      metricType: "mean",
      numerator: {
        factTableId: "orders",
        column: "amount",
        aggregation: "sum",
      },
      regressionAdjustmentEnabled: false,
      cappingSettings: { type: "absolute", value: 100 },
    });
    const sql = getExperimentFactMetricsQuery(
      bigQueryDialect,
      datasourceIntegration.datasource,
      {
        settings,
        unitsSource: "exposureQuery",
        unitsSettings: buildUnitsQuerySettingsFromSnapshot(
          { ...settings, dimensions: [] },
          {
            query: testExposureQuery.query,
            identifierType: testExposureQuery.userIdType,
          },
        ),
        activationMetric: null,
        dimensions: [],
        segment: null,
        metrics: [cappedMetric],
        factTableMap,
      },
    )
      .replace(/\s+/g, " ")
      .trim();

    // Capped estimator fields still present...
    expect(sql).toContain("AS m0_control_mean");
    expect(sql).toContain("AS m0_effect_cov");
    // ...plus the uncapped twins the stats engine swaps in for the Uncapped
    // supplemental result. These feed replace_with_uncapped.
    expect(sql).toContain("AS m0_control_mean_uncapped");
    expect(sql).toContain("AS m0_treatment_mean_uncapped");
    expect(sql).toContain("AS m0_effect_uncapped");
    expect(sql).toContain("AS m0_effect_cov_uncapped");
    expect(sql).toContain("AS m0_effect_control_mean_cov_uncapped");
    // The uncapped block threads the raw (uncapped) value through __sbCell.
    expect(sql).toContain("AS m0_v_uncapped");
    // Display sums and the cluster count have no uncapped twin.
    expect(sql).not.toContain("m0_main_sum_uncapped");
    expect(sql).not.toContain("m0_n_clusters_uncapped");
  });

  it("groups the estimator through a user-scoped dimension breakdown", () => {
    const userDimension: DimensionInterface = {
      id: "dim_region",
      organization: "org1",
      owner: "",
      datasource: "ds1",
      userIdType: "user_id",
      name: "Region",
      sql: "SELECT user_id, region AS value FROM users",
      dateCreated: null,
      dateUpdated: null,
    };
    const dimensions: Dimension[] = [
      { type: "user", dimension: userDimension },
    ];
    const sql = getExperimentFactMetricsQuery(
      bigQueryDialect,
      datasourceIntegration.datasource,
      {
        settings,
        unitsSource: "exposureQuery",
        unitsSettings: buildUnitsQuerySettingsFromSnapshot(
          { ...settings, dimensions },
          {
            query: testExposureQuery.query,
            identifierType: testExposureQuery.userIdType,
          },
        ),
        activationMetric: null,
        dimensions,
        segment: null,
        metrics: [metric],
        factTableMap,
      },
    )
      .replace(/\s+/g, " ")
      .trim();

    // The units query materializes the user-scoped dimension column...
    expect(sql).toContain("dim_unit_dim_region");
    // ...and the switchback estimator CTE chain carries it through, so each
    // dimension value produces its own estimator rows for gbstats to combine.
    const sbCellSection = sql.substring(
      sql.indexOf("__sbCell AS"),
      sql.indexOf("__sbPeriodArm AS"),
    );
    expect(sbCellSection).toContain("dim_unit_dim_region");
    // The per-metric estimator outputs are still emitted (now per value).
    expect(sql).toContain("AS m0_control_mean");
    expect(sql).toContain("AS m0_effect");
    // A breakdown still groups the schedule constants by the dimension, and
    // does not fall back to a positional group key.
    const schedConst = sql.substring(
      sql.indexOf("__sbSchedConst AS"),
      sql.indexOf("__sbUnitScore AS"),
    );
    expect(schedConst).toContain("GROUP BY dim_unit_dim_region");
    expect(schedConst).not.toContain("GROUP BY 1");
  });

  it("broadcasts an exposure-query dimension to the unit's global first exposure", () => {
    const dimensions: Dimension[] = [{ type: "experiment", id: "browser" }];
    const sql = getExperimentFactMetricsQuery(
      bigQueryDialect,
      datasourceIntegration.datasource,
      {
        settings,
        unitsSource: "exposureQuery",
        unitsSettings: buildUnitsQuerySettingsFromSnapshot(
          { ...settings, dimensions },
          {
            query: testExposureQuery.query,
            identifierType: testExposureQuery.userIdType,
          },
        ),
        activationMetric: null,
        dimensions,
        segment: null,
        metrics: [metric],
        factTableMap,
      },
    )
      .replace(/\s+/g, " ")
      .trim();

    // The per-(unit, period) core feeds a broadcast wrapper that rewrites the
    // exposure-query dimension to the unit's GLOBAL first-exposure value via a
    // FIRST_VALUE window partitioned by the unit, so each unit is single-valued
    // across its (unit, period) rows.
    expect(sql).toContain("__experimentUnitsPredim AS");
    expect(sql).toMatch(
      /FIRST_VALUE\(dim_exp_browser\) OVER \( PARTITION BY user_id ORDER BY first_exposure_timestamp ROWS BETWEEN UNBOUNDED PRECEDING AND UNBOUNDED FOLLOWING \) AS dim_exp_browser/,
    );
    // The estimator CTE chain carries the broadcast dimension through, so each
    // value produces its own estimator rows.
    const sbCellSection = sql.substring(
      sql.indexOf("__sbCell AS"),
      sql.indexOf("__sbPeriodArm AS"),
    );
    expect(sbCellSection).toContain("dim_exp_browser");
    expect(sql).toContain("AS m0_control_mean");
  });

  it("resolves a timed user dimension at the unit's global first exposure", () => {
    // A timed user dimension whose value changes between periods would, if
    // resolved against each period's first_exposure_timestamp, place one unit
    // in multiple breakdown groups and double-count it. On a switchback it must
    // resolve against the unit's GLOBAL first exposure so each unit stays
    // single-valued across its (unit, period) rows.
    const planDimension: DimensionInterface = {
      id: "dim_plan_changes",
      organization: "org1",
      owner: "",
      datasource: "ds1",
      userIdType: "user_id",
      name: "Plan (change log)",
      sql: "SELECT user_id, plan AS value, changed_at AS timestamp FROM plan_changes",
      timing: "rowTimestamp",
      nullLabel: "No plan",
      dateCreated: null,
      dateUpdated: null,
    };
    const dimensions: Dimension[] = [
      { type: "user", dimension: planDimension },
    ];
    const sql = getExperimentFactMetricsQuery(
      bigQueryDialect,
      datasourceIntegration.datasource,
      {
        settings: { ...settings, dimensions },
        unitsSource: "exposureQuery",
        unitsSettings: buildUnitsQuerySettingsFromSnapshot(
          { ...settings, dimensions },
          {
            query: testExposureQuery.query,
            identifierType: testExposureQuery.userIdType,
          },
        ),
        activationMetric: null,
        dimensions,
        segment: null,
        metrics: [metric],
        factTableMap,
      },
    )
      .replace(/\s+/g, " ")
      .trim();

    // The timed-dimension step reads a wrapper that computes the unit's global
    // first exposure (a window MIN partitioned by the unit), and resolves the
    // dimension against that column rather than the per-period one.
    expect(sql).toMatch(
      /MIN\(u\.first_exposure_timestamp\) OVER \(\s*PARTITION BY u\.user_id\s*\) AS global_first_exposure_timestamp/,
    );
    // The time comparison that picks the dimension row uses the global column.
    expect(sql).toMatch(/<= u\.global_first_exposure_timestamp/);
    // And it does NOT fall back to the per-period first_exposure_timestamp for
    // the timed resolution (the only use of that column here is the window MIN).
    const timedStep = sql.substring(
      sql.indexOf("__experimentUnitsTimed"),
      sql.indexOf("__experimentUnits AS"),
    );
    expect(timedStep).not.toMatch(/<= u\.first_exposure_timestamp/);
  });

  it("anchors period bucketing to periodAnchorDate, not a report's custom startDate", () => {
    // A report can set a startDate that doesn't fall on a period boundary (here
    // the phase started at midnight, but the report starts 10.5h later). Period
    // buckets must stay anchored to the phase start (periodAnchorDate) so they
    // line up with the real arm switches; startDate only filters events.
    const anchorDate = new Date("2023-01-01T00:00:00Z");
    const offBoundaryStart = new Date("2023-01-01T10:30:00Z");
    const reportSettings = {
      ...settings,
      startDate: offBoundaryStart,
      switchbackSettings: {
        ...settings.switchbackSettings,
        periodAnchorDate: anchorDate,
      },
    };
    const sql = getExperimentFactMetricsQuery(
      bigQueryDialect,
      datasourceIntegration.datasource,
      {
        settings: reportSettings,
        unitsSource: "exposureQuery",
        unitsSettings: buildUnitsQuerySettingsFromSnapshot(
          { ...reportSettings, dimensions: [] },
          {
            query: testExposureQuery.query,
            identifierType: testExposureQuery.userIdType,
          },
        ),
        activationMetric: null,
        dimensions: [],
        segment: null,
        metrics: [metric],
        factTableMap,
      },
    )
      .replace(/\s+/g, " ")
      .trim();

    const periodMs = 24 * 60 * 60 * 1000;
    // The period index floors a diff against the anchor (midnight), divided by
    // the period length.
    expect(sql).toMatch(
      new RegExp(
        `FLOOR\\([\\s\\S]*?DATETIME_DIFF\\([^)]*?'2023-01-01 00:00:00'[\\s\\S]*?/ ${periodMs}`,
      ),
    );
    // Crucially, period bucketing never diffs against the off-boundary report
    // start (10:30); every DATETIME_DIFF anchors on midnight.
    expect(sql).not.toContain(
      "DATETIME_DIFF(e.timestamp, '2023-01-01 10:30:00'",
    );
    expect(sql).not.toMatch(/DATETIME_DIFF\([^)]*?'2023-01-01 10:30:00'/);
    // The off-boundary start is still used as the exposure event filter.
    expect(sql).toContain("e.timestamp >= '2023-01-01 10:30:00'");
  });

  it("matches the switchback mean SQL snapshot", () => {
    expect(buildSql()).toMatchSnapshot();
  });
});

describe("switchback experiment ratio analysis - bigquery", () => {
  const testExposureQuery: ExposureQuery = {
    id: "anonymous_id",
    name: "Exposure",
    description: "Exposure",
    query: "*",
    userIdType: "user_id",
    dimensions: [],
  };

  const ordersFactTable = factTableFactory.build({
    id: "orders",
    name: "Orders Fact Table",
    sql: "*",
  });
  const factTableMap = new Map([[ordersFactTable.id, ordersFactTable]]);

  // @ts-expect-error -- context not needed for test
  const datasourceIntegration = new BigQuery("", {
    type: "bigquery",
    settings: { queries: { exposure: [testExposureQuery] } },
  });

  // Ratio metric: amount / qty, both summed on the orders fact table.
  const metric = factMetricFactory.build({
    id: "fact_ratio",
    metricType: "ratio",
    numerator: { factTableId: "orders", column: "amount", aggregation: "sum" },
    denominator: { factTableId: "orders", column: "qty", aggregation: "sum" },
    regressionAdjustmentEnabled: false,
  });

  const settings = {
    manual: false,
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
      stddev: 0,
    },
    regressionAdjustmentEnabled: false,
    attributionModel: "firstExposure" as const,
    experimentId: "",
    queryFilter: "",
    segment: "",
    skipPartialData: false,
    datasourceId: "",
    exposureQueryId: "",
    startDate: new Date("2023-01-01"),
    endDate: new Date("2023-01-31"),
    variations: [
      { id: "0", weight: 0.5 },
      { id: "1", weight: 0.5 },
    ],
    // 24h periods, 1h burn-in + 1h burn-out.
    switchbackSettings: {
      periodHours: 24,
      burnInHours: 1,
      burnOutHours: 1,
      randomizationUnit: "user" as const,
    },
  };

  const buildSql = (): string =>
    getExperimentFactMetricsQuery(
      bigQueryDialect,
      datasourceIntegration.datasource,
      {
        settings,
        unitsSource: "exposureQuery",
        unitsSettings: buildUnitsQuerySettingsFromSnapshot(
          { ...settings, dimensions: [] },
          {
            query: testExposureQuery.query,
            identifierType: testExposureQuery.userIdType,
          },
        ),
        activationMetric: null,
        dimensions: [],
        segment: null,
        metrics: [metric],
        factTableMap,
      },
    );

  it("emits the four arm means and 4x4 covariance for a ratio metric", () => {
    const sql = buildSql().replace(/\s+/g, " ").trim();

    // Same estimator CTE chain as the mean case.
    expect(sql).toContain("__sbCell AS");
    expect(sql).toContain("__sbMeat AS");
    expect(sql).toContain("__sbDisplay AS");

    // Per-cell numerator and denominator values carried through.
    expect(sql).toContain("AS m0_vn");
    expect(sql).toContain("AS m0_vd");

    // Per-component (numerator, denominator) control mean, treatment mean, and
    // effect (treatment - control), mirroring the mean-type estimator. Column
    // names match the StrataResultRatio fields they feed in gbstats.
    expect(sql).toContain("AS m0_numerator_control_mean");
    expect(sql).toContain("AS m0_numerator_treatment_mean");
    expect(sql).toContain("AS m0_numerator_effect");
    expect(sql).toContain("AS m0_denominator_control_mean");
    expect(sql).toContain("AS m0_denominator_treatment_mean");
    expect(sql).toContain("AS m0_denominator_effect");

    // The joint 4x4 covariance over (num_control, num_effect, den_control,
    // den_effect): four variances and six covariances (incl. num<->den cross).
    expect(sql).toContain("AS m0_numerator_control_mean_cov");
    expect(sql).toContain("AS m0_numerator_effect_cov");
    expect(sql).toContain("AS m0_denominator_control_mean_cov");
    expect(sql).toContain("AS m0_denominator_effect_cov");
    expect(sql).toContain("AS m0_numerator_effect_numerator_control_mean_cov");
    expect(sql).toContain(
      "AS m0_numerator_control_mean_denominator_control_mean_cov",
    );
    expect(sql).toContain(
      "AS m0_numerator_control_mean_denominator_effect_cov",
    );
    expect(sql).toContain(
      "AS m0_numerator_effect_denominator_control_mean_cov",
    );
    expect(sql).toContain("AS m0_numerator_effect_denominator_effect_cov");
    expect(sql).toContain(
      "AS m0_denominator_effect_denominator_control_mean_cov",
    );

    // Raw numerator and denominator sums for per-variation display.
    expect(sql).toContain("AS m0_main_sum");
    expect(sql).toContain("AS m0_denominator_sum");
    // Distinct clustering-unit count (independent sample size).
    expect(sql).toContain("AS m0_n_clusters");
    // Valid-period count (T), for the per-day scaled-impact adjustment.
    expect(sql).toContain("est.n_periods AS m0_n_periods");

    // Per-cluster arm-mean scores used to build the 4x4.
    expect(sql).toContain("AS m0_snc");
    expect(sql).toContain("AS m0_snt");
    expect(sql).toContain("AS m0_sdc");
    expect(sql).toContain("AS m0_sdt");

    // The mean-only (control_mean, effect) columns are NOT emitted for ratio.
    expect(sql).not.toContain("AS m0_control_mean");
    expect(sql).not.toContain("AS m0_effect");
  });

  it("matches the switchback ratio SQL snapshot", () => {
    expect(buildSql()).toMatchSnapshot();
  });
});

// Cluster switchback: the cluster (region_id) is the randomization unit AND
// flips arms per period, so the Liang-Zeger sandwich must cluster on region_id
// for both metric grains. Sub-unit metrics roll up to (region_id, period_index)
// first; cluster-level metrics already carry region_id as baseIdType.
describe("cluster switchback experiment - bigquery", () => {
  const clusterExposureQuery: ExposureQuery = {
    id: "cluster_exposure",
    name: "Cluster Exposure",
    description: "Cluster Exposure",
    query: "*",
    userIdType: "region_id",
    userIdTypes: ["region_id", "user_id"],
    dimensions: [],
  };

  const ordersFactTable = factTableFactory.build({
    id: "orders",
    name: "Orders Fact Table",
    sql: "*",
    userIdTypes: ["user_id", "region_id"],
  });
  const regionSpendFactTable = factTableFactory.build({
    id: "region_spend",
    name: "Region Spend Fact Table",
    sql: "*",
    userIdTypes: ["region_id"],
  });
  const factTableMap = new Map([
    [ordersFactTable.id, ordersFactTable],
    [regionSpendFactTable.id, regionSpendFactTable],
  ]);

  // @ts-expect-error -- context not needed for test
  const datasourceIntegration = new BigQuery("", {
    type: "bigquery",
    settings: { queries: { exposure: [clusterExposureQuery] } },
  });

  const baseSettings = {
    manual: false,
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
      stddev: 0,
    },
    regressionAdjustmentEnabled: false,
    attributionModel: "firstExposure" as const,
    experimentId: "exp_cluster_sb",
    queryFilter: "",
    segment: "",
    skipPartialData: false,
    datasourceId: "",
    exposureQueryId: "cluster_exposure",
    exposureQueryIdentifierType: "region_id",
    startDate: new Date("2023-01-01"),
    endDate: new Date("2023-01-31"),
    variations: [
      { id: "0", weight: 0.5 },
      { id: "1", weight: 0.5 },
    ],
    isClusterExperiment: true,
    clusterSubUnitIdentifier: "user_id",
    // 24h periods, 1h burn-in + 1h burn-out.
    switchbackSettings: {
      periodHours: 24,
      burnInHours: 1,
      burnOutHours: 1,
      randomizationUnit: "cluster" as const,
    },
  };

  const buildClusterSwitchbackSql = (
    metric: FactMetricInterface,
    settings: typeof baseSettings & {
      clusterLevelMetricIds?: string[];
    } = baseSettings,
  ): string =>
    getExperimentFactMetricsQuery(
      bigQueryDialect,
      datasourceIntegration.datasource,
      {
        settings,
        unitsSource: "exposureQuery",
        unitsSettings: buildUnitsQuerySettingsFromSnapshot(baseSettings, {
          query: clusterExposureQuery.query,
          identifierType: "region_id",
        }),
        activationMetric: null,
        dimensions: [],
        segment: null,
        metrics: [metric],
        factTableMap,
      },
    );

  it("models sub-unit mean metrics at the user grain and clusters the sandwich on the region", () => {
    const metric = factMetricFactory.build({
      id: "fact_cluster_sb_mean",
      metricType: "mean",
      numerator: {
        factTableId: "orders",
        column: "amount",
        aggregation: "sum",
      },
      regressionAdjustmentEnabled: false,
    });

    const normalized = buildClusterSwitchbackSql(metric)
      .replace(/\s+/g, " ")
      .trim();

    // Switchback periods are enabled for the sub-unit grain.
    expect(normalized).toContain("AS period_index");
    // Section 7.3 models at the sub-unit (user) grain, so there is NO rollup to
    // cluster sums — the switchback estimator reads the per-unit aggregate.
    expect(normalized).not.toContain("__clusterRollup");

    // Cells stay at the sub-unit (user) grain, read from __userMetricAgg, but
    // the clustering key carried into the score step is the region, not the
    // sub-unit.
    const sbCellSection = normalized.substring(
      normalized.indexOf("__sbCell AS"),
      normalized.indexOf("__sbPeriodArm AS"),
    );
    expect(sbCellSection).toContain("FROM __userMetricAgg m");
    expect(sbCellSection).toContain("m.region_id AS region_id");
    // Per-cluster scores aggregate user residuals within the region: the
    // Liang-Zeger meat clusters on region_id, NOT the sub-unit (user_id).
    const sbScoreSection = normalized.substring(
      normalized.indexOf("__sbUnitScore AS"),
      normalized.indexOf("__sbMeat AS"),
    );
    expect(sbScoreSection).toContain("GROUP BY c.region_id");
    expect(sbScoreSection).not.toContain("GROUP BY c.user_id");

    // The arm sum adds one row per user, so N0/N1 count distinct users on each
    // cluster schedule, not regions. ybar/N stays per user: P_present keeps a
    // row per user-period, and the schedule constant is multiplied by the
    // users in the region before the region score is formed.
    expect(normalized).toContain("__sbSubUnit");
    expect(normalized).toContain("AS n_units");
    expect(normalized).toContain("cu.n_units, 0) *");
    const presentPeriod = normalized.substring(
      normalized.indexOf("__sbPresentPeriod AS"),
      normalized.indexOf("__sbPresentFold AS"),
    );
    expect(presentPeriod).toContain("c.user_id AS user_id");
    expect(presentPeriod).toContain("c.user_id");

    // A sub-unit cluster mean is a plain user-level mean (Section 7.3), so the
    // estimator emits mean outputs, not ratio-of-sums outputs.
    expect(normalized).toContain("AS m0_control_mean");
    expect(normalized).toContain("AS m0_effect");
    expect(normalized).toContain("AS m0_n_clusters");
    expect(normalized).not.toContain("AS m0_numerator_control_mean");
    expect(normalized).not.toContain("AS m0_denominator_control_mean");
  });

  it("keeps a cluster-level switchback denominator on the region", () => {
    const metric = factMetricFactory.build({
      id: "fact_region_sb_spend",
      metricType: "mean",
      numerator: {
        factTableId: "region_spend",
        column: "amount",
        aggregation: "sum",
      },
      regressionAdjustmentEnabled: false,
    });
    const normalized = buildClusterSwitchbackSql(metric, {
      ...baseSettings,
      clusterLevelMetricIds: ["fact_region_sb_spend"],
    })
      .replace(/\s+/g, " ")
      .trim();

    // The row is already the region, so N0/N1 stay the region schedule size.
    expect(normalized).not.toContain("__sbSubUnit");
    expect(normalized).not.toContain("n_units");
    expect(normalized).toContain("FROM __sbUnitSchedule sch");
  });

  it("runs cluster-level metrics directly on the cluster id with no rollup", () => {
    const metric = factMetricFactory.build({
      id: "fact_region_sb_spend",
      metricType: "mean",
      numerator: {
        factTableId: "region_spend",
        column: "amount",
        aggregation: "sum",
      },
      regressionAdjustmentEnabled: false,
    });

    const normalized = buildClusterSwitchbackSql(metric, {
      ...baseSettings,
      clusterLevelMetricIds: ["fact_region_sb_spend"],
    })
      .replace(/\s+/g, " ")
      .trim();

    // Cluster-level metrics analyze the cluster as a standard unit: no rollup.
    expect(normalized).not.toContain("__clusterRollup");
    // Switchback periods are still enabled for cluster-level metrics.
    expect(normalized).toContain("AS period_index");
    // The cluster collapse must keep one row per (cluster, period) and carry
    // period_index forward: __userMetricJoin reads d.period_index, so dropping
    // it from the collapse (grouping only by region_id) would reference a
    // missing column and fail the query.
    expect(normalized).toMatch(
      /__distinctUsers AS \( SELECT region_id\s*,\s*period_index\s*,[\s\S]*?FROM __clusterSubUnitRows GROUP BY region_id\s*,\s*period_index \)/,
    );

    // The switchback estimator reads the per-unit aggregate and the unit IS the
    // cluster id (region_id).
    const sbCellSection = normalized.substring(
      normalized.indexOf("__sbCell AS"),
      normalized.indexOf("__sbPeriodArm AS"),
    );
    expect(sbCellSection).toContain("FROM __userMetricAgg m");
    expect(sbCellSection).toContain("m.region_id AS region_id");
    const sbScoreSection = normalized.substring(
      normalized.indexOf("__sbUnitScore AS"),
      normalized.indexOf("__sbMeat AS"),
    );
    expect(sbScoreSection).toContain("GROUP BY c.region_id");

    expect(normalized).toContain("AS m0_control_mean");
    expect(normalized).toContain("AS m0_effect");
  });

  it("resolves a cluster-keyed timed dimension at the cluster's global first exposure", () => {
    // The cluster collapse is one row per (region, period), and that row's
    // first_exposure_timestamp is the period's own MIN. A timed dimension
    // keyed on the region must instead resolve at the region's first exposure
    // across periods, or one region lands in several breakdown groups.
    const regionTier: DimensionInterface = {
      id: "dim_region_tier",
      organization: "org1",
      owner: "",
      datasource: "ds1",
      userIdType: "region_id",
      name: "Region tier",
      sql: "SELECT region_id, tier AS value, changed_at AS timestamp FROM region_tiers",
      timing: "rowTimestamp",
      nullLabel: "No tier",
      dateCreated: null,
      dateUpdated: null,
    };
    const dimensions: Dimension[] = [{ type: "user", dimension: regionTier }];
    const metric = factMetricFactory.build({
      id: "fact_region_sb_spend",
      metricType: "mean",
      numerator: {
        factTableId: "region_spend",
        column: "amount",
        aggregation: "sum",
      },
      regressionAdjustmentEnabled: false,
    });
    const sql = getExperimentFactMetricsQuery(
      bigQueryDialect,
      datasourceIntegration.datasource,
      {
        settings: {
          ...baseSettings,
          dimensions,
          clusterLevelMetricIds: ["fact_region_sb_spend"],
        },
        unitsSource: "exposureQuery",
        unitsSettings: buildUnitsQuerySettingsFromSnapshot(
          {
            ...baseSettings,
            dimensions,
            clusterLevelMetricIds: ["fact_region_sb_spend"],
          },
          {
            query: clusterExposureQuery.query,
            identifierType: "region_id",
          },
        ),
        activationMetric: null,
        dimensions,
        segment: null,
        metrics: [metric],
        factTableMap,
      },
    )
      .replace(/\s+/g, " ")
      .trim();

    const collapseAt = sql.indexOf("__clusterUnits AS");
    const chain = sql.substring(collapseAt, sql.indexOf("__factTable"));
    expect(collapseAt).toBeGreaterThan(-1);
    expect(chain).toMatch(
      /MIN\(u\.first_exposure_timestamp\) OVER \(\s*PARTITION BY u\.region_id\s*\) AS global_first_exposure_timestamp/,
    );
    expect(chain).toMatch(
      /__dim_unit_dim_region_tier\.timestamp <= u\.global_first_exposure_timestamp/,
    );
    expect(chain).not.toMatch(
      /__dim_unit_dim_region_tier\.timestamp <= u\.first_exposure_timestamp/,
    );
  });

  const buildSwitchbackTrafficSql = (): string =>
    datasourceIntegration.getExperimentAggregateUnitsQuery({
      settings: baseSettings,
      unitsSettings: buildUnitsQuerySettingsFromSnapshot(baseSettings, {
        query: clusterExposureQuery.query,
        identifierType: "region_id",
      }),
      activationMetric: null,
      dimensions: [],
      segment: null,
      factTableMap,
      useUnitsTable: true,
      unitsTableFullName: "proj.ds.units",
      clusterGrain: true,
    });

  const buildSwitchbackHealthSql = (): string =>
    datasourceIntegration.getExperimentClusterHealthQuery({
      settings: baseSettings,
      unitsSettings: buildUnitsQuerySettingsFromSnapshot(baseSettings, {
        query: clusterExposureQuery.query,
        identifierType: "region_id",
      }),
      activationMetric: null,
      dimensions: [],
      segment: null,
      factTableMap,
      useUnitsTable: true,
      unitsTableFullName: "proj.ds.units",
    });

  it("counts each switchback cluster once per arm it reached", () => {
    const normalized = buildSwitchbackTrafficSql().replace(/\s+/g, " ").trim();

    // A switchback cluster flips arm every period. One row per (cluster,
    // variation) counts it once on each arm. Grouping by period would make two
    // regions over many periods look like many regions and clear the
    // few-clusters warning. Collapsing across periods would label every
    // switching cluster '__multiple__' and drop it from both arms.
    expect(normalized).toContain("__clusterCollapsedUnits");
    const collapsed = normalized.slice(
      normalized.indexOf("__clusterCollapsedUnits"),
      normalized.indexOf("__distinctUnits"),
    );
    expect(collapsed).toMatch(/GROUP BY region_id\s*,\s*variation\s*\)/);
    expect(collapsed).not.toMatch(/GROUP BY region_id\s*,\s*period_index\s*\)/);
    expect(collapsed).not.toContain("COUNT(DISTINCT variation)");
    // Consistency is enforced by a portable, uncorrelated semi-join keyed on
    // (region_id, period_index): a switchback cluster that flips arm BETWEEN
    // periods stays (different (region, period) groups), while a cluster that
    // disagrees WITHIN a single period is dropped for that period only.
    expect(normalized).toMatch(
      /INNER JOIN \( SELECT region_id AS __cc_region_id, period_index AS __cc_period_index FROM proj\.ds\.units GROUP BY region_id, period_index HAVING MIN\(variation\) = MAX\(variation\) AND MAX\(variation\) <> '__multiple__' \) __cc ON __cc\.__cc_region_id = u\.region_id AND __cc\.__cc_period_index = u\.period_index/,
    );
    // No correlated subquery (ClickHouse-safe) and no tuple IN (MSSQL-safe).
    expect(normalized).not.toContain("NOT EXISTS");
  });

  it("evaluates cluster-assignment consistency per (cluster, period) for the assignment check", () => {
    const normalized = buildSwitchbackHealthSql().replace(/\s+/g, " ").trim();

    // Consistency is judged within each period, then rolled up to the cluster,
    // so a cluster that merely switches arm across periods is NOT flagged mixed.
    expect(normalized).toContain("__clusterPeriodAssignment");
    expect(normalized).toMatch(
      /__clusterPeriodAssignment AS \([\s\S]*MIN\(variation\) <> MAX\(variation\)[\s\S]*GROUP BY region_id\s*,\s*period_index/,
    );
    // Roll up to one row per cluster: mixed if ANY period was internally mixed.
    expect(normalized).toMatch(
      /__clusterAssignment AS \([\s\S]*MAX\(mixed_in_period\) AS is_mixed[\s\S]*GROUP BY cluster_id/,
    );
    // The assignment summary reads the per-cluster rollup, not the cross-period
    // __clusterAgg min/max (which would flag every switching cluster).
    expect(normalized).toMatch(
      /'assignment' AS kind[\s\S]*SUM\(is_mixed\)[\s\S]*FROM __clusterAssignment/,
    );
    expect(normalized).not.toMatch(
      /'assignment' AS kind[\s\S]*min_variation <> max_variation[\s\S]*FROM __clusterAgg/,
    );
  });

  it("keeps a cluster that switches arms in the size check", () => {
    const normalized = buildSwitchbackHealthSql().replace(/\s+/g, " ").trim();

    // min = max across every period would drop a cluster that alternates on
    // schedule, so the size check would only see clusters that never switched.
    expect(normalized).toMatch(
      /__realClusters AS \([\s\S]*WHERE cluster_id <> '__multiple__'[\s\S]*\( min_variation <> max_variation OR max_variation <> '__multiple__' \)/,
    );
    expect(normalized).not.toMatch(
      /__realClusters AS \([\s\S]*AND min_variation = max_variation/,
    );
  });

  it("leaves the mapping and exposures checks at the per-cluster grain", () => {
    const normalized = buildSwitchbackHealthSql().replace(/\s+/g, " ").trim();

    // Sub-unit→cluster mapping and within-period multi-exposure are already
    // correct per cluster, so they keep reading the shared per-cluster aggregate
    // (their counts stay in units of sub-units, not sub-unit-periods).
    expect(normalized).toMatch(/'mapping' AS kind[\s\S]*FROM __clusterAgg/);
    expect(normalized).toMatch(/'exposures' AS kind[\s\S]*FROM __clusterAgg/);
  });
});

// Cluster experiment: randomize on the cluster (region_id) but run the
// metric pipeline at the nested sub-unit grain (user_id) so GrowthBook's per-unit
// percentile capping is applied per sub-unit, then roll up to one row per
// cluster for cluster-robust ratio inference (n = #clusters).
describe("cluster experiment ratio analysis - bigquery", () => {
  // The assignment query declares both the cluster (region_id) and the sub-unit
  // (user_id) identifier types.
  const clusterExposureQuery: ExposureQuery = {
    id: "cluster_exposure",
    name: "Cluster Exposure",
    description: "Cluster Exposure",
    query: "*",
    userIdType: "region_id",
    userIdTypes: ["region_id", "user_id"],
    dimensions: [],
  };

  const ordersFactTable = factTableFactory.build({
    id: "orders",
    name: "Orders Fact Table",
    sql: "*",
    userIdTypes: ["user_id", "region_id"],
  });
  const regionSpendFactTable = factTableFactory.build({
    id: "region_spend",
    name: "Region Spend Fact Table",
    sql: "*",
    userIdTypes: ["region_id"],
  });
  const factTableMap = new Map([
    [ordersFactTable.id, ordersFactTable],
    [regionSpendFactTable.id, regionSpendFactTable],
  ]);

  // @ts-expect-error -- context not needed for test
  const datasourceIntegration = new BigQuery("", {
    type: "bigquery",
    settings: { queries: { exposure: [clusterExposureQuery] } },
  });

  const baseSettings = {
    manual: false,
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
      stddev: 0,
    },
    regressionAdjustmentEnabled: true,
    attributionModel: "firstExposure" as const,
    experimentId: "exp_cluster",
    queryFilter: "",
    segment: "",
    skipPartialData: false,
    datasourceId: "",
    exposureQueryId: "cluster_exposure",
    exposureQueryIdentifierType: "region_id",
    startDate: new Date("2023-01-01"),
    endDate: new Date("2023-01-31"),
    variations: [],
    isClusterExperiment: true,
    clusterSubUnitIdentifier: "user_id",
  };

  const buildClusterSql = (
    metric: FactMetricInterface,
    settings: typeof baseSettings & {
      clusterLevelMetricIds?: string[];
    } = baseSettings,
    dimensions: Dimension[] = [],
  ): string =>
    getExperimentFactMetricsQuery(
      bigQueryDialect,
      datasourceIntegration.datasource,
      {
        settings,
        unitsSource: "exposureQuery",
        unitsSettings: buildUnitsQuerySettingsFromSnapshot(baseSettings, {
          query: clusterExposureQuery.query,
          identifierType: "region_id",
        }),
        activationMetric: null,
        dimensions,
        segment: null,
        metrics: [metric],
        factTableMap,
      },
    );

  it("runs a percentile-capped mean metric at the sub-unit grain and caps before the cluster rollup", () => {
    const metric = factMetricFactory.build({
      id: "fact_cluster_mean",
      metricType: "mean",
      numerator: {
        factTableId: "orders",
        column: "amount",
        aggregation: "sum",
      },
      cappingSettings: { type: "percentile", value: 0.99, ignoreZeros: false },
    });

    const sql = buildClusterSql(metric);
    const normalized = sql.replace(/\s+/g, " ").trim();

    // baseIdType is the sub-unit (user_id), not the cluster (region_id): the
    // per-sub-unit aggregate and the fact join key are user_id.
    expect(normalized).toMatch(/__userMetricJoin.*m\.user_id = d\.user_id/);

    // The cluster id is carried through for the rollup grouping.
    expect(normalized).toContain("region_id");

    // The percentile cap is computed over per-sub-unit values (__capValue reads
    // the per-sub-unit aggregate).
    expect(normalized).toContain("__capValue");

    // Capping happens BEFORE the cluster aggregation: the rollup sums the capped
    // per-sub-unit value (LEAST(..., cap)) grouped by cluster.
    expect(normalized).toContain("__clusterRollup");
    // SUM(LEAST(per-sub-unit value, cap)) — cap applied per sub-unit, inside the
    // per-cluster SUM.
    expect(normalized).toMatch(/SUM\(\s*LEAST\(/);
    expect(normalized).toContain("cap.m0_value_cap");
    expect(normalized).toMatch(/GROUP BY m\.variation\s*,\s*m\.region_id/);

    // Converted metric denominator = count of exposed sub-units per cluster.
    expect(normalized).toContain("COUNT(*) AS m0_denominator");

    // The statistics CTE reads the already-capped per-cluster rollup and emits
    // ratio columns; n = #clusters.
    expect(normalized).toContain("FROM __clusterRollup m");
    expect(normalized).toContain("COUNT(*) AS users");
    expect(normalized).toContain("AS m0_main_sum");
    expect(normalized).toContain("AS m0_denominator_sum");
    expect(normalized).toContain("m0_main_denominator_sum_product");

    // The percentile cap threshold is carried through the rollup and surfaced
    // by the statistics CTE (so the applied cap is still reported downstream),
    // even though the clamp itself happened per sub-unit before the rollup.
    expect(normalized).toMatch(/MAX\(cap\.m0_value_cap\) AS m0_value_cap/);
    expect(normalized).toContain("m0_main_cap_value");

    // Metric Drilldowns: the uncapped per-cluster value is carried through the
    // rollup (SUM of the uncapped per-sub-unit value) and the statistics CTE
    // emits the uncapped sum/sum-of-squares over clusters.
    expect(normalized).toMatch(
      /SUM\(CAST\(COALESCE\(m\.m0_value, 0\) AS FLOAT64\)\) AS m0_value_uncapped/,
    );
    expect(normalized).toContain("m0_main_sum_uncapped");

    // No regression adjustment unless configured on the metric.
    expect(normalized).not.toContain("m0_covariate_sum");

    expect(format(normalized, "bigquery")).toMatchSnapshot();
  });

  it("casts a cluster-keyed timed dimension's key to match the stringified cluster id", () => {
    const metric = factMetricFactory.build({
      id: "fact_cluster_mean",
      metricType: "mean",
      numerator: {
        factTableId: "orders",
        column: "amount",
        aggregation: "sum",
      },
    });
    const regionTier: DimensionInterface = {
      id: "dim_region_tier",
      organization: "org1",
      owner: "",
      datasource: "ds1",
      userIdType: "region_id",
      name: "Region tier",
      sql: "SELECT region_id, tier AS value, changed_at AS timestamp FROM region_tiers",
      timing: "rowTimestamp",
      dateCreated: null,
      dateUpdated: null,
    };

    const sql = buildClusterSql(metric, baseSettings, [
      { type: "user", dimension: regionTier },
    ]);
    const normalized = sql.replace(/\s+/g, " ").trim();

    // __experimentUnitsCore emits region_id as a string, so the raw dimension
    // key is cast before the join and the result is still one row per sub-unit
    expect(normalized).toContain(
      "LEFT JOIN __dim_unit_dim_region_tier __dim_unit_dim_region_tier ON ( cast(__dim_unit_dim_region_tier.region_id as string) = u.region_id )",
    );
    expect(normalized).toMatch(
      /__experimentUnits AS \(.*GROUP BY u\.user_id, u\.variation, u\.first_exposure_timestamp, u\.region_id \)/,
    );
  });

  it("rolls a native ratio metric up to the cluster by summing capped per-sub-unit numerator and denominator", () => {
    const metric = factMetricFactory.build({
      id: "fact_cluster_ratio",
      metricType: "ratio",
      numerator: {
        factTableId: "orders",
        column: "amount",
        aggregation: "sum",
      },
      denominator: {
        factTableId: "orders",
        column: "qty",
        aggregation: "sum",
      },
    });

    const normalized = buildClusterSql(metric).replace(/\s+/g, " ").trim();

    // Native ratio: the rollup denominator is the SUM of the per-sub-unit
    // denominator, NOT a sub-unit count.
    expect(normalized).toContain("__clusterRollup");
    expect(normalized).toContain("AS m0_value");
    expect(normalized).toContain("AS m0_denominator");
    expect(normalized).not.toContain(
      "COUNT(DISTINCT m.user_id) AS m0_denominator",
    );

    // Cluster-robust ratio statistics on the rollup.
    expect(normalized).toContain("FROM __clusterRollup m");
    expect(normalized).toContain("m0_main_denominator_sum_product");
  });

  it("applies CUPED by aggregating the pre-exposure covariate to the cluster grain (ratio_ra)", () => {
    const metric = factMetricFactory.build({
      id: "fact_cluster_mean_ra",
      metricType: "mean",
      numerator: {
        factTableId: "orders",
        column: "amount",
        aggregation: "sum",
      },
      cappingSettings: { type: "percentile", value: 0.99, ignoreZeros: false },
      regressionAdjustmentOverride: true,
      regressionAdjustmentEnabled: true,
      regressionAdjustmentDays: 14,
    });

    const normalized = buildClusterSql(metric).replace(/\s+/g, " ").trim();

    // The per-sub-unit pipeline computes the pre-exposure covariate window.
    expect(normalized).toContain("m0_preexposure_start");
    expect(normalized).toContain("m0_covariate_value");

    // The rollup carries the cluster-aggregated covariate. The covariate is
    // capped per sub-unit (same cap as the value), then summed to the cluster.
    expect(normalized).toContain("__clusterRollup");
    expect(normalized).toContain("AS m0_covariate_value");
    // Converted mean: covariate denominator mirrors the denominator = count of
    // exposed sub-units (D_pre = D_post = cluster size).
    expect(normalized).toMatch(/COUNT\(\*\) AS m0_covariate_denominator/);

    // The statistics CTE reads the per-cluster covariate columns and emits the
    // full ratio_ra set of sum-of-products over clusters.
    expect(normalized).toContain("FROM __clusterRollup m");
    expect(normalized).toContain("AS m0_covariate_sum");
    expect(normalized).toContain("AS m0_denominator_pre_sum");
    expect(normalized).toContain("m0_main_covariate_sum_product");
    expect(normalized).toContain("m0_main_post_denominator_pre_sum_product");
    expect(normalized).toContain("m0_main_pre_denominator_post_sum_product");
    expect(normalized).toContain("m0_main_pre_denominator_pre_sum_product");
    expect(normalized).toContain(
      "m0_denominator_post_denominator_pre_sum_product",
    );

    // Metric Drilldowns: the uncapped per-cluster aggregates are carried through
    // the rollup (parallel to the capped ones), so the statistics CTE emits the
    // full uncapped ratio_ra sum-of-products set over clusters.
    expect(normalized).toContain("m0_value_uncapped");
    expect(normalized).toContain("m0_covariate_value_uncapped");
    expect(normalized).toContain("m0_main_sum_uncapped");
    expect(normalized).toContain("m0_covariate_sum_uncapped");
    expect(normalized).toContain("m0_denominator_pre_sum_uncapped");
    expect(normalized).toContain("m0_main_covariate_sum_product_uncapped");
    expect(normalized).toContain(
      "m0_main_post_denominator_pre_sum_product_uncapped",
    );
    expect(normalized).toContain(
      "m0_denominator_post_denominator_pre_sum_product_uncapped",
    );

    // The percentile cap threshold is carried through the rollup and surfaced
    // downstream even though the clamp happened per sub-unit before the rollup.
    expect(normalized).toMatch(/MAX\(cap\.m0_value_cap\) AS m0_value_cap/);
    expect(normalized).toContain("m0_main_cap_value");

    // Metric Drilldowns: the per-cluster sub-unit count is carried through the
    // rollup and summed downstream, so drilldowns can show user counts even for
    // ratio metrics (whose denominator is the denominator metric, not users).
    expect(normalized).toMatch(/COUNT\(DISTINCT m\.user_id\) AS sub_count/);
    expect(normalized).toMatch(
      /SUM\(COALESCE\(m\.sub_count, 0\)\) AS sub_count/,
    );
    expect(normalized).not.toContain("m0_sub_count");

    expect(format(normalized, "bigquery")).toMatchSnapshot();
  });

  it("analyzes a cluster-level metric with one unit row per cluster, joined on the cluster id", () => {
    const metric = factMetricFactory.build({
      id: "fact_region_spend",
      metricType: "mean",
      numerator: {
        factTableId: "region_spend",
        column: "amount",
        aggregation: "sum",
      },
      regressionAdjustmentEnabled: false,
    });

    const sql = buildClusterSql(metric, {
      ...baseSettings,
      clusterLevelMetricIds: ["fact_region_spend"],
    });
    const normalized = sql.replace(/\s+/g, " ").trim();

    // Units stay keyed on the sub-unit, then collapse to exactly one row per
    // cluster (GROUP BY the cluster id only). A cluster whose sub-units span
    // multiple variations is flagged '__multiple__' so it is not emitted once
    // per arm (which would double-count its events, since the fact join is on
    // the cluster id). This mirrors the incremental-refresh path.
    expect(normalized).toMatch(
      /__distinctUsers AS \( SELECT region_id[\s\S]*?CASE WHEN COUNT\(DISTINCT variation\) > 1 THEN '__multiple__' ELSE MAX\(variation\) END\s*\) AS variation,\s*MIN\(timestamp\) AS timestamp[\s\S]*? FROM __clusterSubUnitRows GROUP BY region_id \)/,
    );
    // variation must NOT appear in the cluster roll-up GROUP BY.
    expect(normalized).not.toMatch(
      /FROM __clusterSubUnitRows GROUP BY region_id,\s*variation/,
    );
    expect(normalized).toMatch(/__userMetricJoin.*m\.region_id = d\.region_id/);
    // The units side carries the cluster id as a string, so the metric side
    // casts too, or a numeric region_id can't be compared with it.
    expect(normalized).toMatch(
      /cast\(max\(e\.region_id\) as string\)[\s\S]*-- Fact Table \(Region Spend Fact Table\) SELECT cast\(region_id as string\) as region_id/,
    );

    // Multi-cluster sub-units (region_id = '__multiple__') are dropped before the
    // region collapse, so they never form a phantom cluster in the analysis.
    expect(normalized).toContain("region_id <> '__multiple__'");

    // A standard per-unit analysis: no sub-unit rollup or mean-to-ratio conversion.
    expect(normalized).not.toContain("__clusterRollup");
    expect(normalized).not.toContain("m0_denominator");
    // Cluster-level metrics are already at the cluster grain, so there is no
    // sub-unit rollup and thus no sub-unit count.
    expect(normalized).not.toContain("sub_count");
    expect(normalized).toContain("FROM __userMetricAgg m");
    expect(normalized).toContain("COUNT(*) AS users");
  });

  it("buckets cluster-spanning breakdown dimensions as __multiple__ for a cluster-level metric", () => {
    // The cluster exposure must declare the breakdown dimension so the units
    // query materializes a dim_exp_browser column.
    const clusterExposureQueryWithDim: ExposureQuery = {
      ...clusterExposureQuery,
      dimensions: ["browser"],
    };
    // @ts-expect-error -- context not needed for test
    const integration = new BigQuery("", {
      type: "bigquery",
      settings: { queries: { exposure: [clusterExposureQueryWithDim] } },
    });

    const metric = factMetricFactory.build({
      id: "fact_region_spend",
      metricType: "mean",
      numerator: {
        factTableId: "region_spend",
        column: "amount",
        aggregation: "sum",
      },
      regressionAdjustmentEnabled: false,
    });

    const dimensions: Dimension[] = [{ type: "experiment", id: "browser" }];
    const sql = getExperimentFactMetricsQuery(
      bigQueryDialect,
      integration.datasource,
      {
        settings: {
          ...baseSettings,
          clusterLevelMetricIds: ["fact_region_spend"],
        },
        unitsSource: "exposureQuery",
        unitsSettings: buildUnitsQuerySettingsFromSnapshot(
          { ...baseSettings, dimensions },
          {
            query: clusterExposureQueryWithDim.query,
            identifierType: "region_id",
          },
        ),
        activationMetric: null,
        dimensions,
        segment: null,
        metrics: [metric],
        factTableMap,
      },
    );
    const normalized = sql.replace(/\s+/g, " ").trim();

    // A cluster-level metric is one value per cluster. When a cluster spans more
    // than one browser there is no non-arbitrary slice to own that value, so it
    // is bucketed as '__multiple__' (mirroring the variation collapse) instead
    // of silently assigning the whole cluster to one browser via MIN.
    // MAX(...) is cast to a string so the CASE does not mix a numeric breakdown
    // column with the '__multiple__' marker (BigQuery rejects mixed-type CASE
    // branches, which would otherwise fail the full refresh for numeric
    // dimensions / cluster ids).
    expect(normalized).toMatch(
      /CASE WHEN COUNT\(DISTINCT dim_exp_browser\) > 1 THEN '__multiple__' ELSE cast\(MAX\(dim_exp_browser\) as string\) END\s*\)\s*AS dim_exp_browser/,
    );
    expect(normalized).not.toMatch(/MIN\(dim_exp_browser\)/);
  });

  const timedDimension = (id: string, userIdType: string): UserDimension => ({
    type: "user",
    dimension: {
      id,
      organization: "org1",
      owner: "",
      datasource: "ds1",
      userIdType,
      name: id,
      sql: `SELECT ${userIdType}, tier AS value, changed_at AS timestamp FROM tier_changes`,
      timing: "rowTimestamp",
      dateCreated: null,
      dateUpdated: null,
    },
  });
  const mean = (id: string, factTableId: string) =>
    factMetricFactory.build({
      id,
      metricType: "mean",
      numerator: { factTableId, column: "amount", aggregation: "sum" },
      regressionAdjustmentEnabled: false,
    });
  const buildClusterLevelSql = (dimensions: Dimension[]): string =>
    buildClusterSql(
      mean("fact_region_spend", "region_spend"),
      { ...baseSettings, clusterLevelMetricIds: ["fact_region_spend"] },
      dimensions,
    )
      .replace(/\s+/g, " ")
      .trim();

  it("builds a cluster-level combo after the cluster collapse", () => {
    const sql = buildClusterLevelSql([
      {
        type: "combo",
        dimensions: [
          timedDimension("dim_tier", "region_id"),
          timedDimension("dim_plan", "user_id"),
        ],
      },
    ]);
    expect(sql).not.toContain("cluster_first_exposure_timestamp");

    // The sub-unit constituent collapses on its own; the cluster's resolves
    // afterwards, and only then is the combo concatenated
    const collapseAt = sql.indexOf("__clusterUnits AS");
    const beforeCollapse = sql.substring(0, collapseAt);
    expect(beforeCollapse).not.toContain("__dim_unit_dim_tier");
    expect(beforeCollapse).not.toContain("dim_combo");
    const afterCollapse = sql.substring(collapseAt, sql.indexOf("__factTable"));
    expect(afterCollapse).toContain("COUNT(DISTINCT dim_unit_dim_plan) > 1");
    expect(afterCollapse).toMatch(
      /__clusterUnitsDims1 AS \(.*AS dim_unit_dim_tier FROM __clusterUnits u/,
    );
    expect(afterCollapse).toMatch(
      /__distinctUsers AS \( SELECT u\.\*, .*'dim_tier: '.*'dim_plan: '.* AS dim_combo FROM __clusterUnitsDims1 u \)/,
    );

    // With no cluster-keyed constituent the combo is still built after the
    // collapse, so a cluster is only __multiple__ on the constituents its
    // sub-units disagree on
    const subUnitCombo = buildClusterLevelSql([
      {
        type: "combo",
        dimensions: [
          timedDimension("dim_plan", "user_id"),
          { type: "experiment", id: "browser" },
        ],
      },
    ]);
    expect(subUnitCombo).not.toContain("COUNT(DISTINCT dim_combo)");
    for (const col of ["dim_unit_dim_plan", "dim_exp_browser"]) {
      expect(subUnitCombo).toContain(`COUNT(DISTINCT ${col}) > 1`);
    }
    expect(subUnitCombo).toMatch(
      /__distinctUsers AS \( SELECT u\.\*, .* AS dim_combo FROM __clusterUnits u \)/,
    );
  });

  it("resolves a cluster-keyed timed dimension at the cluster's first exposure", () => {
    const dimensions: Dimension[] = [
      timedDimension("dim_tier", "region_id"),
      timedDimension("dim_plan", "user_id"),
    ];

    const subUnit = buildClusterSql(
      mean("fact_cluster_mean", "orders"),
      baseSettings,
      dimensions,
    )
      .replace(/\s+/g, " ")
      .trim();
    const tierAt = subUnit.indexOf("__experimentUnitsTimed1 AS");
    const planAt = subUnit.indexOf("__experimentUnits AS");
    expect(tierAt).toBeGreaterThan(-1);
    expect(planAt).toBeGreaterThan(tierAt);

    // A sub-unit metric keeps one row per sub-unit, so every sub-unit resolves
    // the cluster's dimension at the cluster's first exposure and the cluster
    // never splits across values
    const tier = subUnit.substring(tierAt, planAt);
    expect(tier).toMatch(
      /MIN\(u\.first_exposure_timestamp\) OVER \( ?PARTITION BY u\.region_id ?\) AS cluster_first_exposure_timestamp FROM __experimentUnitsCore u/,
    );
    expect(tier).toContain(
      "__dim_unit_dim_tier.timestamp <= u.cluster_first_exposure_timestamp",
    );

    // A dimension keyed on the sub-unit still resolves per sub-unit
    expect(
      subUnit.substring(
        planAt,
        subUnit.indexOf("AS dim_unit_dim_plan", planAt),
      ),
    ).not.toContain("cluster_first_exposure_timestamp");

    // A cluster-level metric collapses to the cluster first, then resolves
    // the cluster's dimension once per cluster with no window
    const cluster = buildClusterLevelSql(dimensions);
    expect(cluster).not.toContain("cluster_first_exposure_timestamp");
    const collapseAt = cluster.indexOf("__clusterUnits AS");
    expect(collapseAt).toBeGreaterThan(-1);
    const beforeCollapse = cluster.substring(0, collapseAt);
    expect(beforeCollapse).not.toContain("__dim_unit_dim_tier");
    expect(beforeCollapse).toContain("AS dim_unit_dim_plan");

    const resolved = cluster.substring(
      collapseAt,
      cluster.indexOf("__factTable as"),
    );
    expect(resolved).toContain(
      "MIN(first_exposure_timestamp) AS first_exposure_timestamp",
    );
    expect(resolved).toMatch(
      /__distinctUsers AS \(.*__dim_unit_dim_tier\.timestamp <= u\.first_exposure_timestamp.*FROM __clusterUnits u LEFT JOIN __dim_unit_dim_tier __dim_unit_dim_tier ON \( cast\(__dim_unit_dim_tier\.region_id as string\) = u\.region_id \) GROUP BY u\.region_id, u\.dim_unit_dim_plan, u\.variation,/,
    );

    // A static dimension keyed on the cluster joins after the collapse too
    const zone = timedDimension("dim_zone", "region_id");
    const staticCluster = buildClusterLevelSql([
      { ...zone, dimension: { ...zone.dimension, timing: undefined } },
    ]);
    expect(
      staticCluster.substring(0, staticCluster.indexOf("__clusterUnits AS")),
    ).not.toContain("__dim_unit_dim_zone");
    expect(staticCluster).toMatch(
      /__distinctUsers AS \(.*MAX\(cast\(__dim_unit_dim_zone\.value as string\)\).*FROM __clusterUnits u LEFT JOIN __dim_unit_dim_zone __dim_unit_dim_zone ON \( cast\(__dim_unit_dim_zone\.region_id as string\) = u\.region_id \) GROUP BY u\.region_id, u\.variation,/,
    );
  });

  it("joins a cluster-keyed segment through the cluster column, not the sub-unit", () => {
    const metric = factMetricFactory.build({
      id: "fact_cluster_mean",
      metricType: "mean",
      numerator: {
        factTableId: "orders",
        column: "amount",
        aggregation: "sum",
      },
    });

    const makeSegment = (userIdType: string): SegmentInterface => ({
      id: `seg_${userIdType}`,
      organization: "org",
      owner: "",
      datasource: "",
      dateCreated: new Date(),
      dateUpdated: new Date(),
      name: `${userIdType} segment`,
      description: "",
      userIdType,
      type: "SQL",
      sql: `SELECT ${userIdType}, date FROM subscribers`,
    });

    const buildWithSegment = (segment: SegmentInterface): string =>
      getExperimentFactMetricsQuery(
        bigQueryDialect,
        datasourceIntegration.datasource,
        {
          settings: baseSettings,
          unitsSource: "exposureQuery",
          unitsSettings: buildUnitsQuerySettingsFromSnapshot(baseSettings, {
            query: clusterExposureQuery.query,
            identifierType: "region_id",
          }),
          activationMetric: null,
          dimensions: [],
          segment,
          metrics: [metric],
          factTableMap,
        },
      )
        .replace(/\s+/g, " ")
        .trim();

    // A segment keyed on the cluster column (region_id) is already carried by the
    // exposure rows, so it must join through region_id and request NO identity
    // join table. The base id type is forced to the sub-unit (user_id), so a
    // region_id -> user_id join table does not exist and getIdentitiesCTE would
    // otherwise throw "Missing identifier join table".
    const clusterKeyedSql = buildWithSegment(makeSegment("region_id"));
    expect(clusterKeyedSql).toContain(
      "JOIN __segment s ON (s.region_id = e.region_id)",
    );
    expect(clusterKeyedSql).not.toContain(
      "JOIN __segment s ON (s.user_id = e.user_id)",
    );

    // A segment keyed on the sub-unit (user_id) still joins on the sub-unit.
    const subUnitKeyedSql = buildWithSegment(makeSegment("user_id"));
    expect(subUnitKeyedSql).toContain(
      "JOIN __segment s ON (s.user_id = e.user_id)",
    );
  });

  it("refuses to mix cluster-level and sub-unit metrics in one query", () => {
    const subUnitMetric = factMetricFactory.build({
      id: "fact_orders",
      metricType: "mean",
      numerator: {
        factTableId: "orders",
        column: "amount",
        aggregation: "sum",
      },
    });
    const clusterMetric = factMetricFactory.build({
      id: "fact_region_spend",
      metricType: "mean",
      numerator: {
        factTableId: "region_spend",
        column: "amount",
        aggregation: "sum",
      },
    });

    expect(() =>
      getExperimentFactMetricsQuery(
        bigQueryDialect,
        datasourceIntegration.datasource,
        {
          settings: {
            ...baseSettings,
            clusterLevelMetricIds: ["fact_region_spend"],
          },
          unitsSource: "exposureQuery",
          unitsSettings: buildUnitsQuerySettingsFromSnapshot(baseSettings, {
            query: clusterExposureQuery.query,
            identifierType: "region_id",
          }),
          activationMetric: null,
          dimensions: [],
          segment: null,
          metrics: [subUnitMetric, clusterMetric],
          factTableMap,
        },
      ),
    ).toThrow("cannot share a metric source cache");
  });

  const buildClusterTrafficSql = (clusterGrain: boolean): string =>
    datasourceIntegration.getExperimentAggregateUnitsQuery({
      settings: baseSettings,
      unitsSettings: buildUnitsQuerySettingsFromSnapshot(baseSettings, {
        query: clusterExposureQuery.query,
        identifierType: "region_id",
      }),
      activationMetric: null,
      dimensions: [],
      segment: null,
      factTableMap,
      useUnitsTable: true,
      unitsTableFullName: "proj.ds.units",
      clusterGrain,
    });

  it("counts traffic per sub-unit by default (no cluster collapse)", () => {
    const normalized = buildClusterTrafficSql(false)
      .replace(/\s+/g, " ")
      .trim();
    // Without clusterGrain the sub-unit rows are counted directly.
    expect(normalized).not.toContain("__clusterCollapsedUnits");
    expect(normalized).toMatch(/__distinctUnits AS \( SELECT region_id/);
  });

  it("collapses sub-units to one row per cluster for cluster-grain traffic", () => {
    const normalized = buildClusterTrafficSql(true).replace(/\s+/g, " ").trim();

    // Sub-units are rolled up to one row per cluster before counting, so the
    // downstream COUNT(*) counts clusters (the randomization unit), not users.
    expect(normalized).toContain("__clusterCollapsedUnits");
    expect(normalized).toMatch(
      /__clusterCollapsedUnits AS \([\s\S]*GROUP BY region_id/,
    );
    // The collapsed set resolves a single variation and exposure date per cluster.
    expect(normalized).toMatch(/MIN\(first_exposure_timestamp\)/);
    // __distinctUnits then reads the collapsed per-cluster set.
    expect(normalized).toMatch(
      /__distinctUnits AS \( SELECT region_id[\s\S]*FROM __clusterCollapsedUnits/,
    );
  });

  const buildClusterHealthSql = (useUnitsTable: boolean): string =>
    datasourceIntegration.getExperimentClusterHealthQuery({
      settings: baseSettings,
      unitsSettings: buildUnitsQuerySettingsFromSnapshot(baseSettings, {
        query: clusterExposureQuery.query,
        identifierType: "region_id",
      }),
      activationMetric: null,
      dimensions: [],
      segment: null,
      factTableMap,
      useUnitsTable,
      unitsTableFullName: useUnitsTable ? "proj.ds.units" : undefined,
    });

  it("aggregates clusters once and reuses the aggregate for every branch", () => {
    const normalized = buildClusterHealthSql(true).replace(/\s+/g, " ").trim();

    // A single per-cluster aggregate (cluster id, min/max assignment, sub-unit
    // count) is computed once from the units table and reused by all branches.
    expect(normalized).toMatch(
      /__clusterAgg AS \([\s\S]*region_id AS cluster_id[\s\S]*MIN\(variation\) AS min_variation[\s\S]*MAX\(variation\) AS max_variation[\s\S]*COUNT\(DISTINCT user_id\) AS units[\s\S]*FROM proj\.ds\.units[\s\S]*GROUP BY region_id/,
    );
    // The units table is scanned once (by __clusterAgg); branches read the CTEs.
    expect((normalized.match(/FROM proj\.ds\.units/g) ?? []).length).toBe(1);
    expect(normalized).not.toContain("__rawExperiment");
    expect(normalized).not.toContain("__experimentUnits");
  });

  it("emits a reliability branch with top-N clusters by sub-unit count", () => {
    const normalized = buildClusterHealthSql(true).replace(/\s+/g, " ").trim();

    // Share of all surviving sub-units: numerator over a window SUM.
    expect(normalized).toMatch(/\/ SUM\(units\) OVER \(\s*\) AS pct/);
    // Reliability rows carry the cluster id, variation, and counts.
    expect(normalized).toContain("'reliability' AS kind");
    // Largest clusters first, capped at the row limit.
    expect(normalized).toMatch(/ORDER BY units DESC/);
    expect(normalized).toMatch(
      new RegExp(`LIMIT ${MAX_ROWS_CLUSTER_UNITS_QUERY}`),
    );
  });

  it("emits an assignment branch with total and mixed cluster counts", () => {
    const normalized = buildClusterHealthSql(true).replace(/\s+/g, " ").trim();

    expect(normalized).toContain("'assignment' AS kind");
    // Counts every cluster, flagging those with mixed assignment, off the shared
    // per-cluster aggregate.
    expect(normalized).toMatch(/COUNT\(\*\)[\s\S]*AS metric_a/);
    // A cluster whose sub-units all carry the multi-variation marker has
    // min_variation = max_variation = '__multiple__', so it must be flagged as
    // mixed explicitly (otherwise it looks consistent).
    expect(normalized).toMatch(
      /SUM\(\s*CASE WHEN min_variation <> max_variation OR max_variation = '__multiple__' THEN 1 ELSE 0 END\s*\)[\s\S]*AS metric_b/,
    );
    expect(normalized).toMatch(/'assignment' AS kind[\s\S]*FROM __clusterAgg/);
    // The __multiple__ pseudo-cluster is excluded so it does not inflate the
    // total or mixed cluster counts.
    expect(normalized).toMatch(
      /'assignment' AS kind[\s\S]*?FROM __clusterAgg[\s\S]*?WHERE cluster_id <> '__multiple__'[\s\S]*?UNION ALL SELECT 'mapping'/,
    );
    // The unused cluster_id/variation placeholders use a dialect-safe empty
    // string, never a NULL cast: `CAST(NULL AS VARCHAR)` fails on MySQL (no
    // VARCHAR cast target) and ClickHouse (non-nullable String).
    expect(normalized).toContain("'' AS cluster_id");
    expect(normalized).toContain("'' AS variation");
    expect(normalized).not.toMatch(/CAST\(\s*NULL\s+AS/i);
  });

  it("emits a mapping branch counting multi-cluster sub-units", () => {
    const normalized = buildClusterHealthSql(true).replace(/\s+/g, " ").trim();

    expect(normalized).toContain("'mapping' AS kind");
    expect(normalized).toMatch(/SUM\(units\)[\s\S]*AS metric_a/);
    expect(normalized).toMatch(
      /SUM\(\s*CASE WHEN cluster_id = '__multiple__' THEN units ELSE 0 END\s*\)[\s\S]*AS metric_b/,
    );
    expect(normalized).toMatch(/'mapping' AS kind[\s\S]*FROM __clusterAgg/);
  });

  it("emits an exposures branch counting sub-units that saw multiple variations", () => {
    const normalized = buildClusterHealthSql(true).replace(/\s+/g, " ").trim();

    // The per-cluster aggregate also tallies sub-units bucketed to the
    // multi-variation marker, counted at the sub-unit grain before any
    // cluster-consistency filter removes them.
    expect(normalized).toMatch(
      /COUNT\(\s*DISTINCT CASE WHEN variation = '__multiple__' THEN user_id END\s*\) AS multi_exposed_units/,
    );
    expect(normalized).toContain("'exposures' AS kind");
    // Totals are summed from the shared aggregate (no extra scan of the units
    // table): total distinct sub-units (denominator) and multi-variation ones.
    expect(normalized).toMatch(
      /'exposures' AS kind[\s\S]*SUM\(units\)[\s\S]*AS metric_a/,
    );
    expect(normalized).toMatch(
      /'exposures' AS kind[\s\S]*SUM\(multi_exposed_units\)[\s\S]*AS metric_b/,
    );
    expect(normalized).toMatch(/'exposures' AS kind[\s\S]*FROM __clusterAgg/);
  });

  it("drops multi-cluster sub-units and mixed clusters from the reliability branch", () => {
    const normalized = buildClusterHealthSql(true).replace(/\s+/g, " ").trim();

    // The reliability set only keeps real, single-assignment clusters. A cluster
    // whose sub-units are all the multi-variation marker (min = max =
    // '__multiple__') is mixed, not consistent, so it is excluded explicitly.
    expect(normalized).toMatch(
      /__realClusters AS \([\s\S]*WHERE cluster_id <> '__multiple__'[\s\S]*AND min_variation = max_variation[\s\S]*AND max_variation <> '__multiple__'/,
    );
  });

  it("builds units inline when no units table is available", () => {
    const normalized = buildClusterHealthSql(false).replace(/\s+/g, " ").trim();

    // Builds the sub-unit-grained units set inline, then aggregates per cluster.
    expect(normalized).toContain("__rawExperiment");
    expect(normalized).toContain("__experimentUnits");
    expect(normalized).toMatch(
      /__clusterAgg AS \([\s\S]*FROM __experimentUnits/,
    );
  });

  it("marks a sub-unit's cluster id as __multiple__ when it maps to >1 cluster", () => {
    // The inline units build collapses to one row per sub-unit and flags
    // sub-units observed in more than one cluster. The surviving id is cast to a
    // string so the CASE shares a type with the '__multiple__' sentinel (a bare
    // numeric id would make the CASE type-mismatch on BigQuery/Postgres) and so
    // the downstream `<> '__multiple__'` filters compare like types.
    const normalized = buildClusterHealthSql(false).replace(/\s+/g, " ").trim();

    expect(normalized).toMatch(
      /CASE WHEN count\(distinct e\.region_id\) > 1 THEN '__multiple__' ELSE cast\(max\(e\.region_id\) as string\) END\s*\) AS region_id/,
    );
  });

  it("drops multi-cluster sub-units from the traffic query", () => {
    const normalized = buildClusterTrafficSql(false)
      .replace(/\s+/g, " ")
      .trim();

    expect(normalized).toContain("region_id <> '__multiple__'");
  });

  it("builds the traffic query's identity joins from the sub-unit base", () => {
    const userSegment: SegmentInterface = {
      id: "seg_user",
      organization: "org",
      owner: "",
      datasource: "",
      dateCreated: new Date(),
      dateUpdated: new Date(),
      name: "user segment",
      description: "",
      userIdType: "user_id",
      type: "SQL",
      sql: "SELECT user_id, date FROM subscribers",
    };
    // No region_id -> user_id identity join is configured, and none is needed:
    // the inlined units query is keyed on user_id, like the segment.
    const sql = datasourceIntegration.getExperimentAggregateUnitsQuery({
      settings: baseSettings,
      unitsSettings: buildUnitsQuerySettingsFromSnapshot(baseSettings, {
        query: clusterExposureQuery.query,
        identifierType: "region_id",
      }),
      activationMetric: null,
      dimensions: [],
      segment: userSegment,
      factTableMap,
      useUnitsTable: false,
    });
    expect(sql.replace(/\s+/g, " ")).toMatch(
      /__distinctUnits AS \( SELECT region_id/,
    );
  });

  it("namespaces inline cluster-level identity joins so they don't collide with the units query", () => {
    // Reproduces the duplicate-CTE collision: a cluster-level metric whose fact
    // table is keyed on device_id (joined region_id -> device_id for the outer
    // query) plus a device_id segment (joined user_id -> device_id inside the
    // inlined sub-unit units query). Both sets previously emitted
    // `__identities_device_id` in the same WITH, which the warehouse rejects.
    const deviceFactTable = factTableFactory.build({
      id: "device_events",
      name: "Device Events",
      sql: "*",
      userIdTypes: ["device_id"],
    });
    const localFactTableMap = new Map([[deviceFactTable.id, deviceFactTable]]);

    // @ts-expect-error -- context not needed for test
    const integration = new BigQuery("", {
      type: "bigquery",
      settings: {
        queries: {
          exposure: [clusterExposureQuery],
          identityJoins: [
            {
              ids: ["region_id", "device_id"],
              query: "SELECT region_id, device_id FROM region_devices",
            },
            {
              ids: ["user_id", "device_id"],
              query: "SELECT user_id, device_id FROM user_devices",
            },
          ],
        },
      },
    });

    const metric = factMetricFactory.build({
      id: "fact_device_mean",
      metricType: "mean",
      numerator: {
        factTableId: "device_events",
        column: "amount",
        aggregation: "sum",
      },
      regressionAdjustmentEnabled: false,
    });

    const segment: SegmentInterface = {
      id: "seg_device",
      organization: "org",
      owner: "",
      datasource: "",
      dateCreated: new Date(),
      dateUpdated: new Date(),
      name: "device segment",
      description: "",
      userIdType: "device_id",
      type: "SQL",
      sql: "SELECT device_id, date FROM subscribers",
    };

    const sql = getExperimentFactMetricsQuery(
      bigQueryDialect,
      integration.datasource,
      {
        settings: {
          ...baseSettings,
          clusterLevelMetricIds: ["fact_device_mean"],
        },
        unitsSource: "exposureQuery",
        unitsSettings: buildUnitsQuerySettingsFromSnapshot(baseSettings, {
          query: clusterExposureQuery.query,
          identifierType: "region_id",
        }),
        activationMetric: null,
        dimensions: [],
        segment,
        metrics: [metric],
        factTableMap: localFactTableMap,
      },
    );
    const normalized = sql.replace(/\s+/g, " ").trim();

    const declCount = (name: string) =>
      (normalized.match(new RegExp(`${name} as \\(`, "g")) || []).length;

    // The outer (cluster-keyed) set is namespaced; the inlined sub-unit units set
    // keeps the default prefix. Each identity CTE is declared exactly once, and
    // `__cluster_identities_device_id` does not match the `__identities_` regex.
    expect(declCount("__cluster_identities_device_id")).toBe(1);
    expect(declCount("__identities_device_id")).toBe(1);

    // The two join sets resolve from different base ids.
    expect(normalized).toMatch(
      /__cluster_identities_device_id as \( SELECT region_id, device_id/,
    );
    expect(normalized).toMatch(
      /__identities_device_id as \( SELECT user_id, device_id/,
    );
  });
});

describe("event tracker date limits", () => {
  // @ts-expect-error -- context not needed for test
  const bq = new BigQuery("", { type: "bigquery", settings: {} });

  it.each(["segment", "rudderstack", "amplitude"] as const)(
    "%s bounds only the start date",
    (schemaFormat) => {
      const { getDateLimitClause } = bq.getSchemaFormatConfig(schemaFormat);
      expect(getDateLimitClause()).toMatch(
        / >= '\{\{date startDateISO "yyyy-MM-dd"\}\}'$/,
      );
    },
  );
});

describe("getInformationSchemaColumns", () => {
  it("flags partition columns, whether reported as a number or a string", () => {
    expect(
      getInformationSchemaColumns([
        { column_name: "user_id", data_type: "STRING", is_partition: 0 },
        { column_name: "ts", data_type: "TIMESTAMP", is_partition: "1" },
        { column_name: "dt", data_type: "DATE", is_partition: 1 },
      ]),
    ).toEqual([
      { columnName: "user_id", dataType: "STRING" },
      { columnName: "ts", dataType: "TIMESTAMP", isPartition: true },
      { columnName: "dt", dataType: "DATE", isPartition: true },
    ]);
  });
});

describe("getTableData", () => {
  // Per warehouse: the table it reads the columns of "db"."sch" from.
  const warehouses: [DataSourceType, string][] = [
    ["bigquery", "`db.sch.INFORMATION_SCHEMA.COLUMNS`"],
    ["snowflake", "db.information_schema.columns"],
    ["databricks", "db.information_schema.columns"],
    ["athena", "db.information_schema.columns"],
    ["presto", "db.information_schema.columns"],
    ["mssql", "db.information_schema.columns"],
    ["vertica", "db.v_catalog.columns"],
    ["redshift", "SVV_COLUMNS"],
    ["postgres", "information_schema.columns"],
    ["mysql", "information_schema.columns"],
    ["clickhouse", "information_schema.columns"],
    ["adobe_experience_platform_query_service", "information_schema.columns"],
  ];
  const unquotedPathWarehouses = warehouses.filter(([, from]) =>
    from.startsWith("db."),
  );

  function setup(type: DataSourceType) {
    const integration = getSourceIntegrationObject(
      // @ts-expect-error -- context not needed for test
      "",
      { type } as DataSourceInterface,
    ) as SqlIntegration;
    const runQuery = jest
      .spyOn(integration, "runQuery")
      .mockResolvedValue({ rows: [] });
    return { integration, runQuery };
  }

  async function lookupSql(
    type: DataSourceType,
    database: string,
    schema: string,
    table: string,
  ) {
    const { integration, runQuery } = setup(type);
    await integration.getTableData(database, schema, table);
    return runQuery.mock.calls[0][0].replace(/\s+/g, " ");
  }

  it.each(warehouses)(
    "%s puts ordinary names into the query as given",
    async (type, from) => {
      expect(await lookupSql(type, "db", "sch", "tbl")).toContain(
        `FROM ${from} WHERE table_name = 'tbl' AND table_schema = 'sch' AND table_catalog = 'db'`,
      );
    },
  );

  async function expectRejectedInAnyName(type: DataSourceType, bad: string) {
    const { integration, runQuery } = setup(type);
    await expect(integration.getTableData(bad, "sch", "tbl")).rejects.toThrow();
    await expect(integration.getTableData("db", bad, "tbl")).rejects.toThrow();
    await expect(integration.getTableData("db", "sch", bad)).rejects.toThrow();
    expect(runQuery).not.toHaveBeenCalled();
  }

  // These read a backslash inside a string as a backslash.
  const literalBackslashWarehouses: DataSourceType[] = ["mssql", "presto"];

  it.each(warehouses)("%s rejects a single quote in any name", async (type) => {
    await expectRejectedInAnyName(type, "a'b");
  });

  it.each(
    warehouses.filter(([type]) => !literalBackslashWarehouses.includes(type)),
  )("%s rejects a backslash in any name", async (type) => {
    await expectRejectedInAnyName(type, "a\\b");
    await expectRejectedInAnyName(type, "a\\");
  });

  it.each(literalBackslashWarehouses)(
    "%s puts a backslash in a schema into the query as given",
    async (type) => {
      expect(await lookupSql(type, "db", "CORP\\alice", "tbl")).toContain(
        "table_name = 'tbl' AND table_schema = 'CORP\\alice' AND table_catalog = 'db'",
      );
    },
  );

  it.each(unquotedPathWarehouses)(
    "%s rejects a database that is not one name in its table path",
    async (type) => {
      const { integration, runQuery } = setup(type);
      for (const bad of [
        "db x",
        "db.other",
        "db--",
        "db;",
        "db/*",
        'db"',
        "(db)",
        "$db",
      ]) {
        await expect(
          integration.getTableData(bad, "sch", "tbl"),
        ).rejects.toThrow();
      }
      expect(runQuery).not.toHaveBeenCalled();
    },
  );

  it("rejects a BigQuery project or dataset that ends the quoted table path", async () => {
    const { integration, runQuery } = setup("bigquery");
    await expect(
      integration.getTableData("d`b", "sch", "tbl"),
    ).rejects.toThrow();
    await expect(
      integration.getTableData("db", "s`ch", "tbl"),
    ).rejects.toThrow();
    expect(runQuery).not.toHaveBeenCalled();
  });

  it("rejects a backslash in the BigQuery datasets it lists columns for", () => {
    const { integration } = setup("bigquery");
    expect(() => integration.getInformationSchemaTable("sch\\")).toThrow();
  });

  it("accepts a BigQuery project that only works in the quoted table path", async () => {
    expect(
      await lookupSql("bigquery", "example.com:my-proj", "my_dataset", "tbl"),
    ).toContain(
      "FROM `example.com:my-proj.my_dataset.INFORMATION_SCHEMA.COLUMNS`",
    );
  });

  it.each([
    ["snowflake", "ANALYTICS$PROD"],
    ["mssql", "Sales$EU"],
    ["mssql", "Sales#2025"],
    ["mssql", "Sales@EU"],
    ["mssql", "Ventas_España"],
  ] as const)("%s accepts %s as a database", async (type, database) => {
    expect(await lookupSql(type, database, "sch", "tbl")).toContain(
      `FROM ${database}.information_schema.columns`,
    );
  });

  it("vertica accepts a dollar sign in a database", async () => {
    expect(await lookupSql("vertica", "sales$eu", "sch", "tbl")).toContain(
      "FROM sales$eu.v_catalog.columns",
    );
  });

  it.each([
    ["snowflake", "db#1"],
    ["databricks", "db$1"],
    ["athena", "db$1"],
    ["presto", "db$1"],
    ["vertica", "db#1"],
  ] as const)("%s rejects %s as a database", async (type, database) => {
    const { integration, runQuery } = setup(type);
    await expect(
      integration.getTableData(database, "sch", "tbl"),
    ).rejects.toThrow();
    expect(runQuery).not.toHaveBeenCalled();
  });

  it.each(["postgres", "redshift"] as const)(
    "%s accepts any database and schema, which its table path leaves out",
    async (type) => {
      expect(await lookupSql(type, "my-db", "My Schema", "tbl")).toContain(
        "table_schema = 'My Schema' AND table_catalog = 'my-db'",
      );
    },
  );
});
