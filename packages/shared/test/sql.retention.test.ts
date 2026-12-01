import { DatabaseSync } from "node:sqlite";
import {
  addRetentionPeriods,
  buildRetentionSql,
  computeRetentionCurve,
  generateProductAnalyticsSQL,
  getRetentionCalendar,
  getRetentionCohortCount,
  getRetentionReturnScanEnd,
  startOfRetentionPeriod,
  transformProductAnalyticsRowsToResult,
  transformRetentionRowsToResult,
  validateRetentionDataset,
} from "shared/enterprise";
import { createLikeStringMatchFn } from "shared/sql";
import {
  ProductAnalyticsResult,
  RetentionExplorationConfig,
  internalExplorationConfigValidator,
} from "shared/validators";
import { FactTableInterface } from "shared/types/fact-table";
import { SqlDialect } from "shared/types/sql";

/*
 * Weekly cohorts (weeks start Monday). Signups in the date range Sep 7–20:
 *
 *   Week of Sep 7:  Ann (Sep 8, signs up again Sep 16), Ben (Sep 9), Cat (Sep 10)
 *   Week of Sep 14: Dan (Sep 15), Eve (Sep 16)
 *
 * Return events (anything except signed_up / email_sent):
 *   Ann  Sep 15 (wk 1), Sep 29 (wk 3)
 *   Ben  Sep 22 (wk 2)
 *   Cat  only an email_sent on Sep 15, which doesn't count
 *   Dan  Sep 10, before he signed up, which doesn't count; Sep 23 (wk 1)
 *   Eve  Oct 6 (wk 3)
 *   Fay  signs up Aug 31, outside the date range, so she's in no cohort
 */
const EVENTS: [string | null, string, string][] = [
  ["Fay", "2026-08-31 09:00:00", "signed_up"],
  ["Ann", "2026-09-08 09:00:00", "signed_up"],
  ["Ben", "2026-09-09 09:00:00", "signed_up"],
  ["Cat", "2026-09-10 09:00:00", "signed_up"],
  ["Dan", "2026-09-10 12:00:00", "page_view"],
  ["Ann", "2026-09-15 09:00:00", "ran_query"],
  ["Cat", "2026-09-15 09:00:00", "email_sent"],
  ["Dan", "2026-09-15 10:00:00", "signed_up"],
  ["Ann", "2026-09-16 09:00:00", "signed_up"],
  ["Eve", "2026-09-16 10:00:00", "signed_up"],
  [null, "2026-09-16 11:00:00", "signed_up"],
  ["Ben", "2026-09-22 09:00:00", "ran_query"],
  ["Dan", "2026-09-23 09:00:00", "page_view"],
  ["Ann", "2026-09-29 09:00:00", "ran_query"],
  ["Eve", "2026-10-06 09:00:00", "ran_query"],
];

const table = {
  id: "events",
  datasource: "ds",
  sql: "SELECT * FROM events",
  userIdTypes: ["user_id"],
  filters: [],
  columns: [
    { column: "event_name", datatype: "string" },
    { column: "timestamp", datatype: "date" },
    { column: "user_id", datatype: "string" },
  ],
} as unknown as FactTableInterface;

