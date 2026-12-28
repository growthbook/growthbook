import { MAX_FACT_TABLE_IDS } from "shared/constants";
import {
  getExperimentIds,
  getFactTableIds,
  type PopulationRuleExperiment,
  type PopulationRuleFactTable,
} from "shared/populations";
import type {
  FactTablePopulationStep,
  SavedExperimentExposurePopulationStep,
} from "shared/validators";
import { useDefinitions } from "@/services/DefinitionsContext";
import useFullFactTables from "@/hooks/useFullFactTables";
import { useExperiments } from "@/hooks/useExperiments";

// Tables missing from the definitions were deleted or can't be read, so
// fetching them can't help.
export function getFactTableIdsToLoadInFull(
  steps: FactTablePopulationStep[],
  isInDefinitions: (factTableId: string) => boolean,
): string[] {
  return getFactTableIds(steps)
    .filter(isInDefinitions)
    .slice(0, MAX_FACT_TABLE_IDS);
}

/**
 * Fact Tables as the definitions have them, with those of `stepsToLoadInFull`
 * read in full. The definitions leave out JSON sub-fields' types, so a filter
 * on one looks invalid against them.
 */
export function useFactTableStepSources(
  stepsToLoadInFull: FactTablePopulationStep[],
) {
  const { getFactTableById } = useDefinitions();
  const fullFactTables = useFullFactTables(
    getFactTableIdsToLoadInFull(
      stepsToLoadInFull,
      (id) => getFactTableById(id) !== null,
    ),
  );
  // A failed request, or a table it left out, falls back to the definitions.
  const getFactTable = (id: string): PopulationRuleFactTable | null => {
    const factTable = getFactTableById(id);
    if (!factTable) return null;
    return {
      ...factTable,
      columns: fullFactTables.getById(id)?.columns ?? factTable.columns,
    };
  };

  return { getFactTable, loading: !fullFactTables.settled };
}

/** `notNeeded` when no step reads an experiment, so nothing is requested. */
export type ExperimentStepSourcesStatus =
  | "notNeeded"
  | "loading"
  | "failed"
  | "ready";

/**
 * The experiments steps read. Archived ones too: a Population keeps working
 * after its experiment is archived.
 */
export function useExperimentStepSources(
  steps: SavedExperimentExposurePopulationStep[],
) {
  const needed = getExperimentIds(steps).length > 0;
  const { experimentsMap, hasLoaded, error, mutateExperiments } =
    useExperiments(undefined, true, "standard", { enabled: needed });

  return {
    getExperiment: (id: string): PopulationRuleExperiment | null =>
      experimentsMap.get(id) ?? null,
    status: getExperimentStepSourcesStatus({
      needed,
      hasLoaded,
      failed: Boolean(error),
    }),
    retry: () => void mutateExperiments(),
  };
}

/** Experiments from an earlier request stay usable when a refresh fails. */
export function getExperimentStepSourcesStatus({
  needed,
  hasLoaded,
  failed,
}: {
  needed: boolean;
  hasLoaded: boolean;
  failed: boolean;
}): ExperimentStepSourcesStatus {
  if (!needed) return "notNeeded";
  if (hasLoaded) return "ready";
  return failed ? "failed" : "loading";
}
