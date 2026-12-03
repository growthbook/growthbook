import type { SavedGroupWarehouseImportInterface } from "shared/validators";
import type { QueryStatus } from "shared/types/query";
import { TooManyRequestsError } from "back-end/src/util/errors";

// shortcut: the whole query result is held in memory, so exports are capped by
// member count. To go higher, stream rows to storage (see the RFC's Warehouse
// streaming tab).
export const MAX_WAREHOUSE_IMPORT_MEMBERS = 10_000;

// shortcut: counted per process, so each back-end process allows this many.
// Streaming removes the memory reason for it, but it still bounds open
// warehouse queries.
export const MAX_RUNNING_WAREHOUSE_IMPORTS = 10;
let runningWarehouseImports = 0;

/**
 * Takes one of this process's import slots, or throws 429 when all
 * MAX_RUNNING_WAREHOUSE_IMPORTS are taken. The returned function gives the
 * slot back and does nothing the second time.
 */
export function reserveWarehouseImportSlot(): () => void {
  if (runningWarehouseImports >= MAX_RUNNING_WAREHOUSE_IMPORTS) {
    throw new TooManyRequestsError(
      "Too many warehouse imports are running right now. Try again in a few minutes.",
    );
  }
  runningWarehouseImports++;
  let released = false;
  return () => {
    if (released) return;
    released = true;
    runningWarehouseImports--;
  };
}

// The query runner renews an import's heartbeat every 30 seconds, so this
// allows a few missed renewals before the import counts as dead.
export const WAREHOUSE_IMPORT_STALE_MS = 2 * 60 * 1000;

/**
 * A remote Saved Group CSV of the given ids. The first line is the attribute
 * name, which the parser reads as a header, so an id equal to it isn't
 * dropped. Every line is quoted, so commas in an id or the attribute name
 * stay one field.
 */
export function toMembersCsv(ids: unknown[], attributeKey: string): string {
  const quote = (value: unknown) => `"${String(value).replace(/"/g, '""')}"`;
  return [attributeKey, ...ids].map(quote).join("\n") + "\n";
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
