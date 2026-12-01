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
import { uploadFile } from "back-end/src/services/files";
import { createRemoteSavedGroupUpload } from "back-end/src/services/remoteSavedGroups";
import {
  MAX_WAREHOUSE_IMPORT_MEMBERS,
  toMembersCsv,
} from "back-end/src/services/savedGroupWarehouseImports.util";
import { QueryRunner, QueryMap } from "./QueryRunner";

export interface SavedGroupWarehouseImportParams {
  population: ResolvedExplorationPopulation;
  factTableMap: FactTableMap;
  dateRange: DateRange;
  attributeKey: string;
  // Where the members CSV is written before it's handed to the upload pipeline
  stagingKey: string;
}

export interface SavedGroupWarehouseImportResult {
  memberCount: number;
  uploadVersion: number;
}

/**
 * Lists a Population's members and records them as the next upload version of
 * a remote Saved Group. The whole result is held in memory, so the query
 * returns at most one row past MAX_WAREHOUSE_IMPORT_MEMBERS, and the members
 * are written to storage by the query itself: only their count is saved with
 * the query, never the ids.
 */
export class SavedGroupWarehouseImportQueryRunner extends QueryRunner<
  SavedGroupWarehouseImportInterface,
  SavedGroupWarehouseImportParams,
  SavedGroupWarehouseImportResult
> {
  private params: SavedGroupWarehouseImportParams | null = null;
  // The query's own error, which says more than the runner's generic one
  private queryError: string | null = null;
  // Set when a heartbeat finds the import already failed as stale
  private lostLock = false;

  // Runs every 30 seconds from start until the import's final status is saved,
  // so the hand-off after the query keeps the lock too.
  protected override onHeartbeat(): void {
    this.context.models.savedGroupWarehouseImports
      .touchHeartbeat(this.model.id)
      .then((held) => {
        if (!held) this.lostLock = true;
      })
      .catch((e) =>
        this.context.logger.warn(
          e,
          "Failed to renew the warehouse import heartbeat",
        ),
      );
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
    if (!(this.integration instanceof SqlIntegration)) {
      throw new Error("Populations only support SQL Data Sources");
    }
    this.params = params;
    const sql = this.integration.getPopulationMembersQuery(
      params.population,
      params.factTableMap,
      params.dateRange,
      MAX_WAREHOUSE_IMPORT_MEMBERS + 1,
    );
    return [
      await this.startQuery({
        name: "populationMembers",
        query: sql,
        dependencies: [],
        run: (query, setExternalId, queryMetadata) =>
          this.writeMembers(params, query, setExternalId, queryMetadata),
        queryType: "populationImport",
      }),
    ];
  }

  private async writeMembers(
    params: SavedGroupWarehouseImportParams,
    query: string,
    setExternalId: ExternalIdCallback,
    queryMetadata: RunQueryMetadata,
  ): Promise<QueryResponse<{ memberCount: number }[]>> {
    try {
      const { rows, statistics } = await (
        this.integration as SqlIntegration
      ).runQuery(query, setExternalId, queryMetadata);
      if (rows.length > MAX_WAREHOUSE_IMPORT_MEMBERS) {
        throw new Error(
          `This Population has more than ${MAX_WAREHOUSE_IMPORT_MEMBERS.toLocaleString("en-US")} members in the selected date range, the most that can be imported. Choose a shorter date range.`,
        );
      }
      if (!rows.length) {
        throw new Error(
          "This Population has no members in the selected date range.",
        );
      }
      const csv = toMembersCsv(
        rows.map((row) => row.unit_id),
        params.attributeKey,
      );
      await uploadFile(params.stagingKey, "text/csv", Buffer.from(csv));
      return { rows: [{ memberCount: rows.length }], statistics };
    } catch (e) {
      this.queryError = e.message;
      throw e;
    }
  }

  async runAnalysis(
    queryMap: QueryMap,
  ): Promise<SavedGroupWarehouseImportResult> {
    const rows = queryMap.get("populationMembers")?.result as
      | { memberCount: number }[]
      | undefined;
    if (!rows?.length || !this.params) {
      throw new Error("Warehouse import query result not found");
    }
    // Don't create a version for an import that was already failed as stale.
    if (this.lostLock || (await this.getLatestModel()).status !== "running") {
      throw new Error("The warehouse import stopped before it finished.");
    }
    // Safe to repeat: the same staged file always returns the same upload.
    const upload = await createRemoteSavedGroupUpload(
      this.context,
      this.model.savedGroupId,
      this.params.stagingKey,
      undefined,
      { type: "warehouseImport", warehouseImportId: this.model.id },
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
    const updates: UpdateProps<SavedGroupWarehouseImportInterface> = {
      queries,
      status:
        status === "running"
          ? "running"
          : status === "failed"
            ? "error"
            : "success",
      error: status === "failed" ? (this.queryError ?? error ?? null) : null,
      memberCount: result?.memberCount ?? null,
      uploadVersion: result?.uploadVersion ?? null,
    };
    if (runStarted) updates.runStarted = runStarted;

    // Dropped if the import was failed as stale in the meantime.
    const updated =
      await this.context.models.savedGroupWarehouseImports.updateIfRunning(
        this.model.id,
        updates,
      );
    return updated ?? this.getLatestModel();
  }
}
