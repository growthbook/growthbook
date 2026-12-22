import {
  ColumnInterface,
  FactMetricInterface,
  RowFilter,
} from "shared/types/fact-table";
import {
  getColumnRoleLabels,
  getColumnTopValues,
  getMatchingJsonFields,
  getTopValuesNote,
  isRowCountStale,
  pluralize,
} from "@/services/factTableColumns";
import {
  getEventColumns,
  getMetricEvents,
  getMetricsForEvent,
} from "@/services/factTableEvents";
import { getSqlSummary, getSqlSummaryTokens } from "@/services/sqlSummary";
import { getRowsPerDay } from "@/components/QueryPreview/activityChart";

describe("getSqlSummary", () => {
  it("shortens the SELECT list and collapses whitespace", () => {
    expect(
      getSqlSummary(
        `SELECT\n  user_id,\n  event AS event_name\nFROM   analytics.tracks\nWHERE x = 1`,
      ),
    ).toBe("SELECT … FROM analytics.tracks WHERE x = 1");
  });

  it("skips FROM inside subqueries, strings, and comments", () => {
    const sql = `SELECT (SELECT 1 FROM t2) AS a, 'from here' AS b -- FROM nope
/* FROM nope */ FROM t1 WHERE c = 'it''s'`;
    expect(getSqlSummary(sql)).toBe("SELECT … FROM t1 WHERE c = 'it''s'");
  });

  it("keeps template variables intact", () => {
    expect(getSqlSummary("SELECT * FROM t WHERE ts >= '{{startDate}}'")).toBe(
      "SELECT … FROM t WHERE ts >= '{{startDate}}'",
    );
    expect(getSqlSummary("SELECT * FROM {{ table }}")).toBe(
      "SELECT … FROM {{ table }}",
    );
  });

  it("ends strings at backslash-escaped quotes only when asked", () => {
    const sql = "SELECT a FROM t WHERE c = 'it\\'s' AND d = 1";
    expect(getSqlSummary(sql, true)).toBe(
      "SELECT … FROM t WHERE c = 'it\\'s' AND d = 1",
    );
    // Without backslash escapes, the string ends at the backslash's quote
    expect(getSqlSummaryTokens(sql).map((t) => t.text)).toContain("'it\\'");
  });

  it("keeps a SELECT list that has no FROM", () => {
    expect(getSqlSummary("SELECT\n 1")).toBe("SELECT 1");
    expect(getSqlSummary("SELECT a FROM t UNION ALL SELECT 1")).toBe(
      "SELECT … FROM t UNION ALL SELECT 1",
    );
  });

  it("shortens SELECT lists in subqueries and CTEs", () => {
    expect(
      getSqlSummary(
        "WITH w AS (SELECT a, ROW_NUMBER() OVER (PARTITION BY b) AS rn FROM t)\n" +
          "SELECT x, (SELECT MAX(y) FROM u) AS m, EXTRACT(YEAR FROM ts)\n" +
          "FROM (SELECT * FROM w WHERE rn = 1) s",
      ),
    ).toBe(
      "WITH w AS (SELECT … FROM t) SELECT … FROM (SELECT … FROM w WHERE rn = 1) s",
    );
  });
});

