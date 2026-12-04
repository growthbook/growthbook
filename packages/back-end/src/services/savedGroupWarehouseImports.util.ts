import type {
  SavedGroupWarehouseImportInterface,
  SavedGroupWarehouseImportResponse,
} from "shared/validators";
import type { QueryStatus } from "shared/types/query";
import { TooManyRequestsError } from "back-end/src/util/errors";
import { deleteFile } from "back-end/src/services/files";
import type { Context } from "back-end/src/models/BaseModel";

// shortcut: the whole query result is held in memory, so exports are capped by
// member count. To go higher, stream rows to storage (see the RFC's Warehouse
// streaming tab).
export const MAX_WAREHOUSE_IMPORT_MEMBERS = 10_000;

// Ids are cast to text in SQL, and SQL Server's cast (varchar(256)) silently
// cuts longer ones to 256 characters. Allowing at most 255 means a cut id
// always fails this limit instead of being imported as the wrong id.
export const MAX_WAREHOUSE_IMPORT_ID_LENGTH = 255;

// shortcut: counted per process, so each back-end process allows this many.
// Streaming removes the memory reason for it, but it still bounds open
// warehouse queries.
export const MAX_RUNNING_WAREHOUSE_IMPORTS = 10;
let runningWarehouseImports = 0;

/** Refuses a new import while this process runs the most it allows. */
export function assertWarehouseImportSlotFree(): void {
  if (runningWarehouseImports >= MAX_RUNNING_WAREHOUSE_IMPORTS) {
    throw new TooManyRequestsError(
      "Too many warehouse imports are running right now. Try again in a few minutes.",
    );
  }
}

/**
 * Runs one import's query, or fails it when this process already runs
 * MAX_RUNNING_WAREHOUSE_IMPORTS, so starting imports on many Saved Groups at
 * once can't exhaust memory or open unbounded warehouse queries.
 */
export async function withWarehouseImportSlot<T>(
  run: () => Promise<T>,
): Promise<T> {
  assertWarehouseImportSlotFree();
  runningWarehouseImports++;
  try {
    return await run();
  } finally {
    runningWarehouseImports--;
  }
}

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

/** An import as clients see it: its staging path and queries stay internal. */
export function toSavedGroupWarehouseImportResponse(
  warehouseImport: SavedGroupWarehouseImportInterface,
): SavedGroupWarehouseImportResponse {
  const { source } = warehouseImport;
  return {
    id: warehouseImport.id,
    savedGroupId: warehouseImport.savedGroupId,
    dateCreated: warehouseImport.dateCreated,
    createdBy: warehouseImport.createdBy,
    source: {
      type: source.type,
      populationId: source.populationId,
      unit: source.unit,
      dateRange: source.dateRange,
      dateStart: source.dateStart,
      dateEnd: source.dateEnd,
    },
    fileName: warehouseImport.fileName,
    status: warehouseImport.status,
    error: warehouseImport.error,
    memberCount: warehouseImport.memberCount,
    uploadVersion: warehouseImport.uploadVersion,
  };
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

/**
 * Deletes a failed import's staged members CSV. Nothing retries a failed
 * import, so the raw ids would otherwise stay in storage.
 */
export async function deleteStagedImportFile(
  context: Context,
  warehouseImport: SavedGroupWarehouseImportInterface,
): Promise<void> {
  await deleteFile(warehouseImport.stagingKey).catch((err) =>
    context.logger.warn(
      err,
      "Could not delete a failed warehouse import's staged file",
    ),
  );
}

/** A version the import created but couldn't record, so nothing points to it. */
export function logUnrecordedImportVersion(
  context: Context,
  warehouseImport: SavedGroupWarehouseImportInterface,
  uploadVersion: number,
): void {
  context.logger.error(
    {
      importId: warehouseImport.id,
      savedGroupId: warehouseImport.savedGroupId,
      uploadVersion,
      status: warehouseImport.status,
    },
    "Warehouse import published a Saved Group version after it was no longer running",
  );
}
