import { memo, useMemo, useRef } from "react";
import EChartsReact from "echarts-for-react";
import escape from "lodash/escape";
import { useAppearanceUITheme } from "@/services/AppearanceUIThemeProvider";
import { cssColorToHex } from "@/components/DataViz/chart-theme";
import { formatDateByGranularity } from "@/enterprise/components/ProductAnalytics/util";
import { ChartType, FeatureUsageResponse } from "./FeatureUsageGraphContext";
import {
  bucketKey,
  compactNumber,
  getBuckets,
  percent,
  Series,
} from "./featureUsageGraphUtil";

// A theme variable's value, read from the Radix root, for the tooltip, which
// ECharts adds to <body> outside it
function themeVar(name: string) {
  if (typeof document === "undefined") return "";
  return getComputedStyle(
    document.querySelector(".radix-themes") ?? document.documentElement,
  )
    .getPropertyValue(name)
    .trim();
}

/** Rounds up to 1, 2, 2.5 or 5 times a power of 10, for the y-axis top. */
function niceCeil(n: number): number {
  const power = 10 ** Math.floor(Math.log10(n));
  const step = [1, 2, 2.5, 5, 10].find((m) => m * power >= n) ?? 10;
  return step * power;
}

type EvaluationsChartProps = {
  result: NonNullable<FeatureUsageResponse["result"]>;
  series: Series;
  chartType: ChartType;
  mini?: boolean;
};

// The series are rebuilt on every render of the graph, and their options hold
// functions that never compare equal, so each render would redraw the chart.
// A series' counts follow from the result and its key, so comparing those, its
// label, color and total tells whether anything drawn changed.
function sameChart(a: EvaluationsChartProps, b: EvaluationsChartProps) {
  return (
    a.result === b.result &&
    a.chartType === b.chartType &&
    a.mini === b.mini &&
    a.series.length === b.series.length &&
    a.series.every((s, i) => {
      const t = b.series[i];
      return (
        s.value === t.value &&
        s.label === t.label &&
        s.color === t.color &&
        s.total === t.total
      );
    })
  );
}

/**
 * Stacked evaluations per hour or day. The mini size, on each rule, has no
 * axes and is scaled to its own busiest bucket.
 */
