import type {
  ExplorationConfig,
  ProductAnalyticsExploration,
} from "shared/validators";
import { computeBigNumberTrend } from "shared/enterprise";
import {
  alignComparisonOverlayToCategories,
  assignSecondaryValueAxis,
  buildComparisonOverlaySeriesMaps,
  buildValueAxes,
  buildExplorerChartTooltipFormatter,
  buildAlignedComparisonOverlayForExplorer,
  getPopulationSeriesKeys,
  getJoinGapsSeriesKeys,
  fillPopulationSeriesGaps,
  buildExplorerChartComparisonSeriesList,
  sortDateXValues,
  compareBarFramePx,
  computeBigNumberComparisonTrendForMetricIndex,
  buildCompareChartLegendModel,
  computeBigNumberComparisonTrends,
  formatCollapsedDateRange,
  formatComparisonMetricLabel,
  getAlignedComparisonDimensionKeyForTooltip,
  parseComparisonTooltipSeriesName,
  sortProductAnalyticsTooltipAxisItems,
  getProductAnalyticsTooltipRowOrder,
  getSeriesValueAxes,
  getComparisonPeriodValue,
  getBigNumberDelta,
  getBigNumberValueKind,
  buildBigNumberTiles,
} from "@/enterprise/components/ProductAnalytics/comparison-chart";
import { getExplorationRenderOpts } from "@/enterprise/components/ProductAnalytics/util";

describe("buildCompareChartLegendModel", () => {
  const labels = { currentLabel: "C", previousLabel: "P" };

  it("groups series by metric, preserving order and pairing current/previous", () => {
    const series = [
      { name: "Any Purchases (C)", color: "#111" },
      { name: "Any Purchases (P)", color: "#222" },
      { name: "Revenue (C)", color: "#333" },
      { name: "Revenue (P)", color: "#444" },
    ];

    expect(buildCompareChartLegendModel(series, labels)).toEqual([
      {
        baseName: "Any Purchases",
        currentColor: "#111",
        currentSeriesName: "Any Purchases (C)",
        previousColor: "#222",
        previousSeriesName: "Any Purchases (P)",
      },
      {
        baseName: "Revenue",
        currentColor: "#333",
        currentSeriesName: "Revenue (C)",
        previousColor: "#444",
        previousSeriesName: "Revenue (P)",
      },
    ]);
  });

  it("ignores series whose names carry no period suffix", () => {
    const series = [
      { name: "Just a series", color: "#111" },
      { name: 42, color: "#222" },
    ];
    expect(buildCompareChartLegendModel(series, labels)).toEqual([]);
  });
});

describe("formatCollapsedDateRange", () => {
  const utc = (y: number, m: number, d: number) => new Date(Date.UTC(y, m, d));

  it("shows a single date when start and end are the same day", () => {
    expect(formatCollapsedDateRange(utc(2026, 4, 3), utc(2026, 4, 3))).toBe(
      "May 3, 2026",
    );
  });

  it("collapses month and year when both fall in the same month", () => {
    expect(formatCollapsedDateRange(utc(2026, 4, 3), utc(2026, 4, 7))).toBe(
      "May 3 – 7, 2026",
    );
  });

  it("collapses only the year when both fall in the same year", () => {
    expect(formatCollapsedDateRange(utc(2026, 4, 3), utc(2026, 5, 4))).toBe(
      "May 3 – Jun 4, 2026",
    );
  });

  it("shows full dates when the years differ", () => {
    expect(formatCollapsedDateRange(utc(2025, 11, 30), utc(2026, 0, 2))).toBe(
      "Dec 30, 2025 – Jan 2, 2026",
    );
  });
});

