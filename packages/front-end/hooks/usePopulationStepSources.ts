import { MAX_FACT_TABLE_IDS } from "shared/constants";
import {
  attachPopulationStepSources,
  getPopulationExperimentIds,
  getPopulationFactTableIds,
  type PopulationStepWithSource,
} from "shared/populations";
import { isDefined } from "shared/util";
import type { PopulationStep } from "shared/validators";
import { useDefinitions } from "@/services/DefinitionsContext";
import useFullFactTables from "@/hooks/useFullFactTables";
import { useExperiments } from "@/hooks/useExperiments";

/** Pairs steps with what they read, as far as the user can read it. */
export type AttachPopulationStepSources = (
  steps: PopulationStep[],
) => PopulationStepWithSource[];

/** A kind of dependency that failed to load, named as a plural noun. */
export type PopulationDependencyLoadError = {
  dependencies: string;
  retry: () => void;
};

// Tables missing from the definitions were deleted or can't be read, so
// fetching them can't help.
export function getFactTableIdsToLoadInFull(
  steps: PopulationStep[],
  isInDefinitions: (factTableId: string) => boolean,
): string[] {
  return getPopulationFactTableIds(steps)
    .filter(isInDefinitions)
    .slice(0, MAX_FACT_TABLE_IDS);
}

/** Pairs steps with what they read, as the definitions have it. */
export function usePopulationStepSources(steps: PopulationStep[]) {
  const { getFactTableById } = useDefinitions();
  // Archived ones too: a Population keeps working after its experiment is
  // archived.
  const {
    experiments,
    loading,
    error: experimentsError,
    mutateExperiments,
  } = useExperiments(undefined, true, "standard", {
    enabled: getPopulationExperimentIds(steps).length > 0,
  });
  const attachSources: AttachPopulationStepSources = (stepsToAttach) =>
    attachPopulationStepSources(stepsToAttach, {
      factTables: getPopulationFactTableIds(stepsToAttach)
        .map(getFactTableById)
        .filter(isDefined),
      experiments,
    });
  const loadError: PopulationDependencyLoadError | null = experimentsError
    ? { dependencies: "experiments", retry: () => void mutateExperiments() }
    : null;

  return {
    attachSources,
    loading,
    /** Set when steps that read these dependencies can't be checked. */
    loadError,
  };
}

/**
 * The same pairing, with `stepsToLoadInFull` read in full. The definitions
 * leave out JSON sub-fields' types, so a filter on one looks invalid against
 * them.
 */
export function usePopulationStepSourcesInFull(
  attachSources: AttachPopulationStepSources,
  stepsToLoadInFull: PopulationStep[],
) {
  const { getFactTableById } = useDefinitions();
  const fullFactTables = useFullFactTables(
    getFactTableIdsToLoadInFull(
      stepsToLoadInFull,
      (id) => getFactTableById(id) !== null,
    ),
  );
  // A failed request, or a table it left out, falls back to the definitions.
  const withFullColumns = (
    stepWithSource: PopulationStepWithSource,
  ): PopulationStepWithSource => {
    if (stepWithSource.type !== "factTable" || !stepWithSource.factTable) {
      return stepWithSource;
    }
    const { factTable } = stepWithSource;
    return {
      ...stepWithSource,
      factTable: {
        ...factTable,
        columns:
          fullFactTables.getById(factTable.id)?.columns ?? factTable.columns,
      },
    };
  };
  const attachSourcesInFull: AttachPopulationStepSources = (steps) =>
    attachSources(steps).map(withFullColumns);

  return {
    attachSources: attachSourcesInFull,
    loading: !fullFactTables.settled,
  };
}
