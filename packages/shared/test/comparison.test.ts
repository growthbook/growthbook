import type {
  ExplorationConfig,
  ExplorationDateRange,
  ProductAnalyticsExploration,
  ProductAnalyticsResultRow,
} from "shared/validators";
import { comparisonMode, dateRangePredefined } from "shared/validators";
import {
  buildAlignedComparisonRowLookup,
  buildComparisonDateRange,
  buildComparisonDateRangeForMode,
  buildComparisonExplorationConfig,
  buildFixedSpanComparisonOptions,
  buildFixedSpanRangeEndingBeforeAnchor,
  buildFixedSpanRangeStartingAtAnchor,
  calculateProductAnalyticsDateRange,
  comparisonModeOverlapsPrimary,
  computeExplorationComparisonPayload,
  createComparisonAlignmentResolver,
  densifyComparisonExplorationTimeseries,
  densifyTimeseriesRows,
  getExplorationRenderOpts,
  enumerateProductAnalyticsDateBuckets,
  explorerDimensionDateToUtcYyyyMmDd,
  extendDateBucketsForward,
  getComparisonAlignmentStrategy,
  getComparisonShiftDays,
  getDateGranularity,
  getInclusiveUtcCalendarDayCount,
  getOverlappingComparisonModes,
  isPositiveLookbackValue,
  isRollingDateRange,
  isUtcYyyyMmDdWithinInclusiveRange,
  productAnalyticsDateDimensionBucketMergeKey,
  resolveBlockComparison,
  resolveComparisonMode,
  resolveComparisonPreviousTimeFrame,
  resolveLegacyExplorerComparisonMode,
} from "shared/enterprise";
import type { FactMetricInterface } from "shared/types/fact-table";

const meanMetric = {
  id: "m1",
  organization: "o",
  datasource: "ds",
  managedBy: "",
  name: "Mean",
  description: "",
  tags: [],
  projects: [],
  owner: "",
  dateCreated: new Date(),
  dateUpdated: new Date(),
  metricType: "mean",
  inverse: false,
  numerator: {
    factTableId: "ft",
    column: "c",
    aggregation: "sum",
    rowFilters: [],
  },
  denominator: null,
} as unknown as FactMetricInterface;

const ratioMetric = {
  ...meanMetric,
  name: "Ratio",
  metricType: "ratio",
  denominator: {
    factTableId: "ft",
    column: "d",
    aggregation: "sum",
    rowFilters: [],
  },
} as unknown as FactMetricInterface;

const getFactMetricById = (id: string) => (id === "m1" ? meanMetric : null);

const customRange = (
  startDate: string,
  endDate: string,
): ExplorationDateRange => ({
  predefined: "customDateRange",
  lookbackValue: null,
  lookbackUnit: null,
  startDate,
  endDate,
});

const utcWeekday = (yyyyMmDd: string) =>
  new Date(`${yyyyMmDd}T00:00:00.000Z`).getUTCDay();

describe("buildComparisonDateRange", () => {
  afterEach(() => {
    jest.useRealTimers();
  });

  it("shifts last7Days to the contiguous prior window", () => {
    jest.useFakeTimers({ doNotFake: ["nextTick", "setImmediate"] });
    jest.setSystemTime(new Date("2024-06-15T12:00:00.000Z"));

    const out = buildComparisonDateRange({
      predefined: "last7Days",
      lookbackValue: null,
      lookbackUnit: null,
      startDate: null,
      endDate: null,
    });

    expect(out.predefined).toBe("customDateRange");
    // Primary is 2024-06-09 → 2024-06-15 (7 inclusive UTC days).
    expect(out.startDate).toBe("2024-06-02");
    expect(out.endDate).toBe("2024-06-08");
  });

  it("shifts last30Days to the contiguous prior window", () => {
    jest.useFakeTimers({ doNotFake: ["nextTick", "setImmediate"] });
    jest.setSystemTime(new Date("2024-06-15T12:00:00.000Z"));

    const out = buildComparisonDateRange({
      predefined: "last30Days",
      lookbackValue: null,
      lookbackUnit: null,
      startDate: null,
      endDate: null,
    });

    expect(out.predefined).toBe("customDateRange");
    // Primary is 2024-05-17 → 2024-06-15 (30 inclusive UTC days).
    expect(out.startDate).toBe("2024-04-17");
    expect(out.endDate).toBe("2024-05-16");
  });

  it("shifts custom lookback by one span", () => {
    jest.useFakeTimers({ doNotFake: ["nextTick", "setImmediate"] });
    jest.setSystemTime(new Date("2024-06-15T12:00:00.000Z"));

    const out = buildComparisonDateRange({
      predefined: "customLookback",
      lookbackValue: 90,
      lookbackUnit: "day",
      startDate: null,
      endDate: null,
    });

    expect(out.predefined).toBe("customDateRange");
    // Primary is 2024-03-18 → 2024-06-15 (90 inclusive UTC days).
    expect(out.startDate).toBe("2023-12-19");
    expect(out.endDate).toBe("2024-03-17");
    expect(out.lookbackValue).toBe(90);
    expect(out.lookbackUnit).toBe("day");
  });

  it("maps today to previous UTC calendar day", () => {
    jest.useFakeTimers({ doNotFake: ["nextTick", "setImmediate"] });
    jest.setSystemTime(new Date("2024-06-15T12:00:00.000Z"));

    const out = buildComparisonDateRange({
      predefined: "today",
      lookbackValue: null,
      lookbackUnit: null,
      startDate: null,
      endDate: null,
    });

    expect(out.predefined).toBe("customDateRange");
    expect(out.startDate).toBe("2024-06-14");
    expect(out.endDate).toBe("2024-06-14");
  });

  it("maps customDateRange to the contiguous prior window (equal inclusive UTC days)", () => {
    const dr: ExplorationConfig["dateRange"] = {
      predefined: "customDateRange",
      lookbackValue: null,
      lookbackUnit: null,
      startDate: "2026-01-01",
      endDate: "2026-02-01",
    };

    const out = buildComparisonDateRange(dr);

    expect(out.predefined).toBe("customDateRange");
    expect(out.startDate).toBe("2025-11-30");
    expect(out.endDate).toBe("2025-12-31");
  });

  it("uses abutting prior range for customDateRange (Feb 1–5 → Jan 27–31)", () => {
    const dr: ExplorationConfig["dateRange"] = {
      predefined: "customDateRange",
      lookbackValue: null,
      lookbackUnit: null,
      startDate: "2026-02-01",
      endDate: "2026-02-05",
    };

    const out = buildComparisonDateRange(dr);

    expect(out.startDate).toBe("2026-01-27");
    expect(out.endDate).toBe("2026-01-31");
  });

  it("preserves lookback from customDateRange when using contiguous prior window", () => {
    const dr: ExplorationConfig["dateRange"] = {
      predefined: "customDateRange",
      lookbackValue: 30,
      lookbackUnit: "day",
      startDate: "2026-05-13",
      endDate: "2026-05-22",
    };

    const out = buildComparisonDateRange(dr);

    expect(out.predefined).toBe("customDateRange");
    expect(out.lookbackValue).toBe(30);
    expect(out.lookbackUnit).toBe("day");
    expect(out.startDate).toBe("2026-05-03");
    expect(out.endDate).toBe("2026-05-12");
  });
});

describe("resolveComparisonPreviousTimeFrame", () => {
  afterEach(() => {
    jest.useRealTimers();
  });

  const predefined: ExplorationDateRange = {
    predefined: "last7Days",
    lookbackValue: null,
    lookbackUnit: null,
    startDate: null,
    endDate: null,
  };

  it("derives (and rolls) the previous window for predefined ranges", () => {
    jest.useFakeTimers({ doNotFake: ["nextTick", "setImmediate"] });
    jest.setSystemTime(new Date("2024-06-15T12:00:00.000Z"));
    const out = resolveComparisonPreviousTimeFrame(predefined, {});
    expect(out.startDate).toBe("2024-06-02");
    expect(out.endDate).toBe("2024-06-08");

    // A day later the derived window has rolled forward.
    jest.setSystemTime(new Date("2024-06-16T12:00:00.000Z"));
    const next = resolveComparisonPreviousTimeFrame(predefined, {});
    expect(next.startDate).toBe("2024-06-03");
    expect(next.endDate).toBe("2024-06-09");
  });

  it("uses an explicit previousTimeFrame as-is (fixed window)", () => {
    jest.useFakeTimers({ doNotFake: ["nextTick", "setImmediate"] });
    jest.setSystemTime(new Date("2024-06-15T12:00:00.000Z"));
    const fixed: ExplorationDateRange = {
      predefined: "customDateRange",
      lookbackValue: null,
      lookbackUnit: null,
      startDate: "2024-01-01",
      endDate: "2024-01-31",
    };
    const out = resolveComparisonPreviousTimeFrame(predefined, {
      previousTimeFrame: fixed,
    });
    expect(out).toEqual(fixed);
  });

  it("re-derives for a named mode even when a stale window is persisted", () => {
    jest.useFakeTimers({ doNotFake: ["nextTick", "setImmediate"] });
    jest.setSystemTime(new Date("2024-06-15T12:00:00.000Z"));
    const out = resolveComparisonPreviousTimeFrame(predefined, {
      mode: "previousPeriod",
      previousTimeFrame: customRange("2020-01-01", "2020-01-31"),
    });
    expect(out.startDate).toBe("2024-06-02");
    expect(out.endDate).toBe("2024-06-08");
  });

  it("derives (and rolls) a previousYear window", () => {
    jest.useFakeTimers({ doNotFake: ["nextTick", "setImmediate"] });
    jest.setSystemTime(new Date("2024-06-15T12:00:00.000Z"));
    const out = resolveComparisonPreviousTimeFrame(predefined, {
      mode: "previousYear",
    });
    expect(out.startDate).toBe("2023-06-09");
    expect(out.endDate).toBe("2023-06-15");
  });
});

