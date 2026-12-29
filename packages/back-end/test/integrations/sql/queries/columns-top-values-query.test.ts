import type { SqlDialect } from "shared/types/sql";
import type { ColumnInterface } from "shared/types/fact-table";
import {
  bigQueryDialect,
  snowflakeDialect,
  databricksDialect,
  prestoDialect,
  athenaDialect,
  clickHouseDialect,
  postgresDialect,
  redshiftDialect,
  mysqlDialect,
} from "shared/dialects";
import {
  getColumnsTopValuesQuery,
  parseColumnTopValuesRows,
} from "back-end/src/integrations/sql/queries/columns-top-values-query";

function makeColumn(column: string): ColumnInterface {
  return {
    dateCreated: new Date(),
    dateUpdated: new Date(),
    name: column,
    description: "",
    column,
    datatype: "string",
    numberFormat: "",
    deleted: false,
  };
}

const factTable = {
  sql: "SELECT country, plan, timestamp FROM events WHERE timestamp >= {{startDate}}",
  eventName: "",
  columns: [],
};

const jsonFactTable = {
  sql: "SELECT props, timestamp FROM events WHERE timestamp >= {{startDate}}",
  eventName: "",
  columns: [
    {
      ...makeColumn("props"),
      datatype: "json" as const,
      jsonFields: { plan: { datatype: "string" as const } },
    },
  ],
};

const columns = [makeColumn("country"), makeColumn("plan")];

function buildSql(
  dialect: SqlDialect,
  overrides: Record<string, unknown> = {},
) {
  return getColumnsTopValuesQuery(dialect, {
    factTable,
    columns,
    limit: 100,
    lookbackDays: 14,
    maxValueLength: 100,
    ...overrides,
  });
}

function registerSharedTopValuesTests(dialect: SqlDialect) {
  it("defines __factTable once and references it once (single source scan)", () => {
    const sql = buildSql(dialect);
    const factTableRefs = sql.match(/\b__factTable\b/g) ?? [];
    expect(factTableRefs).toHaveLength(2);
    expect(sql.match(/\b__factTable\s+AS\b/gi)?.length).toBe(1);
    expect(sql.match(/FROM\s+__factTable\b/gi)?.length).toBe(1);
  });

  it("produces the (column_name, value, count) contract ordered for the consumer", () => {
    const sql = buildSql(dialect);
    expect(sql).toMatch(/column_name/i);
    expect(sql).toMatch(/\bvalue\b/i);
    expect(sql).toMatch(/\bcount\b/i);
    expect(sql).toMatch(/ORDER BY\s+column_name,\s*count DESC/i);
    expect(sql).toMatch(
      /SELECT\s+column_name,\s*value,\s*count\s+FROM\s+__topValues/i,
    );
  });

  it("applies the max-value-length gate", () => {
    const sql = buildSql(dialect);
    expect(sql).toMatch(/<=\s*100/);
  });

  it("respects the lookback window in the timestamp filter", () => {
    const sql = buildSql(dialect);
    const sql7 = buildSql(dialect, { lookbackDays: 7 });
    expect(sql7).not.toEqual(sql);
    expect(sql7).toMatch(/timestamp\s*>=/i);
  });

  it("extracts dotted JSON paths instead of querying them as columns", () => {
    const sql = buildSql(dialect, {
      factTable: jsonFactTable,
      columns: [makeColumn("props.plan")],
    });
    // The formatter re-spaces the SQL, so compare without whitespace.
    const stripWhitespace = (s: string) => s.replace(/\s+/g, "");
    expect(stripWhitespace(sql)).toContain(
      stripWhitespace(
        dialect.castToString(dialect.jsonExtract("props", "plan", false)),
      ),
    );
    expect(sql).toContain("'props.plan'");
  });

  it("escapes JSON field names that come from warehouse rows", () => {
    const sql = buildSql(dialect, {
      factTable: jsonFactTable,
      columns: [makeColumn("props.x') OR 1=1 --\\")],
    });
    // ClickHouse's native-JSON branch backtick-quotes the key as an identifier,
    // with the same backslash escapes as a string literal.
    const withoutQuotedIdentifiers = sql.replace(/`(?:[^`\\]|\\.|``)*`/g, "");
    expect(withoutQuotedIdentifiers).not.toContain("x') OR");
    expect(sql).toContain(
      `'${dialect.escapeStringLiteral("props.x') OR 1=1 --\\")}'`,
    );
  });

  it("filters matching values before ranking them", () => {
    const sql = buildSql(dialect, { searchTerm: "Needle" });
    expect(sql).toMatch(/CASE\s+WHEN[\s\S]*LOWER/i);
    expect(sql).toMatch(/needle/i);
  });
}

