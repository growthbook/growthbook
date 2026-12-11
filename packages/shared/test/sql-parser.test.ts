import { parseSelectSQL, SqlParseError } from "../src/sql-parser";

const pg = (sql: string) => parseSelectSQL(sql, "postgres");
// Each WHERE condition as its typed filter, or as opaque SQL when it has none
const conditions = (r: ReturnType<typeof parseSelectSQL>) =>
  r.where?.map((c) => c.filter ?? { operator: "sql_expr", values: [c.sql] });

describe("parseSelectSQL", () => {
  describe("select list", () => {
    it("parses AS aliases, bare aliases, and no alias", () => {
      const r = pg(
        "SELECT user_id AS uid, ts Timestamp, amount, LOWER(email) FROM t",
      );
      expect(r.select).toEqual([
        { expr: "user_id", alias: "uid" },
        { expr: "ts", alias: "timestamp" },
        { expr: "amount", alias: "amount" },
        { expr: "lower(email)" },
      ]);
    });
    it("names bare column references after their last segment", () => {
      expect(
        pg('SELECT t.user_id, "anonymous_id", "MixedCase", e.a.b, f(x) FROM t')
          .select,
      ).toEqual([
        { expr: "t.user_id", alias: "user_id" },
        { expr: '"anonymous_id"', alias: "anonymous_id" },
        { expr: '"MixedCase"', alias: '"MixedCase"' },
        { expr: "e.a.b", alias: "b" },
        { expr: "f(x)" },
      ]);
      expect(
        parseSelectSQL(
          "SELECT `MixedCase` AS `Out`, t.`Col` FROM t",
          "clickhouse",
        ).select,
      ).toEqual([
        { expr: "`MixedCase`", alias: "Out" },
        { expr: "t.`Col`", alias: "Col" },
      ]);
    });
    it("supports SELECT *", () => {
      expect(pg("SELECT * FROM t").select).toEqual([{ expr: "*" }]);
    });
    it("handles expressions that look like they end in an alias", () => {
      const r = pg(
        "SELECT NOT flag, a - b, CASE WHEN a THEN 1 ELSE 0 END c, x IS NULL, ts::date AS d FROM t",
      );
      expect(r.select).toEqual([
        { expr: "NOT flag" },
        { expr: "a - b" },
        { expr: "CASE WHEN a THEN 1 ELSE 0 END", alias: "c" },
        { expr: "x IS NULL" },
        { expr: "ts::date", alias: "d" },
      ]);
    });
    it.each([
      // The last word may be an alias or the rest of the type
      ["SELECT amount::double precision FROM t", "postgres"],
      ["SELECT ts::date d FROM t", "postgres"],
      // ... or an operand
      ["SELECT a DIV b FROM t", "mysql"],
      ["SELECT name COLLATE utf8mb4_bin FROM t", "mysql"],
      // ... or the unit
      ["SELECT ts + INTERVAL 1 DAY FROM t", "mysql"],
      ["SELECT a b c FROM t", "postgres"],
    ] as const)(
      "asks for AS when a bare alias is ambiguous: %s",
      (sql, type) => {
        expect(() => parseSelectSQL(sql, type)).toThrow(/use AS/);
      },
    );
    it("keeps CAST(x AS type) intact", () => {
      expect(pg("SELECT CAST(x AS INT) AS y FROM t").select).toEqual([
        { expr: "CAST(x AS int)", alias: "y" },
      ]);
    });
  });

  describe("from normalization", () => {
    it("collapses whitespace, comments, and keyword case", () => {
      const a = pg(`
        select x from   events e
        -- comment
        left  join users u /* block */ on u.id = e.user_id
      `);
      const b = pg(
        "SELECT x FROM events E LEFT JOIN users U ON U.ID = E.USER_ID;",
      );
      expect(a.from).toBe("events e LEFT JOIN users u ON u.id = e.user_id");
      expect(b.from).toBe(a.from);
    });
    it("allows subqueries with aggregates in FROM", () => {
      const r = pg(
        "SELECT uid FROM (SELECT user_id uid, COUNT(*) n FROM t GROUP BY 1) sub",
      );
      expect(r.from).toBe(
        "(SELECT user_id uid, count(*) n FROM t GROUP BY 1) sub",
      );
    });
    it("allows UNNEST and implicit joins", () => {
      const r = parseSelectSQL(
        "SELECT x FROM `proj.ds.tbl` t, UNNEST(t.items) AS item",
        "bigquery",
      );
      expect(r.from).toBe("`proj.ds.tbl` t, UNNEST(t.items) AS item");
    });
  });

  describe("case folding", () => {
    it("folds FROM for postgres but not bigquery", () => {
      expect(pg("SELECT UserId FROM Events").from).toBe("events");
      expect(parseSelectSQL("SELECT UserId FROM Events", "bigquery").from).toBe(
        "Events",
      );
    });
    it("folds columns for bigquery", () => {
      const r = parseSelectSQL("SELECT UserId FROM Events", "bigquery");
      expect(r.select).toEqual([{ expr: "userid", alias: "userid" }]);
    });
    it("never folds for clickhouse", () => {
      const r = parseSelectSQL(
        "SELECT toDate(Ts) d FROM Events WHERE UserId = 'a'",
        "clickhouse",
      );
      expect(r.select).toEqual([{ expr: "toDate(Ts)", alias: "d" }]);
      expect(r.from).toBe("Events");
      expect(conditions(r)).toEqual([
        { operator: "=", column: "UserId", values: ["a"] },
      ]);
    });
    it("never folds quoted identifiers", () => {
      expect(pg('SELECT "UserId" FROM "Events"').from).toBe('"Events"');
    });
  });

  describe("where", () => {
    const where = (
      w: string,
      type: Parameters<typeof parseSelectSQL>[1] = "postgres",
    ) => conditions(parseSelectSQL(`SELECT x FROM t WHERE ${w}`, type));

    it("is optional", () => {
      expect(pg("SELECT x FROM t").where).toBeUndefined();
    });
    it("drops tautologies", () => {
      expect(where("1 = 1")).toBeUndefined();
      expect(where("1")).toBeUndefined();
      expect(where("TRUE AND (1=1) AND a = 'b'")).toEqual([
        { operator: "=", column: "a", values: ["b"] },
      ]);
    });
    it("maps comparison operators", () => {
      expect(
        where("a = 'x' AND b != 1 AND c <> 2.5 AND d > -3 AND e <= 4"),
      ).toEqual([
        { operator: "=", column: "a", values: ["x"] },
        { operator: "!=", column: "b", values: ["1"] },
        { operator: "!=", column: "c", values: ["2.5"] },
        { operator: ">", column: "d", values: ["-3"] },
        { operator: "<=", column: "e", values: ["4"] },
      ]);
    });
    it("mirrors literal-first comparisons", () => {
      expect(where("5 < t.Amount")).toEqual([
        { operator: ">", column: "t.amount", values: ["5"] },
      ]);
    });
    it("unescapes string literals", () => {
      expect(where("a = 'it''s'")).toEqual([
        { operator: "=", column: "a", values: ["it's"] },
      ]);
      expect(where("a = 'it\\'s' AND b = \"dq\"", "mysql")).toEqual([
        { operator: "=", column: "a", values: ["it's"] },
        { operator: "=", column: "b", values: ["dq"] },
      ]);
    });
    it("maps IN / NOT IN", () => {
      expect(where("a IN ('x', 'y') AND b NOT IN (1, 2)")).toEqual([
        { operator: "in", column: "a", values: ["x", "y"] },
        { operator: "not_in", column: "b", values: ["1", "2"] },
      ]);
    });
    it("maps IS NULL / IS NOT NULL / booleans", () => {
      expect(
        where(
          "a IS NULL AND b IS NOT NULL AND c AND NOT d AND e = TRUE AND f IS FALSE",
        ),
      ).toEqual([
        { operator: "is_null", column: "a" },
        { operator: "not_null", column: "b" },
        { operator: "is_true", column: "c" },
        { operator: "is_false", column: "d" },
        { operator: "is_true", column: "e" },
        { operator: "is_false", column: "f" },
      ]);
    });
    it("splits ANDs nested inside parentheses", () => {
      expect(
        where("(a = 1 AND (b = 2 AND c BETWEEN 1 AND 2)) AND d = 3"),
      ).toEqual([
        { operator: "=", column: "a", values: ["1"] },
        { operator: "=", column: "b", values: ["2"] },
        { operator: "between", column: "c", values: ["1", "2"] },
        { operator: "=", column: "d", values: ["3"] },
      ]);
    });
    it("says what a lone ordering comparison puts in order", () => {
      const order = (w: string) =>
        pg(`SELECT x FROM t WHERE ${w}`).where?.map((c) => c.order);
      expect(
        order("a >= f(1) AND 2 > b AND lower(c) BETWEEN 'x' AND 'y'"),
      ).toEqual([
        [{ low: "f(1)", high: "a" }],
        [{ low: "b", high: "2" }],
        [
          { low: "'x'", high: "lower(c)" },
          { low: "lower(c)", high: "'y'" },
        ],
      ]);
      // More than an ordering comparison, whatever it holds
      expect(
        order(
          "a = 1 AND NOT b > 1 AND c NOT BETWEEN 1 AND 2 AND (d > 1) = true AND e IN (SELECT e FROM u WHERE f > 1) AND g > 1 OR h > 1",
        ),
      ).toEqual([undefined]);
      expect(
        order(
          "a = 1 AND NOT b > 1 AND c NOT BETWEEN 1 AND 2 AND (d > 1) = true AND e IN (SELECT e FROM u WHERE f > 1)",
        ),
      ).toEqual([undefined, undefined, undefined, undefined, undefined]);
    });
    it("gives the conditions on each side of an OR", () => {
      const [condition] =
        pg("SELECT x FROM t WHERE ((a > 1) AND (b < 2)) OR ((c = 3))").where ??
        [];
      expect(condition.anyOf?.map((side) => side.map((c) => c.sql))).toEqual([
        ["a > 1", "b < 2"],
        ["c = 3"],
      ]);
      expect(
        pg("SELECT x FROM t WHERE a > 1").where?.[0].anyOf,
      ).toBeUndefined();
    });
    it("keeps OR predicates as opaque SQL, except equalities on one column", () => {
      expect(
        where("(a = 'x' OR a = 'y' OR a IN ('z', 'w')) AND b = 1"),
      ).toEqual([
        { operator: "in", column: "a", values: ["x", "y", "z", "w"] },
        { operator: "=", column: "b", values: ["1"] },
      ]);
      expect(where("a = 'x' OR b = 'y'")).toEqual([
        { operator: "sql_expr", values: ["a = 'x' OR b = 'y'"] },
      ]);
      expect(where("a = 'x' OR a LIKE 'y%'")).toEqual([
        { operator: "sql_expr", values: ["a = 'x' OR a LIKE 'y%'"] },
      ]);
    });
    it.each([
      "a = 1 OR b = 2 AND c = 3",
      "a = 1 AND b = 2 OR c = 3",
      "a BETWEEN 1 AND 2 OR b = 3 AND c = 4",
    ])("preserves boolean precedence in %s", (sql) => {
      expect(where(sql)).toEqual([{ operator: "sql_expr", values: [sql] }]);
      expect(where(`(${sql}) AND d = 5`)).toEqual([
        { operator: "sql_expr", values: [sql] },
        { operator: "=", column: "d", values: ["5"] },
      ]);
    });
    it("pulls _TABLE_SUFFIX ranges into tableSuffix", () => {
      const r = parseSelectSQL(
        `SELECT x FROM \`p.d.events_*\` e WHERE e.event_name = 'a' AND
         ((_TABLE_SUFFIX BETWEEN '20240101' AND '20240131') OR
          (_TABLE_SUFFIX BETWEEN 'intraday_20240101' AND 'intraday_20240131'))`,
        "bigquery",
      );
      expect(conditions(r)).toEqual([
        { operator: "=", column: "e.event_name", values: ["a"] },
      ]);
      expect(r.tableSuffix).toBe(
        "(_table_suffix BETWEEN '20240101' AND '20240131') OR (_table_suffix BETWEEN 'intraday_20240101' AND 'intraday_20240131')",
      );
      const single = parseSelectSQL(
        "SELECT x FROM t WHERE e._TABLE_SUFFIX BETWEEN '1' AND '2'",
        "bigquery",
      );
      expect(single.where).toBeUndefined();
      expect(single.tableSuffix).toBe("e._table_suffix BETWEEN '1' AND '2'");
      // Anything fancier stays a row filter
      expect(
        conditions(
          parseSelectSQL(
            "SELECT x FROM t WHERE _TABLE_SUFFIX BETWEEN '1' AND format_date('%Y', current_date())",
            "bigquery",
          ),
        ),
      ).toEqual([
        {
          operator: "sql_expr",
          values: [
            "_table_suffix BETWEEN '1' AND format_date('%Y', current_date())",
          ],
        },
      ]);
      expect(() =>
        parseSelectSQL(
          "SELECT x FROM t WHERE _TABLE_SUFFIX BETWEEN '1' AND '2' AND _TABLE_SUFFIX BETWEEN '3' AND '4'",
          "bigquery",
        ),
      ).toThrow(SqlParseError);
    });
    it("maps BETWEEN without splitting on its AND", () => {
      expect(
        where(
          "a BETWEEN 1 AND 5 AND b NOT BETWEEN '2024-01-01' AND '2024-02-01 00:00:00' AND c = 1",
        ),
      ).toEqual([
        { operator: "between", column: "a", values: ["1", "5"] },
        {
          operator: "not_between",
          column: "b",
          values: ["2024-01-01", "2024-02-01 00:00:00"],
        },
        { operator: "=", column: "c", values: ["1"] },
      ]);
    });
    it("maps simple LIKE patterns", () => {
      expect(
        where(
          "a LIKE 'x%' AND b LIKE '%x' AND c LIKE '%x%' AND d NOT LIKE '%x%'",
        ),
      ).toEqual([
        { operator: "starts_with", column: "a", values: ["x"] },
        { operator: "ends_with", column: "b", values: ["x"] },
        { operator: "contains", column: "c", values: ["x"] },
        { operator: "not_contains", column: "d", values: ["x"] },
      ]);
    });
    it("falls back to sql_expr for anything else", () => {
      expect(
        where(
          "(a = 1 OR b = 2) AND LOWER(c) = 'x' AND d LIKE 'a_b%' AND e NOT LIKE 'x%' AND f::date > '2020-01-01' AND g IS NOT TRUE AND h = i",
        ),
      ).toEqual([
        { operator: "sql_expr", values: ["a = 1 OR b = 2"] },
        { operator: "sql_expr", values: ["lower(c) = 'x'"] },
        { operator: "sql_expr", values: ["d LIKE 'a_b%'"] },
        { operator: "sql_expr", values: ["e NOT LIKE 'x%'"] },
        { operator: "sql_expr", values: ["f::date > '2020-01-01'"] },
        { operator: "sql_expr", values: ["g IS NOT TRUE"] },
        { operator: "sql_expr", values: ["h = i"] },
      ]);
    });
    it("falls back to sql_expr when a string escape is not understood", () => {
      expect(where("a = 'x\\ny'", "mysql")).toEqual([
        { operator: "sql_expr", values: ["a = 'x\\ny'"] },
      ]);
    });
  });

  describe("order by and limit", () => {
    it("parses ORDER BY and LIMIT/OFFSET", () => {
      const r = pg("SELECT x FROM t ORDER BY Ts DESC, x LIMIT 10 OFFSET 5");
      expect(r.orderBy).toBe("ts DESC, x");
      expect(r.limit).toBe("10 OFFSET 5");
    });
    it("parses MySQL two-number LIMIT", () => {
      expect(parseSelectSQL("SELECT x FROM t LIMIT 5, 10", "mysql").limit).toBe(
        "5, 10",
      );
    });
  });

  describe("dialect quoting", () => {
    it("treats double quotes as identifiers in postgres and strings in mysql", () => {
      expect(pg('SELECT "A" FROM t').select[0].expr).toBe('"A"');
      expect(parseSelectSQL('SELECT "A" FROM t', "mysql").select[0].expr).toBe(
        '"A"',
      );
      expect(
        conditions(parseSelectSQL('SELECT x FROM t WHERE a = "A"', "mysql")),
      ).toEqual([{ operator: "=", column: "a", values: ["A"] }]);
    });
    it("accepts both quote styles in clickhouse", () => {
      const r = parseSelectSQL('SELECT "A", `B` FROM t', "clickhouse");
      expect(r.select.map((s) => s.expr)).toEqual(['"A"', "`B`"]);
    });
    it("rejects backticks in postgres", () => {
      expect(() => pg("SELECT `a` FROM t")).toThrow(SqlParseError);
    });
    it("does not treat backslashes as escapes in postgres", () => {
      expect(conditions(pg("SELECT x FROM t WHERE a = 'x\\'"))).toEqual([
        { operator: "=", column: "a", values: ["x\\"] },
      ]);
    });
    it("supports # comments only where the dialect does", () => {
      expect(
        parseSelectSQL("SELECT x # c\nFROM t", "mysql").select[0].expr,
      ).toBe("x");
      expect(() => pg("SELECT x # c\nFROM t")).toThrow(SqlParseError);
    });
  });

  describe("rejects unsupported syntax", () => {
    const bad: [string, Parameters<typeof parseSelectSQL>[1]][] = [
      ["SELECT *, x FROM t", "postgres"],
      ["SELECT t.* FROM t", "postgres"],
      ["SELECT COUNT(DISTINCT x) FROM t", "postgres"],
      ["SELECT COUNT(x) FROM t", "postgres"],
      ["SELECT uniqExact(x) FROM t", "clickhouse"],
      ["SELECT ROW_NUMBER() OVER (ORDER BY x) FROM t", "postgres"],
      ["SELECT x, y FROM t GROUP BY x", "postgres"],
      ["SELECT x", "postgres"],
      ["SELECT x FROM", "postgres"],
      ["SELECT x FROM t WHERE", "postgres"],
      ["SELECT x FROM t WHERE a = 1 AND", "postgres"],
      ["SELECT x FROM t WHERE x = 1 FROM u", "postgres"],
      ["SELECT x FROM t LIMIT 1 WHERE x = 1", "postgres"],
      ["SELECT x FROM t QUALIFY x = 1", "snowflake"],
      ["SELECT x FROM t WHERE a = 'unterminated", "postgres"],
      ["SELECT x /* open FROM t", "postgres"],
      ["SELECT $$x$$ FROM t", "postgres"],
      ["SELECT b'bytes' FROM t", "bigquery"],
      ["SELECT x FROM t; SELECT y FROM u", "postgres"],
      ["SELECT x FROM t OFFSET 5", "bigquery"],
      ["SELECT x FROM t LIMIT foo", "postgres"],
      ["SELECT x AS FROM t", "postgres"],
      ["SELECT x AS a b FROM t", "postgres"],
      ["SELECT (x FROM t", "postgres"],
      ["SELECT x FROM t", "mixpanel"],
      ["SELECT x FROM t WHERE a = ?", "postgres"],
    ];
    it.each(bad)("throws for %s (%s)", (sql, type) => {
      expect(() => parseSelectSQL(sql, type)).toThrow(SqlParseError);
    });
  });
});

