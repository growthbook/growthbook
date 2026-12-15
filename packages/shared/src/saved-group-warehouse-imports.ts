import type {
  PopulationInterface,
  ResolvedExplorationPopulation,
} from "shared/validators";
import type {
  DataSourceInterface,
  DataSourceProperties,
  DataSourceType,
} from "shared/types/datasource";
import {
  getPopulationRuleViolations,
  type PopulationRuleFactTable,
} from "./populations";
import { resolveSavedPopulation } from "./enterprise/product-analytics/populations";
import { getDataSourceUserIdTypesForAttribute } from "./util/managedWarehouse";
import { isResourceAvailableTo } from "./util/projects";

// Importing a Population's members into a remote Saved Group. Its own module
// rather than part of shared/util, since it depends on the Population rules.

/**
 * Whether a Population on this Data Source can be imported into a remote
 * Saved Group. Imports run SQL, so only SQL Data Sources qualify. Athena's
 * runQuery returns only the first page (999 rows), which would import a
 * partial group; drop it from here once services/athena.ts pages results.
 */
export function isWarehouseImportSupported(
  type: DataSourceType,
  properties: Pick<DataSourceProperties, "queryLanguage"> | undefined,
): boolean {
  return properties?.queryLanguage === "sql" && type !== "athena";
}

// Whether a Population can fill this Saved Group: it must be in every Project
// the group is in. As with a Feature Flag, a group in all Projects can only use
// a Population in all Projects.
export function isPopulationImportableIntoGroup(
  population: { projects?: string[] },
  group: { projects?: string[] },
): boolean {
  return isResourceAvailableTo(population, group);
}

// Warehouses that can't stream hold the whole result in memory, so their
// imports are capped low.
export const MAX_IN_MEMORY_IMPORT_MEMBERS = 10_000;
// Imports streamed to storage also stop at the export's byte limit.
export const MAX_STREAMED_IMPORT_MEMBERS = 10_000_000;

/**
 * The most members a Population on a Data Source with these properties can
 * import. Streaming follows the integration: it's set for those that
 * implement streamQuery.
 */
export function getWarehouseImportMemberLimit(
  properties: Pick<DataSourceProperties, "streamsQueryResults"> | undefined,
): number {
  return properties?.streamsQueryResults
    ? MAX_STREAMED_IMPORT_MEMBERS
    : MAX_IN_MEMORY_IMPORT_MEMBERS;
}

export type ResolvedWarehouseImportPopulation =
  | { ok: true; population: ResolvedExplorationPopulation }
  | { ok: false; message: string };

/**
 * Whether a Population can fill a remote Saved Group by `unit`, and the step
 * its import queries. The server refuses an import with the message; the
 * picker lists only the units that pass. Query permission is the caller's to
 * check, first, so the message can't reveal a Data Source's links.
 */
export function resolveWarehouseImportPopulation({
  population,
  unit,
  datasource,
  attributeKey,
  factTables,
}: {
  population: Pick<
    PopulationInterface,
    "id" | "datasource" | "userIdTypes" | "steps"
  >;
  unit: string;
  datasource: Pick<DataSourceInterface, "id" | "type" | "settings"> & {
    properties?: DataSourceProperties;
  };
  attributeKey: string;
  /** The Fact Tables its steps read. A missing one breaks its definition. */
  factTables: PopulationRuleFactTable[];
}): ResolvedWarehouseImportPopulation {
  if (!isWarehouseImportSupported(datasource.type, datasource.properties)) {
    return {
      ok: false,
      message: "Warehouse imports don't support this Data Source yet.",
    };
  }
  // The unit's IDs are matched against the group's attribute, so they must
  // hold the same values; the admin's link is the only way to know.
  if (
    !getDataSourceUserIdTypesForAttribute(datasource, attributeKey).includes(
      unit,
    )
  ) {
    return {
      ok: false,
      message: `The identifier type "${unit}" isn't linked to the "${attributeKey}" attribute on this Data Source. Link them in the Data Source's identifier types.`,
    };
  }
  const resolved = resolveSavedPopulation({
    population: { populationId: population.id, unit },
    savedPopulation: population,
    datasource: datasource.id,
  });
  // A Population can break after it's saved, e.g. when a Saved Filter it uses
  // is deleted, and the SQL would then drop that filter and widen the group.
  const violations = resolved.ok
    ? getPopulationRuleViolations({
        datasource: datasource.id,
        userIdTypes: [unit],
        steps: [resolved.population],
        factTables,
      })
    : resolved.violations;
  if (!resolved.ok || violations.length) {
    return { ok: false, message: violations.join(" ") };
  }
  return resolved;
}
