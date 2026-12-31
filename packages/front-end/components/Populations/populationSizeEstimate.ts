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
      /** A run is replacing this total. */
      recalculating: boolean;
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
    recalculating: false,
    computedFor: {
      startDate: sizeExploration.dateStart,
      endDate: sizeExploration.dateEnd,
    },
  };
}

// The chart shows the submitted definition, not the draft being edited.
export function isSizeQueryOfChart(
  draftSizeConfig: PopulationExplorationConfig | null,
  submittedSizeConfig: PopulationExplorationConfig | null,
): boolean {
  if (!draftSizeConfig || !submittedSizeConfig) return false;
  return isEqual(
    cleanConfigForSubmission(draftSizeConfig).dataset,
    submittedSizeConfig.dataset,
  );
}

export type EstimatedPopulationSize = Extract<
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

// The chart and the total are cached separately, so their days can differ.
export function sizeEstimateForDaysOfChart(
  estimate: PopulationSizeEstimate,
  chart: ChartDates,
): PopulationSizeEstimate {
  switch (estimate.type) {
    case "estimated":
      if (countsDaysOfChart(estimate, chart)) return estimate;
      return estimate.recalculating
        ? { type: "calculating" }
        : { type: "notCalculated" };
    case "notCalculated":
    case "calculating":
    case "failed":
      return estimate;
  }
}

/** A total kept with the size query that produced it. */
export type CalculatedPopulationSize = {
  sizeConfig: PopulationExplorationConfig;
  estimate: EstimatedPopulationSize;
};

// An edit leaves the chart on screen, so its total stays with it.
export function sizeEstimateShownWithChart(
  size: {
    estimate: PopulationSizeEstimate;
    calculated: CalculatedPopulationSize[];
  },
  draftSizeConfig: PopulationExplorationConfig | null,
  submittedSizeConfig: PopulationExplorationConfig | null,
  chart: ChartDates,
): PopulationSizeEstimate {
  if (isSizeQueryOfChart(draftSizeConfig, submittedSizeConfig)) {
    return sizeEstimateForDaysOfChart(size.estimate, chart);
  }
  const calculatedForChart = size.calculated.find((calculated) =>
    isSizeQueryOfChart(calculated.sizeConfig, submittedSizeConfig),
  );
  return calculatedForChart
    ? sizeEstimateForDaysOfChart(calculatedForChart.estimate, chart)
    : { type: "notCalculated" };
}