const dialect = {
  escapeStringLiteral: (v: string) => v.replace(/'/g, "''"),
  stringMatch: createLikeStringMatchFn({
    escapeStringLiteral: (v) => v,
    emitEscapeClause: false,
  }),
  jsonExtract: (col: string) => col,
  evalBoolean: (col: string, value: boolean) => `${col} = ${value ? 1 : 0}`,
  dateTrunc: (col: string, granularity: string) =>
    granularity === "week"
      ? `date(${col}, 'weekday 0', '-6 days')`
      : granularity === "month"
        ? `date(${col}, 'start of month')`
        : `date(${col})`,
  toTimestamp: (d: Date) =>
    `'${d.toISOString().slice(0, 19).replace("T", " ")}'`,
  formatDialect: "sqlite",
  castToString: (col: string) => `CAST(${col} AS TEXT)`,
  castToDate: (col: string) => `date(${col})`,
} as unknown as SqlDialect;

function config(
  overrides: Partial<RetentionExplorationConfig["dataset"]> = {},
): RetentionExplorationConfig {
  return {
    type: "retention",
    datasource: "ds",
    chartType: "line",
    dimensions: [],
    dateRange: {
      predefined: "customDateRange",
      startDate: "2026-09-07",
      endDate: "2026-09-20",
    },
    dataset: {
      type: "retention",
      unit: "user_id",
      startEvent: {
        factTableId: "events",
        rowFilters: [
          { column: "event_name", operator: "=", values: ["signed_up"] },
        ],
      },
      returnEvent: {
        factTableId: "events",
        rowFilters: [
          {
            column: "event_name",
            operator: "not_in",
            values: ["signed_up", "email_sent"],
          },
        ],
      },
      period: "week",
      periodCount: 3,
      ...overrides,
    },
  };
}

function runRows(cfg: RetentionExplorationConfig): Record<string, unknown>[] {
  const db = new DatabaseSync(":memory:");
  try {
    db.exec(
      "CREATE TABLE events(user_id TEXT, timestamp TEXT, event_name TEXT)",
    );
    const insert = db.prepare("INSERT INTO events VALUES (?, ?, ?)");
    EVENTS.forEach((event) => insert.run(...event));
    const { sql } = buildRetentionSql(
      cfg,
      new Map([[table.id, table]]),
      dialect,
    );
    return db.prepare(sql).all() as Record<string, unknown>[];
  } finally {
    db.close();
  }
}

// [retained, retainedOrAfter, complete] per period offset.
function cells(result: ProductAnalyticsResult) {
  return result.rows.map((row) => ({
    cohort: row.dimensions[0],
    size: row.retention?.cohortSize,
    periods: row.retention?.periods.map((p) => [
      p.retained,
      p.retainedOrAfter,
      p.complete,
    ]),
  }));
}

describe("buildRetentionSql", () => {
  it("counts weekly cohorts and the units that return in each later week", () => {
    const cfg = config();
    const result = transformRetentionRowsToResult(
      cfg,
      runRows(cfg),
      new Date("2026-10-20T00:00:00Z"),
    );
    expect(cells(result)).toEqual([
      {
        cohort: "2026-09-07",
        size: 3,
        periods: [
          [3, 3, true],
          [1, 2, true],
          [1, 2, true],
          [1, 1, true],
        ],
      },
      {
        cohort: "2026-09-14",
        size: 2,
        periods: [
          [2, 2, true],
          [1, 2, true],
          [0, 1, true],
          [1, 1, true],
        ],
      },
    ]);
  });

  it("leaves periods that haven't started empty and flags in-progress ones", () => {
    const cfg = config();
    // A Thursday: the week of Sep 21 is in progress, later weeks haven't started.
    const result = transformRetentionRowsToResult(
      cfg,
      runRows(cfg),
      new Date("2026-09-24T00:00:00Z"),
    );
    expect(cells(result)[1].periods).toEqual([
      [2, 2, true],
      [1, 2, false],
      [null, null, false],
      [null, null, false],
    ]);
  });

  it("follows every cohort for the same number of periods", () => {
    const cfg = config({ periodCount: 1 });
    const result = transformRetentionRowsToResult(
      cfg,
      runRows(cfg),
      new Date("2026-10-20T00:00:00Z"),
    );
    // Ben (wk 2) and Eve (wk 3) return after the one shown week, so they don't
    // count even for "in or after", whichever cohort they're in.
    expect(cells(result)).toEqual([
      {
        cohort: "2026-09-07",
        size: 3,
        periods: [
          [3, 3, true],
          [1, 1, true],
        ],
      },
      {
        cohort: "2026-09-14",
        size: 2,
        periods: [
          [2, 2, true],
          [1, 1, true],
        ],
      },
    ]);
  });

  it("is reached through generateProductAnalyticsSQL", () => {
    const cfg = config();
    const { sql, orderedMetricIds } = generateProductAnalyticsSQL(
      cfg,
      new Map([[table.id, table]]),
      new Map(),
      dialect,
      {},
    );
    expect(sql).toEqual(
      buildRetentionSql(cfg, new Map([[table.id, table]]), dialect).sql,
    );
    expect(orderedMetricIds).toEqual([]);
    expect(transformProductAnalyticsRowsToResult(cfg, [], []).rows).toEqual([]);
  });

  it("rejects configs it can't run", () => {
    expect(() =>
      buildRetentionSql(
        config({ unit: null }),
        new Map([[table.id, table]]),
        dialect,
      ),
    ).toThrow("Retention unit is required");
    expect(() =>
      buildRetentionSql(
        config({ unit: "anonymous_id" }),
        new Map([[table.id, table]]),
        dialect,
      ),
    ).toThrow('Retention unit "anonymous_id" is not on');
  });
});

describe("retention config", () => {
  it("parses as an internal exploration config", () => {
    expect(internalExplorationConfigValidator.parse(config())).toEqual(
      config(),
    );
  });

  it("rejects grouping for now", () => {
    const cfg = config();
    expect(
      validateRetentionDataset(
        cfg.dataset,
        [{ dimensionType: "dynamic", column: "event_name", maxValues: 5 }],
        cfg.dateRange,
      ),
    ).toEqual(["Retention doesn't support grouping yet"]);
  });

  it("caps the number of cohorts a date range can split into", () => {
    const longRange = {
      predefined: "customDateRange" as const,
      startDate: "2018-01-01",
      endDate: "2026-03-31",
    };
    // 3,012 days, 431 weeks and 99 months.
    expect(getRetentionCohortCount(longRange, "month")).toBe(99);
    expect(
      validateRetentionDataset(
        config({ period: "month" }).dataset,
        [],
        longRange,
      ),
    ).toEqual([]);
    expect(
      validateRetentionDataset(
        config({ period: "day" }).dataset,
        [],
        longRange,
      ),
    ).toEqual([
      "Retention can show up to 400 daily cohorts. Shorten the date range or use a longer period.",
    ]);
    expect(() =>
      buildRetentionSql(
        { ...config({ period: "week" }), dateRange: longRange },
        new Map([[table.id, table]]),
        dialect,
      ),
    ).toThrow("up to 400 weekly cohorts");
  });
});

describe("retention periods", () => {
  const sunday = new Date("2026-09-13T23:00:00Z");

  it("starts weeks on Monday and months on the 1st, in UTC", () => {
    expect(startOfRetentionPeriod(sunday, "week").toISOString()).toBe(
      "2026-09-07T00:00:00.000Z",
    );
    expect(startOfRetentionPeriod(sunday, "month").toISOString()).toBe(
      "2026-09-01T00:00:00.000Z",
    );
    expect(startOfRetentionPeriod(sunday, "day").toISOString()).toBe(
      "2026-09-13T00:00:00.000Z",
    );
  });

  it("adds whole periods, rolling months over the year", () => {
    const nov = new Date("2026-11-01T00:00:00Z");
    expect(addRetentionPeriods(nov, "month", 3).toISOString()).toBe(
      "2027-02-01T00:00:00.000Z",
    );
    expect(addRetentionPeriods(nov, "week", 2).toISOString()).toBe(
      "2026-11-15T00:00:00.000Z",
    );
  });

  it("lists every period from the first cohort to the end of the scan", () => {
    expect(
      getRetentionCalendar(
        {
          startDate: new Date("2026-09-07T00:00:00Z"),
          endDate: new Date("2026-09-20T23:59:59Z"),
        },
        "week",
        3,
      ).map((d) => d.toISOString().slice(0, 10)),
    ).toEqual([
      "2026-09-07",
      "2026-09-14",
      "2026-09-21",
      "2026-09-28",
      "2026-10-05",
    ]);
  });

  it("scans return events to the end of the latest cohort's last period", () => {
    expect(
      getRetentionReturnScanEnd(
        {
          startDate: new Date("2026-09-07T00:00:00Z"),
          endDate: new Date("2026-09-20T23:59:59Z"),
        },
        "week",
        3,
      ).toISOString(),
    ).toBe("2026-10-12T00:00:00.000Z");
  });
});

describe("computeRetentionCurve", () => {
  const rows = [
    {
      cohortSize: 100,
      periods: [
        { retained: 100, retainedOrAfter: 100, complete: true },
        { retained: 40, retainedOrAfter: 50, complete: true },
        { retained: 30, retainedOrAfter: 30, complete: true },
      ],
    },
    {
      cohortSize: 300,
      periods: [
        { retained: 300, retainedOrAfter: 300, complete: true },
        { retained: 60, retainedOrAfter: 90, complete: false },
        { retained: null, retainedOrAfter: null, complete: false },
      ],
    },
  ];

  it("weights cohorts by size and skips cohorts that haven't reached a period", () => {
    expect(computeRetentionCurve(rows, "exact")).toEqual([
      { offset: 0, retained: 400, cohortSize: 400, rate: 1, complete: true },
      {
        offset: 1,
        retained: 100,
        cohortSize: 400,
        rate: 0.25,
        complete: false,
      },
      { offset: 2, retained: 30, cohortSize: 100, rate: 0.3, complete: true },
    ]);
  });

  it("uses the in-or-after counts for unbounded retention", () => {
    expect(
      computeRetentionCurve(rows, "unbounded").map((p) => p.retained),
    ).toEqual([400, 140, 30]);
  });

  it("returns no points for no cohorts", () => {
    expect(computeRetentionCurve([], "exact")).toEqual([]);
  });
});