describe("calculateProductAnalyticsDateRange presets", () => {
  const preset = (
    predefined: (typeof dateRangePredefined)[number],
  ): ExplorationDateRange => ({
    predefined,
    lookbackValue: null,
    lookbackUnit: null,
    startDate: null,
    endDate: null,
  });

  const utc = (d: Date) => d.toISOString();

  afterEach(() => {
    jest.useRealTimers();
  });

  beforeEach(() => {
    jest.useFakeTimers({ doNotFake: ["nextTick", "setImmediate"] });
    jest.setSystemTime(new Date("2024-06-15T12:00:00.000Z"));
  });

  it("bounds yesterday to a complete UTC day", () => {
    const out = calculateProductAnalyticsDateRange(preset("yesterday"));
    expect(utc(out.startDate)).toBe("2024-06-14T00:00:00.000Z");
    expect(utc(out.endDate)).toBe("2024-06-14T23:59:59.999Z");
  });

  it("leaves today open-ended at now, unlike yesterday", () => {
    const out = calculateProductAnalyticsDateRange(preset("today"));
    expect(utc(out.startDate)).toBe("2024-06-15T00:00:00.000Z");
    expect(utc(out.endDate)).toBe("2024-06-15T12:00:00.000Z");
  });

  it("spans exactly twelve calendar months for last12Months", () => {
    const out = calculateProductAnalyticsDateRange(preset("last12Months"));
    // Inclusive of today, so it opens the day after the same day-of-month.
    expect(utc(out.startDate)).toBe("2023-06-16T00:00:00.000Z");
    expect(utc(out.endDate)).toBe("2024-06-15T12:00:00.000Z");
  });

  it("spans exactly N inclusive UTC days for the rolling day presets", () => {
    for (const [predefined, days] of [
      ["last7Days", 7],
      ["last30Days", 30],
      ["last90Days", 90],
    ] as const) {
      const out = calculateProductAnalyticsDateRange(preset(predefined));
      // Truncated to UTC midnight, or "past 7 days" touches 8 of them.
      expect(utc(out.startDate).slice(11)).toBe("00:00:00.000Z");
      expect(
        getInclusiveUtcCalendarDayCount(
          utc(out.startDate).slice(0, 10),
          utc(out.endDate).slice(0, 10),
        ),
      ).toBe(days);
    }
  });

  it("spans exactly N inclusive UTC days for day and week lookbacks", () => {
    const lookback = (
      lookbackValue: number,
      lookbackUnit: "day" | "week",
    ): ExplorationDateRange => ({
      predefined: "customLookback",
      lookbackValue,
      lookbackUnit,
      startDate: null,
      endDate: null,
    });

    for (const [dr, days] of [
      [lookback(1, "day"), 1],
      [lookback(14, "day"), 14],
      [lookback(2, "week"), 14],
    ] as const) {
      const out = calculateProductAnalyticsDateRange(dr);
      expect(
        getInclusiveUtcCalendarDayCount(
          utc(out.startDate).slice(0, 10),
          utc(out.endDate).slice(0, 10),
        ),
      ).toBe(days);
    }
  });

  it("keeps hour lookbacks on instants rather than whole UTC days", () => {
    const out = calculateProductAnalyticsDateRange({
      predefined: "customLookback",
      lookbackValue: 6,
      lookbackUnit: "hour",
      startDate: null,
      endDate: null,
    });
    expect(utc(out.startDate)).toBe("2024-06-15T06:00:00.000Z");
    expect(utc(out.endDate)).toBe("2024-06-15T12:00:00.000Z");
  });

  it("pins lastCalendarYear to the whole prior year", () => {
    const out = calculateProductAnalyticsDateRange(preset("lastCalendarYear"));
    expect(utc(out.startDate)).toBe("2023-01-01T00:00:00.000Z");
    expect(utc(out.endDate)).toBe("2023-12-31T23:59:59.999Z");
  });

  it("keeps lastCalendarYear fixed as the clock advances within the year", () => {
    const before = calculateProductAnalyticsDateRange(
      preset("lastCalendarYear"),
    );
    jest.setSystemTime(new Date("2024-11-30T09:00:00.000Z"));
    const after = calculateProductAnalyticsDateRange(
      preset("lastCalendarYear"),
    );
    expect(after).toEqual(before);
  });

  it("rolls lastCalendarYear when the year turns over", () => {
    jest.setSystemTime(new Date("2025-01-02T00:00:00.000Z"));
    const out = calculateProductAnalyticsDateRange(preset("lastCalendarYear"));
    expect(utc(out.startDate)).toBe("2024-01-01T00:00:00.000Z");
    expect(utc(out.endDate)).toBe("2024-12-31T23:59:59.999Z");
  });

  it("derives a comparison window for every new preset and mode", () => {
    for (const predefined of [
      "yesterday",
      "last12Months",
      "lastCalendarYear",
    ] as const) {
      for (const mode of comparisonMode) {
        if (mode === "custom") continue;
        const out = buildComparisonDateRangeForMode(preset(predefined), mode);
        expect(out.predefined).toBe("customDateRange");
        expect(out.startDate).toBeTruthy();
        expect(out.endDate).toBeTruthy();
        expect(
          getInclusiveUtcCalendarDayCount(
            out.startDate as string,
            out.endDate as string,
          ),
        ).toBeGreaterThan(0);
      }
    }
  });

  it("maps yesterday's previousPeriod to the day before", () => {
    const out = buildComparisonDateRangeForMode(
      preset("yesterday"),
      "previousPeriod",
    );
    expect(out.startDate).toBe("2024-06-13");
    expect(out.endDate).toBe("2024-06-13");
  });

  it("maps lastCalendarYear's previousPeriod to the year before it", () => {
    const out = buildComparisonDateRangeForMode(
      preset("lastCalendarYear"),
      "previousPeriod",
    );
    // 2023 spans 365 days, so the contiguous prior window ends 2022-12-31.
    expect(out.startDate).toBe("2022-01-01");
    expect(out.endDate).toBe("2022-12-31");
  });

  it("maps lastCalendarYear's previousYear to the same calendar year back", () => {
    const out = buildComparisonDateRangeForMode(
      preset("lastCalendarYear"),
      "previousYear",
    );
    expect(out.startDate).toBe("2022-01-01");
    expect(out.endDate).toBe("2022-12-31");
  });

  describe("customLookback with a non-positive value", () => {
    const lookback = (lookbackValue: number | null): ExplorationDateRange => ({
      predefined: "customLookback",
      lookbackValue,
      lookbackUnit: "day",
      startDate: null,
      endDate: null,
    });

    // The 30-day default: 30 inclusive UTC days ending today.
    const defaultStart = "2024-05-17T00:00:00.000Z";

    it("treats zero as absent rather than a zero-length window", () => {
      expect(
        utc(calculateProductAnalyticsDateRange(lookback(0)).startDate),
      ).toBe(defaultStart);
    });

    it("never resolves a start date after the end date", () => {
      // A negative value used to be subtracted verbatim, putting the start of
      // the window in the future.
      const out = calculateProductAnalyticsDateRange(lookback(-5));
      expect(out.startDate.getTime()).toBeLessThan(out.endDate.getTime());
      expect(utc(out.startDate)).toBe(defaultStart);
    });

    it("still honours a positive value", () => {
      expect(
        utc(calculateProductAnalyticsDateRange(lookback(5)).startDate),
      ).toBe("2024-06-11T00:00:00.000Z");
    });
  });

  describe("isRollingDateRange", () => {
    // Asserted against the resolved range rather than a hard-coded list, so
    // adding a preset without classifying it fails here. Callers cache a
    // rolling range by its length and a closed one by its bounds, so a preset
    // that silently changes sides starts serving the wrong cached rows.
    const endsAtNow = (dateRange: ExplorationDateRange) =>
      calculateProductAnalyticsDateRange(dateRange).endDate.getTime() ===
      Date.now();

    it("matches which presets resolve to an end of now", () => {
      for (const predefined of dateRangePredefined) {
        expect([predefined, isRollingDateRange(preset(predefined))]).toEqual([
          predefined,
          endsAtNow(preset(predefined)),
        ]);
      }
    });

    it("treats the closed presets as fixed", () => {
      expect(isRollingDateRange(preset("yesterday"))).toBe(false);
      expect(isRollingDateRange(preset("lastCalendarYear"))).toBe(false);
      expect(
        isRollingDateRange({
          predefined: "customDateRange",
          lookbackValue: null,
          lookbackUnit: null,
          startDate: "2024-01-01",
          endDate: "2024-01-31",
        }),
      ).toBe(false);
    });

    it("treats lookbacks and the open-ended presets as rolling", () => {
      expect(isRollingDateRange(preset("today"))).toBe(true);
      expect(isRollingDateRange(preset("last7Days"))).toBe(true);
      expect(
        isRollingDateRange({
          predefined: "customLookback",
          lookbackValue: 5,
          lookbackUnit: "day",
          startDate: null,
          endDate: null,
        }),
      ).toBe(true);
    });
  });
});

describe("isPositiveLookbackValue", () => {
  it("accepts only positive finite numbers", () => {
    expect(isPositiveLookbackValue(1)).toBe(true);
    expect(isPositiveLookbackValue(0.5)).toBe(true);
    expect(isPositiveLookbackValue(0)).toBe(false);
    expect(isPositiveLookbackValue(-1)).toBe(false);
    expect(isPositiveLookbackValue(NaN)).toBe(false);
    expect(isPositiveLookbackValue(Infinity)).toBe(false);
    expect(isPositiveLookbackValue(null)).toBe(false);
    expect(isPositiveLookbackValue(undefined)).toBe(false);
  });
});

describe("resolveComparisonMode", () => {
  it("defaults to previousPeriod when nothing is persisted", () => {
    expect(resolveComparisonMode({})).toBe("previousPeriod");
  });

  it("reads a legacy persisted window as a custom mode", () => {
    expect(
      resolveComparisonMode({
        previousTimeFrame: customRange("2024-01-01", "2024-01-31"),
      }),
    ).toBe("custom");
  });

  it("prefers an explicit mode over a persisted window", () => {
    expect(
      resolveComparisonMode({
        mode: "previousYear",
        previousTimeFrame: customRange("2024-01-01", "2024-01-31"),
      }),
    ).toBe("previousYear");
  });
});

describe("resolveLegacyExplorerComparisonMode", () => {
  it("treats a custom primary as a hand-picked window", () => {
    expect(
      resolveLegacyExplorerComparisonMode(
        customRange("2024-01-01", "2024-01-31"),
      ),
    ).toBe("custom");
  });

  it("treats rolling presets as previousPeriod", () => {
    for (const preset of ["today", "last7Days", "last30Days"] as const) {
      expect(
        resolveLegacyExplorerComparisonMode({
          predefined: preset,
          lookbackValue: null,
          lookbackUnit: null,
          startDate: null,
          endDate: null,
        }),
      ).toBe("previousPeriod");
    }
  });
});

describe("getComparisonShiftDays", () => {
  it("shifts previousPeriod by the primary's own span", () => {
    expect(getComparisonShiftDays("previousPeriod", 1)).toBe(1);
    expect(getComparisonShiftDays("previousPeriod", 7)).toBe(7);
    expect(getComparisonShiftDays("previousPeriod", 30)).toBe(30);
  });

  it("rounds the weekday-matching shift up to whole weeks", () => {
    expect(getComparisonShiftDays("previousPeriodMatchDayOfWeek", 7)).toBe(7);
    // Rounding down to 7 would land the previous end on the primary's start day.
    expect(getComparisonShiftDays("previousPeriodMatchDayOfWeek", 8)).toBe(14);
    expect(getComparisonShiftDays("previousPeriodMatchDayOfWeek", 30)).toBe(35);
    expect(getComparisonShiftDays("previousPeriodMatchDayOfWeek", 1)).toBe(7);
  });

  it("uses a fixed 52 weeks for the weekday-matching year mode", () => {
    for (const span of [1, 7, 8, 30]) {
      expect(getComparisonShiftDays("previousYearMatchDayOfWeek", span)).toBe(
        364,
      );
    }
  });
});

