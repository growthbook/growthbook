import {
  getSinglePopulationStep,
  hasPopulationSourceType,
} from "shared/populations";
import type {
  PopulationPreviewPlan,
  PreviewedPopulation,
} from "@/components/Populations/sources/populationSource";
import { getFactTablePreviewPlan } from "@/components/Populations/sources/factTablePreview";
import { getExperimentPreviewPlan } from "@/components/Populations/sources/experimentPreview";

/** Null for a Population that isn't a single step. */
export function getPopulationPreviewPlan(
  population: PreviewedPopulation,
  unit: string,
): PopulationPreviewPlan | null {
  const step = getSinglePopulationStep(population);
  if (!step) return null;
  if (hasPopulationSourceType(step, "factTable")) {
    return getFactTablePreviewPlan(population, step, unit);
  }
  if (hasPopulationSourceType(step, "experimentExposure")) {
    return getExperimentPreviewPlan(population, unit);
  }
  throw new Error("Unknown Population source type");
}