// Dialects whose single-pass approximate top-k path replaces the exact
// UNPIVOT + GROUP BY + ROW_NUMBER form.
const approxDialects: {
  name: string;
  dialect: SqlDialect;
  aggFn: RegExp;
}[] = [
  { name: "BigQuery", dialect: bigQueryDialect, aggFn: /APPROX_TOP_COUNT/i },
  { name: "Snowflake", dialect: snowflakeDialect, aggFn: /APPROX_TOP_K/i },
  { name: "Databricks", dialect: databricksDialect, aggFn: /approx_top_k/i },
  { name: "Presto", dialect: prestoDialect, aggFn: /approx_most_frequent/i },
  { name: "ClickHouse", dialect: clickHouseDialect, aggFn: /topK/ },
];

describe("getColumnsTopValuesQuery — approximate top-k path", () => {
  approxDialects.forEach(({ name, dialect, aggFn }) => {
    describe(name, () => {
      const sql = buildSql(dialect);

      registerSharedTopValuesTests(dialect);

      it("uses the approximate top-k aggregate, one call per column", () => {
        expect(sql).toMatch(aggFn);
        expect(sql.match(aggFn)?.length).toBeGreaterThanOrEqual(1);
        // One aggregate per string column.
        const calls = sql.match(new RegExp(aggFn.source, "gi"));
        expect(calls?.length).toBe(columns.length);
      });

      it("drops the exact-path machinery (no row explosion / window)", () => {
        expect(sql).not.toMatch(/ROW_NUMBER/i);
        expect(sql).not.toMatch(/GROUP BY/i);
      });
    });
  });
});

describe("getColumnsTopValuesQuery — JSON field name escaping", () => {
  const hostileKey = "x'y\\";
  const buildJsonSql = (dialect: SqlDialect) =>
    buildSql(dialect, {
      factTable: jsonFactTable,
      columns: [makeColumn(`props.${hostileKey}`)],
    });

  it("uses BigQuery's backslash escaping for the path and column name", () => {
    const sql = buildJsonSql(bigQueryDialect);
    expect(sql).toContain("JSON_VALUE(props, '$.\"x\\'y\\\\\\\\\"')");
    expect(sql).toContain("'props.x\\'y\\\\'");
  });

  it("keeps line breaks out of single-line BigQuery literals", () => {
    const sql = buildSql(bigQueryDialect, {
      factTable: jsonFactTable,
      columns: [makeColumn("props.first\r\nlast")],
    });
    expect(sql).toContain(String.raw`'props.first\r\nlast'`);
    expect(sql).toContain(String.raw`'$."first\\r\\nlast"'`);
  });

  it("doubles quotes in Postgres path segments", () => {
    const sql = buildJsonSql(postgresDialect);
    expect(sql).toContain("JSON_EXTRACT_PATH_TEXT(props::json, 'x''y\\')");
  });
});

describe("getColumnsTopValuesQuery — exact fallback path", () => {
  const exactDialects: { name: string; dialect: SqlDialect }[] = [
    { name: "Postgres", dialect: postgresDialect },
    { name: "Redshift", dialect: redshiftDialect },
    { name: "MySQL", dialect: mysqlDialect },
    // Athena v3 should support it, but v2 does not (I think)
    // so taking the safe route for now until we can add engine version detection.
    { name: "Athena", dialect: athenaDialect },
  ];

  exactDialects.forEach(({ name, dialect }) => {
    describe(name, () => {
      registerSharedTopValuesTests(dialect);

      it("keeps the exact ROW_NUMBER path with no approximate aggregate", () => {
        const sql = buildSql(dialect);
        expect(sql).toMatch(/ROW_NUMBER/i);
        expect(sql).toMatch(/GROUP BY/i);
        expect(sql).not.toMatch(
          /APPROX_TOP_COUNT|APPROX_TOP_K|approx_most_frequent/i,
        );
      });
    });
  });

  it("only the approximate dialects expose approxTopValuesCTEBody", () => {
    expect(typeof bigQueryDialect.approxTopValuesCTEBody).toBe("function");
    expect(postgresDialect.approxTopValuesCTEBody).toBeUndefined();
    expect(redshiftDialect.approxTopValuesCTEBody).toBeUndefined();
    expect(mysqlDialect.approxTopValuesCTEBody).toBeUndefined();
    expect(athenaDialect.approxTopValuesCTEBody).toBeUndefined();
  });
});

describe("ClickHouse topK", () => {
  it("asks topK for approximate counts", () => {
    const sql = buildSql(clickHouseDialect);
    expect(sql).toMatch(/topK\(\d+, 3, 'counts'\)/);
    expect(sql).toMatch(/toInt64\(tupleElement\(__item, 2\)\) AS count/);
    expect(sql).not.toMatch(/\brank\b/);
  });
});

describe("parseColumnTopValuesRows", () => {
  it("keeps a count only when it is a real number", () => {
    expect(
      parseColumnTopValuesRows([
        { column_name: "country", value: "US", count: "12" },
        { column_name: "country", value: "CA", count: null },
        { column_name: "country", value: "MX" },
      ]),
    ).toEqual([
      { column: "country", value: "US", count: 12 },
      { column: "country", value: "CA" },
      { column: "country", value: "MX" },
    ]);
  });
});
