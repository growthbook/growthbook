import { useMemo } from "react";
import { FeatureInterface } from "shared/types/feature";
import {
  featureUsageQueryReturnsColumn,
  getActiveFeatureUsageQuery,
  getDataSourceEnvironments,
  getDefaultFeatureUsageSelection,
  getEnvironmentDataSources,
  getFeatureUsageDataSources,
  isManagedWarehouse,
  isProjectListValidForProject,
} from "shared/util";
import { useDefinitions } from "@/services/DefinitionsContext";
import useOrgSettings from "@/hooks/useOrgSettings";
import { useEnvironments } from "@/services/features";
import { useLocalStorage } from "@/hooks/useLocalStorage";

/**
 * The environments a Feature Flag's evaluations are read from, and the Data
 * Source that holds them. Only Data Sources with a feature usage query (or the
 * Managed Warehouse) count. Production environments are shown until someone
 * picks.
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

  // Deleted environments are left out, since the server rejects them
  const homes = useMemo(
    () =>
      getEnvironmentDataSources(
        candidates,
        orgEnvironments.map((e) => e.id),
        settings.defaultDataSource,
      ),
    [candidates, orgEnvironments, settings.defaultDataSource],
  );

  // Remembered, so Overview, Diagnostics and results kept between tabs agree
  const [saved, setSaved] = useLocalStorage<{
    datasourceId: string;
    environments: string[];
  } | null>("feature-usage-selection", null);
  const savedDatasource = candidates.find((d) => d.id === saved?.datasourceId);
  // A saved choice only counts while its environments still live in its Data
  // Source; otherwise the production default applies
  const selection =
    savedDatasource &&
    saved?.environments.length &&
    saved.environments.every((e) => homes.get(e)?.id === savedDatasource.id)
      ? { datasource: savedDatasource, environments: saved.environments }
      : getDefaultFeatureUsageSelection(
          candidates,
          orgEnvironments,
          settings.defaultDataSource,
        );
  const datasource = selection?.datasource ?? null;

  const activeQuery = datasource
    ? getActiveFeatureUsageQuery(datasource.settings?.queries?.featureUsage)
    : undefined;
  const canFilterEnvironments =
    !!activeQuery && featureUsageQueryReturnsColumn(activeQuery, "environment");
  const environments =
    datasource && canFilterEnvironments ? (selection?.environments ?? []) : [];

  // Each Data Source with the environments read from it, in org order
  const environmentGroups = candidates
    .map((d) => ({
      datasource: d,
      environments: orgEnvironments
        .map((e) => e.id)
        .filter((id) => homes.get(id)?.id === d.id),
    }))
    .filter((g) => g.environments.length);

  // Environments combine within one Data Source; one from another Data Source
  // starts a new choice, since a graph reads a single Data Source
  const toggleEnvironment = (env: string) => {
    const home = homes.get(env);
    if (!home || !datasource) return;
    if (home.id !== datasource.id) {
      setSaved({ datasourceId: home.id, environments: [env] });
      return;
    }
    const next = environments.includes(env)
      ? environments.filter((e) => e !== env)
      : [...environments, env];
    // At least one environment stays picked
    if (!next.length) return;
    setSaved({ datasourceId: home.id, environments: next });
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
    toggleEnvironment,
    canFilterEnvironments,
    environmentGroups,
    missingEnvironments,
  };
}
