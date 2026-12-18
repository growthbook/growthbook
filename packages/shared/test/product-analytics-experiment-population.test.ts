import {
  generateProductAnalyticsSQL,
  generateSinceQualifiedMembersSQL,
  getExplorationPopulationViolations,
  POPULATION_EXPOSURES_CTE,
  POPULATION_MEMBER_COLUMNS,
  transformProductAnalyticsRowsToResult,
} from "shared/enterprise";
import {
  MetricExplorationConfig,
  PopulationExplorationConfig,
  SinceQualifiedPopulationQueryInput,
} from "shared/validators";
import { FactMetricInterface } from "shared/types/fact-table";
import {
  ALL_METRICS,
  DAILY,
  dialect,
  explore,
  generate,
  loggedIn,
  openEventsDb,
  purchasers,
  revenue,
  revenuePerPurchase,
  table,
} from "./product-analytics-populations.fixture";

/*
 * Exposures to one experiment, read against the fixture's event log:
 *
 *   Zed    exposed 8/30, before the date range, and has no events
 *   Bob    exposed 8/31, before his logins on 9/1 and 9/2 and his 9/2 purchase
 *   Alice  exposed 9/1 10:30, between her two $6 purchases
 *   Erin   exposed 9/3 00:00, after her 9/2 purchase
 *   Frank  exposed 9/3 00:00, before his 9/3 login
 */
const EXPOSURES: [string, string, string][] = [
  ["Zed", "2026-08-30 12:00:00", "0"],
  ["Bob", "2026-08-31 12:00:00", "0"],
  ["Alice", "2026-09-01 10:30:00", "1"],
  ["Alice", "2026-09-02 08:00:00", "1"],
  ["Erin", "2026-09-03 00:00:00", "1"],
  ["Frank", "2026-09-03 00:00:00", "0"],
];

const experimentUsers: SinceQualifiedPopulationQueryInput = {
  membership: "sinceQualified",
  unit: "user_id",
  exposuresSql: EXPOSURES.map(
    ([user, timestamp, variation]) =>
      `SELECT '${user}' AS user_id, '${timestamp}' AS timestamp, '${variation}' AS variation_id`,
  ).join(" UNION ALL "),
  membersSql: `
    SELECT
      e.user_id AS ${POPULATION_MEMBER_COLUMNS.unit},
      MAX(e.variation_id) AS ${POPULATION_MEMBER_COLUMNS.variation},
      MIN(e.timestamp) AS ${POPULATION_MEMBER_COLUMNS.enteredAt}
    FROM ${POPULATION_EXPOSURES_CTE} e
    GROUP BY e.user_id`,
  cacheKey: {},
  phase: {
    index: 0,
    name: "Main",
    startDate: "2026-08-30T00:00:00.000Z",
    endDate: null,
  },
};

// Per bucket: the member count, and each metric's value for the bucket with
// its running total since exposure.
function run(config: MetricExplorationConfig) {
  const db = openEventsDb();
  try {
    const { sql, orderedMetricIds } = generate(config);
    const { rows } = transformProductAnalyticsRowsToResult(
      config,
      db.prepare(sql).all(),
      orderedMetricIds,
    );
    return Object.fromEntries(
      rows.map((row) => [
        row.dimensions[0] ?? "overall",
        {
          populationCount: row.populationCount,
          values: (row.values ?? []).map((v) => ({
            value: v.numerator,
            ...("populationNumerator" in v
              ? { runningTotal: v.populationNumerator }
              : {}),
          })),
        },
      ]),
    );
  } finally {
    db.close();
  }
}

