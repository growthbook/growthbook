import { calculateProductAnalyticsDateRange } from "shared/enterprise";
import { dateRangePredefined, lookbackUnit } from "shared/validators";
import type { ComparisonMode, ExplorationDateRange } from "shared/validators";

// Sentence case per .agents/guides/ui-copy-style.md — these are select/radio
// labels, not headings.
export const COMPARISON_MODE_LABELS: Record<ComparisonMode, string> = {
  previousPeriod: "Previous period",
  previousPeriodMatchDayOfWeek: "Previous period (match day of week)",
  previousYear: "Previous year",
  previousYearMatchDayOfWeek: "Previous year (match day of week)",
  custom: "Custom",
};

// Sentence case for the same reason as the map above — and these now sit in the
// same panel as it, the preset rail beside the "Compared to" Select.
export const DATE_RANGE_PREDEFINED_LABELS: Record<
  (typeof dateRangePredefined)[number],
  string
> = {
  today: "Today",
  yesterday: "Yesterday",
  last7Days: "Past 7 days",
  last30Days: "Past 30 days",
  last90Days: "Past 90 days",
  last12Months: "Past 12 months",
  lastCalendarYear: "Last calendar year",
  customLookback: "Custom lookback",
  customDateRange: "Custom date range",
};

export const LOOKBACK_UNIT_LABELS: Record<
  (typeof lookbackUnit)[number],
  string
> = {
  hour: "hour(s)",
  day: "day(s)",
  week: "week(s)",
  month: "month(s)",
};

function formatLookbackUnit(
  unit: (typeof lookbackUnit)[number],
  value: number,
): string {
  return `${unit}${value === 1 ? "" : "s"}`;
}

export function formatExplorationDateRange(
  dateRange: ExplorationDateRange,
  {
    customDateRangeFallback,
    startPlaceholder = "Start",
    endPlaceholder = "End",
  }: {
    customDateRangeFallback?: string;
    startPlaceholder?: string;
    endPlaceholder?: string;
  } = {},
): string {
  switch (dateRange.predefined) {
    case "today":
    case "yesterday":
    case "last7Days":
    case "last30Days":
    case "last90Days":
    case "last12Months":
    case "lastCalendarYear":
      return DATE_RANGE_PREDEFINED_LABELS[dateRange.predefined];
    case "customLookback": {
      const lookbackValue = dateRange.lookbackValue ?? 30;
      const unit = dateRange.lookbackUnit ?? "day";
      return `Past ${lookbackValue} ${formatLookbackUnit(unit, lookbackValue)}`;
    }
    case "customDateRange":
      return customDateRangeFallback &&
        (!dateRange.startDate || !dateRange.endDate)
        ? customDateRangeFallback
        : `${dateRange.startDate ?? startPlaceholder} to ${
            dateRange.endDate ?? endPlaceholder
          }`;
    default: {
      const exhaustiveCheck: never = dateRange.predefined;
      return exhaustiveCheck;
    }
  }
}

const KPI_WINDOW_UNIT_ABBREVIATIONS: Record<
  (typeof lookbackUnit)[number],
  string
> = { hour: "h", day: "d", week: "wk", month: "mo" };

const MS_PER_DAY = 24 * 60 * 60 * 1000;

// The current window's length, or null when it has no fixed length that the
// previous period repeats (a calendar year, an incomplete custom range).
function getKpiWindowLength(
  dateRange: ExplorationDateRange,
): { value: number; unit: (typeof lookbackUnit)[number] } | null {
  switch (dateRange.predefined) {
    case "today":
    case "yesterday":
      return { value: 1, unit: "day" };
    case "last7Days":
      return { value: 7, unit: "day" };
    case "last30Days":
      return { value: 30, unit: "day" };
    case "last90Days":
      return { value: 90, unit: "day" };
    case "last12Months":
      return { value: 12, unit: "month" };
    case "lastCalendarYear":
      return null;
    case "customLookback": {
      const value = dateRange.lookbackValue ?? 0;
      // Matches calculateProductAnalyticsDateRange's 30-day fallback.
      if (!(value > 0) || !dateRange.lookbackUnit) {
        return { value: 30, unit: "day" };
      }
      return { value, unit: dateRange.lookbackUnit };
    }
    case "customDateRange": {
      if (!dateRange.startDate || !dateRange.endDate) return null;
      const { startDate, endDate } =
        calculateProductAnalyticsDateRange(dateRange);
      // The range runs from the start of its first day to the end of its last.
      const days = Math.round(
        (endDate.getTime() - startDate.getTime()) / MS_PER_DAY,
      );
      if (!(days > 0)) return null;
      return days >= 14 && days % 7 === 0
        ? { value: days / 7, unit: "week" }
        : { value: days, unit: "day" };
    }
    default: {
      const exhaustiveCheck: never = dateRange.predefined;
      return exhaustiveCheck;
    }
  }
}

/**
 * What a KPI tile's change is measured against, e.g. "vs prior 8 wk", with
 * the units written out in `long` for screen readers.
 */
export function getKpiComparisonText(
  dateRange: ExplorationDateRange,
  mode: ComparisonMode,
): { short: string; long: string } {
  if (mode === "previousYear" || mode === "previousYearMatchDayOfWeek") {
    return { short: "vs previous year", long: "vs previous year" };
  }
  if (mode === "custom") {
    return { short: "vs custom range", long: "vs custom range" };
  }
  const length = getKpiWindowLength(dateRange);
  if (!length) {
    return { short: "vs previous period", long: "vs previous period" };
  }
  const { value, unit } = length;
  if (value === 1) {
    return { short: `vs prior ${unit}`, long: `vs prior ${unit}` };
  }
  return {
    short: `vs prior ${value} ${KPI_WINDOW_UNIT_ABBREVIATIONS[unit]}`,
    long: `vs prior ${value} ${formatLookbackUnit(unit, value)}`,
  };
}
