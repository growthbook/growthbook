import EChartsReact from "echarts-for-react";
import escape from "lodash/escape";
import { useAppearanceUITheme } from "@/services/AppearanceUIThemeProvider";
import {
  cssColorToHex,
  getChartThemeColors,
} from "@/components/DataViz/chart-theme";
import { formatDateByGranularity } from "@/enterprise/components/ProductAnalytics/util";
import { ChartType, FeatureUsageResponse } from "./FeatureUsageGraphContext";
import {
  bucketKey,
  compactNumber,
  getBuckets,
  percent,
  Series,
} from "./featureUsageGraphUtil";

/** Rounds up to 1, 2, 2.5 or 5 times a power of 10, for the y-axis top. */
function niceCeil(n: number): number {
  const power = 10 ** Math.floor(Math.log10(n));
  const step = [1, 2, 2.5, 5, 10].find((m) => m * power >= n) ?? 10;
  return step * power;
}

/**
 * Stacked evaluations per hour or day. The mini size, on each rule, has no
 * axes and is scaled to its own busiest bucket.
 */
export default function EvaluationsChart({
  result,
  series,
  chartType,
  mini = false,
}: {
  result: NonNullable<FeatureUsageResponse["result"]>;
  series: Series;
  chartType: ChartType;
  mini?: boolean;
}) {
  const { theme } = useAppearanceUITheme();
  const { textColor, tooltipBackgroundColor } = getChartThemeColors(theme);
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
  const formatBucket = (iso: string) =>
    formatDateByGranularity(new Date(iso), result.bucket, "utc", {
      compact: true,
      showYear: false,
    });
  // Top of the stack first, as the bars read; each row's share of its bucket
  const formatTooltip = (params: unknown) => {
    const points = Array.isArray(params) ? params : [params];
    const index = (points[0] as { dataIndex?: number } | undefined)?.dataIndex;
    if (index === undefined) return "";
    const key = keys[index];
    const bucketTotal = series.reduce(
      (sum, s) => sum + (s.counts.get(key) ?? 0),
      0,
    );
    const rows = [...series]
      .reverse()
      .map((s) => {
        const n = s.counts.get(key) ?? 0;
        return `<div style="display:flex;align-items:center;gap:8px">
          <span style="width:10px;height:10px;border-radius:2px;background:${s.color}"></span>
          <span style="flex:1;max-width:220px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${escape(s.label)}</span>
          <strong style="margin-left:12px">${compactNumber.format(n)}</strong>
          <span style="width:36px;text-align:right;opacity:0.7">${percent(n, bucketTotal)}</span>
        </div>`;
      })
      .join("");
    return `<div style="margin-bottom:6px">${escape(
      formatDateByGranularity(new Date(buckets[index]), result.bucket, "utc", {
        compact: false,
        showYear: false,
      }),
    )} (UTC)</div>${rows}`;
  };

  return (
    <EChartsReact
      key={`${theme}-${chartType}`}
      notMerge
      option={{
        // Describes the chart to screen readers
        aria: { enabled: true },
        grid: mini
          ? { top: 0, right: 0, bottom: 0, left: 0 }
          : { top: 6, right: 0, bottom: 20, left: 36 },
        tooltip: {
          appendTo: "body",
          trigger: "axis",
          backgroundColor: tooltipBackgroundColor,
          textStyle: { color: textColor },
          formatter: formatTooltip,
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
            formatter: formatBucket,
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
}