describe("metric explorations with an experiment exposure population", () => {
  it("counts only members' events after their first exposure", () => {
    expect(
      run(
        explore({
          metrics: [purchasers, revenue],
          population: experimentUsers,
        }),
      ),
    ).toEqual({
      // Alice's 11:00 purchase; her 10:00 one came before exposure.
      "2026-09-01": {
        populationCount: 3,
        values: [
          { value: 1, runningTotal: 1 },
          { value: 6, runningTotal: 6 },
        ],
      },
      // Bob's purchase. Erin's came before her exposure.
      "2026-09-02": {
        populationCount: 3,
        values: [
          { value: 1, runningTotal: 2 },
          { value: 5, runningTotal: 11 },
        ],
      },
    });
  });

  it("leaves out events after the phase ended", () => {
    expect(
      run(
        explore({
          metrics: [purchasers, revenue],
          population: {
            ...experimentUsers,
            phase: {
              ...experimentUsers.phase,
              endDate: "2026-09-01T23:59:59.000Z",
            },
          },
        }),
      ),
    ).toEqual({
      // Bob's 9/2 purchase came after the phase ended.
      "2026-09-01": {
        populationCount: 3,
        values: [
          { value: 1, runningTotal: 1 },
          { value: 6, runningTotal: 6 },
        ],
      },
    });
  });

  it("counts members exposed so far, and each converting member once", () => {
    expect(
      run(explore({ metrics: [loggedIn], population: experimentUsers })),
    ).toEqual({
      // Bob. Zed, Bob and Alice are exposed.
      "2026-09-01": {
        populationCount: 3,
        values: [{ value: 1, runningTotal: 1 }],
      },
      // Bob again and Alice: two members that day, two so far.
      "2026-09-02": {
        populationCount: 3,
        values: [{ value: 2, runningTotal: 2 }],
      },
      // Frank, exposed that day along with Erin.
      "2026-09-03": {
        populationCount: 5,
        values: [{ value: 1, runningTotal: 3 }],
      },
    });
  });

  // Some warehouses run a CTE again for each reference to it, so each extra
  // reference to the result is another scan of the Fact Table.
  it("reads the result no more often as running totals are added", () => {
    const resultReads = (metrics: FactMetricInterface[]) => {
      const { sql } = generate(
        explore({ metrics, population: experimentUsers }),
      );
      return sql.match(/\b_result\b/g)?.length;
    };
    expect(resultReads([purchasers, revenue, loggedIn])).toBe(
      resultReads([purchasers]),
    );
  });

  // BigQuery won't union or join a TIMESTAMP bucket with a DATETIME one.
  it("casts every date bucket the running totals combine", () => {
    const { sql } = generate(
      explore({ metrics: [purchasers, revenue], population: experimentUsers }),
      { ...dialect, castUserDateCol: (col) => `AS_DATETIME(${col})` },
    );
    const totals = sql.slice(sql.indexOf("_population_increments AS"));
    // One per source of increments: the result, the members, the converters.
    expect(totals.match(/AS_DATETIME ?\(.+\) AS bucket\b/g)).toHaveLength(3);
    expect(totals).toMatch(/c\.bucket = AS_DATETIME ?\(r\.dimension0\)/);
  });

  it("leaves out members exposed after the date range in its last bucket", () => {
    const result = run(
      explore({
        metrics: [purchasers],
        population: experimentUsers,
        dimensions: [{ ...DAILY[0], dateGranularity: "month" }],
        dateRange: {
          predefined: "customDateRange",
          startDate: "2026-09-01",
          endDate: "2026-09-02",
        },
      }),
    );
    // Erin and Frank were exposed on 9/3, in the same month.
    expect(Object.values(result)).toEqual([
      { populationCount: 3, values: [{ value: 2, runningTotal: 2 }] },
    ]);
  });

  it("counts every member exposed by the end of the date range overall", () => {
    expect(
      run(
        explore({
          metrics: [purchasers],
          population: experimentUsers,
          overall: true,
        }),
      ),
    ).toEqual({ overall: { populationCount: 5, values: [{ value: 2 }] } });
  });

  describe("request checks", () => {
    const exposurePopulation = (unit: string) => ({
      unit,
      membership: "sinceQualified" as const,
    });
    const check = (
      metrics: FactMetricInterface[],
      overrides: Partial<
        Parameters<typeof getExplorationPopulationViolations>[0]
      > = {},
    ) =>
      getExplorationPopulationViolations({
        population: exposurePopulation("user_id"),
        isSaved: false,
        values: explore({ metrics }).dataset.values,
        dimensions: DAILY,
        metricMap: new Map(ALL_METRICS.map((m) => [m.id, m])),
        factTableMap: new Map([[table.id, table]]),
        ...overrides,
      });

    it("accepts proportion and mean metrics grouped by date", () => {
      expect(check([purchasers, revenue])).toEqual([]);
    });

    it("rejects unsupported metric types", () => {
      expect(check([revenuePerPurchase])).toEqual([
        expect.stringContaining(
          `Metric "Revenue per purchase" can't be combined with a population.`,
        ),
      ]);
    });

    it("rejects an identifier type the metric's Fact Table doesn't have", () => {
      expect(
        check([purchasers], {
          population: exposurePopulation("team_id"),
          values: explore({ metrics: [purchasers], unit: "team_id" }).dataset
            .values,
        }),
      ).toEqual([
        `Metric "Purchasers" is on a Fact Table that doesn't support the identifier type "team_id".`,
      ]);
    });

    it("rejects a group by other than one date dimension", () => {
      expect(
        check([purchasers], {
          dimensions: [
            { dimensionType: "dynamic", column: "device_type", maxValues: 5 },
          ],
        }),
      ).toEqual([
        "Metrics with populations can only be grouped by one date dimension.",
      ]);
    });
  });
});