describe("alignComparisonOverlayToCategories", () => {
  const seriesKeys = ["__single__"];

  it("ranks bar dates against every bucket, not only the ones drawn", () => {
    // Jan 1-3 vs Dec 29-31: the bars draw only Jan 2, which has data, but it's
    // the second bucket, so it pairs with Dec 30, as the table does.
    const previous = {
      __single__: {
        "2025-12-29": { value: 10 },
        "2025-12-30": { value: 40 },
        "2025-12-31": { value: 80 },
      },
    };
    const previousDates = ["2025-12-29", "2025-12-30", "2025-12-31"];
    const align = (bucketXValues: string[]) =>
      alignComparisonOverlayToCategories(
        ["2026-01-02"],
        bucketXValues,
        previous,
        seriesKeys,
        previousDates,
        true,
        "chronological",
      ).__single__["2026-01-02"];
    expect(align(["2026-01-01", "2026-01-02", "2026-01-03"])).toEqual({
      value: 40,
    });
    // Ranked against the drawn dates alone, it would be the first bucket.
    expect(align(["2026-01-02"])).toEqual({ value: 10 });
  });

  it("leaves % of Population gaps past a shorter comparison window", () => {
    const aligned = alignComparisonOverlayToCategories(
      ["2026-09-01", "2026-09-02", "2026-09-03"],
      [],
      {
        __metric_0__: { "2026-08-31": { value: 50 } },
        __metric_1__: { "2026-08-31": { value: 7 } },
      },
      ["__metric_0__", "__metric_1__"],
      ["2026-08-31"],
      true,
      "chronological",
      new Set(["__metric_0__"]),
    );
    expect(Object.values(aligned.__metric_0__)).toEqual([
      { value: 50 },
      { value: null },
      { value: null },
    ]);
    // Counts keep reading 0 there.
    expect(Object.values(aligned.__metric_1__)).toEqual([
      { value: 7 },
      { value: 0 },
      { value: 0 },
    ]);
  });

  it("maps comparison buckets by chronological rank when first dimension is date", () => {
    const comparisonDataMap = {
      __single__: {
        "2024-12-30": { value: 10 },
        "2024-12-31": { value: 20 },
        "2025-01-01": { value: 30 },
      },
    };
    const comparisonXValues = ["2024-12-31", "2025-01-01", "2024-12-30"];

    const sortedXValues = ["2025-01-02", "2025-01-03", "2025-01-04"];

    const aligned = alignComparisonOverlayToCategories(
      sortedXValues,
      sortedXValues,
      comparisonDataMap,
      seriesKeys,
      comparisonXValues,
      true,
    );

    expect(aligned.__single__["2025-01-02"]).toEqual({ value: 10 });
    expect(aligned.__single__["2025-01-03"]).toEqual({ value: 20 });
    expect(aligned.__single__["2025-01-04"]).toEqual({ value: 30 });
  });

  it("preserves display order of categories while filling values from ranked comparison dates", () => {
    const comparisonDataMap = {
      __single__: {
        "2024-01-10": { value: 100 },
        "2024-01-05": { value: 200 },
      },
    };
    const sortedXValues = ["2025-01-08", "2025-01-03"];
    const aligned = alignComparisonOverlayToCategories(
      sortedXValues,
      sortedXValues,
      comparisonDataMap,
      seriesKeys,
      ["2024-01-05", "2024-01-10"],
      true,
    );

    expect(aligned.__single__["2025-01-08"]).toEqual({ value: 100 });
    expect(aligned.__single__["2025-01-03"]).toEqual({ value: 200 });
  });

  it("aligns non-date dimensions by category key", () => {
    const comparisonDataMap = {
      __single__: {
        US: { value: 42 },
        UK: { value: 7 },
      },
    };
    const sortedXValues = ["UK", "US"];
    const aligned = alignComparisonOverlayToCategories(
      sortedXValues,
      sortedXValues,
      comparisonDataMap,
      seriesKeys,
      ["US", "UK"],
      false,
    );

    expect(aligned.__single__.UK).toEqual({ value: 7 });
    expect(aligned.__single__.US).toEqual({ value: 42 });
  });

  it("uses zero when comparison has fewer date buckets than current", () => {
    const comparisonDataMap = {
      __single__: {
        "2024-01-01": { value: 1 },
      },
    };
    const sortedXValues = ["2025-01-01", "2025-01-02", "2025-01-03"];
    const aligned = alignComparisonOverlayToCategories(
      sortedXValues,
      sortedXValues,
      comparisonDataMap,
      seriesKeys,
      ["2024-01-01"],
      true,
    );

    expect(aligned.__single__["2025-01-01"]).toEqual({ value: 1 });
    expect(aligned.__single__["2025-01-02"]).toEqual({ value: 0 });
    expect(aligned.__single__["2025-01-03"]).toEqual({ value: 0 });
  });

  it("uses calendar year-over-year when bucket counts differ (rank would mis-align)", () => {
    const comparisonDataMap = {
      __single__: {
        "2025-05-13": { value: 1 },
        "2025-05-14": { value: 2 },
        "2025-05-15": { value: 999 },
        "2025-05-16": { value: 4 },
      },
    };
    const sortedXValues = ["2026-05-13", "2026-05-14", "2026-05-16"];
    const comparisonXValues = [
      "2025-05-16",
      "2025-05-13",
      "2025-05-15",
      "2025-05-14",
    ];
    const aligned = alignComparisonOverlayToCategories(
      sortedXValues,
      sortedXValues,
      comparisonDataMap,
      seriesKeys,
      comparisonXValues,
      true,
    );

    expect(aligned.__single__["2026-05-13"]).toEqual({ value: 1 });
    expect(aligned.__single__["2026-05-14"]).toEqual({ value: 2 });
    expect(aligned.__single__["2026-05-16"]).toEqual({ value: 4 });
  });
});