describe("getEventColumns", () => {
  const col = (c: Partial<ColumnInterface>) =>
    ({
      column: "c",
      datatype: "string",
      deleted: false,
      ...c,
    }) as ColumnInterface;

  it("returns non-deleted string columns that are always filtered", () => {
    const columns = [
      col({ column: "event", alwaysInlineFilter: true }),
      col({ column: "path", alwaysInlineFilter: true }),
      col({ column: "country" }),
      col({ column: "flag", datatype: "boolean", alwaysInlineFilter: true }),
      col({ column: "old", alwaysInlineFilter: true, deleted: true }),
    ];
    expect(
      getEventColumns({ columns, tableType: "event" }).map((c) => c.column),
    ).toEqual(["event", "path"]);
  });

  it("returns none for tables declared as another type", () => {
    const columns = [col({ column: "event", alwaysInlineFilter: true })];
    expect(getEventColumns({ columns, tableType: "rollup" })).toEqual([]);
  });

  it("treats untyped tables as event tables only when an always-filtered column has an event name", () => {
    expect(
      getEventColumns({
        columns: [
          col({ column: "EVENT_NAME", alwaysInlineFilter: true }),
          col({ column: "path", alwaysInlineFilter: true }),
        ],
      }).map((c) => c.column),
    ).toEqual(["EVENT_NAME", "path"]);
    expect(
      getEventColumns({
        columns: [
          col({ column: "path", alwaysInlineFilter: true }),
          col({ column: "event_name" }),
        ],
      }),
    ).toEqual([]);
  });
});

describe("getMetricsForEvent", () => {
  const metric = (id: string, m: Partial<FactMetricInterface>) =>
    ({ id, numerator: null, denominator: null, ...m }) as FactMetricInterface;
  const ref = (factTableId: string, rowFilters: RowFilter[]) =>
    ({
      factTableId,
      column: "$$count",
      rowFilters,
    }) as FactMetricInterface["numerator"];
  const purchase: RowFilter = {
    column: "event",
    operator: "=",
    values: ["purchase"],
  };

  it("matches numerators, denominators, and funnel steps on this table", () => {
    const metrics = [
      metric("num", { numerator: ref("ft", [purchase]) }),
      metric("den", {
        numerator: ref("ft", []),
        denominator: ref("ft", [
          { column: "event", operator: "in", values: ["view", "purchase"] },
        ]),
      }),
      metric("funnel", {
        funnelSettings: {
          steps: [{ factTableId: "ft", rowFilters: [purchase] }],
        } as FactMetricInterface["funnelSettings"],
      }),
      metric("compound", {
        compoundSettings: {
          components: [
            { factTableId: "ft", rowFilters: [] },
            { factTableId: "ft", rowFilters: [purchase] },
          ],
        },
      }),
      metric("other-table", { numerator: ref("ft2", [purchase]) }),
      metric("other-column", {
        numerator: ref("ft", [{ ...purchase, column: "path" }]),
      }),
      metric("negated", {
        numerator: ref("ft", [{ ...purchase, operator: "!=" }]),
      }),
    ];
    expect(
      getMetricsForEvent(metrics, "ft", "event", "purchase").map((m) => m.id),
    ).toEqual(["num", "den", "funnel", "compound"]);
  });
});

describe("getMetricEvents", () => {
  const ref = (factTableId: string, rowFilters: RowFilter[]) => ({
    factTableId,
    column: "$$count",
    rowFilters,
  });
  const ev = (operator: RowFilter["operator"], values: string[]) => ({
    column: "event",
    operator,
    values,
  });

  it("lists numerator then denominator events once each", () => {
    const metric = {
      metricType: "ratio",
      numerator: ref("ft", [ev("=", ["purchase"]), ev("!=", ["refund"])]),
      denominator: ref("ft", [ev("in", ["view", "purchase"])]),
    } as FactMetricInterface;
    expect(getMetricEvents(metric, "ft", ["event"])).toEqual([
      "purchase",
      "view",
    ]);
  });

  it("lists one entry per funnel step on this table", () => {
    const metric = {
      metricType: "funnel",
      numerator: null,
      funnelSettings: {
        steps: [
          ref("ft", [ev("=", ["add_to_cart"])]),
          ref("other", [ev("=", ["checkout"])]),
          ref("ft", [ev("in", ["purchase", "upgrade"])]),
        ],
      },
    } as unknown as FactMetricInterface;
    expect(getMetricEvents(metric, "ft", ["event"])).toEqual([
      "add_to_cart",
      "purchase, upgrade",
    ]);
  });

  it("lists one entry per compound component on this table", () => {
    const metric = {
      metricType: "compound",
      numerator: null,
      compoundSettings: {
        components: [
          ref("ft", [ev("=", ["signup"])]),
          ref("ft", [ev("in", ["purchase", "upgrade"])]),
        ],
      },
    } as unknown as FactMetricInterface;
    expect(getMetricEvents(metric, "ft", ["event"])).toEqual([
      "signup",
      "purchase, upgrade",
    ]);
  });
});