describe("buildComparisonDateRangeForMode", () => {
  afterEach(() => {
    jest.useRealTimers();
  });

  it("keeps a whole-week primary contiguous and weekday-aligned", () => {
    // Mon 2024-06-03 → Sun 2024-06-09.
    const out = buildComparisonDateRangeForMode(
      customRange("2024-06-03", "2024-06-09"),
      "previousPeriodMatchDayOfWeek",
    );
    expect(out.startDate).toBe("2024-05-27");
    expect(out.endDate).toBe("2024-06-02");
    expect(utcWeekday("2024-05-27")).toBe(utcWeekday("2024-06-03"));
  });

  it("prefers a gap over an overlap for a non-week-multiple primary", () => {
    const primary = customRange("2024-06-01", "2024-06-10");
    const out = buildComparisonDateRangeForMode(
      primary,
      "previousPeriodMatchDayOfWeek",
    );
    expect(out.startDate).toBe("2024-05-18");
    expect(out.endDate).toBe("2024-05-27");
    expect(utcWeekday("2024-05-18")).toBe(utcWeekday("2024-06-01"));
    // Equal length, same weekday, and strictly before the primary.
    expect(
      getInclusiveUtcCalendarDayCount(
        out.startDate as string,
        out.endDate as string,
      ),
    ).toBe(10);
    expect(out.endDate! < primary.startDate!).toBe(true);
  });

  it("weekday-aligns a rolling preset with no gap", () => {
    jest.useFakeTimers({ doNotFake: ["nextTick", "setImmediate"] });
    jest.setSystemTime(new Date("2024-06-15T12:00:00.000Z"));
    const out = buildComparisonDateRangeForMode(
      {
        predefined: "last7Days",
        lookbackValue: null,
        lookbackUnit: null,
        startDate: null,
        endDate: null,
      },
      "previousPeriodMatchDayOfWeek",
    );
    // last7Days touches exactly 7 UTC days, so the shift is 7 and the windows
    // abut instead of leaving a week-long hole. An 8-day span still shifts 14.
    expect(out.startDate).toBe("2024-06-02");
    expect(out.endDate).toBe("2024-06-08");
    expect(utcWeekday("2024-06-02")).toBe(utcWeekday("2024-06-09"));
  });

  it("maps previousYear to the same calendar dates", () => {
    const out = buildComparisonDateRangeForMode(
      customRange("2024-03-01", "2024-03-31"),
      "previousYear",
    );
    expect(out.startDate).toBe("2023-03-01");
    expect(out.endDate).toBe("2023-03-31");
  });

  it("clamps a leap day back to Feb 28, shortening the window by a day", () => {
    const out = buildComparisonDateRangeForMode(
      customRange("2024-02-01", "2024-02-29"),
      "previousYear",
    );
    expect(out.startDate).toBe("2023-02-01");
    expect(out.endDate).toBe("2023-02-28");
    expect(
      getInclusiveUtcCalendarDayCount(
        out.startDate as string,
        out.endDate as string,
      ),
    ).toBe(28);
    expect(getInclusiveUtcCalendarDayCount("2024-02-01", "2024-02-29")).toBe(
      29,
    );
  });

  it("clamps a single leap day primary", () => {
    const out = buildComparisonDateRangeForMode(
      customRange("2024-02-29", "2024-02-29"),
      "previousYear",
    );
    expect(out.startDate).toBe("2023-02-28");
    expect(out.endDate).toBe("2023-02-28");
  });

  it("overlaps the primary when previousYear spans more than a year", () => {
    // Documented trade-off: "same calendar dates" wins over avoiding overlap,
    // so callers disable this mode in the UI for long ranges.
    const primary = customRange("2023-01-01", "2024-02-04");
    const out = buildComparisonDateRangeForMode(primary, "previousYear");
    expect(out.startDate).toBe("2022-01-01");
    expect(out.endDate).toBe("2023-02-04");
    expect(out.endDate! >= primary.startDate!).toBe(true);
  });

  it("shifts previousYearMatchDayOfWeek exactly 52 weeks", () => {
    const out = buildComparisonDateRangeForMode(
      customRange("2024-06-03", "2024-06-09"),
      "previousYearMatchDayOfWeek",
    );
    expect(out.startDate).toBe("2023-06-05");
    expect(out.endDate).toBe("2023-06-11");
    expect(utcWeekday("2023-06-05")).toBe(utcWeekday("2024-06-03"));
  });

  it("keeps the 52-week shift exact across a leap boundary", () => {
    const out = buildComparisonDateRangeForMode(
      customRange("2024-03-04", "2024-03-10"),
      "previousYearMatchDayOfWeek",
    );
    expect(out.startDate).toBe("2023-03-06");
    expect(utcWeekday("2023-03-06")).toBe(utcWeekday("2024-03-04"));
    expect(
      (new Date("2024-03-04T00:00:00.000Z").getTime() -
        new Date("2023-03-06T00:00:00.000Z").getTime()) /
        86_400_000,
    ).toBe(364);
  });

  it("returns an explicit custom window verbatim", () => {
    const fixed = customRange("2020-05-01", "2020-05-31");
    expect(
      buildComparisonDateRangeForMode(
        customRange("2024-06-01", "2024-06-30"),
        "custom",
        fixed,
      ),
    ).toEqual(fixed);
  });

  it("falls back to previousPeriod for a custom mode with no window yet", () => {
    const out = buildComparisonDateRangeForMode(
      customRange("2024-06-01", "2024-06-10"),
      "custom",
      null,
    );
    expect(out.startDate).toBe("2024-05-22");
    expect(out.endDate).toBe("2024-05-31");
  });

  it("emits a fully-bounded customDateRange and preserves lookback for every derived mode", () => {
    jest.useFakeTimers({ doNotFake: ["nextTick", "setImmediate"] });
    jest.setSystemTime(new Date("2024-06-15T12:00:00.000Z"));
    const primary: ExplorationDateRange = {
      predefined: "customLookback",
      lookbackValue: 45,
      lookbackUnit: "day",
      startDate: null,
      endDate: null,
    };
    for (const mode of comparisonMode) {
      if (mode === "custom") continue;
      const out = buildComparisonDateRangeForMode(primary, mode);
      expect(out.predefined).toBe("customDateRange");
      expect(out.startDate).toBeTruthy();
      expect(out.endDate).toBeTruthy();
      expect(out.lookbackValue).toBe(45);
      expect(out.lookbackUnit).toBe("day");
    }
  });
});

describe("comparisonModeOverlapsPrimary", () => {
  it("reports no overlap for the day-delta modes at any span", () => {
    // They shift by at least their own span, so overlap is structural.
    for (const span of [1, 30, 365, 400, 1000]) {
      const primary = customRange(
        "2024-01-01",
        buildFixedSpanRangeStartingAtAnchor("2024-01-01", span).endDate,
      );
      expect(comparisonModeOverlapsPrimary(primary, "previousPeriod")).toBe(
        false,
      );
      expect(
        comparisonModeOverlapsPrimary(primary, "previousPeriodMatchDayOfWeek"),
      ).toBe(false);
    }
  });

  it("flags previousYearMatchDayOfWeek past its fixed 364-day shift", () => {
    // 364 days inclusive is the last span the 364-day shift clears.
    const exact = customRange(
      "2023-01-01",
      buildFixedSpanRangeStartingAtAnchor("2023-01-01", 364).endDate,
    );
    expect(
      comparisonModeOverlapsPrimary(exact, "previousYearMatchDayOfWeek"),
    ).toBe(false);

    const oneDayLonger = customRange(
      "2023-01-01",
      buildFixedSpanRangeStartingAtAnchor("2023-01-01", 365).endDate,
    );
    expect(
      comparisonModeOverlapsPrimary(oneDayLonger, "previousYearMatchDayOfWeek"),
    ).toBe(true);
  });

  it("flags previousYear only past a calendar year, leap year included", () => {
    expect(
      comparisonModeOverlapsPrimary(
        customRange("2023-06-01", "2024-05-31"),
        "previousYear",
      ),
    ).toBe(false);
    expect(
      comparisonModeOverlapsPrimary(
        customRange("2023-06-01", "2024-06-01"),
        "previousYear",
      ),
    ).toBe(true);
  });

  it("never flags custom, whose window is hand-picked", () => {
    expect(
      comparisonModeOverlapsPrimary(
        customRange("2024-01-01", "2025-12-31"),
        "custom",
      ),
    ).toBe(false);
  });
});

describe("getOverlappingComparisonModes", () => {
  it("returns nothing for a short range", () => {
    expect(
      getOverlappingComparisonModes(customRange("2024-06-01", "2024-06-30")),
    ).toEqual([]);
  });

  it("returns both year modes for a range spanning more than a year", () => {
    // Regression: only `previousYear` used to be guarded, so the weekday
    // variant stayed selectable and silently overlapped the primary.
    expect(
      getOverlappingComparisonModes(customRange("2023-01-01", "2024-06-30")),
    ).toEqual(["previousYear", "previousYearMatchDayOfWeek"]);
  });

  it("returns only the weekday year mode between 365 and a calendar year", () => {
    const primary = customRange(
      "2023-01-01",
      buildFixedSpanRangeStartingAtAnchor("2023-01-01", 365).endDate,
    );
    expect(getOverlappingComparisonModes(primary)).toEqual([
      "previousYearMatchDayOfWeek",
    ]);
  });

  it("agrees with the derived window for every mode", () => {
    const primary = customRange("2023-01-01", "2024-06-30");
    const overlapping = getOverlappingComparisonModes(primary);
    for (const mode of comparisonMode) {
      if (mode === "custom") continue;
      const out = buildComparisonDateRangeForMode(primary, mode);
      expect(overlapping.includes(mode)).toBe(
        out.endDate! >= primary.startDate!,
      );
    }
  });
});

describe("getComparisonAlignmentStrategy", () => {
  it("pairs only exact-calendar modes by calendar date", () => {
    expect(getComparisonAlignmentStrategy("previousYear")).toBe(
      "calendarYearOverYear",
    );
    expect(getComparisonAlignmentStrategy("custom")).toBe(
      "calendarYearOverYear",
    );
  });

  it("pairs shifted modes chronologically", () => {
    expect(getComparisonAlignmentStrategy("previousPeriod")).toBe(
      "chronological",
    );
    expect(getComparisonAlignmentStrategy("previousPeriodMatchDayOfWeek")).toBe(
      "chronological",
    );
    expect(getComparisonAlignmentStrategy("previousYearMatchDayOfWeek")).toBe(
      "chronological",
    );
  });

  it("covers every mode", () => {
    for (const mode of comparisonMode) {
      expect(getComparisonAlignmentStrategy(mode)).toBeDefined();
    }
  });
});

