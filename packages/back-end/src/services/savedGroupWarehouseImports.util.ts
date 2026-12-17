import type {
  SavedGroupWarehouseImportInterface,
  SavedGroupWarehouseImportResponse,
} from "shared/validators";
import type { QueryStatus } from "shared/types/query";
import type { UpdateProps } from "shared/types/base-model";
import type { Context } from "back-end/src/models/BaseModel";
import { deleteStagedFile } from "back-end/src/services/remoteSavedGroups";
import {
  countPopulationAction,
  type ImportFailure,
} from "back-end/src/services/populationActionMetrics";

// Imports streamed to storage stop at whichever limit comes first: this or
// the member limit in shared/saved-group-warehouse-imports. The byte limit is
// the export's own: CSV uploads keep REMOTE_SAVED_GROUP_MAX_UPLOAD_MB.
export const MAX_STREAMED_IMPORT_BYTES = 500 * 1024 * 1024;

// Ids are cast to text in SQL, and SQL Server's cast (varchar(256)) silently
// cuts longer ones to 256 characters. Allowing at most 255 means a cut id
// always fails this limit instead of being imported as the wrong id.
export const MAX_WAREHOUSE_IMPORT_ID_LENGTH = 255;

// Running or queued imports, so one organization can't fill the job queue.
export const MAX_RUNNING_WAREHOUSE_IMPORTS_PER_ORG = 3;

// Every line is quoted, so commas in an id or the attribute name stay one
// field. The first line is the attribute name, which the parser reads as a
// header, so an id equal to it isn't dropped.
export class MemberListError extends Error {
  constructor(
    message: string,
    readonly failure: ImportFailure,
  ) {
    super(message);
  }
}

const LIMIT_FAILURE: ImportFailure = { stage: "csv_limit", errorKind: "limit" };

const csvLine = (value: unknown) => `"${String(value).replace(/"/g, '""')}"\n`;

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
      throw new MemberListError(
        `This Population's member list is larger than ${MAX_STREAMED_IMPORT_BYTES / 1024 / 1024} MB, the most that can be imported. Choose a shorter date range.`,
        LIMIT_FAILURE,
      );
    }
    return chunk;
  };
  yield write(csvLine(attributeKey));
  for await (const rows of rowChunks) {
    written.members += rows.length;
    if (written.members > maxMembers) {
      throw new MemberListError(
        `This Population has more than ${maxMembers.toLocaleString("en-US")} members in the selected date range, the most that can be imported. Choose a shorter date range.`,
        LIMIT_FAILURE,
      );
    }
    const ids = rows.map((row) => row.unit_id);
    // A row without the column would otherwise become the member "undefined".
    if (ids.includes(undefined)) {
      throw new MemberListError(
        "The member query returned a row with no unit_id.",
        { stage: "query", errorKind: "internal" },
      );
    }
    // Checked before the ids go into the CSV, which unbounded ids could make huge.
    if (ids.some((id) => String(id).length > MAX_WAREHOUSE_IMPORT_ID_LENGTH)) {
      throw new MemberListError(
        `This Population has member ids longer than ${MAX_WAREHOUSE_IMPORT_ID_LENGTH} characters, the most that can be imported.`,
        LIMIT_FAILURE,
      );
    }
    yield write(ids.map(csvLine).join(""));
  }
  if (!written.members) {
    throw new MemberListError(
      "This Population has no members in the selected date range.",
      { stage: "query", errorKind: "validation" },
    );
  }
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
    runStarted: warehouseImport.runStarted,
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

type ImportEndDetails = {
  outcome?: "timeLimit";
  datasourceType?: string;
  bytes?: number;
  // Null exactly when the import succeeded.
  failure: ImportFailure | null;
};

/**
 * Ends a running import with `updates`, and returns it, or null if it had
 * already ended. A failed import's staged file is deleted even then: this
 * process may have staged it after whatever ended the import deleted it.
 */
export async function endImport(
  context: Context,
  warehouseImport: SavedGroupWarehouseImportInterface,
  updates: UpdateProps<SavedGroupWarehouseImportInterface> & {
    status: "success" | "error";
  },
  details: ImportEndDetails,
): Promise<SavedGroupWarehouseImportInterface | null> {
  const ended = await context.models.savedGroupWarehouseImports.updateIfRunning(
    warehouseImport.id,
    updates,
  );
  if (updates.status === "error") {
    await deleteStagedFile(warehouseImport.stagingKey);
  }
  if (ended) {
    logImportEnded(context, ended, details.outcome ?? updates.status, details);
  }
  return ended;
}

/** An import the per-organization limit stopped before it was created. */
export function logImportRefused(
  context: Context,
  savedGroupId: string,
  datasourceType: string,
): void {
  context.logger.info(
    {
      event: "warehouse_import_ended",
      outcome: "refused",
      organization: context.org.id,
      savedGroupId,
      datasourceType,
    },
    "Warehouse import refused",
  );
}

/**
 * One log line and one `populations.actions` count per import when it ends,
 * so we can see how often imports fail and where, are killed (expired),
 * stopped at the time limit or slow, and how much they move.
 */
export function logImportEnded(
  context: Context,
  warehouseImport: SavedGroupWarehouseImportInterface,
  outcome: "success" | "error" | "expired" | "timeLimit",
  details: ImportEndDetails,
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
      members: warehouseImport.memberCount,
      bytes: details.bytes ?? null,
      error: warehouseImport.error,
      stage: details.failure?.stage ?? null,
      errorKind: details.failure?.errorKind ?? null,
    },
    "Warehouse import ended",
  );
  countPopulationAction(
    "import",
    details.datasourceType ?? null,
    details.failure,
  );
}
