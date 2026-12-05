import { useMemo } from "react";
import { FeatureInterface } from "shared/types/feature";
import {
  featureUsageQueryReturnsColumn,
  getActiveFeatureUsageQuery,
  getDataSourceEnvironments,
  getDefaultFeatureUsageDataSource,
  getFeatureUsageDataSources,
  isManagedWarehouse,
  isProjectListValidForProject,
} from "shared/util";
import { useDefinitions } from "@/services/DefinitionsContext";
import useOrgSettings from "@/hooks/useOrgSettings";
import { useEnvironments } from "@/services/features";
import { useLocalStorage } from "@/hooks/useLocalStorage";

/**
 * The Data Source and environments a Feature Flag's evaluations are read
 * from. Only Data Sources with a feature usage query (or the Managed
 * Warehouse) are offered; environments are limited to the ones the Data
 * Source holds, when it lists them.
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
  const [selectedId, setDatasourceId] = useLocalStorage<string | null>(
    "feature-usage-datasource",
    null,
  );
  const datasource =
    candidates.find((d) => d.id === selectedId) ??
    getDefaultFeatureUsageDataSource(candidates, settings.defaultDataSource) ??
    null;

  // Per Data Source, since each holds different environments
  const [selectedEnvironments, setSelectedEnvironments] = useLocalStorage<
    Record<string, string[]>
  >("feature-usage-environments", {});
  const activeQuery = datasource
    ? getActiveFeatureUsageQuery(datasource.settings?.queries?.featureUsage)
    : undefined;
  // The Managed Warehouse always has an environment column
  const canFilterEnvironments =
    !!datasource &&
    (isManagedWarehouse(datasource) ||
      (!!activeQuery &&
        featureUsageQueryReturnsColumn(activeQuery, "environment")));
  // Deleted environments are left out, since the server rejects them
  const datasourceEnvironments = datasource
    ? getDataSourceEnvironments(datasource).filter((id) =>
        orgEnvironments.some((e) => e.id === id),
      )
    : [];
  const environmentOptions = datasourceEnvironments.length
    ? datasourceEnvironments
    : orgEnvironments.map((e) => e.id);
  const environments =
    datasource && canFilterEnvironments
      ? (selectedEnvironments[datasource.id] ?? []).filter((id) =>
          environmentOptions.includes(id),
        )
      : [];
  const setEnvironments = (envs: string[]) => {
    if (!datasource) return;
    setSelectedEnvironments({ ...selectedEnvironments, [datasource.id]: envs });
  };

  // The Managed Warehouse holds every environment, so it needs no list
  const missingEnvironments =
    canFilterEnvironments &&
    !!datasource &&
    !isManagedWarehouse(datasource) &&
    // Its own list, before deleted environments are left out
    !getDataSourceEnvironments(datasource).length;

  return {
    projectDataSources,
    candidates,
    datasource,
    setDatasourceId,
    environments,
    setEnvironments,
    canFilterEnvironments,
    datasourceEnvironments,
    environmentOptions,
    missingEnvironments,
  };
}