const EvaluationsChart = memo(function EvaluationsChart({
  result,
  series,
  chartType,
  mini = false,
}: EvaluationsChartProps) {
  const { theme } = useAppearanceUITheme();
  const chartRef = useRef<EChartsReact>(null);
  // Read once per theme, not on every pointer move: getComputedStyle forces a
  // style recalculation after the tooltip changes the page.
  const tooltipTheme = useMemo(
    () => ({
      muted: themeVar("--gray-11"),
      divider: themeVar("--gray-a5"),
      background: themeVar("--color-panel-solid"),
      text: themeVar("--gray-12"),
      fontSize: parseInt(themeVar("--font-size-1"), 10) || 12,
      radius: themeVar("--radius-3"),
      shadow: themeVar("--shadow-5"),
    }),
    // The theme isn't read here, but switching it changes the variables
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [theme],
  );
  const axisLabelColor = cssColorToHex("var(--gray-11)");
  const buckets = getBuckets(result);
  const keys = buckets.map((b) => bucketKey(b, result.bucket));
  const maxTotal = niceCeil(
    Math.max(
      1,
      ...keys.map((k) =>
        series.reduce((sum, s) => sum + (s.counts.get(k) ?? 0), 0),
      ),
    ),
  );
  // Only the first, middle and last dates are labeled
  const labeled = new Set([
    0,
    Math.floor(buckets.length / 2),
    buckets.length - 1,
  ]);
  // In UTC, like Product Analytics
  const formatBucket = (iso: string, compact = true) =>
    result.bucket === "minute"
      ? iso.slice(11, 16)
      : formatDateByGranularity(new Date(iso), result.bucket, "utc", {
          compact,
          showYear: false,
        });
  // In legend order, most evaluated first and Other last; each row's share of
  // its bucket
  const formatTooltip = (params: unknown) => {
    const points = Array.isArray(params) ? params : [params];
    const index = (points[0] as { dataIndex?: number } | undefined)?.dataIndex;
    if (index === undefined) return "";
    const key = keys[index];
    const bucketTotal = series.reduce(
      (sum, s) => sum + (s.counts.get(key) ?? 0),
      0,
    );
    const { muted } = tooltipTheme;
    // Laid out like RuleEvaluations' popover
    const rows = series
      .map((s) => {
        const n = s.counts.get(key) ?? 0;
        return `<div style="display:flex;align-items:center;justify-content:space-between;gap:12px">
          <span style="display:flex;align-items:center;gap:8px;min-width:0">
            <span style="flex-shrink:0;width:10px;height:10px;border-radius:2px;background:${s.color}"></span>
            <span style="max-width:200px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${escape(s.label)}</span>
          </span>
          <span style="display:flex;gap:8px;white-space:nowrap">
            <span style="font-weight:600">${n.toLocaleString()}</span>
            <span style="width:36px;text-align:right;color:${muted}">${percent(n, bucketTotal)}</span>
          </span>
        </div>`;
      })
      .join("");
    return `<div style="display:flex;flex-direction:column;gap:8px">
      <div style="color:${muted}">${escape(formatBucket(buckets[index], false))} (UTC)</div>
      ${rows}
      <div style="display:flex;justify-content:space-between;gap:12px;border-top:1px solid ${tooltipTheme.divider};padding-top:8px">
        <span>Total</span>
        <span style="display:flex;gap:8px;white-space:nowrap">
          <span style="font-weight:600">${bucketTotal.toLocaleString()}</span>
          <span style="width:36px"></span>
        </span>
      </div>
    </div>`;
  };

  return (
    <EChartsReact
      ref={chartRef}
      key={`${theme}-${chartType}`}
      notMerge
      option={{
        // Describes the chart to screen readers
        aria: { enabled: true },
        grid: mini
          ? { top: 0, right: 0, bottom: 0, left: 0 }
          : { top: 6, right: 0, bottom: 20, left: 36 },
        // The mini chart's click popover shows the same numbers
        tooltip: mini
          ? { show: false }
          : {
              appendTo: "body",
              trigger: "axis",
              // Styled like the design system's Popover
              backgroundColor: tooltipTheme.background,
              borderWidth: 0,
              padding: [12, 14],
              textStyle: {
                color: tooltipTheme.text,
                fontSize: tooltipTheme.fontSize,
              },
              extraCssText: `border-radius: ${tooltipTheme.radius}; box-shadow: ${tooltipTheme.shadow}; min-width: 220px;`,
              formatter: formatTooltip,
              // Beside the pointer, but kept on screen: a tall list of
              // series would otherwise run off the top of the page.
              position: (
                ...args: [
                  point: [number, number],
                  params: unknown,
                  dom: unknown,
                  rect: unknown,
                  size: { contentSize: [number, number] },
                ]
              ) => {
                const [point, , , , size] = args;
                const chart = chartRef.current?.ele?.getBoundingClientRect();
                if (!chart) return point;
                const [w, h] = size.contentSize;
                const gap = 12;
                const margin = 8;
                const x = chart.left + point[0];
                const y = chart.top + point[1];
                const left =
                  x + gap + w <= window.innerWidth - margin
                    ? x + gap
                    : Math.max(margin, x - gap - w);
                const top = Math.min(
                  Math.max(margin, y - h - gap),
                  window.innerHeight - margin - h,
                );
                return [left - chart.left, Math.max(margin, top) - chart.top];
              },
              axisPointer: { type: chartType === "bar" ? "shadow" : "line" },
            },
        xAxis: {
          type: "category",
          data: buckets,
          boundaryGap: chartType === "bar",
          show: !mini,
          axisTick: { show: false },
          axisLine: { lineStyle: { color: cssColorToHex("var(--gray-5)") } },
          axisLabel: {
            color: axisLabelColor,
            fontSize: 11,
            interval: (i: number) => labeled.has(i),
            formatter: (iso: string) => formatBucket(iso),
          },
        },
        // Just 0 and the busiest bucket
        yAxis: {
          type: "value",
          show: !mini,
          min: 0,
          max: maxTotal,
          interval: maxTotal,
          splitLine: { show: false },
          axisLabel: {
            color: axisLabelColor,
            fontSize: 11,
            formatter: (v: number) => compactNumber.format(v),
          },
        },
        series: series.map((s) => ({
          name: s.label,
          type: chartType === "bar" ? "bar" : "line",
          stack: "evaluations",
          ...(chartType === "area"
            ? {
                areaStyle: { opacity: 1 },
                symbol: "none",
                lineStyle: { width: 0 },
              }
            : { barCategoryGap: mini ? "20%" : "10%" }),
          itemStyle: { color: s.color },
          data: keys.map((k) => s.counts.get(k) ?? 0),
        })),
      }}
      // echarts-for-react sets an inline 300px height, which a class can't override
      style={{ width: "100%", height: mini ? 24 : 100 }}
    />
  );
}, sameChart);

export default EvaluationsChart;
