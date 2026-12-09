import {
  getComparisonShiftDays,
  getInclusiveUtcCalendarDayCount,
  getPrimaryUtcDayBounds,
} from "shared/enterprise";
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

const WINDOW_UNIT_ABBREVIATIONS: Record<(typeof lookbackUnit)[number], string> =
  { hour: "h", day: "d", week: "wk", month: "mo" };

// Month-based windows keep their months: the previous period repeats the
// same number of days, which is the same calendar length.
function getWindowMonths(dateRange: ExplorationDateRange): number | null {
  if (dateRange.predefined === "last12Months") return 12;
  if (
    dateRange.predefined === "customLookback" &&
    dateRange.lookbackUnit === "month" &&
    (dateRange.lookbackValue ?? 0) > 0
  ) {
    return dateRange.lookbackValue ?? null;
  }
  return null;
}

const same = (text: string) => ({ short: text, long: text });

function priorWindowText(
  value: number,
  unit: (typeof lookbackUnit)[number],
): { short: string; long: string } {
  if (value === 1) return same(`vs prior ${unit}`);
  return {
    short: `vs prior ${value} ${WINDOW_UNIT_ABBREVIATIONS[unit]}`,
    long: `vs prior ${value} ${formatLookbackUnit(unit, value)}`,
  };
}

/**
 * What a Big Numbers tile's change is measured against, e.g. "vs prior 8 wk", with
 * the units written out in `long` for screen readers. Built from the UTC days
 * the comparison actually covers (see buildComparisonDateRangeForMode), and
 * "vs previous period" when no short label would be exact.
 */
export function getBigNumberComparisonText(
  dateRange: ExplorationDateRange,
  mode: ComparisonMode,
): { short: string; long: string } {
  if (mode === "previousYear" || mode === "previousYearMatchDayOfWeek") {
    return same("vs previous year");
  }
  if (mode === "custom") return same("vs custom range");
  const fallback = same("vs previous period");
  if (
    dateRange.predefined === "lastCalendarYear" ||
    (dateRange.predefined === "customDateRange" &&
      (!dateRange.startDate || !dateRange.endDate))
  ) {
    return fallback;
  }

  const bounds = getPrimaryUtcDayBounds(dateRange);
  const days = getInclusiveUtcCalendarDayCount(
    bounds.startDate,
    bounds.endDate,
  );
  if (days < 1) return fallback;

  // Matching day of week shifts back by whole weeks, so only a whole-week
  // window still compares with the window right before it.
  if (getComparisonShiftDays(mode, days) !== days) {
    if (days === 1) return same("vs same day last week");
    if (days < 7) return same("vs same period last week");
    return fallback;
  }

  const months = getWindowMonths(dateRange);
  if (months !== null) return priorWindowText(months, "month");
  return days >= 14 && days % 7 === 0
    ? priorWindowText(days / 7, "week")
    : priorWindowText(days, "day");
}