describe("resolveBlockComparison", () => {
  const enabled = { enabled: true };
  const disabled = { enabled: false };

  it("returns the block comparison when enabled", () => {
    expect(resolveBlockComparison({ comparison: enabled })).toEqual(enabled);
  });

  it("returns null when disabled or unset", () => {
    expect(resolveBlockComparison({ comparison: disabled })).toBeNull();
    expect(resolveBlockComparison({})).toBeNull();
  });

  it("lets a disabled dashboard-wide comparison switch the block off", () => {
    // Falling through from `{ enabled: false }` left tiles comparing.
    expect(
      resolveBlockComparison({ comparison: enabled }, { comparison: disabled }),
    ).toBeNull();
  });

  it("defers to the block when the dashboard has no setting at all", () => {
    expect(resolveBlockComparison({ comparison: enabled }, {})).toEqual(
      enabled,
    );
    expect(resolveBlockComparison({ comparison: enabled }, null)).toEqual(
      enabled,
    );
  });

  it("lets a dashboard-wide comparison override the block (forward-compat)", () => {
    const dashboardCmp = {
      enabled: true,
      previousTimeFrame: {
        predefined: "customDateRange" as const,
        lookbackValue: null,
        lookbackUnit: null,
        startDate: "2024-01-01",
        endDate: "2024-01-31",
      },
    };
    expect(
      resolveBlockComparison(
        { comparison: disabled },
        { comparison: dashboardCmp },
      ),
    ).toEqual(dashboardCmp);
  });
});

describe("fixed-span comparison options", () => {
  it("builds before/after options for anchor Apr 1 with 9-day primary span", () => {
    const n = getInclusiveUtcCalendarDayCount("2026-03-01", "2026-03-09");
    expect(n).toBe(9);

    const { before, after } = buildFixedSpanComparisonOptions("2026-04-01", n);

    expect(before).toEqual({ startDate: "2026-03-23", endDate: "2026-03-31" });
    expect(after).toEqual({ startDate: "2026-04-01", endDate: "2026-04-09" });
  });

  it("buildFixedSpanRangeEndingBeforeAnchor matches contiguous-prior shape", () => {
    expect(buildFixedSpanRangeEndingBeforeAnchor("2026-04-01", 9)).toEqual({
      startDate: "2026-03-23",
      endDate: "2026-03-31",
    });
  });

  it("buildFixedSpanRangeStartingAtAnchor spans forward from anchor", () => {
    expect(buildFixedSpanRangeStartingAtAnchor("2026-04-01", 9)).toEqual({
      startDate: "2026-04-01",
      endDate: "2026-04-09",
    });
  });

  it("isUtcYyyyMmDdWithinInclusiveRange uses inclusive UTC bounds", () => {
    expect(
      isUtcYyyyMmDdWithinInclusiveRange(
        "2026-04-05",
        "2026-04-01",
        "2026-04-09",
      ),
    ).toBe(true);
    expect(
      isUtcYyyyMmDdWithinInclusiveRange(
        "2026-03-31",
        "2026-04-01",
        "2026-04-09",
      ),
    ).toBe(false);
  });
});

describe("explorerDimensionDateToUtcYyyyMmDd", () => {
  it("normalizes date-only and ISO-with-time to the same UTC calendar day", () => {
    expect(explorerDimensionDateToUtcYyyyMmDd("2024-06-01")).toBe(
      explorerDimensionDateToUtcYyyyMmDd("2024-06-01T18:30:00.000Z"),
    );
  });
});

describe("buildAlignedComparisonRowLookup", () => {
  const row = (
    dims: (string | null)[],
    n: number,
  ): ProductAnalyticsResultRow => ({
    dimensions: dims,
    values: [
      {
        metricId: "m1",
        numerator: n,
        denominator: null,
      },
    ],
  });

  it("pairs sparse primary rows to YoY comparison buckets when present", () => {
    const primary: ProductAnalyticsResultRow[] = [
      row(["2024-01-05"], 10),
      row(["2024-01-07"], 20),
    ];
    const comparison: ProductAnalyticsResultRow[] = [
      row(["2023-01-01T00:00:00.000Z"], 1),
      row(["2023-01-05T00:00:00.000Z"], 99),
      row(["2023-01-07T00:00:00.000Z"], 88),
    ];
    const lookup = buildAlignedComparisonRowLookup(
      primary,
      comparison,
      true,
      "calendarYearOverYear",
      primary.map((r) => String(r.dimensions[0])),
    );
    expect(lookup(["2024-01-05"])?.values[0]?.numerator).toBe(99);
    expect(lookup(["2024-01-07"])?.values[0]?.numerator).toBe(88);
  });

  it("falls back to chronological rank when YoY calendar bucket is missing", () => {
    const primary: ProductAnalyticsResultRow[] = [
      row(["2024-01-05"], 10),
      row(["2024-01-06"], 20),
    ];
    const comparison: ProductAnalyticsResultRow[] = [
      row(["2024-01-01"], 100),
      row(["2024-01-02"], 200),
    ];
    const lookup = buildAlignedComparisonRowLookup(
      primary,
      comparison,
      true,
      "calendarYearOverYear",
      primary.map((r) => String(r.dimensions[0])),
    );
    expect(lookup(["2024-01-05"])?.values[0]?.numerator).toBe(100);
    expect(lookup(["2024-01-06"])?.values[0]?.numerator).toBe(200);
  });

  it("ranks against every current bucket when one has no row", () => {
    // Sep 2 had no Population members, so it has no row.
    const primary = [row(["2026-09-01"], 10), row(["2026-09-03"], 30)];
    const comparison = [
      row(["2026-08-29"], 1),
      row(["2026-08-30"], 2),
      row(["2026-08-31"], 3),
    ];
    const lookup = buildAlignedComparisonRowLookup(
      primary,
      comparison,
      true,
      "chronological",
      ["2026-09-01", "2026-09-02T00:00:00.000Z", "2026-09-03"],
    );
    expect(lookup(["2026-09-01"])?.values[0]?.numerator).toBe(1);
    expect(lookup(["2026-09-03"])?.values[0]?.numerator).toBe(3);
  });

  it("pairs breakdown rows by the full dimension tuple, not just the date", () => {
    const primary: ProductAnalyticsResultRow[] = [
      row(["2024-01-01", "Chrome"], 10),
      row(["2024-01-01", "Safari"], 20),
    ];
    const comparison: ProductAnalyticsResultRow[] = [
      row(["2023-01-01T00:00:00.000Z", "Chrome"], 100),
      row(["2023-01-01T00:00:00.000Z", "Safari"], 200),
    ];
    const lookup = buildAlignedComparisonRowLookup(
      primary,
      comparison,
      true,
      "calendarYearOverYear",
      primary.map((r) => String(r.dimensions[0])),
    );
    expect(lookup(["2024-01-01", "Chrome"])?.values[0]?.numerator).toBe(100);
    expect(lookup(["2024-01-01", "Safari"])?.values[0]?.numerator).toBe(200);
  });

  it("keys non-date breakdowns by the full dimension tuple", () => {
    const primary: ProductAnalyticsResultRow[] = [
      row(["US", "Chrome"], 1),
      row(["US", "Safari"], 2),
    ];
    const comparison: ProductAnalyticsResultRow[] = [
      row(["US", "Chrome"], 10),
      row(["US", "Safari"], 20),
    ];
    const lookup = buildAlignedComparisonRowLookup(
      primary,
      comparison,
      false,
      "calendarYearOverYear",
      primary.map((r) => String(r.dimensions[0])),
    );
    expect(lookup(["US", "Chrome"])?.values[0]?.numerator).toBe(10);
    expect(lookup(["US", "Safari"])?.values[0]?.numerator).toBe(20);
  });
});

describe("createComparisonAlignmentResolver", () => {
  it("returns undefined when current key is unknown to the rank map", () => {
    const resolver = createComparisonAlignmentResolver(
      ["2024-01-01"],
      ["2023-01-01"],
      true,
    );
    expect(resolver("2099-12-31")).toBeUndefined();
  });

  // A 364-day shift lands the calendar-year probe *inside* the comparison
  // window but on the wrong bucket, which is why the strategy is mode-derived
  // rather than always calendar-first.
  const shiftedPrimary = ["2024-06-13", "2024-06-14", "2024-06-15"];
  const shiftedComparison = ["2023-06-15", "2023-06-16", "2023-06-17"];

  it("pairs a 52-week-shifted window by rank under chronological", () => {
    const resolver = createComparisonAlignmentResolver(
      shiftedPrimary,
      shiftedComparison,
      true,
      "chronological",
    );
    expect(resolver("2024-06-13")).toBe("2023-06-15");
    expect(resolver("2024-06-14")).toBe("2023-06-16");
    expect(resolver("2024-06-15")).toBe("2023-06-17");
  });

  it("mispairs a 52-week-shifted window under calendarYearOverYear", () => {
    const resolver = createComparisonAlignmentResolver(
      shiftedPrimary,
      shiftedComparison,
      true,
      "calendarYearOverYear",
    );
    // 2023-06-15 is in-window, so the calendar probe wins and silently skews
    // the last bucket by two days.
    expect(resolver("2024-06-15")).toBe("2023-06-15");
  });

  it("maps Feb 28 and Feb 29 to the same previousYear bucket", () => {
    const resolver = createComparisonAlignmentResolver(
      ["2024-02-28", "2024-02-29"],
      ["2023-02-27", "2023-02-28"],
      true,
      "calendarYearOverYear",
    );
    expect(resolver("2024-02-28")).toBe("2023-02-28");
    expect(resolver("2024-02-29")).toBe("2023-02-28");
  });

  // Only a `custom` comparison can differ in length from the primary; the
  // derived modes are equal-length by construction (bar the leap-day clamp).
  describe("unequal-length windows", () => {
    const sevenDays = [
      "2026-07-01",
      "2026-07-02",
      "2026-07-03",
      "2026-07-04",
      "2026-07-05",
      "2026-07-06",
      "2026-07-07",
    ];
    const fiveDays = [
      "2026-06-01",
      "2026-06-02",
      "2026-06-03",
      "2026-06-04",
      "2026-06-05",
    ];

    it("pairs a shorter comparison from the start and leaves the tail unmatched", () => {
      const resolver = createComparisonAlignmentResolver(
        sevenDays,
        fiveDays,
        true,
        "chronological",
      );
      expect(resolver("2026-07-01")).toBe("2026-06-01");
      expect(resolver("2026-07-05")).toBe("2026-06-05");
      // Nothing left to pair with — the last two current days have no counterpart.
      expect(resolver("2026-07-06")).toBeUndefined();
      expect(resolver("2026-07-07")).toBeUndefined();
    });

    it("ignores the surplus tail of a longer comparison", () => {
      const resolver = createComparisonAlignmentResolver(
        fiveDays,
        sevenDays,
        true,
        "chronological",
      );
      expect(resolver("2026-06-01")).toBe("2026-07-01");
      expect(resolver("2026-06-05")).toBe("2026-07-05");
      // 2026-07-06 and -07 are simply never returned.
      const paired = fiveDays.map((d) => resolver(d));
      expect(paired).not.toContain("2026-07-06");
      expect(paired).not.toContain("2026-07-07");
    });

    it("aligns the same way under the calendar strategy when no YoY match exists", () => {
      const resolver = createComparisonAlignmentResolver(
        sevenDays,
        fiveDays,
        true,
        "calendarYearOverYear",
      );
      expect(resolver("2026-07-01")).toBe("2026-06-01");
      expect(resolver("2026-07-06")).toBeUndefined();
    });
  });
});