describe("getSqlSummaryTokens", () => {
  it("labels keywords, strings, template variables, and casts", () => {
    const tokens = getSqlSummaryTokens(
      "SELECT a FROM t WHERE ts >= {{startDate}} AND x::float > 1 AND e = 'buy'",
    );
    const kinds = Object.fromEntries(tokens.map((t) => [t.text, t.kind]));
    expect(kinds).toMatchObject({
      FROM: "keyword",
      WHERE: "keyword",
      AND: "keyword",
      "{{startDate}}": "variable",
      "::float": "cast",
      "'buy'": "string",
      t: "other",
    });
  });
});

describe("getColumnTopValues", () => {
  const refreshedAt = new Date("2026-11-01T00:00:00Z");
  const counts = [
    { value: "a", count: 3 },
    { value: "b", count: 1 },
  ];

  it("prefers counts from a refresh over stored ones", () => {
    const later = new Date("2026-11-02T00:00:00Z");
    const fresh = { values: [{ value: "c", count: 9 }], refreshedAt: later };
    expect(
      getColumnTopValues(
        { topValues: ["a", "b"], topValueCounts: counts },
        fresh,
      ),
    ).toEqual({
      values: fresh.values,
      hasCounts: true,
      countsUnavailable: false,
      refreshedAt: later,
    });
    // The same refresh, once stored, still reads as the session's counts
    expect(
      getColumnTopValues(
        { topValues: ["c"], topValueCounts: counts, topValuesDate: later },
        fresh,
      ).values,
    ).toEqual(fresh.values);
  });

  it("drops session counts once newer ones are stored", () => {
    const fresh = {
      values: [{ value: "c", count: 9 }],
      refreshedAt: new Date("2026-10-31T00:00:00Z"),
    };
    expect(
      getColumnTopValues(
        {
          topValues: ["a", "b"],
          topValueCounts: counts,
          // JSON gives the stored date as a string
          topValuesDate: refreshedAt.toISOString() as unknown as Date,
        },
        fresh,
      ),
    ).toEqual({
      values: counts,
      hasCounts: true,
      countsUnavailable: false,
      refreshedAt,
    });
  });

  it("reports no counts when the warehouse only ranks values", () => {
    const ranked = [{ value: "a" }, { value: "b" }];
    // A refresh without counts means the Data Source can't count
    expect(
      getColumnTopValues(
        { topValueCounts: ranked },
        { values: ranked, refreshedAt },
      ),
    ).toMatchObject({ hasCounts: false, countsUnavailable: true });
    // A stored list without counts may predate counts, so a refresh may help
    expect(
      getColumnTopValues({
        topValueCounts: ranked,
        topValuesDate: refreshedAt,
      }),
    ).toMatchObject({ hasCounts: false, countsUnavailable: false });
  });

  it("uses stored counts, then the plain list", () => {
    expect(
      getColumnTopValues({
        topValues: ["a", "b"],
        topValueCounts: counts,
        topValuesDate: refreshedAt,
      }),
    ).toEqual({
      values: counts,
      hasCounts: true,
      countsUnavailable: false,
      refreshedAt,
    });
    expect(
      getColumnTopValues({ topValues: ["a"], topValueCounts: [] }),
    ).toEqual({
      values: [{ value: "a" }],
      hasCounts: false,
      countsUnavailable: false,
      refreshedAt: null,
    });
  });
});