describe("sortProductAnalyticsTooltipAxisItems", () => {
  const labels = {
    currentLabel: "Jan 8 – Jan 14, 2025",
    previousLabel: "Jan 1 – Jan 7, 2025",
  };

  type Row = { seriesName: string; value: number | null };
  const sortedNames = (
    rows: Row[],
    periodLabels: typeof labels | null,
    order: "value" | "series" | "seriesReversed" = "value",
  ) =>
    sortProductAnalyticsTooltipAxisItems(rows, periodLabels, order).map(
      (x) => x.seriesName,
    );

  const aCurr = formatComparisonMetricLabel("A", labels.currentLabel);
  const aPrev = formatComparisonMetricLabel("A", labels.previousLabel);
  const bCurr = formatComparisonMetricLabel("B", labels.currentLabel);
  const bPrev = formatComparisonMetricLabel("B", labels.previousLabel);

  it("sorts by hovered value, highest first, when not comparing", () => {
    const rows = [
      { seriesName: "experimentMetric", value: 30_500 },
      { seriesName: "experimentMultiMetric", value: 88_300 },
      { seriesName: "featureUsage", value: 1_100 },
      { seriesName: "other", value: 6_900 },
    ];
    expect(sortedNames(rows, null)).toEqual([
      "experimentMultiMetric",
      "experimentMetric",
      "other",
      "featureUsage",
    ]);
  });

  it("reorders when series cross between hovered dates", () => {
    const day1 = [
      { seriesName: "BigQuery", value: 100_000 },
      { seriesName: "ClickHouse", value: 90_000 },
    ];
    const day2 = [
      { seriesName: "BigQuery", value: 80_000 },
      { seriesName: "ClickHouse", value: 110_000 },
    ];
    expect(sortedNames(day1, null)).toEqual(["BigQuery", "ClickHouse"]);
    expect(sortedNames(day2, null)).toEqual(["ClickHouse", "BigQuery"]);
  });

  it("puts rows without a value last and keeps series order for ties", () => {
    const rows = [
      { seriesName: "empty", value: null },
      { seriesName: "tieFirst", value: 5 },
      { seriesName: "negative", value: -2 },
      { seriesName: "tieSecond", value: 5 },
    ];
    expect(sortedNames(rows, null)).toEqual([
      "tieFirst",
      "tieSecond",
      "negative",
      "empty",
    ]);
  });

  it("ranks same-named series separately when not comparing", () => {
    const rows = [
      { seriesName: "Purchases", value: 100 },
      { seriesName: "Signups", value: 50 },
      { seriesName: "Purchases", value: 10 },
    ];
    expect(
      sortProductAnalyticsTooltipAxisItems(rows, null, "value").map(
        (x) => x.value,
      ),
    ).toEqual([100, 50, 10]);
  });

  it("keeps current then previous per metric, ranking metrics by current value", () => {
    // B's previous value is the largest overall, but A leads on current.
    const shuffled = [
      { seriesName: bPrev, value: 100 },
      { seriesName: aCurr, value: 50 },
      { seriesName: aPrev, value: 10 },
      { seriesName: bCurr, value: 20 },
    ];
    expect(sortedNames(shuffled, labels)).toEqual([aCurr, aPrev, bCurr, bPrev]);
  });

  it("ranks a compare metric with no current value by its previous value", () => {
    const rows = [
      { seriesName: aCurr, value: 5 },
      { seriesName: aPrev, value: 1 },
      { seriesName: bCurr, value: null },
      { seriesName: bPrev, value: 8 },
    ];
    expect(sortedNames(rows, labels)).toEqual([bCurr, bPrev, aCurr, aPrev]);
  });

  it("ranks secondary-axis metrics after primary ones, keeping compare pairs", () => {
    const rows = [
      { seriesName: aCurr, value: 0.9, seriesIndex: 0 },
      { seriesName: bCurr, value: 5, seriesIndex: 1 },
      { seriesName: aPrev, value: 0.8, seriesIndex: 2 },
      { seriesName: bPrev, value: 4, seriesIndex: 3 },
    ];
    expect(
      sortProductAnalyticsTooltipAxisItems(rows, labels, "value", [
        "secondary",
        "primary",
        "secondary",
        "primary",
      ]).map((x) => x.seriesName),
    ).toEqual([bCurr, bPrev, aCurr, aPrev]);
  });

  it("keeps series order regardless of value for `series`", () => {
    const rows = [
      { seriesName: "low", value: 1 },
      { seriesName: "high", value: 9 },
      { seriesName: "mid", value: 5 },
    ];
    expect(sortedNames(rows, null, "series")).toEqual(["low", "high", "mid"]);
  });

  it("reverses series order for `seriesReversed`, keeping compare pairs intact", () => {
    const rows = [
      { seriesName: "bottom", value: 9 },
      { seriesName: "middle", value: 1 },
      { seriesName: "top", value: 5 },
    ];
    expect(sortedNames(rows, null, "seriesReversed")).toEqual([
      "top",
      "middle",
      "bottom",
    ]);

    const compareRows = [
      { seriesName: aCurr, value: 9 },
      { seriesName: aPrev, value: 8 },
      { seriesName: bCurr, value: 1 },
      { seriesName: bPrev, value: 2 },
    ];
    expect(sortedNames(compareRows, labels, "seriesReversed")).toEqual([
      bCurr,
      bPrev,
      aCurr,
      aPrev,
    ]);
  });
  it("pulls each metric's previous row next to its current one for `series`", () => {
    // ECharts passes every current series before the previous ones.
    const rows = [
      { seriesName: bCurr, value: 1 },
      { seriesName: aCurr, value: 9 },
      { seriesName: bPrev, value: 2 },
      { seriesName: aPrev, value: 8 },
    ];
    expect(sortedNames(rows, labels, "series")).toEqual([
      bCurr,
      bPrev,
      aCurr,
      aPrev,
    ]);
  });

  it("keeps current before previous when the bare labels are the series names", () => {
    const rows = [
      { seriesName: labels.previousLabel, value: 9 },
      { seriesName: labels.currentLabel, value: 1 },
    ];
    expect(sortedNames(rows, labels, "series")).toEqual([
      labels.currentLabel,
      labels.previousLabel,
    ]);
  });
});

describe("getProductAnalyticsTooltipRowOrder", () => {
  it("lists vertical stacks top band first", () => {
    expect(getProductAnalyticsTooltipRowOrder("stackedBar")).toBe(
      "seriesReversed",
    );
    expect(getProductAnalyticsTooltipRowOrder("area")).toBe("seriesReversed");
  });

  it("lists horizontal stacks in series order", () => {
    expect(getProductAnalyticsTooltipRowOrder("stackedHorizontalBar")).toBe(
      "series",
    );
  });

  it("sorts unstacked charts by value", () => {
    expect(getProductAnalyticsTooltipRowOrder("line")).toBe("value");
    expect(getProductAnalyticsTooltipRowOrder("bar")).toBe("value");
    expect(getProductAnalyticsTooltipRowOrder("horizontalBar")).toBe("value");
  });
});

describe("getSeriesValueAxes", () => {
  it("reads each series' value axis, defaulting to primary", () => {
    expect(
      getSeriesValueAxes([
        { name: "A", valueAxis: "secondary" },
        { name: "B", valueAxis: "primary" },
        { name: "C" },
        null,
      ]),
    ).toEqual(["secondary", "primary", "primary", "primary"]);
  });
});

