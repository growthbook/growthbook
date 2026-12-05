import { DataSourceInterfaceWithParams } from "shared/types/datasource";
import { getActiveFeatureUsageQuery } from "./event-forwarder-warehouse-queries";
import {
  isManagedWarehouse,
  isManagedWarehouseAwaitingProvisioning,
} from "./managedWarehouse";
import { isProjectListValidForProject } from ".";

type FeatureUsageDataSource = Pick<
  DataSourceInterfaceWithParams,
  "id" | "type" | "settings" | "projects"
>;

/**
 * Whether a Feature Flag's evaluations can be read from this Data Source: it
 * has a feature usage query or is the Managed Warehouse, and it covers the
 * flag's Project.
 */
export function isFeatureUsageDataSource(
  datasource: FeatureUsageDataSource,
  project: string | undefined,
): boolean {
  if (!isProjectListValidForProject(datasource.projects, project)) {
    return false;
  }
  return (
    isManagedWarehouse(datasource) ||
    !!getActiveFeatureUsageQuery(datasource.settings?.queries?.featureUsage)
  );
}

/** Data Sources a Feature Flag's evaluations can be read from. */
export function getFeatureUsageDataSources<T extends FeatureUsageDataSource>(
  datasources: T[],
  project: string | undefined,
): T[] {
  return datasources.filter((d) => isFeatureUsageDataSource(d, project));
}

/**
 * The org's default Data Source when it qualifies, otherwise the first one
 * that can be queried now.
 */
export function getDefaultFeatureUsageDataSource<
  T extends FeatureUsageDataSource,
>(candidates: T[], defaultDataSourceId?: string): T | undefined {
  const available = candidates.filter(
    (d) => !isManagedWarehouseAwaitingProvisioning(d),
  );
  return (
    available.find((d) => d.id === defaultDataSourceId) ??
    available[0] ??
    candidates[0]
  );
}

/**
 * Environments a Data Source holds data for; empty means any. An Event
 * Forwarder Data Source holds the environments its forwarder writes.
 */
export function getDataSourceEnvironments(
  datasource: Pick<
    DataSourceInterfaceWithParams,
    "environments" | "eventForwarderConfig"
  >,
): string[] {
  if (datasource.eventForwarderConfig) {
    return datasource.eventForwarderConfig.environments ?? [];
  }
  return datasource.environments ?? [];
}

/** Whether the environments come from the Data Source's Event Forwarder. */
export function dataSourceEnvironmentsFromForwarder(
  datasource: Pick<DataSourceInterfaceWithParams, "eventForwarderConfig">,
): boolean {
  return !!datasource.eventForwarderConfig;
}
