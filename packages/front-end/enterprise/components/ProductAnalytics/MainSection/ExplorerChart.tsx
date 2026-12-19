import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from "react";
import { Box, Flex } from "@radix-ui/themes";
import EChartsReact from "echarts-for-react";
import * as echarts from "echarts/core";
import type {
  ComparisonMode,
  ExplorationConfig,
  ProductAnalyticsExploration,
  ProductAnalyticsRunComparisonPayload,
} from "shared/validators";
import { datasetHasValues } from "shared/validators";
import { isManagedWarehousePendingQueryError } from "shared/util";
import { date, parseWarehouseDate } from "shared/dates";
import {
  calculateProductAnalyticsDateRange,
  configHasPopulation,
  densifyTimeseriesRows,
  extendDateBucketsForward,
  getCurrentBucketXValues,
  getComparisonAlignmentStrategy,
  getDateGranularity,
  getSecondaryValueAxisName,
} from "shared/enterprise";
import {
  ChartAnnotation,
  placeChartAnnotations,
} from "@/enterprise/components/ProductAnalytics/chartAnnotations";
import {
  getSeparateChartTitle,
  showsSeparateValueCharts,
  sliceExplorationToValue,
  shouldChartSectionShow,
  computeDimensionTotals,
  getExplorationRenderOpts,
  getEffectiveMetricValue,
  getValueAxisName,
  formatDateByGranularity,
  type ResolvedGranularity,
  type RenderOpts,
} from "@/enterprise/components/ProductAnalytics/util";
import { buildDateTimeAxisOption } from "@/enterprise/components/ProductAnalytics/dateTimeAxis";
import {
  getBucketsAfterPhaseEnd,
  getPopulationPhaseMarkers,
  toPopulationPhaseDates,
} from "@/enterprise/components/ProductAnalytics/populationPhase";
import { useAppearanceUITheme } from "@/services/AppearanceUIThemeProvider";
import { useDefinitions } from "@/services/DefinitionsContext";
import { useDashboardCharts } from "@/enterprise/components/Dashboards/DashboardChartsContext";
import BigValueChart from "@/components/SqlExplorer/BigValueChart";
import LoadingSpinner from "@/components/LoadingSpinner";
import HelperText from "@/ui/HelperText";
import Callout from "@/ui/Callout";
import Text from "@/ui/Text";
import TruncatedText from "@/ui/TruncatedText";
import ManagedWarehouseNoEventsCallout from "@/components/ManagedWarehouse/ManagedWarehouseNoEventsCallout";
import {
  buildAlignedComparisonOverlayForExplorer,
  buildComparisonOverlaySeriesMaps,
  getPopulationSeriesKeys,
  getJoinGapsSeriesKeys,
  fillPopulationSeriesGaps,
  sortDateXValues,
  assignSecondaryValueAxis,
  buildValueAxes,
  buildExplorerChartComparisonSeriesList,
  buildExplorerCompareSparseFlatBarSeries,
  computeBigNumberComparisonTrends,
  getComparisonPeriodLabels,
  parseComparisonTooltipSeriesName,
  getProductAnalyticsTooltipRowOrder,
  getSeriesValueAxes,
  getSeriesValueIndexes,
  supportsAlwaysOnComparisonOverlay,
  buildExplorerChartTooltipFormatter,
  buildCompareChartLegendModel,
  type CompareCategoryAxisKey,
  compareBarFramePx,
  buildBigNumberTiles,
} from "@/enterprise/components/ProductAnalytics/comparison-chart";
import { getBigNumberComparisonText } from "@/enterprise/components/ProductAnalytics/dateRangeLabels";
import {
  formatExplorerAxisTick,
  formatExplorerValue,
  getAxisTitleWithUnit,
  getValueAxisFormat,
} from "@/enterprise/components/ProductAnalytics/valueFormat";
import { useExplorerValueFormats } from "@/enterprise/components/ProductAnalytics/useExplorerValueFormats";
import ComparisonTrendLabel from "@/enterprise/components/ProductAnalytics/ComparisonTrendLabel";
import ComparisonChartLegend from "@/enterprise/components/ProductAnalytics/ComparisonChartLegend";
import {
  CHART_COLORS,
  COMPARISON_SERIES_COLORS,
  getChartThemeColors,
} from "@/components/DataViz/chart-theme";
import FunnelChart from "./FunnelChart";
import BigNumberTiles from "./BigNumberTiles";
import JourneyChart from "./JourneyChart";

// ECharts 6 treats these as a minimum around the plot, then shrinks the grid
// until axis labels and names fit. (v5's `containLabel` is ignored.)
export const CHART_GRID = {
  left: 8,
  right: 16,
  bottom: 8,
  top: 16,
  topWithLegend: 58,
  // Extra room for a horizontal chart's top value axis title, so it clears
  // the legend.
  topValueAxisTitle: 28,
  // Rough allowance for tick labels + names outside the plot; only used for
  // compare-bar sizing and name truncation.
  axisGutterX: 80,
  axisGutterY: 40,
} as const;

function axisTitle(name: string | undefined, maxWidth: number | undefined) {
  if (!name) return {};
  return {
    name,
    ...(maxWidth != null ? { nameTruncate: { maxWidth } } : {}),
  };
}

// Simple number formatter
function formatNumber(value: number): string {
  if (Math.abs(value) >= 1000000) {
    return `${(value / 1000000).toFixed(2)}M`;
  } else if (Math.abs(value) >= 1000) {
    return `${(value / 1000).toFixed(1)}K`;
  }
  return value.toLocaleString(undefined, { maximumFractionDigits: 2 });
}

function seriesNameFromEChartsSeriesConfig(s: unknown): string | undefined {
  if (
    s &&
    typeof s === "object" &&
    "name" in s &&
    typeof (s as { name: unknown }).name === "string"
  ) {
    return (s as { name: string }).name;
  }
  return undefined;
}

const FLAG_PATH =
  "M232,56V176a8,8,0,0,1-2.76,6c-15.28,13.23-29.89,18-43.82,18-18.91,0-36.57-8.74-53-16.85C105.87,170,82.79,158.61,56,179.77V224a8,8,0,0,1-16,0V56a8,8,0,0,1,2.77-6h0c36-31.18,68.31-15.21,96.79-1.12C167,62.46,190.79,74.2,218.76,50A8,8,0,0,1,232,56Z";

