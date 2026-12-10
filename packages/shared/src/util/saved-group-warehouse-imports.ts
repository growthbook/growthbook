import type {
  DataSourceProperties,
  DataSourceType,
} from "shared/types/datasource";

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
