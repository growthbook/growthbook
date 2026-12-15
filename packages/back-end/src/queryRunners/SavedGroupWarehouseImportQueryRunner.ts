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
  logImportEnded,
  logUnrecordedImportVersion,
  MAX_STREAMED_IMPORT_BYTES,
  streamMembersCsv,
  untilEnded,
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
  // Set once the heartbeat finds the import ended elsewhere, e.g. expired.
  private ended = false;

  // Runs every 30 seconds from start until the import's final status is saved,
  // so the hand-off after the query keeps the lock too.
  protected override onHeartbeat(): void {
    this.context.models.savedGroupWarehouseImports
      .touchHeartbeat(this.model.id)
      .then((running) => {
        if (!running) this.ended = true;
      })
      .catch((e) =>
        this.context.logger.warn(
          e,
          "Failed to renew the warehouse import heartbeat",
        ),
      );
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

  // Nothing else may be polling to expire it, so the run checks itself. An
  // expiry deletes the staged file, possibly before this run wrote it.
  private async continueOrStop(publish: boolean): Promise<void> {
    const checked =
      await this.context.models.savedGroupWarehouseImports.checkIn(
        this.model.id,
        { publish },
      );
    if (checked?.status === "running") return;
    if (checked) logImportEnded(this.context, checked, "expired");
    await deleteStagedFile(this.model.stagingKey);
    throw new Error("The warehouse import stopped before it finished.");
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
    const streamed = integration.streamQuery?.(
      query,
      queryMetadata,
      setExternalId,
    );
    const stream = streamed && untilEnded(streamed, () => this.ended);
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
    await this.continueOrStop(false);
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
    // From here the one-hour limit can't fail the import mid-publish.
    await this.continueOrStop(true);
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