describe("buildComparisonExplorationConfig", () => {
  const dateConfig = (
    dateGranularity: "auto" | "week",
    dateRange: ExplorationDateRange,
  ): ExplorationConfig => ({
    type: "metric",
    datasource: "ds",
    dimensions: [{ dimensionType: "date", column: "d", dateGranularity }],
    chartType: "line",
    dateRange,
    dataset: { type: "metric", values: [] },
  });

  // 64 inclusive days resolves to "month"; the leap-shortened 63-day previous
  // window resolves to "day" on its own.
  const primaryRange = customRange("2024-01-01", "2024-03-04");
  const previousYearRange = customRange("2023-01-01", "2023-03-04");

  it("pins an auto granularity to the primary's resolved value", () => {
    expect(
      getDateGranularity(
        "auto",
        calculateProductAnalyticsDateRange(previousYearRange),
      ),
    ).toBe("day");

    const out = buildComparisonExplorationConfig(
      dateConfig("auto", primaryRange),
      previousYearRange,
    );
    expect(out.dimensions[0]).toMatchObject({ dateGranularity: "month" });
    expect(out.dateRange).toEqual(previousYearRange);
  });

  it("keeps an explicit granularity that fits the primary window", () => {
    const out = buildComparisonExplorationConfig(
      dateConfig("week", primaryRange),
      previousYearRange,
    );
    expect(out.dimensions[0]).toMatchObject({ dateGranularity: "week" });
  });

  it("pins an explicit granularity the primary window is too long for", () => {
    // `day` is honoured only up to 94 days, so a 95-day primary resolves to
    // `month` while its 94-day previousYear leg resolves to `day`.
    const wide = customRange("2024-01-01", "2024-04-04");
    const widePreviousYear = customRange("2023-01-01", "2023-04-04");
    expect(
      getDateGranularity("day", calculateProductAnalyticsDateRange(wide)),
    ).toBe("month");
    expect(
      getDateGranularity(
        "day",
        calculateProductAnalyticsDateRange(widePreviousYear),
      ),
    ).toBe("day");

    const withDay: ExplorationConfig = {
      ...dateConfig("auto", wide),
      dimensions: [
        { dimensionType: "date", column: "d", dateGranularity: "day" },
      ],
    };
    expect(
      buildComparisonExplorationConfig(withDay, widePreviousYear).dimensions[0],
    ).toMatchObject({ dateGranularity: "month" });
  });

  it("only swaps the date range when the first dimension is not a date", () => {
    const config: ExplorationConfig = {
      type: "metric",
      datasource: "ds",
      dimensions: [
        { dimensionType: "dynamic", column: "browser", maxValues: 5 },
      ],
      chartType: "bar",
      dateRange: primaryRange,
      dataset: { type: "metric", values: [] },
    };
    const out = buildComparisonExplorationConfig(config, previousYearRange);
    expect(out.dimensions).toEqual(config.dimensions);
    expect(out.dateRange).toEqual(previousYearRange);
  });
});

describe("enumerateProductAnalyticsDateBuckets", () => {
  it("emits one ISO string per day inclusive", () => {
    const rangeStart = new Date(Date.UTC(2024, 0, 1));
    const rangeEnd = new Date(Date.UTC(2024, 0, 3, 23, 59, 59, 999));
    const buckets = enumerateProductAnalyticsDateBuckets({
      resolvedGranularity: "day",
      rangeStart,
      rangeEnd,
    });
    expect(buckets).toHaveLength(3);
    expect(buckets[0]).toBe("2024-01-01T00:00:00.000Z");
    expect(buckets[2]).toBe("2024-01-03T00:00:00.000Z");
  });

  it("emits Monday-truncated weeks inclusive of range end", () => {
    const rangeStart = new Date(Date.UTC(2024, 0, 1));
    const rangeEnd = new Date(Date.UTC(2024, 0, 14, 23, 59, 59, 999));
    const buckets = enumerateProductAnalyticsDateBuckets({
      resolvedGranularity: "week",
      rangeStart,
      rangeEnd,
    });
    expect(buckets).toHaveLength(2);
    expect(buckets[0]).toBe("2024-01-01T00:00:00.000Z");
    expect(buckets[1]).toBe("2024-01-08T00:00:00.000Z");
  });
});

describe("extendDateBucketsForward", () => {
  it("continues a daily cadence", () => {
    expect(
      extendDateBucketsForward({
        resolvedGranularity: "day",
        afterIso: "2026-07-05T00:00:00.000Z",
        count: 2,
      }),
    ).toEqual(["2026-07-06T00:00:00.000Z", "2026-07-07T00:00:00.000Z"]);
  });

  it("continues a weekly cadence on Monday boundaries", () => {
    expect(
      extendDateBucketsForward({
        resolvedGranularity: "week",
        afterIso: "2026-07-06T00:00:00.000Z",
        count: 2,
      }),
    ).toEqual(["2026-07-13T00:00:00.000Z", "2026-07-20T00:00:00.000Z"]);
  });

  it("continues a monthly cadence across a year boundary", () => {
    expect(
      extendDateBucketsForward({
        resolvedGranularity: "month",
        afterIso: "2026-11-01T00:00:00.000Z",
        count: 3,
      }),
    ).toEqual([
      "2026-12-01T00:00:00.000Z",
      "2027-01-01T00:00:00.000Z",
      "2027-02-01T00:00:00.000Z",
    ]);
  });

  it("returns nothing for a non-positive count", () => {
    const args = {
      resolvedGranularity: "day" as const,
      afterIso: "2026-07-05T00:00:00.000Z",
    };
    expect(extendDateBucketsForward({ ...args, count: 0 })).toEqual([]);
    expect(extendDateBucketsForward({ ...args, count: -3 })).toEqual([]);
  });
});

describe("productAnalyticsDateDimensionBucketMergeKey", () => {
  it("puts a bucket a session time zone moved off UTC in its own bucket", () => {
    const day = "day" as const;
    // Europe/Berlin's Jan 3 starts at Jan 2 23:00Z; Los Angeles's at 08:00Z.
    expect(
      productAnalyticsDateDimensionBucketMergeKey(
        "2024-01-02T23:00:00.000Z",
        day,
      ),
    ).toBe(productAnalyticsDateDimensionBucketMergeKey("2024-01-03", day));
    expect(
      productAnalyticsDateDimensionBucketMergeKey(
        "2024-01-03T08:00:00.000Z",
        day,
      ),
    ).toBe(productAnalyticsDateDimensionBucketMergeKey("2024-01-03", day));
    // India's hours start at :30.
    expect(
      productAnalyticsDateDimensionBucketMergeKey(
        "2024-01-03T04:30:00.000Z",
        "hour",
      ),
    ).toBe(Date.UTC(2024, 0, 3, 4));
    // Monday weeks and months, a few hours either side.
    expect(
      productAnalyticsDateDimensionBucketMergeKey(
        "2024-01-14T23:00:00.000Z",
        "week",
      ),
    ).toBe(Date.UTC(2024, 0, 15));
    expect(
      productAnalyticsDateDimensionBucketMergeKey(
        "2024-02-01T05:00:00.000Z",
        "month",
      ),
    ).toBe(Date.UTC(2024, 1, 1));
    // With the result's offset taken off, UTC+13's day keys by its own date.
    expect(
      productAnalyticsDateDimensionBucketMergeKey(
        "2024-01-02T11:00:00.000Z",
        day,
        -13 * 60 * 60 * 1000,
      ),
    ).toBe(Date.UTC(2024, 0, 3));
  });

  it("reads zoneless warehouse buckets as UTC, whatever the runtime's zone", () => {
    expect(
      productAnalyticsDateDimensionBucketMergeKey("2024-01-03 00:00:00", "day"),
    ).toBe(Date.UTC(2024, 0, 3));
    expect(
      productAnalyticsDateDimensionBucketMergeKey(
        "2024-01-03 07:00:00",
        "hour",
      ),
    ).toBe(Date.UTC(2024, 0, 3, 7));
  });
});

