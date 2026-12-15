import type { DateRange } from "shared/enterprise";
import { getWarehouseImportMemberLimit } from "shared/saved-group-warehouse-imports";
import type {
  SavedGroupWarehouseImportInterface,
  ResolvedExplorationPopulation,
} from "shared/validators";
import type { FactTableMap } from "shared/types/fact-table";
import type {
  Queries,
  QueryStatus,
  RunQueryMetadata,
} from "shared/types/query";
import type { UpdateProps } from "shared/types/base-model";
import type {
  ExternalIdCallback,
  QueryResponse,
} from "shared/types/integrations";
import SqlIntegration from "back-end/src/integrations/SqlIntegration";
import { writeFileStream } from "back-end/src/services/files";
import {
  createRemoteSavedGroupUpload,
  deleteStagedFile,
} from "back-end/src/services/remoteSavedGroups";
import {
  endImport,
  importStatusForQuery,
  cleanUpExpiredImport,
  logUnrecordedImportVersion,
  MAX_STREAMED_IMPORT_BYTES,
  streamMembersCsv,
} from "back-end/src/services/savedGroupWarehouseImports.util";
import { QueryRunner } from "./QueryRunner";
import { QueryMap } from "./QueryExecutor";

export interface SavedGroupWarehouseImportParams {
  population: ResolvedExplorationPopulation;
  factTableMap: FactTableMap;
  dateRange: DateRange;
  attributeKey: string;
}

export interface SavedGroupWarehouseImportResult {
  memberCount: number;
  bytes: number;
  uploadVersion: number;
}

// The populationMembers query's one result row: what was written to storage.
type WrittenMembers = { memberCount: number; bytes: number };

/**
 * Lists a Population's members and records them as the next upload version of
 * a remote Saved Group. Warehouses with streamQuery stream rows straight to
 * storage. The rest hold the whole result in memory, so their query returns at
 * most one row past MAX_IN_MEMORY_IMPORT_MEMBERS. Either way the members are
 * written as one CSV: only their count is saved with the query, never the ids.
 */
export class SavedGroupWarehouseImportQueryRunner extends QueryRunner<
  SavedGroupWarehouseImportInterface,
  SavedGroupWarehouseImportParams,
  SavedGroupWarehouseImportResult
