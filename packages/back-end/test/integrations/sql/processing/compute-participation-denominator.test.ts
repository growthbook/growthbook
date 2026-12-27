import type { FactMetricInterface } from "shared/types/fact-table";
import type { SqlDialect } from "shared/types/sql";
import {
  athenaDialect,
  databricksDialect,
  mysqlDialect,
  postgresDialect,
  prestoDialect,
  verticaDialect,
} from "shared/dialects";
import { computeParticipationDenominator } from "back-end/src/integrations/sql/processing/compute-participation-denominator";

type WindowSettings = FactMetricInterface["windowSettings"];

function makeMetric(windowSettings: Partial<WindowSettings>) {
  return {
    windowSettings: {
      type: "",
      windowValue: 0,
      windowUnit: "days",
      delayValue: 0,
      delayUnit: "hours",
      ...windowSettings,
    },
  } as unknown as FactMetricInterface;
}

const analysisEndDate = new Date("2026-09-28T00:00:00Z");

function run(
  dialect: SqlDialect,
  windowSettings: Partial<WindowSettings>,
  overrideConversionWindows = false,
  cutoffDate: Date | null = null,
) {
  return computeParticipationDenominator(dialect, {
    initialTimestampColumn: "first_exposure_timestamp",
    analysisEndDate,
    metric: makeMetric(windowSettings),
    overrideConversionWindows,
    cutoffDate,
  });
}

describe("computeParticipationDenominator", () => {
  // Regression: the denominator used the generic castToTimestamp primitive,
  // which always emits CAST(... AS TIMESTAMP). That is a syntax error on
  // MySQL / StarRocks, which require CAST(... AS DATETIME).
  describe("uses the dialect's timestamp cast", () => {
    const windowCases: [string, Partial<WindowSettings>][] = [
      ["no window", { type: "" }],
      ["lookback window", { type: "lookback", windowValue: 7 }],
      ["conversion window", { type: "conversion", windowValue: 3 }],
      ["delay", { type: "", delayValue: 2, delayUnit: "hours" }],
    ];

    it.each(windowCases)("mysql: %s", (_label, windowSettings) => {
      const sql = run(mysqlDialect, windowSettings);
      expect(sql).not.toMatch(/AS TIMESTAMP/i);
      expect(sql).toMatch(/AS DATETIME/);
      expect(sql).toContain("DATEDIFF(");
    });

    it("mysql: casts the exposure column with DATETIME", () => {
      expect(run(mysqlDialect, { type: "" })).toContain(
        "CAST(first_exposure_timestamp AS DATETIME)",
      );
    });

    it("postgres: still casts with TIMESTAMP", () => {
      const sql = run(postgresDialect, { type: "lookback", windowValue: 7 });
      expect(sql).toMatch(/AS TIMESTAMP/);
      expect(sql).not.toMatch(/AS DATETIME/);
    });
  });

  // `::` binds tighter than `+`, so the sum needs its own brackets.
  describe("casts the delayed exposure to a date, not the delay", () => {
    const start =
      "(CAST(first_exposure_timestamp AS TIMESTAMP) + INTERVAL '2 hours')";
    const delay = { delayValue: 2, delayUnit: "hours" as const };

    it.each([
      ["postgres", postgresDialect],
      ["vertica", verticaDialect],
    ])("%s", (_label, dialect) => {
      const delayOnly = run(dialect, { type: "", ...delay });
      expect(delayOnly).toContain(`${start}::DATE`);

      const delayAndConversion = run(dialect, {
        type: "conversion",
        windowValue: 3,
        ...delay,
      });
      expect(delayAndConversion).toContain(`${start}::DATE`);
    });
  });

  // The numerator counts distinct calendar dates, so the denominator must too.
  describe("counts calendar days", () => {
    it.each([
      ["presto", prestoDialect, "date_diff('day', "],
      ["athena", athenaDialect, "date_diff('day', "],
      ["databricks", databricksDialect, "datediff(day, "],
    ])("%s", (_label, dialect, dateDiff) => {
      const start = dialect.castToTimestamp("first_exposure_timestamp");
      const end = dialect.castToTimestamp(dialect.toTimestamp(analysisEndDate));
      expect(run(dialect, { type: "" })).toContain(
        `${dateDiff}CAST(${start} AS DATE), CAST(${end} AS DATE))`,
      );
    });
  });

  describe("caps an open conversion window", () => {
    const conversionWindow = { type: "conversion" as const, windowValue: 3 };

    it("at the query time without a cutoff", () => {
      const sql = run(postgresDialect, conversionWindow);
      expect(sql).toContain("LEAST(CURRENT_TIMESTAMP,");
    });

    it("at a cutoff date", () => {
      const sql = run(
        postgresDialect,
        conversionWindow,
        false,
        analysisEndDate,
      );
      expect(sql).not.toContain("CURRENT_TIMESTAMP");
      expect(sql).toContain("LEAST(CAST('2026-09-28 00:00:00' AS TIMESTAMP),");
    });
  });
});