describe("densifyComparisonExplorationTimeseries", () => {
  const baseConfig: ExplorationConfig = {
    type: "metric",
    datasource: "ds",
    dimensions: [
      { dimensionType: "date", column: "d", dateGranularity: "day" },
    ],
    chartType: "line",
    dateRange: {
      predefined: "customDateRange",
      startDate: "2024-01-01",
      endDate: "2024-01-07",
    },
    dataset: {
      type: "metric",
      values: [
        {
          type: "metric",
          name: "A",
          metricId: "m1",
          unit: null,
          denominatorUnit: null,
          rowFilters: [],
        },
      ],
    },
    showAs: "total",
  };
  // m1 is a mean metric shown as a total, so an empty bucket is 0.
  const totals = getExplorationRenderOpts(baseConfig, getFactMetricById);

  const prevFrame: ExplorationDateRange = {
    predefined: "customDateRange",
    startDate: "2023-01-01",
    endDate: "2023-01-07",
  };

  const shellExploration = (
    rows: ProductAnalyticsExploration["result"]["rows"],
    run: Partial<
      Pick<ProductAnalyticsExploration, "dateStart" | "dateEnd" | "runStarted">
    > = {},
  ): ProductAnalyticsExploration => ({
    id: "cmp",
    organization: "o",
    dateCreated: new Date(),
    dateUpdated: new Date(),
    datasource: "ds",
    configHash: "h",
    valueHashes: [],
    config: baseConfig,
    result: { rows },
    dateStart: "2023-01-01T00:00:00.000Z",
    dateEnd: "2023-01-07T23:59:59.999Z",
    runStarted: null,
    status: "success",
    queries: [],
    ...run,
  });
  // The current period, as `baseConfig` ran over it.
  const currentRun = {
    dateStart: "2024-01-01T00:00:00.000Z",
    dateEnd: "2024-01-07T23:59:59.999Z",
  };

  describe("densifyTimeseriesRows", () => {
    const row = (date: string, numerator: number) => ({
      dimensions: [date],
      values: [{ metricId: "m1", numerator, denominator: null }],
    });
    const current = (
      rows: ProductAnalyticsExploration["result"]["rows"],
      run: Partial<Pick<ProductAnalyticsExploration, "runStarted">> = {},
    ) => shellExploration(rows, { ...currentRun, ...run });

    it("fills the whole date range around data in the middle", () => {
      const out = densifyTimeseriesRows(
        current([row("2024-01-03", 5), row("2024-01-04", 7)]),
        baseConfig,
        totals,
      );
      expect(out.map((r) => r.values?.[0]?.numerator)).toEqual([
        0, 0, 5, 7, 0, 0, 0,
      ]);
      // Rows the warehouse returned keep their own date strings.
      expect(out[2].dimensions[0]).toBe("2024-01-03");
      expect(out[0].dimensions[0]).toBe("2024-01-01T00:00:00.000Z");
    });

    it("fills without a Population applied", () => {
      expect(
        densifyTimeseriesRows(
          current([row("2024-01-07", 1)]),
          baseConfig,
          totals,
        ),
      ).toHaveLength(7);
    });

    it("stops at the bucket the run started in when the range ends later", () => {
      const out = densifyTimeseriesRows(
        current([row("2024-01-02", 1)], {
          runStarted: new Date(Date.UTC(2024, 0, 4, 12)),
        }),
        baseConfig,
        totals,
      );
      expect(out.map((r) => r.dimensions[0])).toEqual([
        "2024-01-01T00:00:00.000Z",
        "2024-01-02",
        "2024-01-03T00:00:00.000Z",
        "2024-01-04T00:00:00.000Z",
      ]);
    });

    it("keeps rows after the run started without filling around them", () => {
      const out = densifyTimeseriesRows(
        current([row("2024-01-02", 1), row("2024-01-06", 5)], {
          runStarted: new Date(Date.UTC(2024, 0, 4, 12)),
        }),
        baseConfig,
        totals,
      );
      expect(out.map((r) => r.dimensions[0])).toEqual([
        "2024-01-01T00:00:00.000Z",
        "2024-01-02",
        "2024-01-03T00:00:00.000Z",
        "2024-01-04T00:00:00.000Z",
        "2024-01-06",
      ]);
    });

    it("fills the window a saved result ran over, not one ending now", () => {
      // "Last 7 days" run on Jan 7 and viewed a week later: the window is
      // still Jan 1-7, so Jan 1 is kept and Jan 8-14 aren't drawn as 0.
      jest.useFakeTimers();
      jest.setSystemTime(new Date("2024-01-14T12:00:00.000Z"));
      try {
        const out = densifyTimeseriesRows(
          shellExploration([row("2024-01-01", 3), row("2024-01-03", 5)], {
            dateStart: "2024-01-01T00:00:00.000Z",
            dateEnd: "2024-01-07T12:00:00.000Z",
            runStarted: new Date("2024-01-07T12:00:00.000Z"),
          }),
          { ...baseConfig, dateRange: { predefined: "last7Days" } },
          totals,
        );
        expect(out.map((r) => r.values?.[0]?.numerator)).toEqual([
          3, 0, 5, 0, 0, 0, 0,
        ]);
        expect(out[6].dimensions[0]).toBe("2024-01-07T00:00:00.000Z");
      } finally {
        jest.useRealTimers();
      }
    });

    it("keeps rows from outside the window, in date order", () => {
      const out = densifyTimeseriesRows(
        current([row("2024-01-02", 1), row("2023-12-31", 9)]),
        baseConfig,
        totals,
      );
      expect(out).toHaveLength(8);
      expect(out[0].dimensions[0]).toBe("2023-12-31");
      expect(out[0].values?.[0]?.numerator).toBe(9);
    });

    it("keeps a session time zone's buckets in place, east of UTC", () => {
      // A warehouse truncating days in Europe/Berlin returns each day's start
      // as 23:00Z the day before.
      const out = densifyTimeseriesRows(
        current([
          row("2023-12-31T23:00:00.000Z", 4),
          row("2024-01-02T23:00:00.000Z", 6),
        ]),
        baseConfig,
        totals,
      );
      expect(out.map((r) => r.values?.[0]?.numerator)).toEqual([
        4, 0, 6, 0, 0, 0, 0,
      ]);
      // Filled days sit at the same offset as the warehouse's.
      expect(out.map((r) => r.dimensions[0])).toEqual([
        "2023-12-31T23:00:00.000Z",
        "2024-01-01T23:00:00.000Z",
        "2024-01-02T23:00:00.000Z",
        "2024-01-03T23:00:00.000Z",
        "2024-01-04T23:00:00.000Z",
        "2024-01-05T23:00:00.000Z",
        "2024-01-06T23:00:00.000Z",
      ]);
    });

    it("keeps a session time zone's buckets in place, west of UTC", () => {
      // America/Los_Angeles: each day starts at 08:00Z.
      const out = densifyTimeseriesRows(
        current([row("2024-01-03 08:00:00", 2)]),
        baseConfig,
        totals,
      );
      expect(out.map((r) => r.values?.[0]?.numerator)).toEqual([
        0, 0, 2, 0, 0, 0, 0,
      ]);
      expect(out[0].dimensions[0]).toBe("2024-01-01T08:00:00.000Z");
    });

    it("keeps buckets in place 13 hours east of UTC, with no day past the run", () => {
      // Pacific/Tongatapu: each day starts at 11:00Z the day before. The
      // window's UTC days hold most of local Jan 2-8.
      const rows = [
        row("2024-01-01T11:00:00.000Z", 4),
        row("2024-01-06T11:00:00.000Z", 6),
      ];
      const out = densifyTimeseriesRows(current(rows), baseConfig, totals);
      expect(out.map((r) => r.values?.[0]?.numerator)).toEqual([
        4, 0, 0, 0, 0, 6, 0,
      ]);
      expect(out.map((r) => r.dimensions[0])).toEqual([
        "2024-01-01T11:00:00.000Z",
        "2024-01-02T11:00:00.000Z",
        "2024-01-03T11:00:00.000Z",
        "2024-01-04T11:00:00.000Z",
        "2024-01-05T11:00:00.000Z",
        "2024-01-06T11:00:00.000Z",
        "2024-01-07T11:00:00.000Z",
      ]);
      // Run at 05:00Z on Jan 7, local Jan 8 hadn't started: no 0 for it.
      expect(
        densifyTimeseriesRows(
          current(rows, { runStarted: new Date("2024-01-07T05:00:00.000Z") }),
          baseConfig,
          totals,
        ).map((r) => r.dimensions[0]),
      ).not.toContain("2024-01-07T11:00:00.000Z");
    });

    it("keeps buckets in place 12 hours east of UTC", () => {
      // Pacific/Auckland in winter: each day starts at 12:00Z the day before.
      const out = densifyTimeseriesRows(
        current([
          row("2023-12-31T12:00:00.000Z", 3),
          row("2024-01-06T12:00:00.000Z", 5),
        ]),
        baseConfig,
        totals,
      );
      expect(out.map((r) => r.values?.[0]?.numerator)).toEqual([
        3, 0, 0, 0, 0, 0, 5,
      ]);
      expect(out[0].dimensions[0]).toBe("2023-12-31T12:00:00.000Z");
    });

    it("keeps each day once across a daylight saving change", () => {
      // Europe/Berlin moves from UTC+1 to UTC+2 on Mar 31.
      const out = densifyTimeseriesRows(
        shellExploration(
          [
            row("2024-03-27T23:00:00.000Z", 1),
            row("2024-03-31T22:00:00.000Z", 2),
          ],
          {
            dateStart: "2024-03-28T00:00:00.000Z",
            dateEnd: "2024-04-02T23:59:59.999Z",
          },
        ),
        {
          ...baseConfig,
          dateRange: {
            predefined: "customDateRange",
            startDate: "2024-03-28",
            endDate: "2024-04-02",
          },
        },
        totals,
      );
      expect(out.map((r) => r.values?.[0]?.numerator)).toEqual([
        1, 0, 0, 0, 2, 0,
      ]);
    });

    it("gives an average's empty buckets no value, and a count's 0", () => {
      const ratio = getExplorationRenderOpts(baseConfig, () => ratioMetric);
      const sparse = current([row("2024-01-02", 4)]);
      expect(
        densifyTimeseriesRows(sparse, baseConfig, ratio).map(
          (r) => r.values?.[0]?.numerator,
        ),
      ).toEqual([null, 4, null, null, null, null, null]);
      expect(
        densifyTimeseriesRows(sparse, baseConfig, totals).map(
          (r) => r.values?.[0]?.numerator,
        ),
      ).toEqual([0, 4, 0, 0, 0, 0, 0]);
    });

    it("leaves an average with no rows empty, but fills a count's", () => {
      const ratio = getExplorationRenderOpts(baseConfig, () => ratioMetric);
      expect(densifyTimeseriesRows(current([]), baseConfig, ratio)).toEqual([]);
      expect(
        densifyTimeseriesRows(current([]), baseConfig, totals),
      ).toHaveLength(7);
    });

    it("gives a percentile's empty buckets no value", () => {
      const quantileMetric = {
        ...meanMetric,
        name: "P90",
        metricType: "quantile",
        quantileSettings: { type: "event", quantile: 0.9, ignoreZeros: false },
      } as unknown as FactMetricInterface;
      const quantile = getExplorationRenderOpts(
        baseConfig,
        () => quantileMetric,
      );
      expect(
        densifyTimeseriesRows(
          current([row("2024-01-02", 4)]),
          baseConfig,
          quantile,
        ).map((r) => r.values?.[0]?.numerator),
      ).toEqual([null, 4, null, null, null, null, null]);
    });

    it("fills Monday weeks around the warehouse's own", () => {
      const weekly: ExplorationConfig = {
        ...baseConfig,
        dimensions: [
          { dimensionType: "date", column: "d", dateGranularity: "week" },
        ],
        dateRange: {
          predefined: "customDateRange",
          startDate: "2024-01-01",
          endDate: "2024-01-31",
        },
      };
      // 2024-01-15 is a Monday; every dialect's SQL starts weeks on Monday.
      const out = densifyTimeseriesRows(
        shellExploration([row("2024-01-15", 3)], {
          dateStart: "2024-01-01T00:00:00.000Z",
          dateEnd: "2024-01-31T23:59:59.999Z",
        }),
        weekly,
        totals,
      );
      expect(out.map((r) => r.dimensions[0])).toEqual([
        "2024-01-01T00:00:00.000Z",
        "2024-01-08T00:00:00.000Z",
        "2024-01-15",
        "2024-01-22T00:00:00.000Z",
        "2024-01-29T00:00:00.000Z",
      ]);
    });

    it("leaves results with more than one breakdown alone", () => {
      const threeDims: ExplorationConfig = {
        ...baseConfig,
        dimensions: [
          { dimensionType: "date", column: "d", dateGranularity: "day" },
          { dimensionType: "dynamic", column: "a", maxValues: 5 },
          { dimensionType: "dynamic", column: "b", maxValues: 5 },
        ],
      };
      expect(
        densifyTimeseriesRows(
          current([row("2024-01-02", 1)]),
          threeDims,
          totals,
        ),
      ).toHaveLength(1);
    });
  });

  it("fills an empty comparison with one zero row per day", () => {
    const out = densifyComparisonExplorationTimeseries({
      comparison: shellExploration([]),
      submittedConfig: baseConfig,
      previousTimeFrame: prevFrame,
      renderOpts: totals,
    });
    expect(out?.result.rows).toHaveLength(7);
    expect(out?.result.rows.every((r) => r.values[0]?.numerator === 0)).toBe(
      true,
    );
  });

  it("merges a sparse day with ISO date-only string into densified buckets", () => {
    const out = densifyComparisonExplorationTimeseries({
      comparison: shellExploration([
        {
          dimensions: ["2023-01-03"],
          values: [{ metricId: "m1", numerator: 42, denominator: null }],
        },
      ]),
      submittedConfig: baseConfig,
      previousTimeFrame: prevFrame,
      renderOpts: totals,
    });
    expect(out?.result.rows).toHaveLength(7);
    const jan3 = out?.result.rows.find(
      (r) =>
        productAnalyticsDateDimensionBucketMergeKey(
          r.dimensions[0] ?? "",
          "day",
        ) ===
        productAnalyticsDateDimensionBucketMergeKey(
          "2023-01-03T00:00:00.000Z",
          "day",
        ),
    );
    expect(jan3?.values[0]?.numerator).toBe(42);
    const zeros = out?.result.rows.filter((r) => r.values[0]?.numerator === 0);
    expect(zeros).toHaveLength(6);
  });

  it("merges a session time zone's day into the right bucket", () => {
    const out = densifyComparisonExplorationTimeseries({
      comparison: shellExploration([
        {
          // Jan 3 in Europe/Berlin.
          dimensions: ["2023-01-02T23:00:00.000Z"],
          values: [{ metricId: "m1", numerator: 77, denominator: null }],
        },
      ]),
      submittedConfig: baseConfig,
      previousTimeFrame: prevFrame,
      renderOpts: totals,
    });
    const jan3 = out?.result.rows.find(
      (r) =>
        productAnalyticsDateDimensionBucketMergeKey(
          r.dimensions[0] ?? "",
          "day",
        ) ===
        productAnalyticsDateDimensionBucketMergeKey(
          "2023-01-03T00:00:00.000Z",
          "day",
        ),
    );
    expect(jan3?.values[0]?.numerator).toBe(77);
  });

  it("densifies by week when dateGranularity is week", () => {
    const weekConfig: ExplorationConfig = {
      ...baseConfig,
      dimensions: [
        { dimensionType: "date", column: "d", dateGranularity: "week" },
      ],
    };
    const weekPrev: ExplorationDateRange = {
      predefined: "customDateRange",
      startDate: "2024-01-01",
      endDate: "2024-01-14",
    };
    const dr = calculateProductAnalyticsDateRange(weekPrev);
    const resolved = getDateGranularity("week", dr);
    expect(resolved).toBe("week");
    const expectedBuckets = enumerateProductAnalyticsDateBuckets({
      resolvedGranularity: "week",
      rangeStart: dr.startDate,
      rangeEnd: dr.endDate,
    });
    expect(expectedBuckets).toHaveLength(2);

    const out = densifyComparisonExplorationTimeseries({
      comparison: shellExploration([], {
        dateStart: dr.startDate.toISOString(),
        dateEnd: dr.endDate.toISOString(),
      }),
      submittedConfig: weekConfig,
      previousTimeFrame: weekPrev,
      renderOpts: totals,
    });
    expect(out?.result.rows).toHaveLength(2);
  });

  describe("grouped (date + 1 breakdown)", () => {
    const groupedConfig: ExplorationConfig = {
      ...baseConfig,
      dimensions: [
        { dimensionType: "date", column: "d", dateGranularity: "day" },
        { dimensionType: "dynamic", column: "browser", maxValues: 10 },
      ],
    };
    const shortPrev: ExplorationDateRange = {
      predefined: "customDateRange",
      startDate: "2023-01-01",
      endDate: "2023-01-03",
    };
    const shortRun = { dateEnd: "2023-01-03T23:59:59.999Z" };

    it("zero-fills every bucket × breakdown value when the previous period is empty", () => {
      const out = densifyComparisonExplorationTimeseries({
        comparison: shellExploration([], shortRun),
        submittedConfig: groupedConfig,
        previousTimeFrame: shortPrev,
        primaryRows: [
          {
            dimensions: ["2024-01-01", "Chrome"],
            values: [{ metricId: "m1", numerator: 5, denominator: null }],
          },
          {
            dimensions: ["2024-01-01", "Safari"],
            values: [{ metricId: "m1", numerator: 9, denominator: null }],
          },
        ],
        renderOpts: totals,
      });
      // 3 days × 2 breakdown values
      expect(out?.result.rows).toHaveLength(6);
      expect(out?.result.rows.every((r) => r.values[0]?.numerator === 0)).toBe(
        true,
      );
      // Both breakdown series are present.
      const browsers = new Set(out?.result.rows.map((r) => r.dimensions[1]));
      expect(browsers).toEqual(new Set(["Chrome", "Safari"]));
    });

    it("keeps existing breakdown rows and zero-fills the rest", () => {
      const out = densifyComparisonExplorationTimeseries({
        comparison: shellExploration(
          [
            {
              dimensions: ["2023-01-02", "Chrome"],
              values: [{ metricId: "m1", numerator: 42, denominator: null }],
            },
          ],
          shortRun,
        ),
        submittedConfig: groupedConfig,
        previousTimeFrame: shortPrev,
        primaryRows: [
          {
            dimensions: ["2024-01-01", "Chrome"],
            values: [{ metricId: "m1", numerator: 5, denominator: null }],
          },
          {
            dimensions: ["2024-01-01", "Safari"],
            values: [{ metricId: "m1", numerator: 9, denominator: null }],
          },
        ],
        renderOpts: totals,
      });
      expect(out?.result.rows).toHaveLength(6);
      const chromeJan2 = out?.result.rows.find(
        (r) =>
          r.dimensions[1] === "Chrome" &&
          productAnalyticsDateDimensionBucketMergeKey(
            r.dimensions[0] ?? "",
            "day",
          ) ===
            productAnalyticsDateDimensionBucketMergeKey(
              "2023-01-02T00:00:00.000Z",
              "day",
            ),
      );
      expect(chromeJan2?.values[0]?.numerator).toBe(42);
      const zeros = out?.result.rows.filter(
        (r) => r.values[0]?.numerator === 0,
      );
      expect(zeros).toHaveLength(5);
    });

    it("spells a bucket's date the same way for every breakdown", () => {
      const out = densifyComparisonExplorationTimeseries({
        comparison: shellExploration(
          [
            {
              dimensions: ["2023-01-02", "Chrome"],
              values: [{ metricId: "m1", numerator: 42, denominator: null }],
            },
          ],
          shortRun,
        ),
        submittedConfig: groupedConfig,
        previousTimeFrame: shortPrev,
        primaryRows: [
          {
            dimensions: ["2024-01-01", "Chrome"],
            values: [{ metricId: "m1", numerator: 5, denominator: null }],
          },
          {
            dimensions: ["2024-01-01", "Safari"],
            values: [{ metricId: "m1", numerator: 9, denominator: null }],
          },
        ],
        renderOpts: totals,
      });
      // The chart keys points by the raw string, so a filled Safari row on the
      // 2nd must match Chrome's warehouse row.
      const jan2 = out?.result.rows.filter((r) =>
        String(r.dimensions[0]).startsWith("2023-01-02"),
      );
      expect(jan2?.map((r) => r.dimensions)).toEqual([
        ["2023-01-02", "Chrome"],
        ["2023-01-02", "Safari"],
      ]);
    });

    it("includes comparison-only breakdown values not present in the primary", () => {
      const out = densifyComparisonExplorationTimeseries({
        comparison: shellExploration(
          [
            {
              dimensions: ["2023-01-01", "Firefox"],
              values: [{ metricId: "m1", numerator: 3, denominator: null }],
            },
          ],
          shortRun,
        ),
        submittedConfig: groupedConfig,
        previousTimeFrame: shortPrev,
        primaryRows: [
          {
            dimensions: ["2024-01-01", "Chrome"],
            values: [{ metricId: "m1", numerator: 5, denominator: null }],
          },
        ],
        renderOpts: totals,
      });
      // 3 days × 2 breakdown values (Chrome from primary, Firefox from comparison)
      expect(out?.result.rows).toHaveLength(6);
      const browsers = new Set(out?.result.rows.map((r) => r.dimensions[1]));
      expect(browsers).toEqual(new Set(["Chrome", "Firefox"]));
    });

    it("returns no rows when there are no breakdown values in either period", () => {
      const out = densifyComparisonExplorationTimeseries({
        comparison: shellExploration([], shortRun),
        submittedConfig: groupedConfig,
        previousTimeFrame: shortPrev,
        renderOpts: totals,
      });
      expect(out?.result.rows).toHaveLength(0);
    });
  });
});