describe("parseSelectSQL template expressions", () => {
  it("keeps a {{...}} expression opaque and out of typed filters", () => {
    const r = pg(
      "SELECT a, ts AS timestamp FROM t WHERE ts > {{startDate}} AND b = 'c'",
    );
    expect(r.select).toEqual([
      { expr: "a", alias: "a" },
      { expr: "ts", alias: "timestamp" },
    ]);
    expect(conditions(r)).toEqual([
      { operator: "sql_expr", values: ["ts > {{startDate}}"] },
      { operator: "=", column: "b", values: ["c"] },
    ]);
  });
  it("preserves helpers, inner spacing, and triple braces", () => {
    expect(
      pg('SELECT {{date startDate "%Y-%m-%d"}} AS a FROM t').select,
    ).toEqual([{ expr: '{{date startDate "%Y-%m-%d"}}', alias: "a" }]);
    expect(pg("SELECT {{{a}}} AS b FROM t").select).toEqual([
      { expr: "{{{a}}}", alias: "b" },
    ]);
  });
  it("allows them inside CTE bodies and FROM clauses", () => {
    const r = pg(
      "WITH a AS (SELECT x FROM b WHERE ts > {{startDate}}) SELECT x FROM a",
    );
    expect(r.cte).toBe("WITH a AS (SELECT x FROM b WHERE ts > {{startDate}})");
  });
  it("leaves a quoted one compared by order as SQL", () => {
    expect(
      conditions(pg("SELECT a FROM t WHERE ts > '{{startDate}}'")),
    ).toEqual([{ operator: "sql_expr", values: ["ts > '{{startDate}}'"] }]);
  });
  it("throws when the braces never close", () => {
    expect(() => pg("SELECT a FROM t WHERE ts > {{startDate")).toThrow(
      SqlParseError,
    );
  });
});

