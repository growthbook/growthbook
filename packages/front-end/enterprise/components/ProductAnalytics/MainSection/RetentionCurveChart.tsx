import { useMemo } from "react";
import { Box, Flex } from "@radix-ui/themes";
import EChartsReact from "echarts-for-react";
import {
  computeRetentionCurve,
  type RetentionCurvePoint,
} from "shared/enterprise";
import type {
  ExplorationConfig,
  ProductAnalyticsExploration,
} from "shared/validators";
import { useAppearanceUITheme } from "@/services/AppearanceUIThemeProvider";
import {
  CHART_COLORS,
  COMPARISON_SERIES_COLORS,
  getChartThemeColors,
} from "@/components/DataViz/chart-theme";
import Text from "@/ui/Text";
import Callout from "@/ui/Callout";
import {
  formatRetentionRate,
  getRetentionCohorts,
  getRetentionSettings,
  retentionPeriodLabel,
} from "./retentionDisplay";

const CURRENT = "Retention";
const IN_PROGRESS = "In progress";
const PREVIOUS = "Previous period";

function toPercent(point: RetentionCurvePoint | undefined): number | null {
  return point?.rate == null ? null : point.rate * 100;
}

function curveFor(
  exploration: ProductAnalyticsExploration | null,
  config: ExplorationConfig | null,
): RetentionCurvePoint[] {
  const settings = getRetentionSettings(config);
  if (!settings) return [];
  return computeRetentionCurve(
    getRetentionCohorts(exploration).map((c) => c.row),
    settings.retentionType,
  );
}

export default function RetentionCurveChart({
  exploration,
  submittedExploreState,
  error,
  loading,
  comparisonExploration = null,
}: {
  exploration: ProductAnalyticsExploration | null;
  submittedExploreState: ExplorationConfig | null;
  error: string | null;
  loading: boolean;
  comparisonExploration?: ProductAnalyticsExploration | null;
}) {
  const { theme } = useAppearanceUITheme();
  const { textColor, tooltipBackgroundColor, gridLineColor } =
    getChartThemeColors(theme);

  const option = useMemo(() => {
    const settings = getRetentionSettings(submittedExploreState);
    const curve = curveFor(exploration, submittedExploreState);
    if (!settings || !curve.length) return null;
    const previous = comparisonExploration
      ? curveFor(comparisonExploration, submittedExploreState)
      : [];

    const labels = curve.map((p) =>
      retentionPeriodLabel(settings.period, p.offset),
    );
    // Finished periods draw solid; the in-progress tail draws dashed, starting
    // from the last finished point so the line stays connected.
    const lastComplete = curve.reduce(
      (last, p, i) => (p.complete && p.rate !== null ? i : last),
      -1,
    );
    const solid = curve.map((p, i) =>
      i <= lastComplete ? toPercent(p) : null,
    );
    const hasDashed = curve.some((p, i) => i > lastComplete && p.rate !== null);
    const dashed = curve.map((p, i) =>
      i >= lastComplete ? toPercent(p) : null,
    );
    const color = CHART_COLORS[0];
    const previousColor = COMPARISON_SERIES_COLORS[1];

    const series = [
      {
        name: CURRENT,
        type: "line",
        data: solid,
        color,
        symbolSize: 6,
        lineStyle: { width: 2 },
        connectNulls: false,
      },
      ...(hasDashed
        ? [
            {
              name: IN_PROGRESS,
              type: "line",
              data: dashed,
              color,
              symbolSize: 6,
              lineStyle: { width: 2, type: "dashed" },
              connectNulls: false,
            },
          ]
        : []),
      ...(previous.length
        ? [
            {
              name: PREVIOUS,
              type: "line",
              data: labels.map((_, i) => toPercent(previous[i])),
              color: previousColor,
              symbolSize: 4,
              lineStyle: { width: 2, type: "dotted" },
              connectNulls: false,
            },
          ]
        : []),
    ];

    return {
      backgroundColor: "transparent",
      textStyle: { color: textColor },
      grid: { left: 56, right: 24, top: 40, bottom: 36 },
      legend: {
        top: 0,
        textStyle: { color: textColor },
        data: series.map((s) => s.name),
      },
      tooltip: {
        trigger: "axis",
        backgroundColor: tooltipBackgroundColor,
        textStyle: { color: textColor },
        formatter: (params: { dataIndex: number }[]) => {
          const index = params[0]?.dataIndex ?? 0;
          const lines = [`<strong>${labels[index]}</strong>`];
          const current = curve[index];
          if (current?.rate != null) {
            lines.push(
              `${formatRetentionRate(current.rate)} retained (${current.retained.toLocaleString()} of ${current.cohortSize.toLocaleString()})${current.complete ? "" : ", period in progress"}`,
            );
          }
          const prior = previous[index];
          if (prior?.rate != null) {
            lines.push(
              `${PREVIOUS}: ${formatRetentionRate(prior.rate)} (${prior.retained.toLocaleString()} of ${prior.cohortSize.toLocaleString()})`,
            );
          }
          return lines.join("<br/>");
        },
      },
      xAxis: {
        type: "category",
        data: labels,
        boundaryGap: false,
        axisLabel: { color: textColor },
      },
      yAxis: {
        type: "value",
        min: 0,
        max: 100,
        axisLabel: { color: textColor, formatter: "{value}%" },
        splitLine: { lineStyle: { color: gridLineColor } },
      },
      series,
    };
  }, [
    exploration,
    comparisonExploration,
    submittedExploreState,
    textColor,
    tooltipBackgroundColor,
    gridLineColor,
  ]);

  if (error && !loading) {
    return (
      <Box mb="3" width="100%">
        <Callout status="error" size="sm">
          {error}
        </Callout>
      </Box>
    );
  }
  if (!option) {
    return (
      <Flex
        p="4"
        style={{ flex: 1, minHeight: 0 }}
        align="center"
        justify="center"
      >
        <Text color="text-mid" weight="medium">
          {loading
            ? "Loading..."
            : "No one did the start event in this date range."}
        </Text>
      </Flex>
    );
  }

  return (
    <Box style={{ flex: 1, minHeight: 0, position: "relative" }}>
      <EChartsReact
        key={theme}
        option={option}
        notMerge
        style={{ width: "100%", height: "100%" }}
      />
    </Box>
  );
}
