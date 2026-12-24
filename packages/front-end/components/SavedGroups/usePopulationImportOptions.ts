import type { DataSourceInterface } from "shared/types/datasource";
import { useDefinitions } from "@/services/DefinitionsContext";
import usePermissionsUtil from "@/hooks/usePermissionsUtils";
import { usePopulations } from "@/hooks/usePopulations";
import useFullFactTables from "@/hooks/useFullFactTables";
import {
  getFactTableIdsToFetch,
  getPopulationImportCandidates,
  getPopulationImportOptions,
} from "@/components/SavedGroups/populationImportOptions";

/** The Populations that can fill a remote group by this attribute. */
export function usePopulationImportOptions(
  attributeKey: string,
  groupProjects: string[],
) {
  const { getDatasourceById, getFactTableById } = useDefinitions();
  const permissionsUtil = usePermissionsUtil();
  const { populations, loading, error } = usePopulations();

  const candidates = getPopulationImportCandidates({
    populations,
    groupProjects,
    getDatasourceById,
    attributeKey,
    canQuery: (datasource: Pick<DataSourceInterface, "projects">) =>
      permissionsUtil.canRunProductAnalyticsExplorationQueries(
        datasource,
        "population",
      ),
  });
  const fullFactTables = useFullFactTables(
    getFactTableIdsToFetch({ candidates, attributeKey, getFactTableById }),
  );
  const options = getPopulationImportOptions({
    candidates,
    attributeKey,
    // The full copy's columns, where fetched; otherwise the definitions'
    getFactTableById: (id) => {
      const definition = getFactTableById(id);
      const full = fullFactTables.getById(id);
      return definition && full
        ? { ...definition, columns: full.columns }
        : definition;
    },
  });

  return {
    options,
    populationCount: populations.length,
    // A failed request, or a table it left out, falls back to the
    // definitions rather than blocking every import
    loading: loading || !fullFactTables.settled,
    error,
  };
}
