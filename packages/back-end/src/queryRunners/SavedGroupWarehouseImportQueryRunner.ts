import type { DateRange } from "shared/enterprise";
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
  importStatusForQuery,
  logImportEnded,
  logUnrecordedImportVersion,
  MAX_STREAMED_IMPORT_BYTES,
  MAX_STREAMED_IMPORT_MEMBERS,
  MAX_WAREHOUSE_IMPORT_MEMBERS,
  streamMembersCsv,
  withWarehouseImportSlot,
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
  uploadVersion: number;
}

/**
 * Lists a Population's members and records them as the next upload version of
 * a remote Saved Group. Warehouses with streamQuery stream rows straight to
 * storage. The rest hold the whole result in memory, so their query returns at
 * most one row past MAX_WAREHOUSE_IMPORT_MEMBERS. Either way the members are
 * written as one CSV: only their count is saved with the query, never the ids.
 */
export class SavedGroupWarehouseImportQueryRunner extends QueryRunner<
  SavedGroupWarehouseImportInterface,
  SavedGroupWarehouseImportParams,
  SavedGroupWarehouseImportResult
> {
  // What this process wrote to storage, for the log line when the import ends.
  private written = { members: 0, bytes: 0 };

  // Runs every 30 seconds from start until the import's final status is saved,
  // so the hand-off after the query keeps the lock too.
  protected override onHeartbeat(): void {
    this.context.models.savedGroupWarehouseImports
      .touchHeartbeat(this.model.id)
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
    const sql = integration.getPopulationMembersQuery(
      params.population,
      params.factTableMap,
      params.dateRange,
      this.memberCap(integration) + 1,
    );
    return [
      await this.startQuery({
        name: "populationMembers",
        query: sql,
        dependencies: [],
        run: (query, setExternalId, queryMetadata) =>
          withWarehouseImportSlot(this.context.org.id, () =>
            this.writeMembers(
              integration,
              params,
              query,
              setExternalId,
              queryMetadata,
            ),
          ),
        queryType: "populationImport",
      }),
    ];
  }

  // One past this cap makes the CSV writer fail the import, so the SQL limit
  // asks for that extra row. Streaming warehouses can hold the higher cap.
  private memberCap(integration: SqlIntegration): number {
    return integration.streamQuery
      ? MAX_STREAMED_IMPORT_MEMBERS
      : MAX_WAREHOUSE_IMPORT_MEMBERS;
  }

  private async writeMembers(
    integration: SqlIntegration,
    params: SavedGroupWarehouseImportParams,
    query: string,
    setExternalId: ExternalIdCallback,
    queryMetadata: RunQueryMetadata,
  ): Promise<QueryResponse<{ memberCount: number }[]>> {
    let statistics: QueryResponse["statistics"];
    const rowChunks: AsyncIterable<Record<string, unknown>[]> =
      integration.streamQuery
        ? integration.streamQuery(query, queryMetadata)
        : (async function* () {
            const result = await integration.runQuery(
              query,
              setExternalId,
              queryMetadata,
            );
            statistics = result.statistics;
            yield result.rows;
          })();

    this.written = { members: 0, bytes: 0 };
    await writeFileStream(
      this.model.stagingKey,
      "text/csv",
      streamMembersCsv(
        rowChunks,
        params.attributeKey,
        this.written,
        this.memberCap(integration),
      ),
    );
    return {
      rows: [{ memberCount: this.written.members }],
      ...(statistics ? { statistics } : {}),
    };
  }

  async runAnalysis(
    queryMap: QueryMap,
  ): Promise<SavedGroupWarehouseImportResult> {
    const rows = queryMap.get("populationMembers")?.result as
      | { memberCount: number }[]
      | undefined;
    if (!rows?.length) {
      throw new Error("Warehouse import query result not found");
    }
    // Moves the heartbeat forward before the copy. A rejected update means
    // this import was already marked failed, so the copy must not start.
    const stillRunning =
      await this.context.models.savedGroupWarehouseImports.touchHeartbeat(
        this.model.id,
      );
    if (!stillRunning) {
      throw new Error("The warehouse import stopped before it finished.");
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
    return { memberCount: rows[0].memberCount, uploadVersion: upload.version };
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
    // Also when the update is lost: a runner that outlived its import's
    // expiry may have staged the file after the expiry deleted it.
    if (importStatus === "error") {
      await deleteStagedFile(this.model.stagingKey);
    }

    const updated =
      await this.context.models.savedGroupWarehouseImports.updateIfRunning(
        this.model.id,
        updates,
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
    if (updated.status !== "running") {
      logImportEnded(this.context, updated, updated.status, {
        datasourceType: this.integration.datasource.type,
        bytes: this.written.bytes,
        members: this.written.members,
      });
    }
    return updated;
  }
}