describe("parseSelectSQL set operations", () => {
  it("treats the whole set operation as an opaque row source", () => {
    const r = pg(
      "SELECT a AS user_id, b AS timestamp FROM t WHERE x = 1 UNION ALL SELECT c AS user_id, d AS timestamp FROM v WHERE y = 2",
    );
    expect(r.select).toEqual([
      { expr: "user_id", alias: "user_id" },
      { expr: "timestamp", alias: "timestamp" },
    ]);
    // The branch filters stay inside, so nothing can be lifted out
    expect(r.from).toBe(
      "(SELECT a AS user_id, b AS timestamp FROM t WHERE x = 1 UNION ALL SELECT c AS user_id, d AS timestamp FROM v WHERE y = 2) u",
    );
    expect(r.where).toBeUndefined();
    expect(r.dedupe).toBeUndefined();
  });
  it("handles parenthesized branches, EXCEPT, and a leading CTE", () => {
    expect(
      pg("(SELECT a AS user_id FROM t) UNION (SELECT b AS user_id FROM v)")
        .select,
    ).toEqual([{ expr: "user_id", alias: "user_id" }]);
    expect(
      pg("SELECT a AS user_id FROM t EXCEPT SELECT b AS user_id FROM v").from,
    ).toBe("(SELECT a AS user_id FROM t EXCEPT SELECT b AS user_id FROM v) u");
    const r = pg(
      "WITH z AS (SELECT 1) SELECT a AS user_id FROM z UNION SELECT b AS user_id FROM v",
    );
    expect(r.cte).toBe("WITH z AS (SELECT 1)");
    expect(r.from).toContain("UNION");
  });
  it("names the columns after the first branch, as the engine does", () => {
    expect(
      pg("SELECT a AS user_id, ts FROM t UNION ALL SELECT b, LOWER(c) FROM v")
        .select,
    ).toEqual([
      { expr: "user_id", alias: "user_id" },
      { expr: "ts", alias: "ts" },
    ]);
  });
  it("rejects branches that do not line up", () => {
    expect(() =>
      pg("SELECT a AS user_id FROM t UNION SELECT b AS user_id, c FROM v"),
    ).toThrow(/different numbers of columns/);
    // Nothing to refer to the column by
    expect(() =>
      pg("SELECT LOWER(a) FROM t UNION SELECT b AS user_id FROM v"),
    ).toThrow(/needs an alias/);
    expect(() => pg("SELECT * FROM t UNION SELECT * FROM v")).toThrow(
      SqlParseError,
    );
  });
  it("does not mistake a BigQuery SELECT * EXCEPT for a set operation", () => {
    expect(() =>
      parseSelectSQL("SELECT * EXCEPT (b) FROM t", "bigquery"),
    ).toThrow(/EXCEPT clause/);
  });
});