// Radix amber-9, the same in both themes; the canvas cannot read CSS variables.
const ANNOTATION_COLOR = "#ffc53d";
// The annotation badge's flag on an amber dot, as an image the canvas can draw.
const ANNOTATION_FLAG = `image://data:image/svg+xml,${encodeURIComponent(
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 20 20"><circle cx="10" cy="10" r="10" fill="${ANNOTATION_COLOR}"/><path transform="translate(5 5) scale(0.039)" fill="#21201c" d="${FLAG_PATH}"/></svg>`,
)}`;

const PENCIL_PATH =
  "M227.31,73.37,182.63,28.68a16,16,0,0,0-22.63,0L36.69,152A15.86,15.86,0,0,0,32,163.31V208a16,16,0,0,0,16,16H92.69A15.86,15.86,0,0,0,104,219.31L227.31,96a16,16,0,0,0,0-22.63ZM92.69,208H48V163.31l88-88L180.69,120ZM192,108.68,147.31,64l24-24L216,84.68Z";
const TRASH_PATH =
  "M216,48H176V40a24,24,0,0,0-24-24H104A24,24,0,0,0,80,40v8H40a8,8,0,0,0,0,16h8V208a16,16,0,0,0,16,16H192a16,16,0,0,0,16-16V64h8a8,8,0,0,0,0-16ZM96,40a8,8,0,0,1,8-8h48a8,8,0,0,1,8,8v8H96Zm96,168H64V64H192ZM112,104v64a8,8,0,0,1-16,0V104a8,8,0,0,1,16,0Zm48,0v64a8,8,0,0,1-16,0V104a8,8,0,0,1,16,0Z";
const icon = (path: string, fill = "currentColor") =>
  `<svg width="14" height="14" viewBox="0 0 256 256" fill="${fill}"><path d="${path}"/></svg>`;

// A note's hover card: its flag and days, the note, then who added it; buttons for people who may change it.
function annotationTooltip(a: ChartAnnotation) {
  const { encodeHTML } = echarts.format;
  const days = `${date(a.date, "UTC")}${a.endDate ? ` – ${date(a.endDate, "UTC")}` : ""}`;
  const card = document.createElement("div");
  card.innerHTML = [
    `<div style="display:flex;align-items:center;gap:4px;font-size:12px;font-weight:600">${icon(FLAG_PATH, ANNOTATION_COLOR)}<span style="flex:1;margin-right:12px">${days}</span></div>`,
    `<div style="font-weight:500">${encodeHTML(a.text)}</div>`,
    a.byline
      ? `<div style="font-size:12px;opacity:0.7">${encodeHTML(a.byline)}</div>`
      : "",
  ].join("");
  const actions: [string, string, (() => void) | undefined][] = [
    ["Edit annotation", PENCIL_PATH, a.onEdit],
    ["Delete annotation", TRASH_PATH, a.onDelete],
  ];
  actions.forEach(([label, path, onClick]) => {
    if (!onClick) return;
    const button = document.createElement("button");
    button.type = "button";
    button.title = label;
    button.setAttribute("aria-label", label);
    button.style.cssText =
      "all:unset;display:flex;padding:4px;border-radius:4px;cursor:pointer;opacity:0.7";
    button.innerHTML = icon(path);
    button.onmouseenter = () => (button.style.opacity = "1");
    button.onmouseleave = () => (button.style.opacity = "0.7");
    // all:unset drops the focus ring, so keyboard focus draws its own.
    button.onfocus = () => (button.style.outline = "2px solid currentColor");
    button.onblur = () => (button.style.outline = "none");
    button.onclick = () => {
      // The chart hides its tooltip when the cursor leaves it.
      card.parentElement?.dispatchEvent(new MouseEvent("mouseleave"));
      onClick();
    };
    card.firstElementChild?.append(button);
  });
  return card;
}

const ANNOTATION_SERIES = "annotations";
const ANNOTATION_HOVER_SERIES = "annotation-hover";

// Each note becomes a flag on the axis with a dashed line up from it; a range is shaded.
function withAnnotations(
  series: unknown[],
  annotations: ChartAnnotation[],
  xValues: string[],
  granularity: ResolvedGranularity,
): unknown[] {
  // Placed one at a time to keep each note for its tooltip.
  const placed = annotations.flatMap((a) =>
    placeChartAnnotations([a], xValues, granularity).map((p) => ({
      ...p,
      note: a,
    })),
  );
  if (!placed.length || !series.length) return series;
  return [
    ...series,
    // A series of its own, so hiding one from the legend keeps the notes.
    {
      id: ANNOTATION_SERIES,
      type: "line",
      data: [],
      markLine: {
        symbol: [ANNOTATION_FLAG, "none"],
        symbolSize: 20,
        symbolRotate: 0,
        lineStyle: { type: "dashed", width: 1.5, color: ANNOTATION_COLOR },
        label: { show: false },
        // The note shows on hover, as the line carries no label.
        tooltip: {
          trigger: "item",
          // Sits against the cursor so its buttons can be reached.
          enterable: true,
          position: (
            [x, y]: number[],
            params: unknown,
            dom: unknown,
            rect: unknown,
            size: { contentSize: number[]; viewSize: number[] },
          ) => {
            const [width, height] = size.contentSize;
            return [
              x + 4 + width > size.viewSize[0] ? x - 4 - width : x + 4,
              Math.max(0, y - height - 4),
            ];
          },
          formatter: (p: { dataIndex: number }) =>
            annotationTooltip(placed[p.dataIndex].note),
        },
        data: placed.map((a) => ({ xAxis: a.at, end: a.end, name: a.text })),
      },
      markArea: {
        silent: true,
        itemStyle: { color: ANNOTATION_COLOR, opacity: 0.12 },
        data: placed.flatMap((a) =>
          a.end ? [[{ xAxis: a.at }, { xAxis: a.end }]] : [],
        ),
      },
    },
    // Filled while a ranged note's flag is hovered, to deepen the shade over its days.
    {
      id: ANNOTATION_HOVER_SERIES,
      type: "line",
      data: [],
      markArea: {
        silent: true,
        itemStyle: { color: ANNOTATION_COLOR, opacity: 0.2 },
        data: [],
      },
    },
  ];
}

type AnnotationHover = { componentType?: string; dataIndex?: number };
const shadeAnnotation = (
  chart: echarts.ECharts,
  range: [number, number] | null,
) =>
  chart.setOption({
    series: [
      {
        id: ANNOTATION_HOVER_SERIES,
        markArea: {
          data: range ? [[{ xAxis: range[0] }, { xAxis: range[1] }]] : [],
        },
      },
    ],
  });
const ANNOTATION_EVENTS = {
  mouseover: (p: AnnotationHover, chart: echarts.ECharts) => {
    if (p.componentType !== "markLine") return;
    const series = chart.getOption().series as {
      id?: string;
      markLine?: { data: { xAxis: number; end?: number }[] };
    }[];
    const note = series.find((s) => s.id === ANNOTATION_SERIES)?.markLine?.data[
      p.dataIndex ?? -1
    ];
    if (note?.end) shadeAnnotation(chart, [note.xAxis, note.end]);
  },
  mouseout: (p: AnnotationHover, chart: echarts.ECharts) => {
    if (p.componentType === "markLine") shadeAnnotation(chart, null);
  },
};

function ExplorerChartPanel({
  exploration,
  comparisonExploration = null,
  compareEnabled = false,
  error,
  submittedExploreState,
  loading,
  animate = true,
  submittedPreviousTimeFrame = null,
  submittedComparisonMode = null,
  serverBigNumberTrends = null,
  hideSingleCompareLegend = false,
  hideSingleSeriesLegend = false,
  annotations,
}: {
  exploration: ProductAnalyticsExploration | null;
  comparisonExploration?: ProductAnalyticsExploration | null;
  compareEnabled?: boolean;
  error: string | null;
  submittedExploreState: ExplorationConfig;
  loading: boolean;
  /** When false, ECharts entry animations are disabled (e.g. for already-seen charts). */
  animate?: boolean;
  submittedPreviousTimeFrame?: ExplorationConfig["dateRange"] | null;
  submittedComparisonMode?: ComparisonMode | null;
  /** Dated notes drawn as dashed lines on a chart over time. */
  annotations?: ChartAnnotation[];
  serverBigNumberTrends?:
    | ProductAnalyticsRunComparisonPayload["bigNumberTrends"]
    | null;
  /** Skip a compare legend that only names this chart's one series (its heading already does). */
  hideSingleCompareLegend?: boolean;
  /** Skip the legend when its only series is the value, e.g. a separate chart whose heading names it. */
  hideSingleSeriesLegend?: boolean;
}) {
  const { theme } = useAppearanceUITheme();
  const { textColor, tooltipBackgroundColor, gridLineColor } =
    getChartThemeColors(theme);
  const chartsContext = useDashboardCharts();
  // Distinct per chart so separate charts and dashboard blocks each link
  const chartId = useId();
  const { getFactMetricById } = useDefinitions();

  // ECharts only auto-resizes on window resize, not when its parent container
  // changes (e.g. a dashboard block being resized via react-grid-layout or the
  // editing drawer collapsing). Observe the wrapper and call resize() so the
  // chart always fills its block.
  const chartInstanceRef = useRef<echarts.ECharts | null>(null);
  const resizeObserverRef = useRef<ResizeObserver | null>(null);
  // Measured plot box. Compare-mode bars are sized in px off this so the previous
  // bar can frame the current one by a fixed pixel amount at any category count.
  const [chartBoxSize, setChartBoxSize] = useState<{
    width: number;
    height: number;
  } | null>(null);
  // Callback ref: attaches the observer when the chart box mounts (it renders
  // conditionally), keeps the chart filling its block, and tracks its size.
  const attachChartWrapper = useCallback((el: HTMLDivElement | null) => {
    resizeObserverRef.current?.disconnect();
    resizeObserverRef.current = null;
    if (!el || typeof ResizeObserver === "undefined") return;
    const sync = () => {
      const chart = chartInstanceRef.current;
      if (chart && !chart.isDisposed()) chart.resize();
      const width = el.clientWidth;
      const height = el.clientHeight;
      setChartBoxSize((prev) =>
        prev &&
        Math.abs(prev.width - width) < 4 &&
        Math.abs(prev.height - height) < 4
          ? prev
          : { width, height },
      );
    };
    sync();
    const ro = new ResizeObserver(sync);
    ro.observe(el);
    resizeObserverRef.current = ro;
  }, []);
  useEffect(() => () => resizeObserverRef.current?.disconnect(), []);

  const renderOpts: RenderOpts = useMemo(
    () => getExplorationRenderOpts(submittedExploreState, getFactMetricById),
    [submittedExploreState, getFactMetricById],
  );
  const { valueFormats, displayCurrency } = useExplorerValueFormats(
    submittedExploreState,
    renderOpts,
  );

  // Empty string hides the axis name; unset falls back to the inferred default.
  const customCategoryAxisName =
    submittedExploreState.chartSettings?.categoryAxisLabel?.trim();
  const valueAxisName = getValueAxisName(submittedExploreState, renderOpts);
  // Horizontal bars put the second value axis on top (see buildValueAxes).
  const hasTopValueAxis =
    (submittedExploreState.chartType === "horizontalBar" ||
      submittedExploreState.chartType === "stackedHorizontalBar") &&
    getSecondaryValueAxisName(renderOpts) !== null;

  const bigNumberComparisonTrends = useMemo(() => {
    if (!compareEnabled) return null;
    if (serverBigNumberTrends?.length) {
      return serverBigNumberTrends.map((t) =>
        t
          ? {
              currentValue: t.currentValue,
              previousValue: t.previousValue,
              pctChange: t.pctChangeFraction,
            }
          : null,
      );
    }
    return computeBigNumberComparisonTrends(
      exploration,
      comparisonExploration,
      submittedExploreState,
      getFactMetricById,
    );
  }, [
    compareEnabled,
    exploration,
    comparisonExploration,
    submittedExploreState,
    getFactMetricById,
    serverBigNumberTrends,
  ]);

  const bigNumberCards = useMemo(() => {
    if (
      !exploration?.result?.rows?.length ||
      submittedExploreState.chartType !== "bigNumber"
    ) {
      return null;
    }
    const row = exploration.result.rows[0];
    if (submittedExploreState.dataset?.type === "funnel") return null;
    if (submittedExploreState.dataset?.type === "journey") return null;
    return renderOpts.values.map((opts, metricIndex) => {
      const cell = row?.values?.[metricIndex];
      const value = cell
        ? getEffectiveMetricValue(cell, opts, row.populationCount)
        : 0;
      return { value, label: opts.seriesName };
    });
  }, [exploration?.result?.rows, submittedExploreState, renderOpts]);

  const tiles = useMemo(
    () =>
      buildBigNumberTiles({
        config: submittedExploreState,
        cards: bigNumberCards,
        renderOpts,
        valueFormats,
        formatValue: (value, format) =>
          formatExplorerValue(value, format, {
            currency: displayCurrency,
            compact: true,
            formatPlain: formatNumber,
          }),
        compareEnabled,
        comparisonExploration,
        getFactMetricById,
      }),
    [
      bigNumberCards,
      comparisonExploration,
      compareEnabled,
      displayCurrency,
      getFactMetricById,
      renderOpts,
      submittedExploreState,
      valueFormats,
    ],
  );

  // Compare is on and the previous-period query finished, but returned no rows
  // (e.g. a grouped breakdown with no prior data that densification can't fill).
  // Surface this explicitly instead of silently dropping the comparison overlay.
  const compareReturnedNoData = useMemo(
    () =>
      compareEnabled &&
      !loading &&
      !!comparisonExploration &&
      !comparisonExploration.result?.rows?.length &&
      !!exploration?.result?.rows?.length,
    [compareEnabled, loading, comparisonExploration, exploration?.result?.rows],
  );

  // Transform ProductAnalyticsResult + exploreState to ECharts format
  const chartConfig = useMemo(() => {
    if (
      !exploration?.result?.rows?.length ||
      !submittedExploreState ||
      ["table", "timeseries-table", "bigNumber"].includes(
        submittedExploreState.chartType,
      ) ||
      // Funnels render through FunnelChart (early-returned below); this
      // ECharts config builder doesn't know how to read `row.steps`.
      submittedExploreState.dataset?.type === "funnel" ||
      submittedExploreState.dataset?.type === "journey"
    )
      return null;
    const chartType = submittedExploreState.chartType;
    const isLineOrArea = chartType === "line" || chartType === "area";
    // Line/area charts get a row for every bucket in the range the result ran
    // over, up to when it ran, so the axis covers the whole range: counts and
    // sums drop to 0 and averages join across (see getJoinGapsSeriesKeys).
    // Bars sort by value, so filled bars would only pile up at the end;
    // they're filled only for a Population, as before.
    const rows =
      isLineOrArea || configHasPopulation(submittedExploreState)
        ? densifyTimeseriesRows(exploration, submittedExploreState, renderOpts)
        : (exploration.result.rows ?? []);
    // Every chart type ranks comparison dates against every bucket, as the
    // table does, whether or not it draws them.
    const currentXValues = getCurrentBucketXValues(
      exploration,
      submittedExploreState,
      renderOpts,
    );
    // Already filled the same way by computeExplorationComparisonPayload.
    const comparisonRows = comparisonExploration?.result?.rows ?? [];

    // Resolve date granularity for tooltip formatting
    const dateDimension = submittedExploreState.dimensions?.find(
      (d) => d.dimensionType === "date",
    );
    const resolvedGranularity: ResolvedGranularity | null = dateDimension
      ? getDateGranularity(
          dateDimension.dateGranularity,
          calculateProductAnalyticsDateRange(submittedExploreState.dateRange),
        )
      : null;
    const firstDimensionIsDate =
      submittedExploreState.dimensions?.[0]?.dimensionType === "date";
    const isHorizontalBar =
      chartType === "horizontalBar" || chartType === "stackedHorizontalBar";
    const isStacked =
      chartType === "stackedBar" || chartType === "stackedHorizontalBar";

    const { uniqueXValues, dataMap, seriesMeta } =
      buildComparisonOverlaySeriesMaps(rows, submittedExploreState, renderOpts);

    const numMetrics = submittedExploreState?.dataset?.values?.length ?? 0;
    const numDimensions = submittedExploreState?.dimensions?.length ?? 0;

    // 2. Compute cumulative totals for sorting
    const seriesTotals: Record<string, number> = {};
    for (const [seriesKey, seriesData] of Object.entries(dataMap)) {
      seriesTotals[seriesKey] = Object.values(seriesData).reduce<number>(
        (sum, point) => sum + (point.value ?? 0),
        0,
      );
    }
    const sortedSeriesKeys = Object.keys(dataMap).sort(
      (a, b) => seriesTotals[b] - seriesTotals[a],
    );

    const isBarType = [
      "bar",
      "stackedBar",
      "stackedHorizontalBar",
      "horizontalBar",
    ].includes(chartType);

    // Bar charts: sort categories by total value; timeseries: chronological
    let sortedXValues: string[];
    if (isBarType) {
      const xValueTotals = computeDimensionTotals(rows, 0, renderOpts);
      // Horizontal bars render bottom-to-top, so sort ascending for largest on top
      sortedXValues = Array.from(uniqueXValues).sort((a, b) =>
        isHorizontalBar
          ? xValueTotals[a] - xValueTotals[b]
          : xValueTotals[b] - xValueTotals[a],
      );
    } else if (firstDimensionIsDate) {
      sortedXValues = sortDateXValues(uniqueXValues);
    } else {
      sortedXValues = Array.from(uniqueXValues).sort();
    }

    // A custom comparison window can hold more buckets than the primary. The
    // axis has to reach the longer of the two, so continue the primary's cadence
    // past its own last bucket; both series read null out there until the
    // comparison's rank-aligned values fill in.
    if (firstDimensionIsDate && !isBarType && resolvedGranularity) {
      const comparisonBucketCount = new Set(
        comparisonRows.map((r) => String(r.dimensions[0] ?? "")),
      ).size;
      const shortfall = comparisonBucketCount - sortedXValues.length;
      const lastBucket = sortedXValues[sortedXValues.length - 1];
      if (shortfall > 0 && lastBucket) {
        sortedXValues = [
          ...sortedXValues,
          ...extendDateBucketsForward({
            resolvedGranularity,
            afterIso: lastBucket,
            count: shortfall,
          }),
        ];
      }
    }
    const populationSeriesKeys = getPopulationSeriesKeys(
      seriesMeta,
      renderOpts,
    );
    fillPopulationSeriesGaps(dataMap, populationSeriesKeys, sortedXValues);

    const populationPhase =
      isLineOrArea && firstDimensionIsDate && exploration.result.populationPhase
        ? toPopulationPhaseDates(exploration.result.populationPhase)
        : null;
    if (populationPhase?.endDate) {
      // Events after the phase aren't counted, so the lines end with it.
      const uncounted = getBucketsAfterPhaseEnd(
        sortedXValues,
        populationPhase.endDate,
      );
      for (const points of Object.values(dataMap)) {
        for (const x of uncounted) points[x] = { value: null };
      }
    }
    const phaseMarkers = populationPhase
      ? getPopulationPhaseMarkers({
          phase: populationPhase,
          bucketIsos: sortedXValues,
          range: calculateProductAnalyticsDateRange(
            submittedExploreState.dateRange,
          ),
        })
      : [];
    const joinGapsSeriesKeys = getJoinGapsSeriesKeys(seriesMeta, renderOpts);

    // 3. Build Series (ordered by cumulative total, highest first)
    const seriesColor = (i: number) => CHART_COLORS[i % CHART_COLORS.length];
    const comparisonSeriesColor = (i: number) =>
      COMPARISON_SERIES_COLORS[i % COMPARISON_SERIES_COLORS.length];

    const compareOverlayActive =
      compareEnabled &&
      Boolean(comparisonExploration?.result?.rows?.length) &&
      supportsAlwaysOnComparisonOverlay(chartType);

    // Compare-mode bars draw the (wider) previous period on a second category
    // axis overlaid on the first, so it stays centered behind the current bar.
    const compareCategoryAxisKey: CompareCategoryAxisKey = isHorizontalBar
      ? "yAxisIndex"
      : "xAxisIndex";
    const needsDualCompareAxis = compareOverlayActive && isBarType;

    const comparisonAlignment = getComparisonAlignmentStrategy(
      submittedComparisonMode ?? "previousPeriod",
    );

    const comparisonPeriodLabels = compareOverlayActive
      ? getComparisonPeriodLabels(
          submittedExploreState.dateRange,
          submittedPreviousTimeFrame ?? undefined,
          submittedComparisonMode ?? "previousPeriod",
        )
      : null;

    const alignedComparisonOverlay =
      compareOverlayActive && comparisonRows.length
        ? buildAlignedComparisonOverlayForExplorer({
            sortedXValues,
            currentXValues,
            comparisonRows,
            submittedExploreState,
            renderOpts,
            sortedSeriesKeys,
            firstDimensionIsDate,
            comparisonAlignment,
          })
        : null;
    const alignedComparisonDataForCurrent =
      alignedComparisonOverlay?.alignedMap ?? null;

    const sparseFlatCompareBars =
      compareOverlayActive &&
      !isStacked &&
      (chartType === "bar" || chartType === "horizontalBar") &&
      Boolean(alignedComparisonDataForCurrent) &&
      Boolean(comparisonPeriodLabels);

    const showLineAreaCompareTooltipDates =
      isLineOrArea &&
      compareOverlayActive &&
      Boolean(comparisonPeriodLabels) &&
      Boolean(alignedComparisonOverlay) &&
      firstDimensionIsDate;

    const plotSize = chartBoxSize
      ? {
          width: Math.max(
            1,
            chartBoxSize.width -
              CHART_GRID.left -
              CHART_GRID.right -
              CHART_GRID.axisGutterX,
          ),
          height: Math.max(
            1,
            chartBoxSize.height -
              CHART_GRID.topWithLegend -
              CHART_GRID.bottom -
              CHART_GRID.axisGutterY,
          ),
        }
      : null;

    // Compare-mode bar widths. The current bar is sized in px to ~75% of the
    // category band — matching ECharts' default bar width so it scales with the
    // available space like a normal (compare-off) bar — and the previous bar is
    // `current + 2 * frame`, framing it by a fixed pixel amount per side. The
    // frame scales with the bar width (~25% per side, clamped to [6, 12]px) so a
    // thin bar on a narrow screen isn't dominated by a fat frame. On dense
    // charts the current width is capped so the wider previous bar still fits in
    // the band. Until the plot is measured, both fall back to percentages.
    const COMPARE_BAR_FRAME_MIN_PX = 6;
    const COMPARE_BAR_FRAME_MAX_PX = 12;
    const COMPARE_BAR_FRAME_FRACTION = 0.25;
    const COMPARE_BAR_CURRENT_FRACTION = 0.75;
    const compareBarWidths: {
      current: number | string | undefined;
      previous: number | string | undefined;
    } = (() => {
      if (!needsDualCompareAxis) {
        return { current: undefined, previous: undefined };
      }
      if (!plotSize) {
        return { current: "75%", previous: "81%" };
      }
      const numTicks = Math.max(
        1,
        sparseFlatCompareBars
          ? sortedXValues.length * sortedSeriesKeys.length
          : sortedXValues.length,
      );
      const plotExtent = isHorizontalBar ? plotSize.height : plotSize.width;
      const band = plotExtent / numTicks;
      // Derive the frame from the ideal (uncapped) bar width so it doesn't feed
      // back into the fit-cap below.
      const idealCurrent = band * COMPARE_BAR_CURRENT_FRACTION;
      const framePx = compareBarFramePx(
        idealCurrent,
        COMPARE_BAR_FRAME_MIN_PX,
        COMPARE_BAR_FRAME_MAX_PX,
        COMPARE_BAR_FRAME_FRACTION,
      );
      const frameTotal = 2 * framePx;
      const maxCurrent = Math.max(4, band - frameTotal - 2);
      const currentPx = Math.max(
        4,
        Math.min(Math.round(idealCurrent), maxCurrent),
      );
      return { current: currentPx, previous: currentPx + frameTotal };
    })();

    let categoryAxisValues: string[] = sortedXValues;
    let seriesConfigs: unknown[];

    if (sparseFlatCompareBars && alignedComparisonDataForCurrent) {
      const built = buildExplorerCompareSparseFlatBarSeries({
        sourceSortedXValues: sortedXValues,
        sourceSeriesKeys: sortedSeriesKeys,
        sourceSeriesMeta: seriesMeta,
        currentDataMap: dataMap,
        previousDataMap: alignedComparisonDataForCurrent,
        comparisonPeriodLabels: comparisonPeriodLabels!,
        seriesColor,
        comparisonSeriesColor,
        animate,
        compareCategoryAxisKey,
        currentBarWidth: compareBarWidths.current ?? "58%",
        previousBarWidth: compareBarWidths.previous ?? "66%",
      });
      seriesConfigs = built.series;
      categoryAxisValues = built.flatCategoryData;
    } else {
      seriesConfigs = buildExplorerChartComparisonSeriesList({
        chartType,
        sourceDataMap: dataMap,
        sourceSeriesMeta: seriesMeta,
        sourceSeriesKeys: sortedSeriesKeys,
        sourceSortedXValues: sortedXValues,
        numMetrics,
        numDimensions,
        isStacked,
        compareOverlayActive,
        comparisonPeriodLabels,
        seriesColor,
        comparisonSeriesColor,
        animate,
        compareCategoryAxisKey: needsDualCompareAxis
          ? compareCategoryAxisKey
          : undefined,
        currentBarWidth: compareBarWidths.current,
        previousBarWidth: compareBarWidths.previous,
        joinGapsSeriesKeys,
      });

      if (compareOverlayActive && alignedComparisonDataForCurrent) {
        seriesConfigs = [
          ...seriesConfigs,
          ...buildExplorerChartComparisonSeriesList({
            chartType,
            sourceDataMap: alignedComparisonDataForCurrent,
            sourceSeriesMeta: seriesMeta,
            sourceSeriesKeys: sortedSeriesKeys,
            sourceSortedXValues: sortedXValues,
            numMetrics,
            numDimensions,
            isStacked,
            compareOverlayActive,
            comparisonPeriodLabels,
            previous: true,
            seriesColor,
            comparisonSeriesColor,
            animate,
            compareCategoryAxisKey: needsDualCompareAxis
              ? compareCategoryAxisKey
              : undefined,
            currentBarWidth: compareBarWidths.current,
            previousBarWidth: compareBarWidths.previous,
            joinGapsSeriesKeys,
          }),
        ];
      }
    }

    // "% of Population" values mixed with other modes get a second value
    // axis: on the right of a vertical chart, on top of a horizontal one.
    const secondaryValueAxisName = getSecondaryValueAxisName(renderOpts);
    if (secondaryValueAxisName !== null) {
      seriesConfigs = assignSecondaryValueAxis(
        seriesConfigs,
        isHorizontalBar ? "xAxisIndex" : "yAxisIndex",
      );
    }

    // A lone series that is the value itself is named by the heading; a lone group still needs its legend
    const onlySeriesIsTheValue =
      seriesConfigs.length === 1 &&
      seriesNameFromEChartsSeriesConfig(seriesConfigs[0]) ===
        renderOpts.values[0]?.seriesName;
    const legendShow =
      seriesConfigs.length > 0 &&
      !(hideSingleSeriesLegend && onlySeriesIsTheValue);

    const axisPointerLabelFormatter =
      resolvedGranularity && !sparseFlatCompareBars
        ? (params: { value: string | number }) => {
            const date =
              typeof params.value === "number"
                ? new Date(params.value)
                : parseWarehouseDate(String(params.value));
            return formatDateByGranularity(date, resolvedGranularity);
          }
        : undefined;

    const nameTextStyle = {
      fontSize: 14,
      fontWeight: "bold" as const,
      color: textColor,
    };
    const categoryNameMaxWidth = plotSize
      ? isHorizontalBar
        ? plotSize.height
        : plotSize.width
      : undefined;
    const valueNameMaxWidth = plotSize
      ? isHorizontalBar
        ? plotSize.width
        : plotSize.height
      : undefined;

    // Pin a date axis's ticks to bucket starts; ECharts' own choice ignores
    // bucket size (e.g. hour labels around a single yearly bucket).
    const dateTimeAxis =
      isLineOrArea && firstDimensionIsDate && resolvedGranularity
        ? buildDateTimeAxisOption({
            bucketIsos: sortedXValues,
            granularity: resolvedGranularity,
            plotWidth: plotSize?.width ?? null,
          })
        : null;

    const baseCategoryAxisLabel = {
      color: textColor,
      rotate: isHorizontalBar ? 0 : -45,
      hideOverlap: true,
    };
    let categoryAxisLabel;
    if (dateTimeAxis) {
      categoryAxisLabel = {
        ...baseCategoryAxisLabel,
        ...dateTimeAxis.axisLabel,
      };
    } else if (sparseFlatCompareBars) {
      categoryAxisLabel = {
        ...baseCategoryAxisLabel,
        // Sparse-flat compare bars use "<dimension> — <metric>" categories
        // internally to position each bar pair. Show just the dimension
        // value, once per group, so the axis reads the same as compare-off.
        interval: 0,
        formatter: (value: string, index: number) => {
          const k = Math.max(1, sortedSeriesKeys.length);
          if (index % k !== Math.floor((k - 1) / 2)) return "";
          return sortedXValues[Math.floor(index / k)] ?? "";
        },
      };
    } else {
      categoryAxisLabel = baseCategoryAxisLabel;
    }

    const categoryAxis = {
      type: isLineOrArea ? "time" : "category",
      data: categoryAxisValues,
      ...dateTimeAxis?.axis,
      ...axisTitle(customCategoryAxisName, categoryNameMaxWidth),
      nameLocation: "middle" as const,
      nameTextStyle,
      axisLabel: categoryAxisLabel,
      // Only attach the axisPointer key when we actually have a formatter to
      // apply. Setting `axisPointer: undefined` overwrites ECharts' default
      ...(axisPointerLabelFormatter
        ? {
            axisPointer: {
              label: { formatter: axisPointerLabelFormatter },
            },
          }
        : {}),
      splitLine: { lineStyle: { color: gridLineColor, width: 1 } },
    };

    const primaryAxisFormat = getValueAxisFormat(
      valueFormats,
      renderOpts,
      "primary",
    );
    const primaryValueAxis = {
      type: "value" as const,
      // Anchored to 0 unless a line chart opts out; `scale: true` lets ECharts
      // fit the axis to the data range instead.
      scale:
        chartType === "line" &&
        submittedExploreState.chartSettings?.anchorYAxisToZero === false,
      ...axisTitle(
        getAxisTitleWithUnit(
          valueAxisName,
          primaryAxisFormat,
          submittedExploreState.chartSettings?.valueAxisLabel?.trim() === "",
        ),
        valueNameMaxWidth,
      ),
      nameLocation: "middle" as const,
      nameTextStyle,
      axisLabel: {
        color: textColor,
        formatter: (value: number) =>
          formatExplorerAxisTick(value, primaryAxisFormat, {
            currency: displayCurrency,
            formatPlain: formatNumber,
          }),
      },
      splitLine: { lineStyle: { color: gridLineColor, width: 1 } },
    };
    const valueAxis = buildValueAxes(
      primaryValueAxis,
      secondaryValueAxisName !== null
        ? {
            ...axisTitle(secondaryValueAxisName, valueNameMaxWidth),
            // A % suffix keeps these ticks from reading as counts.
            axisLabel: {
              color: textColor,
              formatter: (value: number) => `${formatNumber(value)}%`,
            },
          }
        : null,
      isHorizontalBar ? "top" : "right",
    );

    // Compare-mode bars overlay the previous period on a second category axis
    // (same categories, hidden) so a wider previous bar stays centered behind
    // the current one. The value axis stays shared so both periods use the same
    // scale and the auto-rounded value labels are preserved.
    // Keep the overlaid axis "shown" (so its axisPointer participates and the
    // linked axis tooltip still gathers the previous-period series — a fully
    // hidden axis is dropped from the tooltip), but hide every visual so it
    // overlays the primary axis invisibly.
    const secondaryCategoryAxis = needsDualCompareAxis
      ? {
          ...categoryAxis,
          axisLine: { show: false },
          axisTick: { show: false },
          axisLabel: { show: false },
          splitLine: { show: false },
          axisPointer: { label: { show: false } },
        }
      : null;
    const categoryAxisOption = secondaryCategoryAxis
      ? [categoryAxis, secondaryCategoryAxis]
      : categoryAxis;

    // Swap axes for horizontal bar
    const xAxis = isHorizontalBar ? valueAxis : categoryAxisOption;
    const yAxis = isHorizontalBar ? categoryAxisOption : valueAxis;

    const tooltipRowOrder = getProductAnalyticsTooltipRowOrder(chartType);

    const seriesValueIndexes = getSeriesValueIndexes(seriesConfigs);
    const formatSeriesValue = (value: number, valueIndex: number | null) =>
      formatExplorerValue(
        value,
        valueIndex !== null ? (valueFormats[valueIndex]?.value ?? "") : "",
        { currency: displayCurrency, formatPlain: formatNumber },
      );
    // A lone series without a date axis keeps ECharts' default tooltip, which
    // needs the value's format handed to it.
    const loneValueIndex =
      seriesValueIndexes.length === 1 ? (seriesValueIndexes[0] ?? null) : null;
    const loneValueHasFormat =
      loneValueIndex !== null &&
      (valueFormats[loneValueIndex]?.value ?? "") !== "";

    const tooltipFormatter = buildExplorerChartTooltipFormatter({
      chartType,
      resolvedGranularity,
      compositeCategoryAxisTooltip: sparseFlatCompareBars,
      firstDimensionIsDate,
      comparisonPeriodLabels,
      showLineAreaCompareTooltipDates,
      alignedComparisonOverlay,
      sortedXValues,
      seriesConfigsLength: seriesConfigs.length,
      formatNumber,
      comparisonAlignment,
      rowOrder: tooltipRowOrder,
      seriesValueAxes: getSeriesValueAxes(seriesConfigs),
      seriesValueFormatters: seriesValueIndexes.map(
        (valueIndex) => (value: number) => formatSeriesValue(value, valueIndex),
      ),
    });

    const phaseSeries = phaseMarkers.length
      ? [
          ...seriesConfigs,
          // Unnamed, so it stays out of the legends and the tooltip.
          {
            type: "line" as const,
            data: [],
            silent: true,
            markLine: {
              silent: true,
              symbol: "none",
              animation: false,
              lineStyle: {
                type: "dashed" as const,
                color: textColor,
                opacity: 0.6,
                width: 1,
              },
              label: {
                formatter: "{b}",
                color: textColor,
                fontSize: 11,
              },
              data: phaseMarkers.map((marker) => ({
                name: marker.label,
                xAxis: marker.time,
                // Each label sits inside the phase, clear of the value axis.
                label: {
                  position:
                    marker.kind === "start"
                      ? ("insideEndBottom" as const)
                      : ("insideEndTop" as const),
                },
              })),
            },
          },
        ]
      : seriesConfigs;

    return {
      // Buckets are parsed as UTC, so UTC ticks show the warehouse's dates and times unshifted.
      useUTC: true,
      tooltip: {
        appendTo: "body",
        trigger: "axis",
        padding: [10, 14],
        backgroundColor: tooltipBackgroundColor,
        textStyle: { color: textColor },
        axisPointer: {
          type: [
            "bar",
            "stackedBar",
            "stackedHorizontalBar",
            "horizontalBar",
          ].includes(chartType)
            ? "shadow"
            : "cross",
        },
        formatter: tooltipFormatter,
        ...(!tooltipFormatter && loneValueHasFormat
          ? {
              valueFormatter: (value: unknown) =>
                typeof value === "number"
                  ? formatSeriesValue(value, loneValueIndex)
                  : "-",
            }
          : {}),
      },
      // Link the overlaid category axes so the axis tooltip gathers both the
      // current and previous series (otherwise it only collects one axis).
      ...(needsDualCompareAxis
        ? { axisPointer: { link: [{ [compareCategoryAxisKey]: "all" }] } }
        : {}),
      legend: {
        // In compare mode a custom HTML legend (ComparisonChartLegend) renders
        // above the chart instead. The ECharts legend stays in the option (so
        // legendSelect/legendUnSelect actions still toggle series) but hidden.
        show: comparisonPeriodLabels ? false : legendShow,
        type: "plain",
        left: "center",
        top: 8,
        width: "88%",
        padding: [8, 0, 20, 0],
        textStyle: { color: textColor },
        // Show "(current)" / "(prior)" in the legend instead of the full date
        // ranges (which are long and wrap). Series names keep the date ranges so
        // the tooltip can still show the exact periods on hover.
        ...(comparisonPeriodLabels
          ? {
              formatter: (name: string) => {
                const { baseName, period } = parseComparisonTooltipSeriesName(
                  name,
                  comparisonPeriodLabels,
                );
                if (period === "current") {
                  return baseName ? `${baseName} (current)` : "current";
                }
                if (period === "previous") {
                  return baseName ? `${baseName} (prior)` : "prior";
                }
                return name;
              },
            }
          : {}),
      },
      xAxis,
      yAxis,
      series:
        firstDimensionIsDate && !isBarType && resolvedGranularity
          ? withAnnotations(
              phaseSeries,
              annotations ?? [],
              sortedXValues,
              resolvedGranularity,
            )
          : phaseSeries,
    };
  }, [
    exploration,
    comparisonExploration,
    compareEnabled,
    submittedExploreState,
    submittedPreviousTimeFrame,
    submittedComparisonMode,
    renderOpts,
    valueFormats,
    displayCurrency,
    textColor,
    gridLineColor,
    tooltipBackgroundColor,
    animate,
    annotations,
    customCategoryAxisName,
    valueAxisName,
    chartBoxSize,
    hideSingleSeriesLegend,
  ]);

  // Custom compare-mode legend model, derived from the chart's actual series so
  // its swatch colors and toggle targets stay in sync. Null when not comparing.
  const compareLegend = useMemo(() => {
    if (!compareEnabled) return null;
    const series = chartConfig?.series;
    if (!Array.isArray(series)) return null;
    const labels = getComparisonPeriodLabels(
      submittedExploreState.dateRange,
      submittedPreviousTimeFrame ?? undefined,
      submittedComparisonMode ?? "previousPeriod",
    );
    const items = buildCompareChartLegendModel(series, labels);
    if (!items.length || (hideSingleCompareLegend && items.length === 1)) {
      return null;
    }
    return { ...labels, items };
  }, [
    compareEnabled,
    chartConfig,
    submittedExploreState.dateRange,
    submittedPreviousTimeFrame,
    submittedComparisonMode,
    hideSingleCompareLegend,
  ]);

  // Series toggled off via the custom compare legend. Reset whenever the legend
  // model changes — new data recreates the chart, clearing its selection too.
  const [hiddenCompareSeries, setHiddenCompareSeries] = useState<Set<string>>(
    new Set(),
  );
  useEffect(() => {
    setHiddenCompareSeries(new Set());
  }, [compareLegend]);

  const toggleCompareSeries = useCallback(
    (seriesNames: string[]) => {
      if (!seriesNames.length) return;
      // If any are visible, hide them all; otherwise show them all. For a
      // single-element array this is a plain per-series toggle.
      const anyVisible = seriesNames.some((n) => !hiddenCompareSeries.has(n));
      const next = new Set(hiddenCompareSeries);
      const chart = chartInstanceRef.current;
      for (const name of seriesNames) {
        if (anyVisible) next.add(name);
        else next.delete(name);
        if (chart && !chart.isDisposed()) {
          chart.dispatchAction({
            type: anyVisible ? "legendUnSelect" : "legendSelect",
            name,
          });
        }
      }
      setHiddenCompareSeries(next);
    },
    [hiddenCompareSeries],
  );

  const hasEmptyData = useMemo(() => {
    if (!exploration?.result?.rows?.length) return true;
    // Funnels carry `steps` instead of `values`; treat a row as empty when
    // neither array has entries (a result row should always be one or the
    // other based on dataset.type).
    return exploration.result.rows.every(
      (r) => !(r.values?.length || r.steps?.length),
    );
  }, [exploration?.result?.rows]);

  if (
    submittedExploreState?.dataset?.type !== "journey" &&
    !shouldChartSectionShow({
      loading,
      error,
      submittedExploreState,
    })
  )
    return null;

  if (loading && !exploration) {
    return (
      <Flex
        p="4"
        style={{ flex: 1, minHeight: 0 }}
        align="center"
        justify="center"
      >
        <LoadingSpinner />
      </Flex>
    );
  }

  const compareNoDataCallout = compareReturnedNoData ? (
    <Box px="4" pt="3">
      <Callout status="info">
        The previous period returned no data, so there&apos;s nothing to compare
        against.
      </Callout>
    </Box>
  ) : null;

  // Funnels have a wholly different visualization than metric/fact-table/
  // data-source datasets. Render the funnel-specific chart and bypass the
  // ECharts config we built above.
  if (submittedExploreState?.dataset?.type === "funnel") {
    return (
      <Flex
        direction="column"
        position="relative"
        style={{
          border: "1px solid var(--gray-a3)",
          borderRadius: "var(--radius-4)",
          flex: 1,
          minHeight: 0,
        }}
      >
        {error ? (
          <Box p="4">
            {isManagedWarehousePendingQueryError(error) ? (
              <ManagedWarehouseNoEventsCallout />
            ) : (
              <Callout status="error">{error}</Callout>
            )}
          </Box>
        ) : (
          <>
            {compareNoDataCallout}
            <FunnelChart
              exploration={exploration}
              comparisonExploration={
                compareEnabled ? comparisonExploration : null
              }
              periodLabels={
                compareEnabled
                  ? getComparisonPeriodLabels(
                      submittedExploreState.dateRange,
                      submittedPreviousTimeFrame ?? undefined,
                      submittedComparisonMode ?? "previousPeriod",
                    )
                  : null
              }
              submittedExploreState={submittedExploreState}
              animate={animate}
            />
          </>
        )}
      </Flex>
    );
  }

  if (submittedExploreState?.dataset?.type === "journey") {
    return (
      <Flex
        direction="column"
        position="relative"
        style={{
          borderRadius: "var(--radius-4)",
          flex: 1,
          minHeight: 0,
        }}
      >
        {error ? (
          <Box mb="3" width="100%">
            {isManagedWarehousePendingQueryError(error) ? (
              <ManagedWarehouseNoEventsCallout />
            ) : (
              <Callout status="error" size="sm">
                {error}
              </Callout>
            )}
          </Box>
        ) : null}
        <JourneyChart
          exploration={exploration}
          submittedExploreState={submittedExploreState}
        />
      </Flex>
    );
  }

  // Big Numbers tiles draw their own rounded border, so they skip this frame.
  const shownTiles = !error && !hasEmptyData && tiles?.length ? tiles : null;

  return (
    <Flex
      direction="column"
      position="relative"
      // Set by its container (the AI Assistant panel, AgentPanel.tsx); as before
      // otherwise.
      style={{
        border: shownTiles
          ? "none"
          : "var(--ai-artifact-inner-border, 1px solid var(--gray-a3))",
        background: shownTiles
          ? "transparent"
          : "var(--ai-artifact-inner-bg, transparent)",
        borderRadius: "var(--radius-4)",
        flex: 1,
        minHeight: 0,
        minWidth: 0,
        width: "100%",
      }}
    >
      {error ? (
        <Box p="4">
          {isManagedWarehousePendingQueryError(error) ? (
            <ManagedWarehouseNoEventsCallout />
          ) : (
            <Callout status="error">{error}</Callout>
          )}
        </Box>
      ) : !exploration ? (
        <Flex
          p="4"
          style={{ textAlign: "center", flex: 1, minHeight: 0 }}
          align="center"
          justify="center"
        >
          <Text color="text-mid" weight="medium">
            No data available. Select a metric to see results.
          </Text>
        </Flex>
      ) : hasEmptyData ? (
        <Flex
          p="4"
          style={{ textAlign: "center", flex: 1, minHeight: 0 }}
          align="center"
          justify="center"
        >
          <Text color="text-mid" weight="medium">
            The query ran successfully, but no data was returned.
          </Text>
        </Flex>
      ) : shownTiles ? (
        <BigNumberTiles
          tiles={shownTiles}
          comparisonText={getBigNumberComparisonText(
            submittedExploreState.dateRange,
            submittedComparisonMode ?? "previousPeriod",
          )}
        />
      ) : bigNumberCards && bigNumberCards.length > 0 ? (
        <Flex
          direction="column"
          p="4"
          style={{ flex: 1, minHeight: 0, minWidth: 0 }}
        >
          <Box
            style={{
              display: "grid",
              flex: 1,
              minHeight: 0,
              width: "100%",
              height: "100%",
              gridTemplateColumns:
                "repeat(auto-fit, minmax(min(100%, max(11rem, calc((100% - 3rem) / 4))), 1fr))",
              gridAutoRows: "minmax(0, 1fr)",
              gap: "var(--space-4)",
              alignItems: "stretch",
            }}
          >
            {bigNumberCards.map((card, metricIndex) => {
              const trend = bigNumberComparisonTrends?.[metricIndex];
              return (
                <Box
                  key={`${card.label}-${metricIndex}`}
                  style={{
                    minWidth: 0,
                    minHeight: 0,
                    height: "100%",
                    display: "flex",
                    flexDirection: "column",
                    alignItems: "center",
                    justifyContent: "center",
                    backgroundColor: "var(--color-panel-solid)",
                    borderRadius: "var(--radius-4)",
                    boxShadow:
                      theme === "dark"
                        ? "0 1px 3px rgba(0, 0, 0, 0.35), 0 2px 8px rgba(0, 0, 0, 0.25)"
                        : "var(--shadow-3)",
                    padding: "var(--space-4)",
                  }}
                >
                  <BigValueChart
                    value={card.value}
                    formatter={(value) =>
                      formatExplorerValue(
                        value,
                        valueFormats[metricIndex]?.value ?? "",
                        {
                          currency: displayCurrency,
                          compact: true,
                          formatPlain: formatNumber,
                        },
                      )
                    }
                    label={card.label}
                    fillContainer
                    compareSlot={
                      trend ? <ComparisonTrendLabel trend={trend} /> : undefined
                    }
                  />
                </Box>
              );
            })}
          </Box>
        </Flex>
      ) : chartConfig ? (
        <Flex
          direction="column"
          style={{ flex: 1, minHeight: 0, minWidth: 0, width: "100%" }}
        >
          {compareNoDataCallout}
          {compareLegend ? (
            <ComparisonChartLegend
              currentLabel={compareLegend.currentLabel}
              previousLabel={compareLegend.previousLabel}
              items={compareLegend.items}
              hiddenSeries={hiddenCompareSeries}
              onToggleSeries={toggleCompareSeries}
              textColor={textColor}
            />
          ) : null}
          <Box
            ref={attachChartWrapper}
            style={{
              flex: 1,
              minHeight: 0,
              minWidth: 0,
              width: "100%",
              overflow: "hidden",
              position: "relative",
            }}
          >
            <EChartsReact
              key={`${submittedExploreState.chartType}:${JSON.stringify(chartConfig)}`}
              notMerge
              option={{
                ...chartConfig,
                ...(animate ? {} : { animation: false }),
                padding: [0, 0, 0, 0],
                grid: {
                  left: CHART_GRID.left,
                  right: CHART_GRID.right,
                  top:
                    (chartConfig.legend?.show
                      ? CHART_GRID.topWithLegend
                      : CHART_GRID.top) +
                    (hasTopValueAxis ? CHART_GRID.topValueAxisTitle : 0),
                  bottom: CHART_GRID.bottom,
                },
              }}
              style={{ width: "100%", height: "100%" }}
              onEvents={annotations?.length ? ANNOTATION_EVENTS : undefined}
              onChartReady={(chart) => {
                chartInstanceRef.current = chart ?? null;
                if (chartsContext && chart) {
                  chartsContext.registerChart(chartId, chart);
                }
              }}
            />
          </Box>
        </Flex>
      ) : (
        <Box p="4" style={{ textAlign: "center" }}>
          <HelperText status="error">Unknown chart type</HelperText>
        </Box>
      )}
    </Flex>
  );
}

/**
 * With `separateValueCharts`, each value is drawn as its own chart so values on
 * different scales (e.g. a ratio beside a count) each get their own axis.
 */
export default function ExplorerChart(
  props: Parameters<typeof ExplorerChartPanel>[0],
) {
  const {
    submittedExploreState,
    exploration,
    comparisonExploration,
    serverBigNumberTrends,
  } = props;
  const { getFactMetricById } = useDefinitions();
  const separate = showsSeparateValueCharts(submittedExploreState);

  const panels = useMemo(() => {
    if (!separate || !datasetHasValues(submittedExploreState.dataset)) {
      return null;
    }
    return submittedExploreState.dataset.values.map((value, i) => {
      const current = sliceExplorationToValue(
        submittedExploreState,
        exploration,
        i,
      );
      return {
        name: getSeparateChartTitle(current.config, i, getFactMetricById),
        config: current.config,
        exploration: current.exploration,
        comparisonExploration: sliceExplorationToValue(
          submittedExploreState,
          comparisonExploration ?? null,
          i,
        ).exploration,
        serverBigNumberTrends: serverBigNumberTrends
          ? [serverBigNumberTrends[i] ?? null]
          : null,
      };
    });
  }, [
    separate,
    submittedExploreState,
    exploration,
    comparisonExploration,
    serverBigNumberTrends,
    getFactMetricById,
  ]);

  if (!panels) return <ExplorerChartPanel {...props} />;

  return (
    <Flex
      direction="column"
      gap="3"
      flexGrow="1"
      minHeight="0"
      minWidth="0"
      overflowY="auto"
    >
      {panels.map((panel, i) => (
        // Values have no stable id; the index is their identity in the config
        <Flex
          key={i}
          direction="column"
          gap="1"
          flexGrow="1"
          flexShrink="0"
          // Share the height equally; scroll only once a chart would drop below its minimum
          flexBasis="0"
          minHeight="140px"
        >
          <TruncatedText text={panel.name} weight="medium" />
          <ExplorerChartPanel
            {...props}
            submittedExploreState={panel.config}
            exploration={panel.exploration}
            comparisonExploration={panel.comparisonExploration}
            serverBigNumberTrends={panel.serverBigNumberTrends}
            // The first chart's legend keys the periods for all; its toggles act on its own metric, which it names
            hideSingleCompareLegend={i > 0}
            hideSingleSeriesLegend
          />
        </Flex>
      ))}
    </Flex>
  );
}