describe("buildExplorerChartTooltipFormatter row order", () => {
  const dayMs = Date.UTC(2026, 8, 1);
  const args = {
    chartType: "line" as const,
    resolvedGranularity: "day" as const,
    firstDimensionIsDate: true,
    comparisonPeriodLabels: null,
    showLineAreaCompareTooltipDates: false,
    alignedComparisonOverlay: null,
    sortedXValues: ["2026-09-01"],
    seriesConfigsLength: 3,
    formatNumber: (value: number) => String(value),
  };
  // Series order, as ECharts passes them.
  const dateItems = [
    { axisValue: dayMs, marker: "", seriesName: "Alpha", value: [dayMs, 5] },
    { axisValue: dayMs, marker: "", seriesName: "Bravo", value: [dayMs, 90] },
    { axisValue: dayMs, marker: "", seriesName: "Charlie", value: [dayMs, 20] },
  ];
  const renderedOrder = (html: string | undefined) =>
    ["Alpha", "Bravo", "Charlie"].sort(
      (a, b) => (html ?? "").indexOf(a) - (html ?? "").indexOf(b),
    );

  it("lists date-axis rows by hovered value", () => {
    const formatter = buildExplorerChartTooltipFormatter({
      ...args,
      rowOrder: "value",
    });
    expect(renderedOrder(formatter?.(dateItems))).toEqual([
      "Bravo",
      "Charlie",
      "Alpha",
    ]);
  });

  it("lists category-axis rows by hovered value", () => {
    const formatter = buildExplorerChartTooltipFormatter({
      ...args,
      chartType: "bar",
      resolvedGranularity: null,
      firstDimensionIsDate: false,
      rowOrder: "value",
    });
    const items = dateItems.map((item) => ({
      ...item,
      axisValue: "Chrome",
      value: item.value[1],
    }));
    expect(renderedOrder(formatter?.(items))).toEqual([
      "Bravo",
      "Charlie",
      "Alpha",
    ]);
  });

  it("lists stacked rows top band first, whatever the values", () => {
    const formatter = buildExplorerChartTooltipFormatter({
      ...args,
      chartType: "area",
      rowOrder: "seriesReversed",
    });
    expect(renderedOrder(formatter?.(dateItems))).toEqual([
      "Charlie",
      "Bravo",
      "Alpha",
    ]);
  });

  it("ranks rows within each value axis, primary axis first", () => {
    const formatter = buildExplorerChartTooltipFormatter({
      ...args,
      rowOrder: "value",
      // Bravo, the largest value, is on the secondary axis.
      seriesValueAxes: ["primary", "secondary", "primary"],
    });
    const items = dateItems.map((item, seriesIndex) => ({
      ...item,
      seriesIndex,
    }));
    expect(renderedOrder(formatter?.(items))).toEqual([
      "Charlie",
      "Alpha",
      "Bravo",
    ]);
  });

  it("formats each row with its own series' formatter", () => {
    const formatter = buildExplorerChartTooltipFormatter({
      ...args,
      rowOrder: "value",
      // Reordered rows must keep their own formatter; Charlie has none.
      seriesValueFormatters: [(v) => `USD ${v}`, (v) => `${v}s`],
    });
    const items = dateItems.map((item, seriesIndex) => ({
      ...item,
      seriesIndex,
    }));
    const html = formatter?.(items) ?? "";
    expect(html).toContain("<b>USD 5</b>");
    expect(html).toContain("<b>90s</b>");
    expect(html).toContain("<b>20</b>");
  });
});

describe("parseComparisonTooltipSeriesName", () => {
  const labels = {
    currentLabel: "Jan 8 – Jan 14, 2025",
    previousLabel: "Jan 1 – Jan 7, 2025",
  };

  it("returns neutral base when not comparing", () => {
    expect(parseComparisonTooltipSeriesName("Anything", null)).toEqual({
      baseName: "Anything",
      period: "neutral",
    });
  });

  it("parses suffixed metric names into base and period", () => {
    const curr = formatComparisonMetricLabel("Revenue", labels.currentLabel);
    const prev = formatComparisonMetricLabel("Revenue", labels.previousLabel);
    expect(parseComparisonTooltipSeriesName(curr, labels)).toEqual({
      baseName: "Revenue",
      period: "current",
    });
    expect(parseComparisonTooltipSeriesName(prev, labels)).toEqual({
      baseName: "Revenue",
      period: "previous",
    });
  });

  it("parses pivot period labels", () => {
    expect(
      parseComparisonTooltipSeriesName(labels.currentLabel, labels),
    ).toEqual({ baseName: "", period: "current" });
    expect(
      parseComparisonTooltipSeriesName(labels.previousLabel, labels),
    ).toEqual({ baseName: "", period: "previous" });
  });

  it("treats unrelated names as neutral", () => {
    expect(parseComparisonTooltipSeriesName("Plain metric", labels)).toEqual({
      baseName: "Plain metric",
      period: "neutral",
    });
  });
});

describe("getAlignedComparisonDimensionKeyForTooltip", () => {
  it("maps current date keys to comparison keys by chronological rank", () => {
    const sortedXValues = ["2025-01-02", "2025-01-03", "2025-01-04"];
    const comparisonXValues = ["2024-12-31", "2025-01-01", "2024-12-30"];

    expect(
      getAlignedComparisonDimensionKeyForTooltip(
        sortedXValues,
        comparisonXValues,
        "2025-01-02",
        true,
      ),
    ).toBe("2024-12-30");
    expect(
      getAlignedComparisonDimensionKeyForTooltip(
        sortedXValues,
        comparisonXValues,
        "2025-01-03",
        true,
      ),
    ).toBe("2024-12-31");
    expect(
      getAlignedComparisonDimensionKeyForTooltip(
        sortedXValues,
        comparisonXValues,
        "2025-01-04",
        true,
      ),
    ).toBe("2025-01-01");
  });

  it("returns the same category key when first dimension is not a date", () => {
    expect(
      getAlignedComparisonDimensionKeyForTooltip(
        ["UK", "US"],
        ["US", "UK"],
        "UK",
        false,
      ),
    ).toBe("UK");
  });

  it("returns undefined when comparison has fewer ranked date buckets", () => {
    expect(
      getAlignedComparisonDimensionKeyForTooltip(
        ["2025-01-01", "2025-01-02", "2025-01-03"],
        ["2024-01-01"],
        "2025-01-02",
        true,
      ),
    ).toBeUndefined();
  });
});

const getFactMetricById = () => null;

function cell(numerator: number, denominator: number | null = null) {
  return { metricId: "", numerator, denominator };
}

function explorationFromValues(
  values: ReturnType<typeof cell>[],
): ProductAnalyticsExploration {
  return {
    result: { rows: [{ dimensions: [], values }] },
  } as unknown as ProductAnalyticsExploration;
}

const submittedExploreStateFixture = {
  type: "fact_table",
  datasource: "ds",
  chartType: "bigNumber",
  dimensions: [],
  dateRange: {
    predefined: "last7Days",
    lookbackValue: null,
    lookbackUnit: null,
    startDate: null,
    endDate: null,
  },
  showAs: "total",
  dataset: {
    type: "fact_table",
    factTableId: "ft",
    values: [
      {
        type: "fact_table",
        name: "M0",
        rowFilters: [],
        valueType: "sum",
        valueColumn: "a",
        unit: null,
      },
      {
        type: "fact_table",
        name: "M1",
        rowFilters: [],
        valueType: "sum",
        valueColumn: "b",
        unit: null,
      },
    ],
  },
} as unknown as ExplorationConfig;

