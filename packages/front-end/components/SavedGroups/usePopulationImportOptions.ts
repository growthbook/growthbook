import type { DataSourceInterface } from "shared/types/datasource";
import { useDefinitions } from "@/services/DefinitionsContext";
import usePermissionsUtil from "@/hooks/usePermissionsUtils";
import { usePopulations } from "@/hooks/usePopulations";
import useFullFactTables from "@/hooks/useFullFactTables";
import {
  getFactTableIdsToRecheck,
  getPopulationImportOptions,
} from "@/components/SavedGroups/populationImportOptions";

/** The Populations that can fill a remote group by this attribute. */
export function usePopulationImportOptions(attributeKey: string) {
  const { getDatasourceById, getFactTableById } = useDefinitions();
  const permissionsUtil = usePermissionsUtil();
  const { populations, loading, error } = usePopulations();
  const input = {
    populations,
    getDatasourceById,
    attributeKey,
    canQuery: (datasource: Pick<DataSourceInterface, "projects">) =>
      permissionsUtil.canRunProductAnalyticsExplorationQueries(
        datasource,
        "population",
      ),
  };

  const firstPass = getPopulationImportOptions({ ...input, getFactTableById });
  const recheckIds = getFactTableIdsToRecheck(
    firstPass.broken,
    getFactTableById,
  );
  const fullFactTables = useFullFactTables(recheckIds);
  const result = recheckIds.length
    ? getPopulationImportOptions({
        ...input,
        getFactTableById: (id) => {
          const definition = getFactTableById(id);
          const full = fullFactTables.getById(id);
          return definition && full
            ? { ...definition, columns: full.columns }
            : definition;
        },
      })
    : firstPass;

  return {
    options: result.options,
    populationCount: populations.length,
    // A failed request, or a table it left out, keeps the first verdict
    // rather than blocking every import
    loading: loading || !fullFactTables.settled,
    error,
  };
}