> {
  // Every 30 seconds from start until the import's final status is saved, so
  // the hand-off after the query keeps the heartbeat too.
  protected override onHeartbeat(): void {
    (async () => {
      await this.context.models.savedGroupWarehouseImports.renewHeartbeat(
        this.model.id,
      );
      await this.enforceTimeLimit();
    })().catch((e) =>
      this.context.logger.warn(
        e,
        "Failed to renew the warehouse import heartbeat",
      ),
    );
  }

  // The runner enforces the time limit itself, since nobody may be polling.
  private async enforceTimeLimit() {
    const failed =
      await this.context.models.savedGroupWarehouseImports.failIfOverTimeLimit(
        this.model.id,
      );
    if (failed) await cleanUpExpiredImport(this.context, failed);
  }

  // Whatever failed the import may have cleaned up before this runner wrote
  // its file, so the runner deletes the file too.
  private async discardStagedFileAndThrow(): Promise<never> {
    await deleteStagedFile(this.model.stagingKey);
    throw new Error("The warehouse import stopped before it finished.");
  }

  // Stops this runner once another request has already failed the import.
  protected override isModelTerminal(
    model: SavedGroupWarehouseImportInterface,
  ): boolean {
    return model.status !== "running";
  }

  checkPermissions(): boolean {
    return this.context.permissions.canRunProductAnalyticsExplorationQueries(
      this.integration.datasource,
      "population",
    );
  }

  async startQueries(
    params: SavedGroupWarehouseImportParams,
  ): Promise<Queries> {
    const integration = this.integration;
    if (!(integration instanceof SqlIntegration)) {
      throw new Error("Populations only support SQL Data Sources");
    }
    // The limit the UI tells people. One row past it makes the CSV writer fail
    // the import, so the SQL asks for that extra row.
    const memberCap = getWarehouseImportMemberLimit(
      integration.getSourceProperties(),
    );
    const sql = integration.getPopulationMembersQuery(
      params.population,
      params.factTableMap,
      params.dateRange,
      memberCap + 1,
    );
    return [
      await this.startQuery({
        name: "populationMembers",
        query: sql,
        dependencies: [],
        run: (query, setExternalId, queryMetadata) =>
          this.writeMembers(
            integration,
            params,
            memberCap,
            query,
            setExternalId,
            queryMetadata,
          ),
        queryType: "populationImport",
      }),
    ];
  }

  private async writeMembers(
    integration: SqlIntegration,
    params: SavedGroupWarehouseImportParams,
    memberCap: number,
    query: string,
    setExternalId: ExternalIdCallback,
    queryMetadata: RunQueryMetadata,
  ): Promise<QueryResponse<WrittenMembers[]>> {
    let statistics: QueryResponse["statistics"];
    const stream = integration.streamQuery?.(
      query,
      queryMetadata,
      setExternalId,
    );
    const rowChunks = (async function* () {
      if (stream) {
        statistics = yield* stream;
        return;
      }
      const result = await integration.runQuery(
        query,
        setExternalId,
        queryMetadata,
      );
      statistics = result.statistics;
      yield result.rows;
    })();

    const written = { members: 0, bytes: 0 };
    await writeFileStream(
      this.model.stagingKey,
      "text/csv",
      streamMembersCsv(rowChunks, params.attributeKey, written, memberCap),
    );
    if (
      !(await this.context.models.savedGroupWarehouseImports.renewHeartbeat(
        this.model.id,
      ))
    ) {
      await this.discardStagedFileAndThrow();
    }
    return {
      rows: [{ memberCount: written.members, bytes: written.bytes }],
      ...(statistics ? { statistics } : {}),
    };
  }

  async runAnalysis(
    queryMap: QueryMap,
  ): Promise<SavedGroupWarehouseImportResult> {
    const rows = queryMap.get("populationMembers")?.result as
      | WrittenMembers[]
      | undefined;
    if (!rows?.length) {
      throw new Error("Warehouse import query result not found");
    }
    // The time limit must not fail the import partway through publishing.
    await this.enforceTimeLimit();
    if (
      !(await this.context.models.savedGroupWarehouseImports.disableTimeLimit(
        this.model.id,
      ))
    ) {
      await this.discardStagedFileAndThrow();
    }
    // Safe to repeat: the same staged file always returns the same upload.
    const upload = await createRemoteSavedGroupUpload(
      this.context,
      this.model.savedGroupId,
      this.model.stagingKey,
      this.model.fileName,
      { type: "warehouseImport", warehouseImportId: this.model.id },
      MAX_STREAMED_IMPORT_BYTES,
    );
    return { ...rows[0], uploadVersion: upload.version };
  }

  async getLatestModel(): Promise<SavedGroupWarehouseImportInterface> {
    const model = await this.context.models.savedGroupWarehouseImports.getById(
      this.model.id,
    );
    if (!model) throw new Error("Warehouse import not found");
    return model;
  }

  async updateModel({
    status,
    queries,
    runStarted,
    result,
    error,
  }: {
    status: QueryStatus;
    queries: Queries;
    runStarted?: Date | undefined;
    result?: SavedGroupWarehouseImportResult | undefined;
    error?: string | undefined;
  }): Promise<SavedGroupWarehouseImportInterface> {
    const importStatus = importStatusForQuery(status);
    const updates: UpdateProps<SavedGroupWarehouseImportInterface> = {
      queries,
      status: importStatus,
      error: importStatus === "error" ? (error ?? null) : null,
      memberCount: result?.memberCount ?? null,
      uploadVersion: result?.uploadVersion ?? null,
    };
    if (runStarted) updates.runStarted = runStarted;

    const updated =
      importStatus === "running"
        ? await this.context.models.savedGroupWarehouseImports.updateIfRunning(
            this.model.id,
            updates,
          )
        : await endImport(
            this.context,
            this.model,
            { ...updates, status: importStatus },
            {
              datasourceType: this.integration.datasource.type,
              bytes: result?.bytes,
            },
          );
    // A lost update is expected once the import is stale. Logging is for the
    // case that already created a version, which the import then can't name.
    // A process that died before this runs is logged when the import expires.
    if (!updated) {
      const latest = await this.getLatestModel();
      if (result?.uploadVersion !== undefined) {
        logUnrecordedImportVersion(this.context, latest, result.uploadVersion);
      }
      return latest;
    }
    return updated;
  }
}