describe("computeBigNumberComparisonTrendForMetricIndex", () => {
  it("returns pctChange from current and previous aggregate cells", () => {
    const current = explorationFromValues([cell(100), cell(50)]);
    const previous = explorationFromValues([cell(80), cell(40)]);
    expect(
      computeBigNumberComparisonTrendForMetricIndex(
        current,
        previous,
        submittedExploreStateFixture,
        getFactMetricById,
        0,
      ),
    ).toEqual({
      currentValue: 100,
      previousValue: 80,
      pctChange: 0.25,
    });
    expect(
      computeBigNumberComparisonTrendForMetricIndex(
        current,
        previous,
        submittedExploreStateFixture,
        getFactMetricById,
        1,
      ),
    ).toEqual({
      currentValue: 50,
      previousValue: 40,
      pctChange: 0.25,
    });
  });

  it("returns null when the previous value is 0", () => {
    const current = explorationFromValues([cell(10)]);
    const previous = explorationFromValues([cell(0)]);
    expect(
      computeBigNumberComparisonTrendForMetricIndex(
        current,
        previous,
        submittedExploreStateFixture,
        getFactMetricById,
        0,
      ),
    ).toBeNull();
  });

  it("returns null when comparison cell is missing", () => {
    const current = explorationFromValues([cell(1), cell(2)]);
    const previous = explorationFromValues([cell(1)]);
    expect(
      computeBigNumberComparisonTrendForMetricIndex(
        current,
        previous,
        submittedExploreStateFixture,
        getFactMetricById,
        1,
      ),
    ).toBeNull();
  });

  it("returns null for negative metric index", () => {
    const current = explorationFromValues([cell(1)]);
    const previous = explorationFromValues([cell(1)]);
    expect(
      computeBigNumberComparisonTrendForMetricIndex(
        current,
        previous,
        submittedExploreStateFixture,
        getFactMetricById,
        -1,
      ),
    ).toBeNull();
  });
});

describe("getComparisonPeriodValue", () => {
  const renderOpts = getExplorationRenderOpts(
    submittedExploreStateFixture,
    getFactMetricById,
  );

  it("reads a value's aggregate in the comparison period, including 0", () => {
    const previous = explorationFromValues([cell(0), cell(40)]);
    expect(getComparisonPeriodValue(previous, renderOpts, 0)).toBe(0);
    expect(getComparisonPeriodValue(previous, renderOpts, 1)).toBe(40);
  });

  it("matches the previous value the Big Numbers trend reads", () => {
    const current = explorationFromValues([cell(100), cell(50)]);
    const previous = explorationFromValues([cell(80), cell(40)]);
    for (const metricIndex of [0, 1]) {
      expect(getComparisonPeriodValue(previous, renderOpts, metricIndex)).toBe(
        computeBigNumberTrend(current, previous, renderOpts, metricIndex)
          ?.previousValue,
      );
    }
  });

  it("is null when the comparison period has no value", () => {
    expect(getComparisonPeriodValue(null, renderOpts, 0)).toBeNull();
    expect(
      getComparisonPeriodValue(explorationFromValues([]), renderOpts, 0),
    ).toBeNull();
  });
});

describe("computeBigNumberComparisonTrends", () => {
  it("returns one trend entry per dataset value", () => {
    const current = explorationFromValues([cell(100), cell(50)]);
    const previous = explorationFromValues([cell(80), cell(40)]);
    const trends = computeBigNumberComparisonTrends(
      current,
      previous,
      submittedExploreStateFixture,
      getFactMetricById,
    );
    expect(trends).toHaveLength(2);
    expect(trends[0]?.pctChange).toBe(0.25);
    expect(trends[1]?.pctChange).toBe(0.25);
  });
});