describe("parseSelectSQL CTEs", () => {
  it("keeps the WITH prefix and parses the outer query", () => {
    const r = pg(
      "WITH a AS (SELECT x, y FROM b WHERE y > 1) SELECT x, y AS timestamp FROM a WHERE x = 'c'",
    );
    expect(r.cte).toBe("WITH a AS (SELECT x, y FROM b WHERE y > 1)");
    expect(r.from).toBe("a");
    expect(r.select).toEqual([
      { expr: "x", alias: "x" },
      { expr: "y", alias: "timestamp" },
    ]);
    expect(r.where).toEqual([
      { sql: "x = 'c'", filter: { operator: "=", column: "x", values: ["c"] } },
    ]);
  });
  it("does not look inside the bodies", () => {
    const r = pg(
      "WITH a AS (SELECT x FROM b GROUP BY x HAVING COUNT(*) > 1 UNION SELECT y FROM c) SELECT x FROM a",
    );
    expect(r.cte).toContain("UNION");
    expect(r.from).toBe("a");
  });
  it("handles multiple CTEs, column lists, and materialization hints", () => {
    expect(
      pg(
        "WITH a AS (SELECT 1), b (x, y) AS NOT MATERIALIZED (SELECT 2) SELECT x FROM b",
      ).cte,
    ).toBe("WITH a AS (SELECT 1), b(x, y) AS NOT MATERIALIZED(SELECT 2)");
    expect(pg("WITH RECURSIVE a AS (SELECT 1) SELECT x FROM a").cte).toBe(
      "WITH RECURSIVE a AS (SELECT 1)",
    );
  });
  it("ignores parentheses inside body strings and comments", () => {
    const r = pg(
      "WITH a AS (SELECT x FROM b WHERE y = ')' -- )\n AND z = 1) SELECT x FROM a",
    );
    expect(r.from).toBe("a");
    expect(r.cte).toBe("WITH a AS (SELECT x FROM b WHERE y = ')' AND z = 1)");
  });
  it("case-folds the outer query but leaves the bodies alone", () => {
    const r = pg("WITH A AS (SELECT Xyz FROM b) SELECT Xyz FROM A");
    expect(r.cte).toBe("WITH A AS (SELECT Xyz FROM b)");
    expect(r.select).toEqual([{ expr: "xyz", alias: "xyz" }]);
  });
  const bad = [
    "WITH a SELECT x FROM a",
    "WITH a AS SELECT x FROM a",
    "WITH a AS (SELECT 1 SELECT x FROM a",
    "WITH a AS (SELECT 1), SELECT x FROM a",
    "WITH AS (SELECT 1) SELECT x FROM a",
    "WITH a AS (SELECT 1) INSERT INTO b VALUES (1)",
  ];
  it.each(bad)("throws for %s", (sql) => {
    expect(() => pg(sql)).toThrow(SqlParseError);
  });
});

