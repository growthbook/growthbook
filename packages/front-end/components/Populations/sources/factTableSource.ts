import { getRowFilterViolation } from "shared/populations";
import type { FactTableInterface, RowFilter } from "shared/types/fact-table";
import {
  type FactTableSourceDraft,
  toFactTableStep,
} from "@/components/Populations/populationUtils";
import type { PopulationSourceState } from "@/components/Populations/sources/populationSource";

type LoadedFactTable = Omit<FactTableInterface, "sql">;

export function isRowFilterComplete(
  filter: RowFilter,
  factTable: LoadedFactTable | null,
): boolean {
  return getRowFilterViolation(filter, factTable ?? undefined) === null;
}

// toFactTableStep drops a threshold with no comparison.
export function thresholdNeedsAmount(
  draft: FactTableSourceDraft,
  thresholdOpen: boolean,
): boolean {
  return thresholdOpen && !draft.aggregateFilter.trim();
}

export function resolveFactTableSource(
  draft: FactTableSourceDraft,
  {
    factTable,
    listedFactTable,
    thresholdOpen,
  }: {
    /** Null when the chosen fact table was deleted or can't be read. */
    factTable: LoadedFactTable | null;
    /** As the definitions list has it, which names its Projects. */
    listedFactTable: { name: string; projects?: string[] } | null;
    thresholdOpen: boolean;
  },
): PopulationSourceState {
  if (!draft.datasource) {
    return { datasourceId: null, todo: ["select a Data Source"], chosen: null };
  }
  if (!draft.factTableId) {
    return {
      datasourceId: draft.datasource,
      todo: ["select a fact table"],
      chosen: null,
    };
  }
  const step = toFactTableStep(draft);
  // An unfinished filter adds no SQL, so the query would ignore it.
  const finishedFilters = step.rowFilters.filter((filter) =>
    isRowFilterComplete(filter, factTable),
  );
  const todo = !factTable
    ? ["select another fact table"]
    : [
        ...(finishedFilters.length < step.rowFilters.length
          ? ["finish or remove unfinished row filters"]
          : []),
        ...(thresholdNeedsAmount(draft, thresholdOpen)
          ? ["enter a threshold amount"]
          : []),
      ];
  return {
    datasourceId: draft.datasource,
    todo,
    chosen: {
      stepWithSource: {
        type: "factTable",
        step: { ...step, rowFilters: finishedFilters },
        factTable,
      },
      projectDependencies: {
        factTables: listedFactTable ? [listedFactTable] : [],
        experiments: [],
      },
      supportedIdTypes: factTable ? factTable.userIdTypes : null,
      step: todo.length ? null : step,
    },
  };
}
