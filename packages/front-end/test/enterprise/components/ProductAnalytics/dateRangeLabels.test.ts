import type { ComparisonMode, ExplorationDateRange } from "shared/validators";
import { getBigNumberComparisonText } from "@/enterprise/components/ProductAnalytics/dateRangeLabels";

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

const same = (text: string) => ({ short: text, long: text });

describe("getBigNumberComparisonText", () => {
  // Hour lookbacks resolve to the UTC days they touch, so pin the clock.
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-10-15T12:00:00Z"));
  });
  afterEach(() => {
    vi.useRealTimers();
  });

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
      name: "an hour lookback within one UTC day",
      dateRange: lookback(6, "hour"),
      short: "vs prior day",
    },
    {
      name: "an hour lookback across UTC midnight",
      dateRange: lookback(18, "hour"),
      short: "vs prior 2 d",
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
  ])("names the previous window for $name", ({ dateRange, short }) => {
    expect(getBigNumberComparisonText(dateRange, "previousPeriod").short).toBe(
      short,
    );
  });

  it.each<{ dateRange: ExplorationDateRange; long: string }>([
    { dateRange: { predefined: "today" }, long: "vs prior day" },
    { dateRange: lookback(18, "hour"), long: "vs prior 2 days" },
    { dateRange: lookback(8, "week"), long: "vs prior 8 weeks" },
    { dateRange: { predefined: "last12Months" }, long: "vs prior 12 months" },
  ])("writes the units out in full in the long text", ({ dateRange, long }) => {
    expect(getBigNumberComparisonText(dateRange, "previousPeriod").long).toBe(
      long,
    );
  });

  it.each<{ name: string; dateRange: ExplorationDateRange; text: object }>([
    {
      name: "today",
      dateRange: { predefined: "today" },
      text: same("vs same day last week"),
    },
    {
      name: "yesterday",
      dateRange: { predefined: "yesterday" },
      text: same("vs same day last week"),
    },
    {
      name: "a 3-day range",
      dateRange: custom("2026-10-01", "2026-10-03"),
      text: same("vs same period last week"),
    },
    {
      name: "a whole number of weeks",
      dateRange: lookback(4, "week"),
      text: { short: "vs prior 4 wk", long: "vs prior 4 weeks" },
    },
    {
      name: "a range that isn't whole weeks",
      dateRange: { predefined: "last30Days" },
      text: same("vs previous period"),
    },
  ])(
    "describes the shifted window when matching day of week for $name",
    ({ dateRange, text }) => {
      expect(
        getBigNumberComparisonText(dateRange, "previousPeriodMatchDayOfWeek"),
      ).toEqual(text);
    },
  );

  it.each<{
    name: string;
    dateRange: ExplorationDateRange;
    mode: ComparisonMode;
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
    expect(getBigNumberComparisonText(dateRange, mode)).toEqual(same(text));
  });
});