describe("parseSelectSQL dedupe", () => {
  it("flags SELECT DISTINCT", () => {
    const r = pg("SELECT DISTINCT a, b AS c FROM t WHERE a = 1");
    expect(r.dedupe).toBe(true);
    expect(r.select).toEqual([
      { expr: "a", alias: "a" },
      { expr: "b", alias: "c" },
    ]);
    expect(pg("SELECT a FROM t").dedupe).toBeUndefined();
  });
  it("treats an aggregate-free GROUP BY covering the select list as dedupe", () => {
    expect(pg("SELECT a, b FROM t GROUP BY ALL").dedupe).toBe(true);
    expect(pg("SELECT a, b FROM t GROUP BY 2, 1").dedupe).toBe(true);
    expect(pg("SELECT a, 1 AS value, 'x' AS c FROM t GROUP BY 1").dedupe).toBe(
      true,
    );
    expect(
      pg("SELECT a, LOWER(b) AS c FROM t GROUP BY a, lower(B)").dedupe,
    ).toBe(true);
    expect(pg("SELECT a, LOWER(b) AS c FROM t GROUP BY a, c").dedupe).toBe(
      true,
    );
    expect(
      pg("SELECT a FROM t WHERE a = 1 GROUP BY a ORDER BY a LIMIT 5"),
    ).toMatchObject({
      dedupe: true,
      where: [{ filter: { operator: "=", column: "a", values: ["1"] } }],
      orderBy: "a",
      limit: "5",
    });
  });
  it("still rejects GROUP BY that changes row semantics", () => {
    for (const sql of [
      "SELECT a, b FROM t GROUP BY a",
      "SELECT a, 'x' || b AS c FROM t GROUP BY a",
      "SELECT a, b FROM t GROUP BY 1, 3",
      "SELECT a, MIN(b) AS ts FROM t GROUP BY a",
      "SELECT a FROM t GROUP BY a HAVING a > 1",
      "SELECT * FROM t GROUP BY 1",
      "SELECT a FROM t GROUP BY a, b",
      "SELECT a FROM t GROUP a",
    ]) {
      expect(() => pg(sql)).toThrow(SqlParseError);
    }
  });
});

describe("parseSelectSQL scalar subqueries", () => {
  it("allows (SELECT ...) as an opaque expression in the select list", () => {
    const r = parseSelectSQL(
      `SELECT user_id,
        (SELECT p.value.string_value FROM UNNEST(event_params) p WHERE p.key = 'a') AS a,
        (SELECT MAX(x) FROM other o WHERE o.id = t.id) b
       FROM t`,
      "bigquery",
    );
    expect(r.select).toEqual([
      { expr: "user_id", alias: "user_id" },
      {
        expr: "(SELECT p.value.string_value FROM UNNEST(event_params) p WHERE p.key = 'a')",
        alias: "a",
      },
      { expr: "(SELECT max(x) FROM other o WHERE o.id = t.id)", alias: "b" },
    ]);
  });
  it("falls back to sql_expr for subqueries in WHERE", () => {
    const r = parseSelectSQL(
      `SELECT x FROM t WHERE (SELECT v FROM UNNEST(params) WHERE key = 'k') = 'y'
        AND EXISTS (SELECT 1 FROM u WHERE u.id = t.id) AND z IN (SELECT id FROM w)`,
      "bigquery",
    );
    expect(conditions(r)).toEqual([
      {
        operator: "sql_expr",
        values: ["(SELECT v FROM UNNEST(params) WHERE key = 'k') = 'y'"],
      },
      {
        operator: "sql_expr",
        values: ["EXISTS (SELECT 1 FROM u WHERE u.id = t.id)"],
      },
      { operator: "sql_expr", values: ["z IN (SELECT id FROM w)"] },
    ]);
  });
  it("still rejects bare SELECT and unbalanced subqueries", () => {
    expect(() => pg("SELECT x FROM t WHERE a = SELECT 1")).toThrow(
      SqlParseError,
    );
    expect(() => pg("SELECT (SELECT 1 FROM t")).toThrow(SqlParseError);
  });
});

describe("parseSelectSQL allowAggregates", () => {
  const opt = { allowAggregates: true };
  it("ignores DISTINCT over rows that are already one per group", () => {
    expect(
      parseSelectSQL(
        "SELECT DISTINCT a, COUNT(*) AS n FROM t GROUP BY a",
        "postgres",
        opt,
      ).dedupe,
    ).toBeUndefined();
  });
  it("reports whole-item aggregates over a GROUP BY", () => {
    const r = parseSelectSQL(
      "SELECT user_id, DATE(ts) AS d, SUM(amt) AS value, COUNT(*) n, COUNT(DISTINCT s.id) AS c, MAX(x), COUNT(y) FROM t s GROUP BY 1, 2",
      "postgres",
      opt,
    );
    expect(r.select).toEqual([
      { expr: "user_id", alias: "user_id" },
      { expr: "date(ts)", alias: "d" },
      { expr: "amt", alias: "value", aggregation: "sum" },
      { expr: "*", alias: "n", aggregation: "count" },
      { expr: "s.id", alias: "c", aggregation: "count distinct" },
      { expr: "x", aggregation: "max" },
      { expr: "y", aggregation: "count" },
    ]);
    expect(r.dedupe).toBeUndefined();
    // Grouping by an unselected column is fine once aggregates are re-aggregated
    expect(
      parseSelectSQL(
        "SELECT user_id, DATE(ts) AS timestamp, SUM(x) AS value FROM t GROUP BY user_id, DATE(ts), session_id",
        "postgres",
        opt,
      ).select,
    ).toHaveLength(3);
  });
  it("still rejects what it cannot represent", () => {
    for (const sql of [
      "SELECT user_id, SUM(x) AS value FROM t", // no GROUP BY
      "SELECT user_id, MIN(ts) AS timestamp FROM t GROUP BY 1",
      "SELECT user_id, AVG(x) AS value FROM t GROUP BY 1",
      "SELECT user_id, SUM(DISTINCT x) AS value FROM t GROUP BY 1",
      "SELECT user_id, COALESCE(SUM(x), 0) AS value FROM t GROUP BY 1",
      "SELECT user_id, SUM(x) + 1 AS value FROM t GROUP BY 1",
      "SELECT user_id, ts, SUM(x) AS value FROM t GROUP BY 1", // ts not grouped
      "SELECT user_id, ts, SUM(x) AS value FROM t GROUP BY 1, 5", // position out of range
      "SELECT user_id, ts FROM t GROUP BY user_id, ts, other", // no aggregates: not a dedupe
      "SELECT user_id, SUM(x) AS value FROM t GROUP BY 1 HAVING SUM(x) > 1",
    ]) {
      expect(() => parseSelectSQL(sql, "postgres", opt)).toThrow(SqlParseError);
    }
    expect(() =>
      parseSelectSQL(
        "SELECT user_id, SUM(x) AS value FROM t GROUP BY 1",
        "postgres",
      ),
    ).toThrow(SqlParseError);
  });
});

