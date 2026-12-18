import { useMemo } from "react";
import { DataSourceInterfaceWithParams } from "shared/types/datasource";
import { FeatureInterface } from "shared/types/feature";
import {
  featureUsageQueryReturnsColumn,
  getActiveFeatureUsageQuery,
  getDataSourceEnvironments,
  getDataSourceServedEnvironments,
  getDefaultFeatureUsageSelection,
  getFeatureUsageDataSources,
  isManagedWarehouse,
  isManagedWarehouseAwaitingProvisioning,
  isProjectListValidForProject,
} from "shared/util";
import { useDefinitions } from "@/services/DefinitionsContext";
import useOrgSettings from "@/hooks/useOrgSettings";
import { useEnvironments } from "@/services/features";
import { useLocalStorage } from "@/hooks/useLocalStorage";

/** Whether a Data Source's feature usage query returns the environment. */
function filtersEnvironments(datasource: DataSourceInterfaceWithParams) {
  const query = getActiveFeatureUsageQuery(
    datasource.settings?.queries?.featureUsage,
  );
  return !!query && featureUsageQueryReturnsColumn(query, "environment");
}

/**
 * The environments a Feature Flag's evaluations are read from, and the Data
 * Source that holds them. Only Data Sources with a feature usage query (or the
 * Managed Warehouse) count. One environment is read at a time, a production
 * one until someone picks.
 */
export default function useFeatureUsageSource(
  feature: Pick<FeatureInterface, "project">,
) {
  const { datasources } = useDefinitions();
  const settings = useOrgSettings();
  const orgEnvironments = useEnvironments();

  // Offered as setup targets when no Data Source has a feature usage query
  const projectDataSources = useMemo(
    () =>
      datasources.filter((d) =>
        isProjectListValidForProject(d.projects, feature.project),
      ),
    [datasources, feature.project],
  );
  const candidates = useMemo(
    () => getFeatureUsageDataSources(datasources, feature.project),
    [datasources, feature.project],
  );

  // Remembered, so Overview, Diagnostics and results kept between tabs agree
  const [saved, setSaved] = useLocalStorage<{
    datasourceId: string;
    environments: string[];
  } | null>("feature-usage-selection", null);
  const orgEnvironmentIds = useMemo(
    () => orgEnvironments.map((e) => e.id),
    [orgEnvironments],
  );
  // Each Data Source that can be read now, with the environments it serves
  const served = useMemo(() => {
    const ready = candidates.filter(
      (d) => !isManagedWarehouseAwaitingProvisioning(d),
    );
    const pool = ready.length ? ready : candidates;
    return new Map(
      pool.map((d) => [
        d.id,
        getDataSourceServedEnvironments(d, orgEnvironmentIds),
      ]),
    );
  }, [candidates, orgEnvironmentIds]);
  const savedDatasource = candidates.find((d) => d.id === saved?.datasourceId);
  // A saved choice only counts while its Data Source still serves its
  // environments; otherwise the production default applies
  const selection =
    savedDatasource &&
    saved?.environments.length &&
    saved.environments.every((e) => served.get(savedDatasource.id)?.includes(e))
      ? { datasource: savedDatasource, environments: saved.environments }
      : getDefaultFeatureUsageSelection(
          candidates,
          orgEnvironments,
          settings.defaultDataSource,
        );
  const datasource = selection?.datasource ?? null;

  const canFilterEnvironments = !!datasource && filtersEnvironments(datasource);
  // A saved or default choice can hold several environments
  const environments =
    datasource && canFilterEnvironments
      ? (selection?.environments ?? []).slice(0, 1)
      : [];

  // Each Data Source with the environments read from it, in org order
  const environmentGroups = candidates
    .map((d) => ({
      datasource: d,
      environments: served.get(d.id) ?? [],
      canFilterEnvironments: filtersEnvironments(d),
    }))
    .filter((g) => g.environments.length);

  // For a Data Source whose query can't filter environments, which is read
  // whole. Saved with its environments, so the saved choice stays valid.
  const selectDataSource = (id: string) => {
    const group = environmentGroups.find((g) => g.datasource.id === id);
    if (!group) return;
    setSaved({ datasourceId: id, environments: group.environments });
  };

  const selectEnvironment = (env: string, datasourceId: string) => {
    if (!served.get(datasourceId)?.includes(env)) return;
    setSaved({ datasourceId, environments: [env] });
  };

  // The Managed Warehouse holds every environment, so it needs no list
  const missingEnvironments =
    canFilterEnvironments &&
    !!datasource &&
    !isManagedWarehouse(datasource) &&
    !getDataSourceEnvironments(datasource).length;

  return {
    projectDataSources,
    datasource,
    environments,
    selectEnvironment,
    selectDataSource,
    canFilterEnvironments,
    environmentGroups,
    missingEnvironments,
  };
}
