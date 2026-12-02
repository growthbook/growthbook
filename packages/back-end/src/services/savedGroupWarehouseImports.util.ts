import type { SavedGroupWarehouseImportInterface } from "shared/validators";
import type { QueryStatus } from "shared/types/query";

// shortcut: the whole query result is held in memory, so exports are capped by
// member count. To go higher, stream rows to storage (see the RFC's Warehouse
// streaming tab).
export const MAX_WAREHOUSE_IMPORT_MEMBERS = 500_000;

// The query runner renews an import's heartbeat every 30 seconds, so this
// allows a few missed renewals before the import counts as dead.
export const WAREHOUSE_IMPORT_STALE_MS = 2 * 60 * 1000;

/**
 * A remote Saved Group CSV of the given ids. The first line is the attribute
 * name, which the parser reads as a header, so an id equal to it isn't
 * dropped. Every id is quoted, so ids containing commas stay one field.
 */
export function toMembersCsv(ids: unknown[], attributeKey: string): string {
  const lines = ids.map((id) => `"${String(id).replace(/"/g, '""')}"`);
  return [attributeKey, ...lines].join("\n") + "\n";
}

export function importStatusForQuery(
  status: QueryStatus,
): SavedGroupWarehouseImportInterface["status"] {
  switch (status) {
    case "queued":
    case "running":
      return "running";
    case "succeeded":
      return "success";
    case "failed":
    case "partially-succeeded":
      return "error";
    default: {
      status satisfies never;
      throw new Error(`Unexpected query status: ${status}`);
    }
  }
}