describe("parseSelectSQL edge cases", () => {
  it("allows a trailing comma in the select list", () => {
    const r = parseSelectSQL("SELECT a, b AS c, FROM t", "bigquery");
    expect(r.select).toEqual([
      { expr: "a", alias: "a" },
      { expr: "b", alias: "c" },
    ]);
    expect(() => parseSelectSQL("SELECT a,, b FROM t", "bigquery")).toThrow(
      SqlParseError,
    );
  });
  it("supports raw strings in bigquery only", () => {
    const r = parseSelectSQL(
      "SELECT a FROM t WHERE REGEXP_CONTAINS(b, r'\\d+\\'x')",
      "bigquery",
    );
    expect(conditions(r)).toEqual([
      { operator: "sql_expr", values: ["regexp_contains(b, r'\\d+\\'x')"] },
    ]);
    expect(() =>
      parseSelectSQL("SELECT a FROM t WHERE b = r'x'", "snowflake"),
    ).toThrow(SqlParseError);
  });
  it("accepts keywords glued to a quote but rejects literal prefixes", () => {
    const r = pg(
      "SELECT a FROM t WHERE b like'x%' and c in('y','z') and d > now() - interval'1 day'",
    );
    expect(conditions(r)).toEqual([
      { operator: "starts_with", column: "b", values: ["x"] },
      { operator: "in", column: "c", values: ["y", "z"] },
      { operator: "sql_expr", values: ["d > now() - INTERVAL '1 day'"] },
    ]);
    expect(() => pg("SELECT a FROM t WHERE b = x'ff'")).toThrow(SqlParseError);
    expect(() =>
      parseSelectSQL("SELECT a FROM t WHERE b = E'x'", "snowflake"),
    ).toThrow(SqlParseError);
  });
  it("tokenizes regex operators", () => {
    expect(
      conditions(pg("SELECT a FROM t WHERE b ~ 'x' AND c !~* 'y'")),
    ).toEqual([
      { operator: "sql_expr", values: ["b ~ 'x'"] },
      { operator: "sql_expr", values: ["c !~* 'y'"] },
    ]);
  });
  it("supports Snowflake colon paths only for snowflake", () => {
    const r = parseSelectSQL(
      "SELECT a:b.c::string AS x FROM t WHERE a : b = 'y'",
      "snowflake",
    );
    expect(r.select).toEqual([{ expr: "a:b.c::string", alias: "x" }]);
    expect(r.where).toEqual([
      {
        sql: "a:b = 'y'",
        comparison: { column: "a:b", before: "", after: "= 'y'" },
      },
    ]);
    expect(() => pg("SELECT a:b FROM t")).toThrow(SqlParseError);
  });
  it("normalizes array subscripts without spaces", () => {
    const r = parseSelectSQL(
      "SELECT arr [OFFSET (0)].key AS k, f(x) [1] FROM t",
      "bigquery",
    );
    expect(r.select.map((s) => s.expr)).toEqual([
      "arr[OFFSET(0)].key",
      "f(x)[1]",
    ]);
  });
});