describe("getRowsPerDay", () => {
  const range = {
    dateStart: "2026-11-01T00:00:00Z",
    dateEnd: "2026-11-03T00:00:00Z",
  };
  const row = (day: string, numerator: number | null) => ({
    dimensions: [`${day} 00:00:00`],
    values: [{ metricId: "m", numerator, denominator: null }],
  });

  it("fills missing and null days with zero and totals the rest", () => {
    expect(
      getRowsPerDay({
        ...range,
        result: { rows: [row("2026-11-01", 5), row("2026-11-03", null)] },
      }),
    ).toEqual({
      days: ["2026-11-01", "2026-11-02", "2026-11-03"],
      counts: [5, 0, 0],
      total: 5,
    });
  });

  it("returns all zeros without a result", () => {
    expect(getRowsPerDay({ ...range, result: { rows: [] } }).counts).toEqual([
      0, 0, 0,
    ]);
  });
});

describe("getTopValuesNote", () => {
  const base = { count: 20, noun: "event", lookbackDays: 14 };

  it("explains each reason counts are missing", () => {
    expect(
      getTopValuesNote({
        ...base,
        hasCounts: true,
        countsUnavailable: false,
        canRefresh: true,
      }),
    ).toBe(
      "Top 20 events by row count over the last 14 days. Counts may be approximate on some Data Sources.",
    );
    expect(
      getTopValuesNote({
        ...base,
        hasCounts: false,
        countsUnavailable: true,
        canRefresh: true,
      }),
    ).toBe(
      "Top 20 events over the last 14 days. This Data Source can only rank events, so row counts aren't shown.",
    );
    expect(
      getTopValuesNote({
        ...base,
        hasCounts: false,
        countsUnavailable: false,
        canRefresh: true,
      }),
    ).toBe("Top 20 events over the last 14 days. Refresh to load row counts.");
    expect(
      getTopValuesNote({
        ...base,
        hasCounts: false,
        countsUnavailable: false,
        canRefresh: false,
      }),
    ).toBe("Top 20 events over the last 14 days.");
  });

  it("uses the singular for one item", () => {
    expect(pluralize(1, "event")).toBe("1 event");
    expect(pluralize(0, "event")).toBe("0 events");
    expect(
      getTopValuesNote({
        ...base,
        count: 1,
        hasCounts: true,
        countsUnavailable: false,
        canRefresh: true,
      }),
    ).toBe(
      "Top 1 event by row count over the last 14 days. Counts may be approximate on some Data Sources.",
    );
  });
});

describe("isRowCountStale", () => {
  const run = {
    runStarted: new Date("2026-11-20T10:00:00Z"),
    dateUpdated: new Date("2026-11-20T10:05:00Z"),
  };

  it("is stale when the SQL changed after the run started", () => {
    expect(isRowCountStale(new Date("2026-11-20T11:00:00Z"), run)).toBe(true);
  });

  it("is stale when the SQL changed while the run was in progress", () => {
    expect(isRowCountStale(new Date("2026-11-20T10:02:00Z"), run)).toBe(true);
  });

  it("is fresh when the SQL changed before the run started", () => {
    expect(isRowCountStale(new Date("2026-11-20T09:00:00Z"), run)).toBe(false);
  });

  it("falls back to dateUpdated when runStarted is missing", () => {
    const old = { runStarted: null, dateUpdated: run.dateUpdated };
    expect(isRowCountStale(new Date("2026-11-20T10:02:00Z"), old)).toBe(false);
    expect(isRowCountStale(new Date("2026-11-20T10:06:00Z"), old)).toBe(true);
  });

  it("reads dates sent as JSON strings", () => {
    expect(isRowCountStale("2026-11-20T11:00:00.000Z", run)).toBe(true);
  });

  it("is fresh without counts or a recorded SQL change", () => {
    expect(isRowCountStale(new Date(), null)).toBe(false);
    expect(isRowCountStale(undefined, run)).toBe(false);
  });
});

