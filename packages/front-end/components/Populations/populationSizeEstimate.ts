import type {
  ApiPopulation,
  ExplorationDateRange,
  PopulationExplorationConfig,
  ProductAnalyticsExploration,
} from "shared/validators";
import { getSinglePopulationStep } from "shared/populations";
import {
  getPopulationMemberCounts,
  getPopulationPreviewConfig,
} from "@/components/Populations/populationUtils";

export type PopulationSizeEstimate =
  | {
      type: "estimated";
      members: number;
      computedAt: Date;
      computedFor: { startDate: Date; endDate: Date };
    }
  | { type: "notCalculated" };

type SizeExploration = Pick<
  ProductAnalyticsExploration,
  "dateStart" | "dateEnd" | "dateUpdated" | "result"
>;

export type PopulationSizeQuery = {
  config: PopulationExplorationConfig;
  readSize: (sizeExploration: SizeExploration | null) => PopulationSizeEstimate;
};

type SizedPopulation = Pick<ApiPopulation, "datasource" | "steps">;

export function getPopulationSizeQuery(
  population: SizedPopulation,
  unit: string,
  dateRange: ExplorationDateRange,
): PopulationSizeQuery {
  const step = getSinglePopulationStep(population);
  if (!step) {
    throw new Error("A Population's size needs a Population with one step");
  }
  const sourceType = step.source.type;
  switch (sourceType) {
    case "factTable":
      return getFactTablePopulationSizeQuery(population, unit, dateRange);
    case "experimentExposure":
      return getExperimentPopulationSizeQuery(population, unit, dateRange);
    default:
      throw new Error(
        `No size query for Population source type ${sourceType satisfies never}`,
      );
  }
}

function getFactTablePopulationSizeQuery(
  population: SizedPopulation,
  unit: string,
  dateRange: ExplorationDateRange,
): PopulationSizeQuery {
  return {
    config: getFactTablePopulationSizeConfig(population, unit, dateRange),
    readSize: readFactTablePopulationSize,
  };
}

// A member is exposed once, so the preview's days add up to the total.
function getExperimentPopulationSizeQuery(
  population: SizedPopulation,
  unit: string,
  dateRange: ExplorationDateRange,
): PopulationSizeQuery {
  return {
    config: getPopulationPreviewConfig(population, unit, dateRange),
    readSize: readExperimentPopulationSize,
  };
}

// No date dimension, so each member counts once, as in an import.
export function getFactTablePopulationSizeConfig(
  population: SizedPopulation,
  unit: string,
  dateRange: ExplorationDateRange,
): PopulationExplorationConfig {
  return {
    ...getPopulationPreviewConfig(population, unit, dateRange),
    dimensions: [],
  };
}

function getDatesComputedFor(sizeExploration: SizeExploration) {
  return {
    startDate: new Date(sizeExploration.dateStart),
    endDate: new Date(sizeExploration.dateEnd),
  };
}

export function readFactTablePopulationSize(
  sizeExploration: SizeExploration | null,
): PopulationSizeEstimate {
  const total = sizeExploration?.result?.rows?.[0]?.values?.[0] ?? null;
  if (!sizeExploration || !total) return { type: "notCalculated" };
  return {
    type: "estimated",
    // A warehouse sums no members to NULL.
    members: total.numerator ?? 0,
    computedAt: new Date(sizeExploration.dateUpdated),
    computedFor: getDatesComputedFor(sizeExploration),
  };
}

function readExperimentPopulationSize(
  previewExploration: SizeExploration | null,
): PopulationSizeEstimate {
  if (!previewExploration) return { type: "notCalculated" };
  return {
    type: "estimated",
    members: getPopulationMemberCounts(previewExploration).total,
    computedAt: new Date(previewExploration.dateUpdated),
    computedFor: getDatesComputedFor(previewExploration),
  };
}
