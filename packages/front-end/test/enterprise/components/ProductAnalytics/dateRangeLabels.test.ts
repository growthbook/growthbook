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
  it.each<{ name: string; dateRange: ExplorationDateRange; short: string }>([
    {
      name: "today",
      dateRange: { predefined: "today" },
      short: "vs prior day",
    },
    {
      name: "yesterday",
      dateRange: { predefined: "yesterday" },
      short: "vs prior day",
    },
    {
      name: "past 7 days",
      dateRange: { predefined: "last7Days" },
      short: "vs prior 7 d",
    },
    {
      name: "past 30 days",
      dateRange: { predefined: "last30Days" },
      short: "vs prior 30 d",
    },
    {
      name: "past 90 days",
      dateRange: { predefined: "last90Days" },
      short: "vs prior 90 d",
    },
    {
      name: "past 12 months",
      dateRange: { predefined: "last12Months" },
      short: "vs prior 12 mo",
    },
    {
      name: "a lookback in hours",
      dateRange: lookback(6, "hour"),
      short: "vs prior 6 h",
    },
    {
      name: "a lookback in days",
      dateRange: lookback(45, "day"),
      short: "vs prior 45 d",
    },
    {
      name: "a lookback in weeks",
      dateRange: lookback(8, "week"),
      short: "vs prior 8 wk",
    },
    {
      name: "a lookback in months",
      dateRange: lookback(3, "month"),
      short: "vs prior 3 mo",
    },
    {
      name: "a 10-day custom range",
      dateRange: custom("2026-10-01", "2026-10-10"),
      short: "vs prior 10 d",
    },
    {
      name: "a 14-day custom range",
      dateRange: custom("2026-10-01", "2026-10-14"),
      short: "vs prior 2 wk",
    },
    {
      name: "a 7-day custom range",
      dateRange: custom("2026-10-01", "2026-10-07"),
      short: "vs prior 7 d",
    },
    {
      name: "a 21-day custom range",
      dateRange: custom("2026-10-01", "2026-10-21"),
      short: "vs prior 3 wk",
    },
  ])("names the window length for $name", ({ dateRange, short }) => {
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
    [{ predefined: "today" }, "vs prior day"],
    [lookback(6, "hour"), "vs prior 6 hours"],
    [lookback(1, "hour"), "vs prior hour"],
    [lookback(8, "week"), "vs prior 8 weeks"],
    [{ predefined: "last12Months" }, "vs prior 12 months"],
  ])("writes the units out in full in the long text", (dateRange, long) => {
    expect(getKpiComparisonText(dateRange, "previousPeriod").long).toBe(long);
  });

  it.each<{
    name: string;
    dateRange: ExplorationDateRange;
    mode: Parameters<typeof getKpiComparisonText>[1];
    text: string;
  }>([
    {
      name: "previous year",
      dateRange: { predefined: "last30Days" },
      mode: "previousYear",
      text: "vs previous year",
    },
    {
      name: "previous year matching day of week",
      dateRange: { predefined: "last30Days" },
      mode: "previousYearMatchDayOfWeek",
      text: "vs previous year",
    },
    {
      name: "a custom comparison",
      dateRange: { predefined: "last30Days" },
      mode: "custom",
      text: "vs custom range",
    },
    {
      name: "last calendar year",
      dateRange: { predefined: "lastCalendarYear" },
      mode: "previousPeriod",
      text: "vs previous period",
    },
    {
      name: "a custom range without a start",
      dateRange: custom(null, "2026-10-10"),
      mode: "previousPeriod",
      text: "vs previous period",
    },
    {
      name: "a custom range without an end",
      dateRange: custom("2026-10-01", null),
      mode: "previousPeriod",
      text: "vs previous period",
    },
  ])("falls back to the mode for $name", ({ dateRange, mode, text }) => {
    expect(getKpiComparisonText(dateRange, mode)).toEqual({
      short: text,
      long: text,
    });
  });
});
