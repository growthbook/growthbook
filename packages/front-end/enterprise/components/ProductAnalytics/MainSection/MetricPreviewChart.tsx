import { Box, Flex } from "@radix-ui/themes";
import type {
  ExplorationConfig,
  ProductAnalyticsExploration,
} from "shared/validators";
import { ago, datetime } from "shared/dates";
import {
  getExplorationRenderOpts,
  getEffectiveMetricValue,
} from "shared/enterprise";
import { useDefinitions } from "@/services/DefinitionsContext";
import Text from "@/ui/Text";
import Tooltip from "@/ui/Tooltip";
import { InfoTip } from "@/components/Experiment/TabbedPage/SetupFieldRow";
import {
  getMetricPreviewPartLabels,
  getMetricPreviewSummary,
} from "@/components/FactTables/MetricEditor/metricPreview";
import { formatPreviewHeadline } from "@/components/QueryPreview/previewUtils";
import { getDailyBuckets } from "@/components/QueryPreview/activityChart";
import DailyBarChart from "@/components/QueryPreview/DailyBarChart";
import PreviewHeadline from "@/components/QueryPreview/PreviewHeadline";
import PreviewEmptyState from "@/components/QueryPreview/PreviewEmptyState";
import FunnelChart from "./FunnelChart";

// Fixed, so widening the preview panel doesn't push the footer off screen.
const CHART_HEIGHT_PX = 240;

// The metric editor's preview: a headline value over daily bars for one
// metric.
export default function MetricPreviewChart({
  exploration,
  submittedExploreState,
}: {
  exploration: ProductAnalyticsExploration;
  submittedExploreState: ExplorationConfig;
}) {
  const { getFactMetricById } = useDefinitions();

  const dataset = submittedExploreState.dataset;
  if (dataset.type === "funnel") {
    return (
      <FunnelChart
        exploration={exploration}
        submittedExploreState={submittedExploreState}
        compact
      />
    );
  }

  const rows = exploration.result?.rows ?? [];
  if (!rows.some((row) => row.values?.length)) {
    return (
      <PreviewEmptyState
        title="No data"
        description="Nothing matched this metric in the last 7 days"
        placeholder={false}
      />
    );
  }

  // Read the submitted definition so stale results keep their own labels.
  const value = dataset.type === "metric" ? dataset.values[0] : null;
  const metric =
    value?.draftMetric ?? getFactMetricById(value?.metricId ?? "") ?? null;
  if (!metric) return null;

  const parts = getMetricPreviewPartLabels(metric.metricType);
  const summary = getMetricPreviewSummary(
    rows,
    metric,
    exploration.dateCreated,
  );
  const renderOpts = getExplorationRenderOpts(
    submittedExploreState,
    getFactMetricById,
  );
  const cellsByDay = new Map(
    rows.map((row) => [
      String(row.dimensions[0] ?? "").slice(0, 10),
      row.values?.[0],
    ]),
  );
  const days = getDailyBuckets(exploration);
  const dailyValue = (day: string) => {
    const cell = cellsByDay.get(day);
    // Metric editor previews never have a Population.
    return cell
      ? (getEffectiveMetricValue(cell, renderOpts.values[0], undefined) ?? 0)
      : 0;
  };

  return (
    <Flex direction="column" minWidth="0" width="100%">
      {!summary ? (
        <Text as="div" color="text-mid">
          No complete days yet
        </Text>
      ) : (
        <Box pb="2" minWidth="0">
          <Text as="div" color="text-mid">
            {summary.label}
            {summary.date && (
              <>
                {" · "}
                <Tooltip content={datetime(summary.date)}>
                  <span>{ago(summary.date)}</span>
                </Tooltip>
              </>
            )}
          </Text>
          <PreviewHeadline
            value={
              summary.value === null
                ? "—"
                : formatPreviewHeadline(summary.value)
            }
            title={summary.value?.toLocaleString()}
          >
            <InfoTip
              content={
                <Box>
                  <Text as="div" size="sm">
                    {summary.label}
                  </Text>
                  {parts && (
                    <Text as="div" size="sm">
                      {parts.numerator} / {parts.denominatorTotal}
                    </Text>
                  )}
                  {metric.metricType === "proportion" && (
                    <Text as="div" size="sm">
                      Units matching the metric’s conditions each day, not an
                      experiment conversion rate. A unit may appear on multiple
                      days.
                    </Text>
                  )}
                </Box>
              }
            />
          </PreviewHeadline>
          {parts && summary.denominator !== null && (
            <Text as="div" color="text-mid">
              ={" "}
              {summary.numerator.toLocaleString(undefined, {
                maximumFractionDigits: 2,
              })}{" "}
              /{" "}
              {summary.denominator.toLocaleString(undefined, {
                maximumFractionDigits: 2,
              })}
            </Text>
          )}
        </Box>
      )}
      <DailyBarChart
        height={CHART_HEIGHT_PX}
        dailyValues={days.map((day) => ({ day, value: dailyValue(day) }))}
        ranAt={exploration.dateCreated}
        seriesName={metric.name}
        tooltipLines={(day, value) => {
          const cell = cellsByDay.get(day);
          const lines = [`Value: ${formatPreviewHeadline(value)}`];
          if (parts) {
            lines.push(
              `${parts.numerator}: ${formatPreviewHeadline(cell?.numerator ?? 0)}`,
              `${parts.denominator}: ${formatPreviewHeadline(cell?.denominator ?? 0)}`,
            );
          }
          return lines;
        }}
      />
    </Flex>
  );
}
