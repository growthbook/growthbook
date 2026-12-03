import EChartsReact from "echarts-for-react";
import {
  POWER_CALCULATION_TARGET_POWER,
  PowerCalculationSuccessResults,
} from "shared/power";
import { PowerCalculationInterface } from "shared/types/power-calculation";
import {
  cssColorToHex,
  getChartThemeColors,
} from "@/components/DataViz/chart-theme";
import { useAppearanceUITheme } from "@/services/AppearanceUIThemeProvider";
import { formatPercent } from "./powerFlowUtils";

// One colour per metric, shared with the table's row markers.
export const METRIC_COLORS = [
  "#8b5cf6",
  "#3b82f6",
  "#06b6d4",
  "#f59e0b",
  "#ec4899",
  "#10b981",
  "#f97316",
  "#64748b",
];
export const getMetricColor = (index: number) =>
  METRIC_COLORS[index % METRIC_COLORS.length];

// Power (or the smallest detectable effect) for each metric as the experiment
// runs: the same numbers as the table above it, drawn as lines.
export default function PowerOverTimeChart({
  metrics,
  results,
  mode,
}: {
  metrics: PowerCalculationInterface["metrics"];
  results: PowerCalculationSuccessResults;
  mode: "power" | "mde";
}) {
  const { theme } = useAppearanceUITheme();
  const { textColor, tooltipBackgroundColor } = getChartThemeColors(theme);
  const axisLabelColor = cssColorToHex("var(--gray-10)");
  const gridColor = cssColorToHex("var(--gray-5)");
  const markColor = cssColorToHex("var(--gray-9)");

  const days = results.weeks.map((_, i) => (i + 1) * 7);
  const allPoweredDay =
    results.weekThreshold !== undefined ? results.weekThreshold * 7 : null;

  const series = Object.entries(metrics).map(([id, metric], index) => ({
    name: metric.name,
    type: "line" as const,
    symbol: "circle",
    symbolSize: 5,
    lineStyle: { width: 1.5 },
    itemStyle: { color: getMetricColor(index) },
    data: results.weeks.map((week) => {
      const value =
        mode === "power"
          ? week.metrics[id]?.power
          : week.metrics[id]?.effectSize;
      return typeof value === "number" && Number.isFinite(value) ? value : null;
    }),
  }));

  // The target and the day every metric reaches it hang off the first series.
  const marks =
    mode === "power" && series.length
      ? {
          markLine: {
            silent: true,
            symbol: "none",
            lineStyle: { color: markColor, width: 1 },
            data: [
              {
                yAxis: POWER_CALCULATION_TARGET_POWER,
                lineStyle: { type: "dashed" as const },
                label: {
                  formatter: `${formatPercent(POWER_CALCULATION_TARGET_POWER)} target`,
                  position: "insideEndTop" as const,
                  color: axisLabelColor,
                },
              },
              ...(allPoweredDay !== null
                ? [
                    {
                      xAxis: String(allPoweredDay),
                      lineStyle: { type: "solid" as const },
                      label: {
                        formatter: `day ${allPoweredDay}`,
                        position: "end" as const,
                        color: axisLabelColor,
                      },
                    },
                  ]
                : []),
            ],
          },
        }
      : {};

  return (
    <EChartsReact
      key={`${theme}-${mode}`}
      notMerge
      option={{
        grid: { top: 48, right: 16, bottom: 44, left: 48 },
        legend: {
          top: 0,
          icon: "circle",
          itemWidth: 8,
          itemHeight: 8,
          textStyle: { color: textColor, fontSize: 12 },
        },
        tooltip: {
          appendTo: "body",
          trigger: "axis",
          padding: [10, 14],
          backgroundColor: tooltipBackgroundColor,
          textStyle: { color: textColor },
          valueFormatter: (value: unknown) =>
            typeof value === "number" ? formatPercent(value) : "–",
          axisPointer: { type: "line" },
        },
        xAxis: {
          type: "category",
          boundaryGap: false,
          data: days.map(String),
          name: "Days of runtime",
          nameLocation: "middle",
          nameGap: 28,
          nameTextStyle: { color: axisLabelColor },
          axisLine: { lineStyle: { color: gridColor } },
          axisTick: { show: false },
          axisLabel: { color: axisLabelColor },
        },
        yAxis: {
          type: "value",
          min: 0,
          ...(mode === "power" ? { max: 1, interval: 0.2 } : {}),
          axisLabel: {
            color: axisLabelColor,
            formatter: (value: number) => formatPercent(value),
          },
          splitLine: { lineStyle: { color: gridColor } },
        },
        series: series.map((s, i) => (i === 0 ? { ...s, ...marks } : s)),
      }}
      style={{ width: "100%", height: 320 }}
    />
  );
}
