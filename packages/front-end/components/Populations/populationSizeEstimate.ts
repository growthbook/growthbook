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
  if (!sizeExploration) return { type: "notCalculated" };
  const members =
    sizeExploration.result?.rows?.[0]?.values?.[0]?.numerator ?? null;
  if (members === null) return { type: "notCalculated" };
  return {
    type: "estimated",
    members,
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
