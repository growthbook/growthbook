import type {
  ApiPopulation,
  ExplorationConfig,
  PopulationExplorationConfig,
  ProductAnalyticsExploration,
} from "shared/validators";
import { isEqual } from "lodash";
import { getPopulationPreviewConfig } from "@/components/Populations/populationUtils";
import { cleanConfigForSubmission } from "@/enterprise/components/ProductAnalytics/util";

export type PopulationSizeEstimate =
  | {
      type: "estimated";
      members: number;
      computedAt: Date;
      /** The dates counted, which can differ from the dates asked for. */
      computedFor: { startDate: string; endDate: string };
    }
  | { type: "notCalculated" }
  | { type: "calculating" }
  | { type: "failed"; message: string };

// No date dimension, so a member counts once, as an import counts them.
export function getFactTablePopulationSizeConfig(
  population: Pick<ApiPopulation, "datasource" | "steps">,
  unit: string,
  dateRange: ExplorationConfig["dateRange"],
): PopulationExplorationConfig {
  return {
    ...getPopulationPreviewConfig(population, unit, dateRange),
    dimensions: [],
  };
}

export function readFactTablePopulationSize(
  sizeExploration: Pick<
    ProductAnalyticsExploration,
    "dateStart" | "dateEnd" | "dateUpdated" | "result"
  > | null,
): Extract<PopulationSizeEstimate, { type: "estimated" | "notCalculated" }> {
  const total = sizeExploration?.result?.rows?.[0]?.values?.[0] ?? null;
  if (!sizeExploration || !total) return { type: "notCalculated" };
  return {
    type: "estimated",
    // A warehouse sums no members to NULL.
    members: total.numerator ?? 0,
    computedAt: sizeExploration.dateUpdated,
    computedFor: {
      startDate: sizeExploration.dateStart,
      endDate: sizeExploration.dateEnd,
    },
  };
}

// The chart on screen is the submitted definition's, which an edit leaves behind.
export function isSizeQueryOfChart(
  draftSizeConfig: PopulationExplorationConfig | null,
  chartSizeConfig: PopulationExplorationConfig | null,
): boolean {
  if (!draftSizeConfig || !chartSizeConfig) return false;
  return isEqual(
    cleanConfigForSubmission(draftSizeConfig).dataset,
    chartSizeConfig.dataset,
  );
}

type EstimatedPopulationSize = Extract<
  PopulationSizeEstimate,
  { type: "estimated" }
>;
type ChartDates = Pick<ProductAnalyticsExploration, "dateStart" | "dateEnd">;

function utcDay(isoDate: string): string {
  return isoDate.slice(0, 10);
}

function countsDaysOfChart(
  estimate: EstimatedPopulationSize,
  chart: ChartDates,
): boolean {
  return (
    utcDay(estimate.computedFor.startDate) === utcDay(chart.dateStart) &&
    utcDay(estimate.computedFor.endDate) === utcDay(chart.dateEnd)
  );
}

// The cache answers the chart and the total separately, each from a run up to a few days old.
export function sizeEstimateForDaysOfChart(
  estimate: PopulationSizeEstimate,
  chart: ChartDates,
  calculating: boolean,
): PopulationSizeEstimate {
  switch (estimate.type) {
    case "estimated":
      if (countsDaysOfChart(estimate, chart)) return estimate;
      return calculating ? { type: "calculating" } : { type: "notCalculated" };
    case "notCalculated":
    case "calculating":
    case "failed":
      return estimate;
  }
}

export function sizeEstimateShownWithChart(
  size: { estimate: PopulationSizeEstimate; calculating: boolean },
  draftSizeConfig: PopulationExplorationConfig | null,
  chartSizeConfig: PopulationExplorationConfig | null,
  chart: ChartDates,
): PopulationSizeEstimate {
  if (!isSizeQueryOfChart(draftSizeConfig, chartSizeConfig)) {
    return { type: "notCalculated" };
  }
  return sizeEstimateForDaysOfChart(size.estimate, chart, size.calculating);
}
