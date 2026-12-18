import type {
  ExplorationDateRange,
  PopulationInterface,
  PopulationStep,
} from "shared/validators";
import type {
  DataSourceInterface,
  DataSourceProperties,
  DataSourceType,
} from "shared/types/datasource";
import {
  getPopulationEntry,
  getPopulationRuleViolations,
  type PopulationDependencies,
} from "./populations";
import { checkSavedPopulation } from "./enterprise/product-analytics/populations";
import { getDataSourceUserIdTypesForAttribute } from "./util/managedWarehouse";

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

export type WarehouseImportCheck =
  | { ok: true; step: PopulationStep }
  | { ok: false; message: string };

/**
 * Whether a Population can fill a remote Saved Group by `unit`, and the step
 * its import queries. The server refuses an import with the message; the
 * picker lists only the units that pass. Query permission is the caller's to
 * check, first, so the message can't reveal a Data Source's links.
 */
export function checkWarehouseImportPopulation({
  population,
  unit,
  datasource,
  attributeKey,
  factTables,
  experiments,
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
  /** What its steps read. A missing one breaks its definition. */
  factTables: PopulationDependencies["factTables"];
  experiments: PopulationDependencies["experiments"];
}): WarehouseImportCheck {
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
  const checked = checkSavedPopulation({
    savedPopulation: population,
    unit,
    datasource: datasource.id,
  });
  if (!checked.ok) {
    return { ok: false, message: checked.violations.join(" ") };
  }
  // A Population can break after it's saved, e.g. when a Saved Filter it uses
  // is deleted, and the SQL would then drop that filter and widen the group.
  const violations = getPopulationRuleViolations(
    { userIdTypes: [unit], steps: [checked.step] },
    { datasource, factTables, experiments },
  );
  if (violations.length) {
    return { ok: false, message: violations.join(" ") };
  }
  return { ok: true, step: checked.step };
}

/**
 * The dates an import of a Population that passed
 * `checkWarehouseImportPopulation` starts on, before anyone chooses. Members
 * who can only enter in a fixed period are all inside it, however long ago it
 * ended; an open period runs to `now`. Otherwise the most recent members.
 */
export function getDefaultImportDateRange(
  population: Pick<PopulationInterface, "userIdTypes" | "steps">,
  dependencies: Pick<PopulationDependencies, "datasource" | "experiments">,
  now: Date,
): ExplorationDateRange {
  const entry = getPopulationEntry(population, dependencies);
  if (entry.type === "anyDate") return { predefined: "last30Days" };
  return {
    predefined: "customDateRange",
    startDate: entry.period.startDate.toISOString(),
    endDate: (entry.period.endDate ?? now).toISOString(),
  };
}
