import type {
  SavedGroupWarehouseImportInterface,
  SavedGroupWarehouseImportResponse,
} from "shared/validators";
import type { QueryStatus } from "shared/types/query";
import { TooManyRequestsError } from "back-end/src/util/errors";
import type { Context } from "back-end/src/models/BaseModel";

// Warehouses without streamQuery hold the whole result in memory, so their
// imports are capped low.
export const MAX_WAREHOUSE_IMPORT_MEMBERS = 10_000;

// Imports streamed to storage stop at whichever limit comes first. The byte
// limit is the export's own: CSV uploads keep REMOTE_SAVED_GROUP_MAX_UPLOAD_MB.
export const MAX_STREAMED_IMPORT_MEMBERS = 10_000_000;
export const MAX_STREAMED_IMPORT_BYTES = 500 * 1024 * 1024;

// Ids are cast to text in SQL, and SQL Server's cast (varchar(256)) silently
// cuts longer ones to 256 characters. Allowing at most 255 means a cut id
// always fails this limit instead of being imported as the wrong id.
export const MAX_WAREHOUSE_IMPORT_ID_LENGTH = 255;

// shortcut: counted per process, so each back-end process allows this many.
// Streaming removes the memory reason for it, but it still bounds open
// warehouse queries.
export const MAX_RUNNING_WAREHOUSE_IMPORTS = 10;
// So one organization can't hold every slot and lock the others out.
export const MAX_RUNNING_WAREHOUSE_IMPORTS_PER_ORG = 3;
let runningWarehouseImports = 0;
const runningImportsByOrg = new Map<string, number>();

/** Refuses a new import while this process runs the most it allows. */
export function assertWarehouseImportSlotFree(organization: string): void {
  if (runningWarehouseImports >= MAX_RUNNING_WAREHOUSE_IMPORTS) {
    throw new TooManyRequestsError(
      "Too many warehouse imports are running right now. Try again in a few minutes.",
    );
  }
  if (
    (runningImportsByOrg.get(organization) ?? 0) >=
    MAX_RUNNING_WAREHOUSE_IMPORTS_PER_ORG
  ) {
    throw new TooManyRequestsError(
      `Your organization already has ${MAX_RUNNING_WAREHOUSE_IMPORTS_PER_ORG} warehouse imports running. Try again when one finishes.`,
    );
  }
}

/**
 * Runs one import's query, or fails it when this process already runs
 * MAX_RUNNING_WAREHOUSE_IMPORTS, so starting imports on many Saved Groups at
 * once can't exhaust memory or open unbounded warehouse queries.
 */
export async function withWarehouseImportSlot<T>(
  organization: string,
  run: () => Promise<T>,
): Promise<T> {
  assertWarehouseImportSlotFree(organization);
  runningWarehouseImports++;
  runningImportsByOrg.set(
    organization,
    (runningImportsByOrg.get(organization) ?? 0) + 1,
  );
  try {
    return await run();
  } finally {
    runningWarehouseImports--;
    const left = (runningImportsByOrg.get(organization) ?? 1) - 1;
    if (left) runningImportsByOrg.set(organization, left);
    else runningImportsByOrg.delete(organization);
  }
}

// Every line is quoted, so commas in an id or the attribute name stay one field.
const csvLine = (value: unknown) => `"${String(value).replace(/"/g, '""')}"\n`;

/**
 * A remote Saved Group CSV of the given ids. The first line is the attribute
 * name, which the parser reads as a header, so an id equal to it isn't
 * dropped.
 */
export function toMembersCsv(ids: unknown[], attributeKey: string): string {
  return [attributeKey, ...ids].map(csvLine).join("");
}

export function tooManyMembersError(max: number): Error {
  return new Error(
    `This Population has more than ${max.toLocaleString("en-US")} members in the selected date range, the most that can be imported. Choose a shorter date range.`,
  );
}

export const NO_MEMBERS_MESSAGE =
  "This Population has no members in the selected date range.";

/** Checked before ids go into the CSV, which unbounded ids could make huge. */
export function assertMemberIdsFit(ids: unknown[]): void {
  if (ids.some((id) => String(id).length > MAX_WAREHOUSE_IMPORT_ID_LENGTH)) {
    throw new Error(
      `This Population has member ids longer than ${MAX_WAREHOUSE_IMPORT_ID_LENGTH} characters, the most that can be imported.`,
    );
  }
}

/**
 * The CSV of streamed rows, chunk by chunk, counting into `written` as it goes.
 * Throws on no members, a too-long id, past `maxMembers`, or past the byte
 * limit, which stops the write so no file is stored.
 */
export async function* streamMembersCsv(
  rowChunks: AsyncIterable<Record<string, unknown>[]>,
  attributeKey: string,
  written: { members: number; bytes: number },
  maxMembers: number,
): AsyncGenerator<Uint8Array> {
  const write = (text: string) => {
    const chunk = Buffer.from(text);
    written.bytes += chunk.length;
    if (written.bytes > MAX_STREAMED_IMPORT_BYTES) {
      throw new Error(
        `This Population's member list is larger than ${MAX_STREAMED_IMPORT_BYTES / 1024 / 1024} MB, the most that can be imported. Choose a shorter date range.`,
      );
    }
    return chunk;
  };
  yield write(csvLine(attributeKey));
  for await (const rows of rowChunks) {
    written.members += rows.length;
    if (written.members > maxMembers) {
      throw tooManyMembersError(maxMembers);
    }
    const ids = rows.map((row) => row.unit_id);
    // A row without the column would otherwise become the member "undefined".
    if (ids.includes(undefined)) {
      throw new Error("The member query returned a row with no unit_id.");
    }
    assertMemberIdsFit(ids);
    yield write(ids.map(csvLine).join(""));
  }
  if (!written.members) throw new Error(NO_MEMBERS_MESSAGE);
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

/**
 * One line per import when it ends, so we can see how often imports are
 * refused, killed (expired) or slow, and how much they move.
 */
export function logImportEnded(
  context: Context,
  warehouseImport: SavedGroupWarehouseImportInterface,
  outcome: "success" | "error" | "expired",
  details: { datasourceType?: string; bytes?: number; members?: number } = {},
): void {
  context.logger.info(
    {
      event: "warehouse_import_ended",
      outcome,
      organization: warehouseImport.organization,
      importId: warehouseImport.id,
      savedGroupId: warehouseImport.savedGroupId,
      datasourceType: details.datasourceType ?? null,
      durationMs: Date.now() - warehouseImport.dateCreated.getTime(),
      // A failed import has no stored count, but may have read rows.
      members: details.members ?? warehouseImport.memberCount,
      bytes: details.bytes ?? null,
      error: warehouseImport.error,
    },
    "Warehouse import ended",
  );
}
