import { MAX_FACT_TABLE_IDS } from "shared/constants";
import {
  attachPopulationStepSources,
  getPopulationFactTableIds,
  type PopulationStepWithSource,
} from "shared/populations";
import { isDefined } from "shared/util";
import type { PopulationStep } from "shared/validators";
import { useDefinitions } from "@/services/DefinitionsContext";
import useFullFactTables from "@/hooks/useFullFactTables";

/** Pairs steps with what they read, as far as the user can read it. */
export type AttachPopulationStepSources = (
  steps: PopulationStep[],
) => PopulationStepWithSource[];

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
export function usePopulationStepSources() {
  const { getFactTableById } = useDefinitions();
  const attachSources: AttachPopulationStepSources = (steps) =>
    attachPopulationStepSources(steps, {
      factTables: getPopulationFactTableIds(steps)
        .map(getFactTableById)
        .filter(isDefined),
      experiments: [],
    });
  return { attachSources };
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
