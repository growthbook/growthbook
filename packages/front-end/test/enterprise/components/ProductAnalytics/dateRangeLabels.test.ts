import type { ExplorationDateRange } from "shared/validators";
import { getKpiComparisonText } from "@/enterprise/components/ProductAnalytics/dateRangeLabels";

const custom = (
  startDate: string | null,
  endDate: string | null,
): ExplorationDateRange => ({
  predefined: "customDateRange",
  startDate,
  endDate,
});

const lookback = (
  lookbackValue: number,
  lookbackUnit: "hour" | "day" | "week" | "month",
): ExplorationDateRange => ({
  predefined: "customLookback",
  lookbackValue,
  lookbackUnit,
});

describe("getKpiComparisonText", () => {
  it.each<[string, ExplorationDateRange, string]>([
    ["today", { predefined: "today" }, "vs prior 1 d"],
    ["yesterday", { predefined: "yesterday" }, "vs prior 1 d"],
    ["past 7 days", { predefined: "last7Days" }, "vs prior 7 d"],
    ["past 30 days", { predefined: "last30Days" }, "vs prior 30 d"],
    ["past 90 days", { predefined: "last90Days" }, "vs prior 90 d"],
    ["past 12 months", { predefined: "last12Months" }, "vs prior 12 mo"],
    ["a lookback in hours", lookback(6, "hour"), "vs prior 6 h"],
    ["a lookback in days", lookback(45, "day"), "vs prior 45 d"],
    ["a lookback in weeks", lookback(8, "week"), "vs prior 8 wk"],
    ["a lookback in months", lookback(3, "month"), "vs prior 3 mo"],
    [
      "a 10-day custom range",
      custom("2026-10-01", "2026-10-10"),
      "vs prior 10 d",
    ],
    [
      "a 14-day custom range",
      custom("2026-10-01", "2026-10-14"),
      "vs prior 2 wk",
    ],
    [
      "a 7-day custom range",
      custom("2026-10-01", "2026-10-07"),
      "vs prior 7 d",
    ],
    [
      "a 21-day custom range",
      custom("2026-10-01", "2026-10-21"),
      "vs prior 3 wk",
    ],
  ])("names the window length for %s", (_, dateRange, short) => {
    expect(getKpiComparisonText(dateRange, "previousPeriod").short).toBe(short);
  });

  it("names the window length when matching day of week", () => {
    expect(
      getKpiComparisonText(
        { predefined: "last30Days" },
        "previousPeriodMatchDayOfWeek",
      ),
    ).toEqual({ short: "vs prior 30 d", long: "vs prior 30 days" });
  });

  it.each<[ExplorationDateRange, string]>([
    [{ predefined: "today" }, "vs prior 1 day"],
    [lookback(6, "hour"), "vs prior 6 hours"],
    [lookback(1, "hour"), "vs prior 1 hour"],
    [lookback(8, "week"), "vs prior 8 weeks"],
    [{ predefined: "last12Months" }, "vs prior 12 months"],
  ])("writes the units out in full in the long text", (dateRange, long) => {
    expect(getKpiComparisonText(dateRange, "previousPeriod").long).toBe(long);
  });

  it.each<
    [
      string,
      ExplorationDateRange,
      Parameters<typeof getKpiComparisonText>[1],
      string,
    ]
  >([
    [
      "previous year",
      { predefined: "last30Days" },
      "previousYear",
      "vs previous year",
    ],
    [
      "previous year matching day of week",
      { predefined: "last30Days" },
      "previousYearMatchDayOfWeek",
      "vs previous year",
    ],
    [
      "a custom comparison",
      { predefined: "last30Days" },
      "custom",
      "vs custom range",
    ],
    [
      "last calendar year",
      { predefined: "lastCalendarYear" },
      "previousPeriod",
      "vs previous period",
    ],
    [
      "a custom range without a start",
      custom(null, "2026-10-10"),
      "previousPeriod",
      "vs previous period",
    ],
    [
      "a custom range without an end",
      custom("2026-10-01", null),
      "previousPeriod",
      "vs previous period",
    ],
  ])("falls back to the mode for %s", (_, dateRange, mode, text) => {
    expect(getKpiComparisonText(dateRange, mode)).toEqual({
      short: text,
      long: text,
    });
  });
});
