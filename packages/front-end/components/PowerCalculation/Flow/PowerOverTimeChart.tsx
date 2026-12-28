import EChartsReact from "echarts-for-react";
import {
  POWER_CALCULATION_TARGET_POWER,
  PowerCalculationSuccessResults,
} from "shared/power";
import { PowerCalculationInterface } from "shared/types/power-calculation";
import {
  CHART_COLORS,
  cssColorToHex,
  getChartThemeColors,
} from "@/components/DataViz/chart-theme";
import { useAppearanceUITheme } from "@/services/AppearanceUIThemeProvider";
import { formatPercent, weeksToDays } from "./powerFlowUtils";

// One colour per metric, shared with the table's row markers.
export const getMetricColor = (index: number) =>
  CHART_COLORS[index % CHART_COLORS.length];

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

  const days = results.weeks.map((_, i) => weeksToDays(i + 1));
  const allPoweredDay =
    results.weekThreshold !== undefined
      ? weeksToDays(results.weekThreshold)
      : null;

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

  // In MDE mode each metric's target is its own expected effect, drawn in its colour.
  const dayMark =
    allPoweredDay !== null
      ? [
          {
            xAxis: String(allPoweredDay),
            lineStyle: { type: "solid" as const, color: markColor },
            label: {
              formatter: `day ${allPoweredDay}`,
              position: "end" as const,
              color: axisLabelColor,
            },
          },
        ]
      : [];
  const powerTargetMark =
    mode === "power"
      ? [
          {
            yAxis: POWER_CALCULATION_TARGET_POWER,
            lineStyle: { type: "dashed" as const, color: markColor },
            label: {
              formatter: `${formatPercent(POWER_CALCULATION_TARGET_POWER)} target`,
              position: "insideEndTop" as const,
              color: axisLabelColor,
            },
          },
        ]
      : [];
  const effectSizes = Object.values(metrics).map((m) => m.effectSize);
  const withMarks = series.map((s, i) => {
    const data = [
      ...(i === 0 ? [...powerTargetMark, ...dayMark] : []),
      ...(mode === "mde"
        ? [
            {
              yAxis: effectSizes[i],
              lineStyle: { type: "dashed" as const, color: getMetricColor(i) },
              // Metrics sharing a target share one label.
              label:
                effectSizes.indexOf(effectSizes[i]) === i
                  ? {
                      formatter: `${formatPercent(effectSizes[i])} target`,
                      position: "insideEndTop" as const,
                      color: axisLabelColor,
                    }
                  : { show: false },
            },
          ]
        : []),
    ];
    return data.length
      ? {
          ...s,
          markLine: {
            silent: true,
            symbol: "none",
            lineStyle: { width: 1 },
            data,
          },
        }
      : s;
  });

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
          // The tooltip's heading: the day and the units exposed by then.
          axisPointer: {
            label: {
              formatter: ({ value }: { value: string | number }) => {
                const users = results.weeks[days.indexOf(Number(value))]?.users;
                return users === undefined
                  ? `Day ${value}`
                  : `Day ${value}: ${Math.round(users).toLocaleString()} units`;
              },
            },
          },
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
        series: withMarks,
      }}
      style={{ width: "100%", height: 320 }}
    />
  );
}