describe("computeExplorationComparisonPayload", () => {
  function metricConfig(
    metricId: string,
    opts?: {
      dateGranularity?: "day" | "week" | "month";
      showAs?: "total" | "per_unit";
    },
  ): ExplorationConfig {
    return {
      type: "metric",
      datasource: "ds",
      dimensions: [
        {
          dimensionType: "date",
          column: "d",
          dateGranularity: opts?.dateGranularity ?? "day",
        },
      ],
      chartType: "line",
      dateRange: {
        predefined: "customDateRange",
        lookbackValue: null,
        lookbackUnit: null,
        startDate: "2024-01-01",
        endDate: "2024-01-07",
      },
      dataset: {
        type: "metric",
        values: [
          {
            type: "metric",
            name: "A",
            metricId,
            unit: null,
            denominatorUnit: null,
            rowFilters: [],
          },
        ],
      },
      showAs: opts?.showAs ?? "per_unit",
    };
  }

  function explorationOneRow(
    numerator: number,
    denominator: number | null,
    dimension0 = "2024-01-01",
    config: ExplorationConfig = metricConfig("m1"),
  ): ProductAnalyticsExploration {
    return {
      id: "e1",
      organization: "o",
      dateCreated: new Date(),
      dateUpdated: new Date(),
      datasource: "ds",
      configHash: "h",
      valueHashes: [],
      config,
      result: {
        rows: [
          {
            dimensions: [dimension0],
            values: [
              {
                metricId: "m1",
                numerator,
                denominator,
              },
            ],
          },
        ],
      },
      // The window it ran over.
      dateStart: calculateProductAnalyticsDateRange(
        config.dateRange,
      ).startDate.toISOString(),
      dateEnd: calculateProductAnalyticsDateRange(
        config.dateRange,
      ).endDate.toISOString(),
      runStarted: null,
      status: "success",
      queries: [],
    };
  }

  /** `exploration`, as run over the previous period's window. */
  function previous(
    exploration: ProductAnalyticsExploration,
    frame: ExplorationDateRange = prevFrame,
  ): ProductAnalyticsExploration {
    const dr = calculateProductAnalyticsDateRange(frame);
    return {
      ...exploration,
      dateStart: dr.startDate.toISOString(),
      dateEnd: dr.endDate.toISOString(),
    };
  }

  const prevFrame: ExplorationDateRange = {
    predefined: "customDateRange",
    lookbackValue: null,
    lookbackUnit: null,
    startDate: "2023-01-01",
    endDate: "2023-01-07",
  };

  it("computes big-number percent and table trend rounded to 2 decimals", () => {
    const primary = explorationOneRow(110, 10, "2024-01-01");
    const comparison = previous(explorationOneRow(100, 10, "2023-01-01"));
    const config = metricConfig("m1");

    const out = computeExplorationComparisonPayload(
      primary,
      comparison,
      config,
      prevFrame,
      getFactMetricById,
      "calendarYearOverYear",
    );

    expect(out.previousPeriod.startDate).toBe("2023-01-01");
    expect(out.bigNumberTrends[0]).not.toBeNull();
    const t = out.bigNumberTrends[0]!;
    expect(t.currentValue).toBeCloseTo(11, 5);
    expect(t.previousValue).toBeCloseTo(10, 5);
    expect(t.pctChangeFraction).toBeCloseTo(0.1, 5);
    expect(t.pctChangePercent).toBe(10);

    expect(out.tableTrendsByRow).toHaveLength(1);
    expect(out.tableTrendsByRow[0]["__metric_0____trend"]).toBe(10);
  });

  it("gives a negative previous value the same trend sign in both places", () => {
    // A signed denominator would report −50% in the table and +50% on the big
    // number for the same pair.
    const primary = explorationOneRow(-50, 10, "2024-01-01");
    const comparison = previous(explorationOneRow(-100, 10, "2023-01-01"));
    const config = metricConfig("m1");

    const out = computeExplorationComparisonPayload(
      primary,
      comparison,
      config,
      prevFrame,
      getFactMetricById,
      "calendarYearOverYear",
    );

    expect(out.bigNumberTrends[0]!.pctChangePercent).toBe(50);
    expect(out.tableTrendsByRow[0]["__metric_0____trend"]).toBe(50);
  });

  it("pairs sparse primary rows to YoY comparison cells for tableTrendsByRow", () => {
    const config = metricConfig("m1", { showAs: "total" });
    const primary: ProductAnalyticsExploration = {
      ...explorationOneRow(0, null, "2024-01-01", config),
      result: {
        rows: [
          {
            dimensions: ["2024-01-05"],
            values: [{ metricId: "m1", numerator: 10, denominator: null }],
          },
          {
            dimensions: ["2024-01-07"],
            values: [{ metricId: "m1", numerator: 20, denominator: null }],
          },
        ],
      },
    };
    const comparison = previous(
      explorationOneRow(5, null, "2023-01-05", config),
    );

    const out = computeExplorationComparisonPayload(
      primary,
      comparison,
      config,
      prevFrame,
      getFactMetricById,
      "calendarYearOverYear",
    );

    expect(out.tableTrendsByRow).toHaveLength(2);
    expect(out.tableTrendsByRow[0]["__metric_0____trend"]).toBe(100);
    expect(out.tableTrendsByRow[1]["__metric_0____trend"]).toBeNull();
  });

  it("ranks table trends against every current bucket without a Population", () => {
    const base = metricConfig("m1", { showAs: "total" });
    const config: ExplorationConfig = {
      ...base,
      dateRange: {
        predefined: "customDateRange",
        startDate: "2024-01-01",
        endDate: "2024-01-03",
      },
    };
    // Only Jan 2 has data, so it's the 2nd bucket and pairs with Dec 30.
    const primary = explorationOneRow(20, null, "2024-01-02", config);
    const comparison: ProductAnalyticsExploration = {
      ...previous(explorationOneRow(0, null, "2023-12-29", config), {
        predefined: "customDateRange",
        startDate: "2023-12-29",
        endDate: "2023-12-31",
      }),
      result: {
        rows: [
          ["2023-12-29", 10],
          ["2023-12-30", 40],
          ["2023-12-31", 80],
        ].map(([d, n]) => ({
          dimensions: [String(d)],
          values: [{ metricId: "m1", numerator: Number(n), denominator: null }],
        })),
      },
    };

    const out = computeExplorationComparisonPayload(
      primary,
      comparison,
      config,
      {
        predefined: "customDateRange",
        startDate: "2023-12-29",
        endDate: "2023-12-31",
      },
      getFactMetricById,
      "chronological",
    );

    expect(out.tableTrendsByRow[0]["__metric_0____trend"]).toBe(-50);
  });

  it("trends a ratio metric's value (N/D) in the table", () => {
    const getRatioMetricById = (id: string) =>
      id === "m1" ? ratioMetric : null;

    const primary = explorationOneRow(1, 2, "2024-01-01");
    const comparison = previous(explorationOneRow(1, 4, "2023-01-01"));
    const config = metricConfig("m1");

    const out = computeExplorationComparisonPayload(
      primary,
      comparison,
      config,
      prevFrame,
      getRatioMetricById,
      "calendarYearOverYear",
    );

    expect(out.bigNumberTrends[0]).not.toBeNull();
    // 1/2 vs 1/4
    expect(out.tableTrendsByRow).toEqual([{ __metric_0_value____trend: 100 }]);
  });

  it("fills a ratio's previous period, with no value in its empty buckets", () => {
    const getRatioMetricById = (id: string) =>
      id === "m1" ? ratioMetric : null;

    const out = computeExplorationComparisonPayload(
      explorationOneRow(1, 2, "2024-01-01"),
      previous(explorationOneRow(1, 4, "2023-01-01")),
      metricConfig("m1"),
      prevFrame,
      getRatioMetricById,
      "calendarYearOverYear",
    );

    const rows = out.exploration?.result?.rows ?? [];
    expect(rows).toHaveLength(7);
    expect(rows.map((r) => r.values?.[0]?.numerator)).toEqual([
      1,
      null,
      null,
      null,
      null,
      null,
      null,
    ]);
  });

  it("leaves a ratio's empty previous period empty, so it reads as no data", () => {
    const getRatioMetricById = (id: string) =>
      id === "m1" ? ratioMetric : null;
    const comparison: ProductAnalyticsExploration = {
      ...previous(explorationOneRow(0, null, "2023-01-01")),
      result: { rows: [] },
    };

    const out = computeExplorationComparisonPayload(
      explorationOneRow(1, 2, "2024-01-01"),
      comparison,
      metricConfig("m1"),
      prevFrame,
      getRatioMetricById,
      "calendarYearOverYear",
    );

    expect(out.exploration?.result?.rows).toEqual([]);
  });

  it("densifies empty comparison to full daily zero series for the previous window", () => {
    const config = metricConfig("m1", { showAs: "total" });
    const primary = explorationOneRow(5, null, "2024-01-01", config);
    const comparison: ProductAnalyticsExploration = {
      ...previous(explorationOneRow(0, null, "2023-01-01", config)),
      result: { rows: [] },
    };

    const out = computeExplorationComparisonPayload(
      primary,
      comparison,
      config,
      prevFrame,
      getFactMetricById,
      "calendarYearOverYear",
    );

    expect(out.exploration?.result.rows).toHaveLength(7);
    expect(
      out.exploration?.result.rows.every((r) => r.values[0]?.numerator === 0),
    ).toBe(true);
    // Previous period is all zeros, so the percent change is undefined
    // (division by zero) and the trend must be null rather than "0% / no change".
    expect(out.bigNumberTrends[0]).toBeNull();
  });

  it("returns a null big-number trend when the previous value is zero", () => {
    const primary = explorationOneRow(50, 10, "2024-01-01");
    const comparison = previous(explorationOneRow(0, 10, "2023-01-01"));
    const config = metricConfig("m1");

    const out = computeExplorationComparisonPayload(
      primary,
      comparison,
      config,
      prevFrame,
      getFactMetricById,
      "calendarYearOverYear",
    );

    expect(out.bigNumberTrends[0]).toBeNull();
  });

  it("pairs categorical rows by dimension key, not sort position, for tableTrendsByRow", () => {
    const config: ExplorationConfig = {
      ...metricConfig("m1", { showAs: "total" }),
      dimensions: [
        { dimensionType: "dynamic", column: "country", maxValues: 10 },
      ],
    };

    const categoricalExploration = (
      rows: { dim: string; numerator: number }[],
    ): ProductAnalyticsExploration => ({
      ...explorationOneRow(0, null, "x", config),
      config,
      result: {
        rows: rows.map((r) => ({
          dimensions: [r.dim],
          values: [
            { metricId: "m1", numerator: r.numerator, denominator: null },
          ],
        })),
      },
    });

    // Current period totals: USA (100) outranks Canada (50).
    const primary = categoricalExploration([
      { dim: "USA", numerator: 100 },
      { dim: "Canada", numerator: 50 },
    ]);
    // Previous period totals are in the opposite order: Canada (200), USA (80).
    // Positional pairing would mis-match USA->Canada; key pairing is correct.
    const comparison = categoricalExploration([
      { dim: "Canada", numerator: 200 },
      { dim: "USA", numerator: 80 },
    ]);

    const out = computeExplorationComparisonPayload(
      primary,
      comparison,
      config,
      prevFrame,
      getFactMetricById,
      "calendarYearOverYear",
    );

    // sortedRows is ordered by current totals desc: [USA, Canada].
    expect(out.tableTrendsByRow).toHaveLength(2);
    // USA: (100 - 80) / 80 = +25%
    expect(out.tableTrendsByRow[0]["__metric_0____trend"]).toBe(25);
    // Canada: (50 - 200) / 200 = -75%
    expect(out.tableTrendsByRow[1]["__metric_0____trend"]).toBe(-75);
  });
});
