import {
  getSinglePopulationStep,
  hasPopulationSourceType,
} from "shared/populations";
import type { ExplorationConfig } from "shared/validators";
import type {
  PopulationPreviewPlan,
  PreviewedPopulation,
} from "@/components/Populations/sources/populationSource";
import { getFactTablePreviewPlan } from "@/components/Populations/sources/factTablePreview";
import { getExperimentPreviewPlan } from "@/components/Populations/sources/experimentPreview";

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
  step satisfies never;
  throw new Error("Unknown Population source type");
}

/** Null when the result on screen isn't a Population's. */
export function getSubmittedPopulationPreviewPlan(
  submitted: Pick<ExplorationConfig, "datasource" | "dataset">,
): PopulationPreviewPlan | null {
  if (submitted.dataset.type !== "population") return null;
  return getPopulationPreviewPlan(
    { datasource: submitted.datasource, steps: submitted.dataset.steps },
    submitted.dataset.unit,
  );
}
