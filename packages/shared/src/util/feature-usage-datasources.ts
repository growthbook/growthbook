import { DataSourceInterfaceWithParams } from "shared/types/datasource";
import { getActiveFeatureUsageQuery } from "./event-forwarder-warehouse-queries";
import { isManagedWarehouseAwaitingProvisioning } from "./managedWarehouse";
import { isProductionEnvironment } from "./environments";
import { isProjectListValidForProject } from ".";

type FeatureUsageDataSource = Pick<
  DataSourceInterfaceWithParams,
  "id" | "type" | "settings" | "projects"
>;

/**
 * Whether a Feature Flag's evaluations can be read from this Data Source: it
 * has a feature usage query and covers the flag's Project. A Managed
 * Warehouse's query is built when it's read.
 */
export function isFeatureUsageDataSource(
  datasource: FeatureUsageDataSource,
  project: string | undefined,
): boolean {
  if (!isProjectListValidForProject(datasource.projects, project)) {
    return false;
  }
  return !!getActiveFeatureUsageQuery(
    datasource.settings?.queries?.featureUsage,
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

type EnvironmentDataSource = FeatureUsageDataSource &
  Pick<DataSourceInterfaceWithParams, "environments" | "eventForwarderConfig">;

/** The Data Source and environments the Evaluations graph reads from. */
export type FeatureUsageSelection<T> = {
  datasource: T;
  environments: string[];
};

/**
 * The Data Source each environment's evaluations are read from: one that
 * lists the environment, else one that holds any environment. Ties go to the
 * org's default Data Source, then to the first. An environment no Data Source
 * holds is left out.
 */
export function getEnvironmentDataSources<T extends EnvironmentDataSource>(
  candidates: T[],
  environmentIds: string[],
  defaultDataSourceId?: string,
): Map<string, T> {
  const ready = candidates.filter(
    (d) => !isManagedWarehouseAwaitingProvisioning(d),
  );
  const pool = ready.length ? ready : candidates;
  const pick = (matches: T[]) =>
    matches.find((d) => d.id === defaultDataSourceId) ?? matches[0];
  const homes = new Map<string, T>();
  environmentIds.forEach((env) => {
    const listing = pool.filter((d) =>
      getDataSourceEnvironments(d).includes(env),
    );
    // Lists with only deleted environments count as empty, as on the server
    const anyEnvironment = pool.filter(
      (d) =>
        !getDataSourceEnvironments(d).some((e) => environmentIds.includes(e)),
    );
    const home = listing.length ? pick(listing) : pick(anyEnvironment);
    if (home) homes.set(env, home);
  });
  return homes;
}

/**
 * The environments a Data Source can be read for: the ones it lists, or every
 * environment when it lists none that still exist. Unlike getEnvironmentDataSources, an
 * environment can belong to several Data Sources here, so each one stays
 * reachable.
 */
export function getDataSourceServedEnvironments(
  datasource: Pick<
    DataSourceInterfaceWithParams,
    "environments" | "eventForwarderConfig"
  >,
  environmentIds: string[],
): string[] {
  // Deleted environments don't count, as on the server, so a list of only
  // deleted ones means every environment
  const listed = getDataSourceEnvironments(datasource);
  const current = environmentIds.filter((e) => listed.includes(e));
  return current.length ? current : environmentIds;
}

/**
 * What the graph shows before anyone picks: the production environments, from
 * the Data Source that holds the most of them. Without a production
 * environment, every environment of the default Data Source.
 */
export function getDefaultFeatureUsageSelection<
  T extends EnvironmentDataSource,
>(
  candidates: T[],
  environments: { id: string; isProduction?: boolean }[],
  defaultDataSourceId?: string,
): FeatureUsageSelection<T> | null {
  const homes = getEnvironmentDataSources(
    candidates,
    environments.map((e) => e.id),
    defaultDataSourceId,
  );
  const envsIn = (datasource: T, ids: string[]) =>
    ids.filter((id) => homes.get(id)?.id === datasource.id);
  const production = environments
    .filter((e) => homes.has(e.id) && isProductionEnvironment(e))
    .map((e) => e.id);
  if (production.length) {
    // Candidates order, with the org default first, breaks ties
    const ordered = [
      ...candidates.filter((d) => d.id === defaultDataSourceId),
      ...candidates.filter((d) => d.id !== defaultDataSourceId),
    ];
    const best = ordered.reduce((top, d) =>
      envsIn(d, production).length > envsIn(top, production).length ? d : top,
    );
    return { datasource: best, environments: envsIn(best, production) };
  }
  const datasource = getDefaultFeatureUsageDataSource(
    candidates,
    defaultDataSourceId,
  );
  if (!datasource) return null;
  const allIds = environments.map((e) => e.id);
  const own = envsIn(datasource, allIds);
  // Other Data Sources can list every environment the default also serves
  return {
    datasource,
    environments: own.length
      ? own
      : getDataSourceServedEnvironments(datasource, allIds),
  };
}