describe("% of Population fractions", () => {
  const renderOpts = {
    values: [
      {
        showAs: "percent_of_population" as const,
        isRatio: false,
        isQuantile: false,
        seriesName: "Signups",
        valueAxis: "secondary" as const,
      },
      {
        showAs: "total" as const,
        isRatio: false,
        isQuantile: false,
        seriesName: "Logins",
        valueAxis: "primary" as const,
      },
    ],
    sharedShowAs: null,
    modesAreMixed: true,
    primaryAxisShowAs: "total" as const,
    sharedUnit: "user_id",
  };
  const rows = [
    {
      dimensions: ["2026-09-01"],
      values: [
        { metricId: "signups", numerator: 1, denominator: 1 },
        { metricId: "logins", numerator: 5, denominator: 5 },
      ],
      populationCount: 100,
    },
  ];
  const fraction = { numerator: 1, populationCount: 100 };
  const septFirstMs = Date.UTC(2026, 8, 1);
  const tooltipArgs = {
    chartType: "line" as const,
    resolvedGranularity: "day" as const,
    firstDimensionIsDate: true,
    showLineAreaCompareTooltipDates: false,
    alignedComparisonOverlay: null,
    sortedXValues: ["2026-09-01"],
    seriesConfigsLength: 2,
    formatNumber: (value: number) => String(value),
    rowOrder: "value" as const,
  };

  it("carries the fraction only on values shown as a share of the Population", () => {
    const { dataMap } = buildComparisonOverlaySeriesMaps(
      rows,
      submittedExploreStateFixture,
      renderOpts,
    );
    expect(dataMap.__metric_0__["2026-09-01"]).toEqual({ value: 1, fraction });
    expect(dataMap.__metric_1__["2026-09-01"]).toEqual({ value: 5 });
  });

  it("has no value and no fraction for rows without a Population", () => {
    const withoutPopulation = rows.map(({ dimensions, values }) => ({
      dimensions,
      values,
    }));
    const { dataMap } = buildComparisonOverlaySeriesMaps(
      withoutPopulation,
      submittedExploreStateFixture,
      renderOpts,
    );
    expect(dataMap.__metric_0__["2026-09-01"]).toEqual({ value: null });
  });

  it("has no value and no fraction for a day with no members", () => {
    const noMembers = rows.map((row) => ({ ...row, populationCount: 0 }));
    const { dataMap } = buildComparisonOverlaySeriesMaps(
      noMembers,
      submittedExploreStateFixture,
      renderOpts,
    );
    expect(dataMap.__metric_0__["2026-09-01"]).toEqual({ value: null });
  });

  it("draws the previous period's fraction at the current x", () => {
    const previousRows = [
      {
        dimensions: ["2026-08-25"],
        values: [
          { metricId: "signups", numerator: 3, denominator: 3 },
          { metricId: "logins", numerator: 9, denominator: 9 },
        ],
        populationCount: 50,
      },
    ];
    const overlay = buildAlignedComparisonOverlayForExplorer({
      sortedXValues: ["2026-09-01"],
      currentXValues: ["2026-09-01"],
      comparisonRows: previousRows,
      submittedExploreState: submittedExploreStateFixture,
      renderOpts,
      sortedSeriesKeys: ["__metric_0__", "__metric_1__"],
      firstDimensionIsDate: true,
      comparisonAlignment: "chronological",
    });
    expect(overlay?.alignedMap.__metric_0__["2026-09-01"]).toEqual({
      value: 6,
      fraction: { numerator: 3, populationCount: 50 },
    });
  });

  it("puts the fraction on the series' data item", () => {
    const { dataMap, seriesMeta } = buildComparisonOverlaySeriesMaps(
      rows,
      submittedExploreStateFixture,
      renderOpts,
    );
    const [signups] = buildExplorerChartComparisonSeriesList({
      chartType: "line",
      sourceDataMap: dataMap,
      sourceSeriesMeta: seriesMeta,
      sourceSeriesKeys: ["__metric_0__"],
      sourceSortedXValues: ["2026-09-01"],
      numMetrics: 2,
      numDimensions: 1,
      isStacked: false,
      compareOverlayActive: false,
      comparisonPeriodLabels: null,
      seriesColor: () => "#000",
      comparisonSeriesColor: () => "#000",
      animate: false,
    }) as { data: unknown[] }[];
    expect(signups.data).toEqual([{ value: [septFirstMs, 1], fraction }]);
  });

  it("puts the fraction before the value in the tooltip", () => {
    const formatter = buildExplorerChartTooltipFormatter({
      ...tooltipArgs,
      comparisonPeriodLabels: null,
    });
    const html = formatter?.([
      {
        axisValue: septFirstMs,
        marker: "",
        seriesName: "Signups",
        value: [septFirstMs, 1],
        data: { value: [septFirstMs, 1], fraction },
      },
      {
        axisValue: septFirstMs,
        marker: "",
        seriesName: "Logins",
        value: [septFirstMs, 5],
        data: { value: [septFirstMs, 5] },
      },
    ]);
    expect(html).toContain(
      'font-style:italic;opacity:0.6;margin-right:6px">1 / 100</span><b>1</b>',
    );
    expect(html).toContain("<b>5</b>");
  });

  it("shows fractions, and No data for an empty period, when comparing", () => {
    const periodLabels = {
      currentLabel: "Sep 1 – 7, 2026",
      previousLabel: "Aug 25 – 31, 2026",
    };
    const formatter = buildExplorerChartTooltipFormatter({
      ...tooltipArgs,
      comparisonPeriodLabels: periodLabels,
      showLineAreaCompareTooltipDates: true,
      alignedComparisonOverlay: { comparisonXValues: ["2026-08-25"] },
    });
    const html = formatter?.([
      {
        axisValue: septFirstMs,
        marker: "",
        seriesName: "Signups (Sep 1 – 7, 2026)",
        value: [septFirstMs, 1],
        data: { value: [septFirstMs, 1], fraction },
      },
      // A Population bucket with no members: a data item with no value.
      {
        axisValue: septFirstMs,
        marker: "",
        seriesName: "Signups (Aug 25 – 31, 2026)",
        value: null,
        data: { value: [septFirstMs, null] },
      },
      // A blank slot sparse bars are laid out with: no data item at all.
      {
        axisValue: septFirstMs,
        marker: "",
        seriesName: "Logins (Aug 25 – 31, 2026)",
        value: null,
        data: null,
      },
    ]);
    expect(html).toContain(">1 / 100</span>1<");
    expect(html).toContain("Previous");
    expect(html).toContain("No data");
    expect(html).not.toContain("Logins");
  });
});

describe("second % of Population value axis", () => {
  const renderOpts = {
    values: [
      {
        showAs: "total" as const,
        isRatio: false,
        isQuantile: false,
        seriesName: "Signups",
        valueAxis: "primary" as const,
      },
      {
        showAs: "percent_of_population" as const,
        isRatio: false,
        isQuantile: false,
        seriesName: "Purchases",
        valueAxis: "secondary" as const,
      },
    ],
    sharedShowAs: null,
    modesAreMixed: true,
    primaryAxisShowAs: "total" as const,
    sharedUnit: "user_id",
  };
  const signups = { name: "Signups", valueAxis: "primary" as const };
  const purchases = { name: "Purchases", valueAxis: "secondary" as const };

  it("copies each value's axis onto its series when it's built", () => {
    const { seriesMeta } = buildComparisonOverlaySeriesMaps(
      [
        {
          dimensions: ["2026-09-01"],
          values: [
            { metricId: "m0", numerator: 1, denominator: null },
            { metricId: "m1", numerator: 2, denominator: null },
          ],
        },
      ],
      submittedExploreStateFixture,
      renderOpts,
    );
    expect(seriesMeta.__metric_0__.valueAxis).toBe("primary");
    expect(seriesMeta.__metric_1__.valueAxis).toBe("secondary");
  });

  it("moves only the % of Population series onto the second axis", () => {
    expect(
      assignSecondaryValueAxis([signups, purchases], "yAxisIndex"),
    ).toEqual([signups, { ...purchases, yAxisIndex: 1 }]);
  });

  it("moves every series of a value, whatever it's named", () => {
    // Compare periods and breakdown groups of a value are named after the
    // period or the group, not the value.
    const current = { ...purchases, name: "Purchases (C)" };
    const previous = { ...purchases, name: "Purchases (P)" };
    const group = { ...purchases, name: "US" };
    expect(
      assignSecondaryValueAxis(
        [signups, current, previous, group],
        "yAxisIndex",
      ),
    ).toEqual([
      signups,
      { ...current, yAxisIndex: 1 },
      { ...previous, yAxisIndex: 1 },
      { ...group, yAxisIndex: 1 },
    ]);
  });

  it("keeps a vertical compare bar's category axis", () => {
    expect(
      assignSecondaryValueAxis([{ ...purchases, xAxisIndex: 1 }], "yAxisIndex"),
    ).toEqual([{ ...purchases, xAxisIndex: 1, yAxisIndex: 1 }]);
  });

  it("uses the x value axis on horizontal bars, never the category axis", () => {
    const [current, previous] = assignSecondaryValueAxis(
      [purchases, { ...purchases, yAxisIndex: 1 }],
      "xAxisIndex",
    );
    expect(current).toEqual({ ...purchases, xAxisIndex: 1 });
    expect(current).not.toHaveProperty("yAxisIndex");
    // The previous period keeps its own category axis.
    expect(previous).toEqual({ ...purchases, yAxisIndex: 1, xAxisIndex: 1 });
  });

  it("gives the second axis's stacked series their own stack", () => {
    expect(
      assignSecondaryValueAxis(
        [
          { ...signups, stack: "stack" },
          { ...purchases, stack: "stack" },
        ],
        "yAxisIndex",
      ),
    ).toEqual([
      { ...signups, stack: "stack" },
      { ...purchases, stack: "stack:secondary", yAxisIndex: 1 },
    ]);
  });

  it("leaves primary-axis series alone", () => {
    const series = [signups, { ...signups, stack: "stack" }];
    expect(assignSecondaryValueAxis(series, "yAxisIndex")).toEqual(series);
  });

  it.each(["right", "top"] as const)(
    "adds a titled %s axis whose ticks follow the primary grid lines",
    (position) => {
      const primary = {
        type: "value",
        name: "Total",
        splitLine: { show: true },
      };
      expect(buildValueAxes(primary, null, position)).toBe(primary);
      expect(
        buildValueAxes(primary, { name: "% of Population" }, position),
      ).toEqual([
        primary,
        {
          type: "value",
          name: "% of Population",
          position,
          alignTicks: true,
          splitLine: { show: false },
        },
      ]);
    },
  );
});