describe("parseSelectSQL never re-spaces SQL into something else", () => {
  const whereSql = (
    w: string,
    type: Parameters<typeof parseSelectSQL>[1] = "postgres",
  ) =>
    parseSelectSQL(`SELECT x FROM t WHERE ${w}`, type).where?.map((c) => c.sql);

  it("keeps multi-character operators whole", () => {
    expect(whereSql("a == 1 AND b <=> c AND d >> 2 = 1", "mysql")).toEqual([
      "a == 1",
      "b <=> c",
      "d >> 2 = 1",
    ]);
    expect(
      parseSelectSQL(
        "SELECT f.value AS v FROM e, LATERAL FLATTEN(input => e.items) f",
        "snowflake",
      ).from,
    ).toBe("e, lateral flatten(input => e.items) f");
  });
  it("rejects operators it does not know instead of splitting them", () => {
    expect(() => whereSql("a ~~ 'x%'")).toThrow(/Unsupported operator ~~/);
    expect(() => whereSql("a && b")).toThrow(SqlParseError);
    // Glued signs are still two tokens
    expect(whereSql("a>-1 AND b=-c")).toEqual(["a > - 1", "b = - c"]);
  });
  it("reads hex numbers and rejects other number suffixes", () => {
    expect(whereSql("flags & 0x1F = 1")).toEqual(["flags & 0x1F = 1"]);
    expect(() => pg("SELECT 1abc FROM t")).toThrow(/number format/);
    expect(() =>
      parseSelectSQL("SELECT x FROM t WHERE a = 1L", "databricks"),
    ).toThrow(/number format/);
  });
  it("only lifts numbers a row filter writes back unchanged", () => {
    expect(
      parseSelectSQL("SELECT x FROM t WHERE a > 1e5 AND b = 0x10", "mysql")
        .where,
    ).toEqual([
      {
        sql: "a > 1e5",
        comparison: { column: "a", before: "", after: "> 1e5" },
        order: [{ low: "1e5", high: "a" }],
      },
      {
        sql: "b = 0x10",
        comparison: { column: "b", before: "", after: "= 0x10" },
      },
    ]);
  });
  it("treats CASE ... END as nested", () => {
    const r = pg(
      "SELECT CASE WHEN a = 1 THEN x AS y END AS v FROM t WHERE CASE WHEN a = 1 AND b = 2 THEN 1 ELSE 0 END = 1 AND c = 3",
    );
    expect(r.select).toEqual([
      { expr: "CASE WHEN a = 1 THEN x AS y END", alias: "v" },
    ]);
    expect(r.where).toEqual([
      {
        sql: "CASE WHEN a = 1 AND b = 2 THEN 1 ELSE 0 END = 1",
        comparison: {
          column: "CASE WHEN a = 1 AND b = 2 THEN 1 ELSE 0 END",
          before: "",
          after: "= 1",
        },
      },
      { sql: "c = 3", filter: { operator: "=", column: "c", values: ["3"] } },
    ]);
    expect(() => pg("SELECT CASE WHEN a THEN 1 FROM t")).toThrow(
      /CASE without END/,
    );
  });
  it("reads a word after a dot as a name, never a keyword", () => {
    const r = parseSelectSQL(
      "SELECT t.end, e.offset AS o, end FROM t WHERE t.from = 1",
      "clickhouse",
    );
    expect(r.select).toEqual([
      { expr: "t.end", alias: "end" },
      { expr: "e.offset", alias: "o" },
      { expr: "end", alias: "end" },
    ]);
    expect(conditions(r)).toEqual([
      { operator: "=", column: "t.from", values: ["1"] },
    ]);
  });
  it("matches each closer to its own opener", () => {
    expect(() => pg("SELECT f(a] FROM t")).toThrow(/Unbalanced/);
    expect(() => pg("SELECT (CASE WHEN a THEN 1) FROM t")).toThrow(
      /Unbalanced/,
    );
  });
  it("rejects comments and strings whose end depends on the engine", () => {
    expect(() => pg("SELECT x /* a /* b */ c */ FROM t")).toThrow(
      /Nested block comments/,
    );
    expect(() => pg("SELECT x FROM t WHERE a = 'b'\n'c'")).toThrow(
      /Adjacent string literals/,
    );
    expect(() =>
      parseSelectSQL("SELECT x FROM t WHERE a = '''b'''", "bigquery"),
    ).toThrow(/Triple-quoted/);
    // Elsewhere the same text is an escaped quote
    expect(conditions(pg("SELECT x FROM t WHERE a = '''b'''"))).toEqual([
      { operator: "=", column: "a", values: ["'b'"] },
    ]);
  });
  it("rejects select prefixes that would read as columns", () => {
    expect(() => pg("SELECT DISTINCT ON (user_id) user_id, ts FROM t")).toThrow(
      /DISTINCT ON/,
    );
    expect(() => parseSelectSQL("SELECT TOP 10 x FROM t", "mssql")).toThrow(
      /TOP/,
    );
  });
  it("keeps the case of semi-structured paths", () => {
    const r = parseSelectSQL(
      "SELECT Payload:eventType::string AS Kind FROM Events WHERE Payload:Items[0].productId = 'x'",
      "snowflake",
    );
    expect(r.select).toEqual([
      { expr: "Payload:eventType::string", alias: "kind" },
    ]);
    expect(r.where).toEqual([
      {
        sql: "Payload:Items[0].productId = 'x'",
        comparison: {
          column: "Payload:Items[0].productId",
          before: "",
          after: "= 'x'",
        },
      },
    ]);
    expect(
      parseSelectSQL("SELECT raw:owner.Name AS n FROM t", "databricks")
        .select[0].expr,
    ).toBe("raw:owner.Name");
  });
  it("keeps a dashed BigQuery project name together", () => {
    expect(
      parseSelectSQL(
        "SELECT x FROM my-project-1.ds.events e JOIN other-proj.ds.users u ON u.id = e.id WHERE a - b.c > 0",
        "bigquery",
      ),
    ).toMatchObject({
      from: "my-project-1.ds.events e JOIN other-proj.ds.users u ON u.id = e.id",
      where: [{ sql: "a - b.c > 0" }],
    });
  });
  it("rejects GROUP BY extensions that add subtotal rows", () => {
    for (const groupBy of ["ROLLUP(1)", "1, CUBE(region)"]) {
      expect(() =>
        parseSelectSQL(
          `SELECT user_id, SUM(x) AS value FROM t GROUP BY ${groupBy}`,
          "postgres",
          { allowAggregates: true },
        ),
      ).toThrow(/ROLLUP/);
    }
  });
});

describe("parseSelectSQL accepts", () => {
  it("a trailing comment after the semicolon and a parenthesized statement", () => {
    expect(pg("SELECT x FROM t; -- done\n /* really */ ;").from).toBe("t");
    expect(pg("(SELECT x FROM t)").from).toBe("t");
    expect(
      pg("(WITH a AS (SELECT 1 AS x) SELECT x FROM a WHERE x = 1)").cte,
    ).toBe("WITH a AS (SELECT 1 AS x)");
  });
  it("table functions and time travel in FROM", () => {
    expect(
      parseSelectSQL(
        "SELECT x FROM t, UNNEST(t.items) AS item WITH OFFSET AS pos WHERE pos = 0",
        "bigquery",
      ).from,
    ).toBe("t, UNNEST(t.items) AS item WITH OFFSET AS pos");
    expect(
      parseSelectSQL(
        "SELECT x FROM t FOR SYSTEM_TIME AS OF '2024-01-01' WHERE a = 1",
        "bigquery",
      ).from,
    ).toBe("t FOR SYSTEM_TIME AS OF '2024-01-01'");
    expect(() => pg("SELECT x FROM t FOR UPDATE")).toThrow(SqlParseError);
  });
  it("operators spelled with clause words", () => {
    expect(
      conditions(
        pg(
          "SELECT x FROM t WHERE a = ANY(ARRAY[1, 2]) AND b IS DISTINCT FROM c AND d IS NOT DISTINCT FROM 1 AND SUBSTRING(e FROM 1 FOR 3) = 'abc'",
        ),
      ),
    ).toEqual([
      { operator: "sql_expr", values: ["a = any(array[1, 2])"] },
      { operator: "sql_expr", values: ["b IS DISTINCT FROM c"] },
      { operator: "sql_expr", values: ["d IS NOT DISTINCT FROM 1"] },
      { operator: "sql_expr", values: ["substring(e FROM 1 for 3) = 'abc'"] },
    ]);
    // A bare any() still aggregates
    expect(() => parseSelectSQL("SELECT any(x) FROM t", "clickhouse")).toThrow(
      /Aggregate/,
    );
  });
  it("escape and raw string prefixes as opaque text", () => {
    expect(pg("SELECT x FROM t WHERE a = E'it\\'s' AND b = 1").where).toEqual([
      {
        sql: "a = E'it\\'s'",
        comparison: { column: "a", before: "", after: "= E'it\\'s'" },
      },
      { sql: "b = 1", filter: { operator: "=", column: "b", values: ["1"] } },
    ]);
    expect(
      parseSelectSQL(
        'SELECT x FROM t WHERE REGEXP_CONTAINS(a, r"\\d+")',
        "bigquery",
      ).where,
    ).toEqual([
      {
        sql: 'regexp_contains(a, r"\\d+")',
        comparison: {
          column: "a",
          before: "regexp_contains(",
          after: ', r"\\d+")',
        },
      },
    ]);
  });
  it("SQL Server bracket identifiers, without folding case", () => {
    const r = parseSelectSQL(
      "SELECT e.[User Id] AS user_id, [timestamp], Amount FROM [dbo].[Events] e WITH (NOLOCK) WHERE [Type] = 'x'",
      "mssql",
    );
    expect(r.select).toEqual([
      { expr: "e.[User Id]", alias: "user_id" },
      { expr: "[timestamp]", alias: "timestamp" },
      { expr: "Amount", alias: "Amount" },
    ]);
    expect(r.from).toBe("[dbo].[Events] e WITH (NOLOCK)");
    expect(conditions(r)).toEqual([
      { operator: "=", column: "[Type]", values: ["x"] },
    ]);
  });
});