describe("getMatchingJsonFields", () => {
  const column = {
    column: "properties",
    jsonFields: {
      path: { datatype: "string" as const },
      "page.title": { datatype: "string" as const },
      referrer: { datatype: "string" as const },
    },
  };

  it("finds sub-fields by part of their name, ignoring case", () => {
    expect(getMatchingJsonFields(column, "PA")).toEqual(["path", "page.title"]);
    expect(getMatchingJsonFields(column, "title")).toEqual(["page.title"]);
  });

  it("finds sub-fields by their full path under the column", () => {
    expect(getMatchingJsonFields(column, "properties.ref")).toEqual([
      "referrer",
    ]);
  });

  it("matches any of several words", () => {
    expect(getMatchingJsonFields(column, "title referrer")).toEqual([
      "page.title",
      "referrer",
    ]);
  });

  it("tolerates a typo, like the search that found the column", () => {
    expect(getMatchingJsonFields(column, "referer")).toEqual(["referrer"]);
  });

  it("matches at word starts only, so a word from the description doesn't narrow the fields", () => {
    // "view" finds the column through a description like "Page view data"
    expect(
      getMatchingJsonFields(
        {
          column: "properties",
          jsonFields: { preview_url: { datatype: "string" } },
        },
        "view",
      ),
    ).toEqual([]);
  });

  it("finds sub-fields when the path is written with other separators or part of the column name", () => {
    const eventProps = {
      column: "event_props",
      jsonFields: {
        page: { datatype: "string" as const },
        path: { datatype: "string" as const },
      },
    };
    for (const search of [
      "event_props_page",
      "event_props-page",
      "props.page",
      "EVENT_PROPS.PAGE",
    ]) {
      expect(getMatchingJsonFields(eventProps, search)).toEqual(["page"]);
    }
    expect(getMatchingJsonFields(eventProps, "event_props")).toEqual([]);
    expect(getMatchingJsonFields(eventProps, "props")).toEqual([]);
    expect(getMatchingJsonFields(eventProps, "event-props.")).toEqual([]);
  });

  it("doesn't read a sub-field that shares a word with the column as a path", () => {
    // "props" ends the column's name, but here it starts the sub-field's
    expect(
      getMatchingJsonFields(
        {
          column: "event_props",
          jsonFields: {
            props_id: { datatype: "string" },
            user_id: { datatype: "string" },
          },
        },
        "props_id",
      ),
    ).toEqual(["props_id"]);
  });

  it("matches nothing for the column's own name or an empty search", () => {
    expect(getMatchingJsonFields(column, "properties")).toEqual([]);
    expect(getMatchingJsonFields(column, "properties.")).toEqual([]);
    expect(getMatchingJsonFields(column, "  ")).toEqual([]);
    expect(getMatchingJsonFields({ column: "x" }, "path")).toEqual([]);
  });
});

describe("getColumnRoleLabels", () => {
  const factTable = {
    userIdTypes: ["user_id", "anonymous_id"],
    userIdColumns: { user_id: "properties.userId", anonymous_id: "anon" },
    timestampColumn: "properties.sentAt",
    columns: [],
  };

  it("labels a column mapped to a role by the role alone", () => {
    expect(getColumnRoleLabels(factTable, { column: "anon" })).toEqual([
      "Identifier",
    ]);
  });

  it("labels a JSON column by the sub-fields mapped to roles", () => {
    expect(
      getColumnRoleLabels(factTable, {
        column: "properties",
        jsonFields: {
          path: { datatype: "string" },
          userId: { datatype: "string" },
          sentAt: { datatype: "date" },
        },
      }),
    ).toEqual(["Identifier: userId", "Timestamp: sentAt"]);
  });

  it("labels nothing for a column with no role", () => {
    expect(
      getColumnRoleLabels(factTable, {
        column: "context",
        jsonFields: { userId: { datatype: "string" } },
      }),
    ).toEqual([]);
  });
});