describe("previewing an experiment exposure population", () => {
  function previewNewMembers(startDate: string, endDate: string) {
    const config: PopulationExplorationConfig = {
      type: "population",
      datasource: table.datasource,
      chartType: "bar",
      dateRange: { predefined: "customDateRange", startDate, endDate },
      dimensions: DAILY,
      dataset: {
        type: "population",
        unit: "user_id",
        steps: [
          { source: { type: "experimentExposure", experimentId: "exp_1" } },
        ],
      },
    };
    const db = openEventsDb();
    try {
      const { sql, orderedMetricIds } = generateProductAnalyticsSQL(
        config,
        new Map(),
        new Map(),
        dialect,
        {},
        experimentUsers,
      );
      const { rows } = transformProductAnalyticsRowsToResult(
        config,
        db.prepare(sql).all(),
        orderedMetricIds,
      );
      return Object.fromEntries(
        rows.map((row) => [row.dimensions[0], row.values?.[0]?.numerator]),
      );
    } finally {
      db.close();
    }
  }

  const dailyNewMembers = {
    "2026-08-30": 1,
    "2026-08-31": 1,
    // Exposed again on 9/2
    "2026-09-01": 1,
    "2026-09-03": 2,
  };

  it("counts each member once, on the day of its first exposure", () => {
    expect(previewNewMembers("2026-08-30", "2026-09-03")).toEqual(
      dailyNewMembers,
    );
  });

  it("stays daily for a phase longer than other charts allow daily", () => {
    expect(previewNewMembers("2026-05-01", "2026-09-03")).toEqual(
      dailyNewMembers,
    );
  });
});

describe("listing an experiment exposure population's members", () => {
  function members(startDate: string, endDate: string, limit = 1000) {
    const db = openEventsDb();
    try {
      const sql = generateSinceQualifiedMembersSQL(
        experimentUsers,
        dialect,
        { startDate: new Date(startDate), endDate: new Date(endDate) },
        limit,
      );
      return db
        .prepare(sql)
        .all()
        .map((row) => String(row.unit_id))
        .sort();
    } finally {
      db.close();
    }
  }

  it("lists the members first exposed within the date range", () => {
    expect(members("2026-08-31T00:00:00Z", "2026-09-01T23:59:59Z")).toEqual([
      "Alice",
      "Bob",
    ]);
  });

  it("leaves out a member exposed again in the range after a first exposure before it", () => {
    // Alice was exposed on 9/2 too, but first on 9/1
    expect(members("2026-09-02T00:00:00Z", "2026-09-02T23:59:59Z")).toEqual([]);
  });

  it("returns at most the limit", () => {
    expect(
      members("2026-08-30T00:00:00Z", "2026-09-03T23:59:59Z", 2),
    ).toHaveLength(2);
  });
});
