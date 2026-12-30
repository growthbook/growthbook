import { memo, useEffect, useMemo, useRef } from "react";
import EChartsReact from "echarts-for-react";
import escape from "lodash/escape";
import { useAppearanceUITheme } from "@/services/AppearanceUIThemeProvider";
import { cssColorToHex } from "@/components/DataViz/chart-theme";
import { formatDateByGranularity } from "@/enterprise/components/ProductAnalytics/util";
import {
  ChartType,
  FeatureUsageResponse,
  RuleNumbers,
} from "./FeatureUsageGraphContext";
import {
  bucketKey,
  compactNumber,
  getBuckets,
  OTHER,
  percent,
  Series,
  swatchBackground,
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

const hatches = new Map<string, HTMLCanvasElement>();
// Diagonal stripes over a light tint of the color, as an ECharts fill pattern
function hatch(color: string) {
  const cached = hatches.get(color);
  if (cached) return cached;
  const size = 6;
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext("2d");
  if (ctx) {
    ctx.fillStyle = color;
    ctx.globalAlpha = 0.35;
    ctx.fillRect(0, 0, size, size);
    ctx.globalAlpha = 1;
    ctx.strokeStyle = color;
    ctx.lineWidth = 1.5;
    // Corner pieces keep the stripes continuous across tiles
    ctx.beginPath();
    ctx.moveTo(0, size);
    ctx.lineTo(size, 0);
    ctx.moveTo(-1, 1);
    ctx.lineTo(1, -1);
    ctx.moveTo(size - 1, size + 1);
    ctx.lineTo(size + 1, size - 1);
    ctx.stroke();
  }
  hatches.set(color, canvas);
  return canvas;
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
  /** Without the day tooltip, such as on a touch screen inside a popover. */
  noTooltip?: boolean;
  /** Rule numbers, when the series are rules. */
  rules?: RuleNumbers;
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
    a.noTooltip === b.noTooltip &&
    a.rules === b.rules &&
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
  noTooltip = false,
  rules,
}: EvaluationsChartProps) {
  const { theme } = useAppearanceUITheme();
  const chartRef = useRef<EChartsReact>(null);
  // echarts-for-react resizes a few frames late, so a layout change shows the
  // old width; ResizeObserver runs before the next paint
  useEffect(() => {
    const chart = chartRef.current;
    if (!chart?.ele) return;
    // Skips the call observe() makes at once, which would cancel the draw animation
    let first = true;
    const observer = new ResizeObserver(() => {
      if (first) first = false;
      else chart.getEchartsInstance().resize();
    });
    observer.observe(chart.ele);
    return () => observer.disconnect();
  }, [theme, chartType]);
  // Read once per theme, not on every pointer move: getComputedStyle forces a
  // style recalculation after the tooltip changes the page.
  const tooltipTheme = useMemo(
    () => ({
      muted: themeVar("--gray-11"),
      divider: themeVar("--gray-a5"),
      background: themeVar("--color-panel-solid"),
      text: themeVar("--gray-12"),
      // A soft gray Badge's colors
      badgeBackground: themeVar("--gray-a3"),
      badgeText: themeVar("--gray-a11"),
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
  const stacked = chartType !== "line";
  // Stacked charts reach the bucket's total; lines only their largest value
  const maxTotal = niceCeil(
    Math.max(
      1,
      ...keys.map((k) =>
        stacked
          ? series.reduce((sum, s) => sum + (s.counts.get(k) ?? 0), 0)
          : Math.max(0, ...series.map((s) => s.counts.get(k) ?? 0)),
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
  // Most evaluated in that bucket first and Other last, so the order can
  // differ from the legend's; each row's share of its bucket
  const formatTooltip = (params: unknown) => {
    const points = Array.isArray(params) ? params : [params];
    const index = (points[0] as { dataIndex?: number } | undefined)?.dataIndex;
    if (index === undefined) return "";
    const key = keys[index];
    const bucketTotal = series.reduce(
      (sum, s) => sum + (s.counts.get(key) ?? 0),
      0,
    );
    const { muted, badgeBackground, badgeText } = tooltipTheme;
    // The number badge a rule's card shows; "Rule" when it has no description
    const name = (s: Series[number]) => {
      const rule = rules?.get(s.value);
      const label = `<span style="max-width:200px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${escape(rule && !rule.described ? "Rule" : s.label)}</span>`;
      if (!rule) return label;
      return `<span style="flex-shrink:0;display:inline-flex;align-items:center;justify-content:center;min-width:16px;height:16px;padding:0 4px;box-sizing:border-box;border-radius:9999px;font-size:10px;line-height:12px;background:${badgeBackground};color:${badgeText}">${rule.number}</span>${label}`;
    };
    // Laid out like RuleEvaluations' popover
    // sort is stable, so ties keep the legend's order
    const rows = [...series]
      .sort(
        (a, b) =>
          Number(a.value === OTHER) - Number(b.value === OTHER) ||
          (b.counts.get(key) ?? 0) - (a.counts.get(key) ?? 0),
      )
      .map((s) => {
        const n = s.counts.get(key) ?? 0;
        return `<div style="display:flex;align-items:center;justify-content:space-between;gap:12px">
          <span style="display:flex;align-items:center;gap:8px;min-width:0">
            <span style="flex-shrink:0;width:10px;height:10px;border-radius:2px;background:${swatchBackground(s)}"></span>
            ${name(s)}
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

  // Other's many small values are hatched, so they don't read as one big one;
  // a line can't take a pattern, so Other's is dashed instead
  const fill = (s: Series[number]) =>
    s.value === OTHER && chartType !== "line" && typeof document !== "undefined"
      ? { image: hatch(s.color), repeat: "repeat" as const }
      : s.color;

  return (
    <EChartsReact
      ref={chartRef}
      key={`${theme}-${chartType}`}
      notMerge
      option={{
        // Describes the chart to screen readers
        aria: { enabled: true },
        // As Product Analytics' charts; ECharts' default takes a second
        animationDuration: 300,
        grid: mini
          ? { top: 0, right: 0, bottom: 0, left: 0 }
          : { top: 6, right: 0, bottom: 20, left: 36 },
        // The mini chart's click popover shows the same numbers
        tooltip:
          mini || noTooltip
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
          // Hover only drives the axis tooltip; a highlight or hand cursor
          // would suggest a click does something
          silent: true,
          emphasis: { disabled: true },
          ...(stacked && { stack: "evaluations" }),
          ...(chartType === "area"
            ? {
                areaStyle: { opacity: 1 },
                symbol: "none",
                lineStyle: { width: 0 },
              }
            : chartType === "line"
              ? { symbol: "none", lineStyle: { width: mini ? 1 : 2 } }
              : { barCategoryGap: mini ? "20%" : "10%" }),
          itemStyle: { color: fill(s) },
          ...(s.value === OTHER &&
            chartType === "area" && {
              areaStyle: { opacity: 1, color: fill(s) },
            }),
          ...(s.value === OTHER &&
            chartType === "line" && {
              lineStyle: { width: mini ? 1 : 2, type: "dashed" },
            }),
          data: keys.map((k) => s.counts.get(k) ?? 0),
        })),
      }}
      // echarts-for-react sets an inline 300px height, which a class can't override
      style={{ width: "100%", height: mini ? 24 : 100 }}
    />
  );
}, sameChart);

export default EvaluationsChart;