describe("parseSelectSQL filters and aliases", () => {
  const where = (w: string) => conditions(pg(`SELECT x FROM t WHERE ${w}`));

  it.each([
    ["ts >= '2024-01-15'", ">=", ["2024-01-15"]],
    ["ts < '2024-01-15'", "<", ["2024-01-15"]],
    ["ts <= '2024-01-15 10:00:00'", "<=", ["2024-01-15 10:00:00"]],
    ["ts > '2024-01-15T10:00:00Z'", ">", ["2024-01-15T10:00:00Z"]],
    ["ts = '2024-01-15 10:00:00'", "=", ["2024-01-15 10:00:00"]],
    ["'2024-01-15' <= ts", ">=", ["2024-01-15"]],
    ["amount > 5", ">", ["5"]],
    [
      "ts BETWEEN '2024-01-01' AND '2024-01-31 23:59:59'",
      "between",
      ["2024-01-01", "2024-01-31 23:59:59"],
    ],
  ])(
    "types %s, which a date filter reads the same way",
    (sql, operator, values) => {
      expect(where(sql)).toEqual([
        {
          operator,
          column: sql.startsWith("amount") ? "amount" : "ts",
          values,
        },
      ]);
    },
  );

  // On a date column the typed filter would run to the end of the day, move
  // the time to UTC, or match no rows at all
  it.each([
    "ts > '2024-01-15T10:00:00+02:00'",
    "ts = '2024-01-15'",
    "ts != '2024-1-5'",
    "ts = '0000-00-00 00:00:00'",
    "ts IN ('2024-01-15', '2024-01-16')",
    "ts <= '2024-01-15'",
    "ts > '2024-01-15'",
    "'2024-01-15' >= ts",
    "ts BETWEEN '2024-01-01' AND '2024-01-31'",
    "ts >= '2024/01/15'",
    "ts >= '2024-01-15 10:00:00.500'",
    "b NOT BETWEEN 'a' AND 'z'",
  ])("leaves %s as SQL", (sql) => {
    expect(where(sql)).toEqual([{ operator: "sql_expr", values: [sql] }]);
  });

  it("gives the parts of a comparison it leaves as SQL", () => {
    const parts = (w: string) =>
      pg(`SELECT x FROM t WHERE ${w}`).where?.map((c) => c.comparison);
    expect(
      parts(
        "o.ts <= '2024-01-15' AND '2024-01-15' < o.ts AND a NOT LIKE 'x%' AND a LIKE 'x_y%' AND LOWER(a) = 'x'",
      ),
    ).toEqual([
      { column: "o.ts", before: "", after: "<= '2024-01-15'" },
      { column: "o.ts", before: "'2024-01-15' <", after: "" },
      { column: "a", before: "", after: "NOT LIKE 'x%'" },
      { column: "a", before: "", after: "LIKE 'x_y%'" },
      { column: "a", before: "lower(", after: ") = 'x'" },
    ]);
    // The one column it reads, however deep; else the expression it compares
    expect(
      parts(
        "NOT starts_with(o.a, 'x') AND a ->> 'k' = 'v' AND coalesce(a, b) = 'x' AND CAST(a AS text) = 'x'",
      ),
    ).toEqual([
      { column: "o.a", before: "NOT starts_with(", after: ", 'x')" },
      { column: "a", before: "", after: "->> 'k' = 'v'" },
      { column: "coalesce(a, b)", before: "", after: "= 'x'" },
      { column: "CAST(a AS text)", before: "", after: "= 'x'" },
    ]);
    // Two columns, a unit or a subquery: nothing to select that is sure to
    // mean the same
    expect(
      parts(
        "a = b AND ts >= now() - INTERVAL '7 days' AND a IN (SELECT id FROM u) AND EXISTS (SELECT 1 FROM u WHERE u.id = a)",
      ),
    ).toEqual([undefined, undefined, undefined, undefined]);
  });

  it("reads a one-value IN as an equality", () => {
    expect(
      conditions(pg("SELECT x FROM t WHERE a IN ('x') AND b NOT IN (1)")),
    ).toEqual([
      { operator: "=", column: "a", values: ["x"] },
      { operator: "!=", column: "b", values: ["1"] },
    ]);
  });
  it("returns looked-up aliases in the caller's spelling where case is ignored", () => {
    const opt = { aliases: ["userId", "eventTime"] };
    expect(
      parseSelectSQL(
        "SELECT UserId, ts AS EVENTTIME, Other FROM t",
        "postgres",
        opt,
      ).select,
    ).toEqual([
      { expr: "userid", alias: "userId" },
      { expr: "ts", alias: "eventTime" },
      { expr: "other", alias: "other" },
    ]);
    // Case-sensitive, so a different spelling is a different column
    expect(
      parseSelectSQL("SELECT userid FROM t", "clickhouse", opt).select,
    ).toEqual([{ expr: "userid", alias: "userid" }]);
  });
});