describe("sortDateXValues", () => {
  it("orders warehouse and ISO dates by time", () => {
    expect(
      sortDateXValues([
        "2026-09-01 02:00:00",
        "2026-09-01T01:00:00.000Z",
        "2026-09-01T03:00:00.000Z",
        "2026-09-01 00:00:00",
      ]),
    ).toEqual([
      "2026-09-01 00:00:00",
      "2026-09-01T01:00:00.000Z",
      "2026-09-01 02:00:00",
      "2026-09-01T03:00:00.000Z",
    ]);
  });
});

describe("getJoinGapsSeriesKeys", () => {
  it("joins ratio, per-unit and percentile lines across empty buckets, nothing else", () => {
    const value = (
      showAs: "total" | "per_unit" | "percent_of_population",
      isRatio: boolean,
      isQuantile = false,
    ) => ({
      showAs,
      isRatio,
      isQuantile,
      seriesName: "",
      valueAxis: "primary" as const,
    });
    const renderOpts = {
      values: [
        value("total", false),
        value("per_unit", false),
        value("total", true),
        value("percent_of_population", false),
        value("total", false, true),
      ],
      sharedShowAs: null,
      modesAreMixed: true,
      primaryAxisShowAs: "total" as const,
      sharedUnit: "user_id",
    };
    const seriesMeta = Object.fromEntries(
      ["count", "perUser", "ratio", "population", "p90"].map(
        (key, valueIndex) => [
          key,
          {
            metricId: key,
            name: key,
            valueIndex,
            valueAxis: "primary" as const,
          },
        ],
      ),
    );
    const joinGapsSeriesKeys = getJoinGapsSeriesKeys(seriesMeta, renderOpts);
    expect(joinGapsSeriesKeys).toEqual(new Set(["perUser", "ratio", "p90"]));

    const series = buildExplorerChartComparisonSeriesList({
      chartType: "line",
      sourceDataMap: {},
      sourceSeriesMeta: seriesMeta,
      sourceSeriesKeys: Object.keys(seriesMeta),
      sourceSortedXValues: ["2026-09-01"],
      numMetrics: 5,
      numDimensions: 1,
      isStacked: false,
      compareOverlayActive: false,
      comparisonPeriodLabels: null,
      seriesColor: () => "#000",
      comparisonSeriesColor: () => "#000",
      animate: false,
      joinGapsSeriesKeys,
    }) as { name: string; connectNulls?: boolean }[];
    expect(series.map((s) => [s.name, s.connectNulls ?? false])).toEqual([
      ["count", false],
      ["perUser", true],
      ["ratio", true],
      ["population", false],
      ["p90", true],
    ]);
  });
});

describe("fillPopulationSeriesGaps", () => {
  it("leaves current % of Population points past its window as gaps", () => {
    const renderOpts = {
      values: [
        {
          showAs: "percent_of_population" as const,
          isRatio: false,
          isQuantile: false,
          seriesName: "Signups",
          valueAxis: "secondary" as const,
        },
        {
          showAs: "total" as const,
          isRatio: false,
          isQuantile: false,
          seriesName: "Logins",
          valueAxis: "primary" as const,
        },
      ],
      sharedShowAs: null,
      modesAreMixed: true,
      primaryAxisShowAs: "total" as const,
      sharedUnit: "user_id",
    };
    const seriesMeta = {
      __metric_0__: {
        metricId: "signups",
        name: "Signups",
        valueIndex: 0,
        valueAxis: "secondary" as const,
      },
      __metric_1__: {
        metricId: "logins",
        name: "Logins",
        valueIndex: 1,
        valueAxis: "primary" as const,
      },
    };
    const dataMap = {
      __metric_0__: { "2026-09-01": { value: 50 } },
      __metric_1__: { "2026-09-01": { value: 7 } },
    };
    // The axis reaches past the current window for a longer comparison window.
    const xValues = ["2026-09-01", "2026-09-02", "2026-09-03"];
    fillPopulationSeriesGaps(
      dataMap,
      getPopulationSeriesKeys(seriesMeta, renderOpts),
      xValues,
    );
    const series = buildExplorerChartComparisonSeriesList({
      chartType: "line",
      sourceDataMap: dataMap,
      sourceSeriesMeta: seriesMeta,
      sourceSeriesKeys: ["__metric_0__", "__metric_1__"],
      sourceSortedXValues: xValues,
      numMetrics: 2,
      numDimensions: 1,
      isStacked: false,
      compareOverlayActive: true,
      comparisonPeriodLabels: null,
      seriesColor: () => "#000",
      comparisonSeriesColor: () => "#000",
      animate: false,
    }) as { data: { value: [number, number | null] }[] }[];
    expect(series[0].data.map((d) => d.value[1])).toEqual([50, null, null]);
    // Counts keep reading 0 there.
    expect(series[1].data.map((d) => d.value[1])).toEqual([7, 0, 0]);
  });
});

describe("compareBarFramePx", () => {
  it("rounds a share of the bar width", () => {
    expect(compareBarFramePx(50, 2, 20, 0.15)).toBe(8);
    expect(compareBarFramePx(30, 2, 20, 0.15)).toBe(5);
  });

  it("keeps the frame within the limits", () => {
    expect(compareBarFramePx(4, 2, 20, 0.15)).toBe(2);
    expect(compareBarFramePx(500, 2, 20, 0.15)).toBe(20);
  });
});

describe("getBigNumberValueKind", () => {
  it("treats a percent format as a fraction", () => {
    expect(getBigNumberValueKind("percent", null)).toBe("fraction-percent");
  });

  it("treats % of Population as a value already in percent", () => {
    expect(getBigNumberValueKind("", "percent_of_population")).toBe(
      "population-percent",
    );
  });

  it("treats a proportion total as a plain value", () => {
    expect(getBigNumberValueKind("", "total")).toBe("plain");
  });
});

describe("getBigNumberDelta", () => {
  const base = { compareEnabled: true, kind: "plain", inverse: false } as const;

  it("shows a relative rise as good when higher is better", () => {
    expect(
      getBigNumberDelta({ ...base, current: 103.1, previous: 100 }),
    ).toEqual({
      state: "changed",
      direction: "up",
      tone: "good",
      text: "3.1%",
    });
  });

  it("shows a rise as bad for an inverse metric", () => {
    expect(
      getBigNumberDelta({
        ...base,
        inverse: true,
        current: 110,
        previous: 100,
      }),
    ).toEqual({
      state: "changed",
      direction: "up",
      tone: "bad",
      text: "10.0%",
    });
  });

  it("shows a fall as good for an inverse metric", () => {
    expect(
      getBigNumberDelta({ ...base, inverse: true, current: 90, previous: 100 }),
    ).toEqual({
      state: "changed",
      direction: "down",
      tone: "good",
      text: "10.0%",
    });
  });

  it("measures against the magnitude of a negative previous value", () => {
    expect(
      getBigNumberDelta({ ...base, current: -50, previous: -100 }),
    ).toEqual({
      state: "changed",
      direction: "up",
      tone: "good",
      text: "50.0%",
    });
  });

  it("shows percentage points for a fraction", () => {
    expect(
      getBigNumberDelta({
        ...base,
        kind: "fraction-percent",
        current: 0.412,
        previous: 0.4,
      }),
    ).toEqual({
      state: "changed",
      direction: "up",
      tone: "good",
      text: "1.2 pts",
    });
  });

  it("shows percentage points for a % of Population value without rescaling", () => {
    expect(
      getBigNumberDelta({
        ...base,
        kind: "population-percent",
        current: 41.2,
        previous: 40,
      }),
    ).toEqual({
      state: "changed",
      direction: "up",
      tone: "good",
      text: "1.2 pts",
    });
  });

  it("shows percentage points from a previous value of 0", () => {
    expect(
      getBigNumberDelta({
        ...base,
        kind: "population-percent",
        current: 5,
        previous: 0,
      }),
    ).toEqual({
      state: "changed",
      direction: "up",
      tone: "good",
      text: "5.0 pts",
    });
  });

  it("shows a change that rounds to zero as flat", () => {
    expect(
      getBigNumberDelta({ ...base, current: 100.04, previous: 100 }),
    ).toEqual({
      state: "flat",
      text: "0.0%",
    });
  });

  it("shows a tiny fall as flat, not -0.0", () => {
    expect(
      getBigNumberDelta({
        ...base,
        kind: "fraction-percent",
        current: 0.3999,
        previous: 0.4,
      }),
    ).toEqual({ state: "flat", text: "0.0 pts" });
  });

  it("is unavailable when the previous value is 0 or missing", () => {
    expect(getBigNumberDelta({ ...base, current: 5, previous: 0 })).toEqual({
      state: "unavailable",
    });
    expect(getBigNumberDelta({ ...base, current: 5, previous: null })).toEqual({
      state: "unavailable",
    });
  });

  it("is off when the current value is missing or compare is off", () => {
    expect(getBigNumberDelta({ ...base, current: null, previous: 5 })).toEqual({
      state: "off",
    });
    expect(
      getBigNumberDelta({
        ...base,
        compareEnabled: false,
        current: 6,
        previous: 5,
      }),
    ).toEqual({ state: "off" });
  });
});

describe("buildBigNumberTiles", () => {
  const values =
    submittedExploreStateFixture.dataset?.type === "fact_table"
      ? submittedExploreStateFixture.dataset.values
      : [];
  const tilesConfig = (names: string[]) =>
    ({
      ...submittedExploreStateFixture,
      dataset: {
        ...submittedExploreStateFixture.dataset,
        values: names.map((name, i) => ({ ...values[i % 2], name })),
      },
    }) as ExplorationConfig;
  const build = (config: ExplorationConfig, labels: string[]) =>
    buildBigNumberTiles({
      config,
      cards: labels.map((label) => ({ label, value: 1 })),
      renderOpts: getExplorationRenderOpts(config, getFactMetricById),
      valueFormats: [],
      formatValue: String,
      compareEnabled: false,
      comparisonExploration: null,
      getFactMetricById,
    });

  it("shows bare names, keeping the show-as note only on names that repeat", () => {
    expect(
      build(tilesConfig(["Revenue", "Revenue", "Orders"]), [
        "Revenue (total)",
        "Revenue (per user)",
        "Orders (total)",
      ])?.map((tile) => tile.label),
    ).toEqual(["Revenue (total)", "Revenue (per user)", "Orders"]);
  });

  it("is null unless the chart is Big Numbers", () => {
    expect(
      build({ ...submittedExploreStateFixture, chartType: "bar" }, [
        "M0",
        "M1",
      ]),
    ).toBeNull();
  });
});
