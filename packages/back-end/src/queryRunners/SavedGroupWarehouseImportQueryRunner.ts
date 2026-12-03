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
import { MAX_ID_LENGTH } from "@growthbook/remote-saved-groups-csv-parser";
import SqlIntegration from "back-end/src/integrations/SqlIntegration";
import { SourceIntegrationInterface } from "back-end/src/types/Integration";
import { deleteFile, uploadFile } from "back-end/src/services/files";
import { createRemoteSavedGroupUpload } from "back-end/src/services/remoteSavedGroups";
import {
  importStatusForQuery,
  MAX_WAREHOUSE_IMPORT_MEMBERS,
  toMembersCsv,
} from "back-end/src/services/savedGroupWarehouseImports.util";
import { ApiReqContext } from "back-end/types/api";
import { ReqContext } from "back-end/types/request";
import { QueryRunner, QueryMap } from "./QueryRunner";

export interface SavedGroupWarehouseImportParams {
  population: ResolvedExplorationPopulation;
  factTableMap: FactTableMap;
  dateRange: DateRange;
  attributeKey: string;
  // Where the members CSV is written before it's handed to the upload pipeline
  stagingKey: string;
  // Shown on the Saved Group's upload list
  fileName: string;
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

  constructor(
    context: ReqContext | ApiReqContext,
    model: SavedGroupWarehouseImportInterface,
    integration: SourceIntegrationInterface,
    useCache: boolean,
    private readonly releaseSlot: () => void,
  ) {
    super(context, model, integration, useCache);
  }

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

  // standDown does not write the model, so updateModel will not release this.
  protected override onStandDown(): void {
    this.releaseSlot();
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
    // The upload check rejects these anyway, but only after the whole CSV is
    // built, which unbounded ids could make huge.
    if (rows.some((row) => String(row.unit_id).length > MAX_ID_LENGTH)) {
      throw new Error(
        `This Population has member ids longer than ${MAX_ID_LENGTH.toLocaleString("en-US")} characters, which Saved Groups don't support.`,
      );
    }
    const csv = toMembersCsv(
      rows.map((row) => row.unit_id),
      params.attributeKey,
    );
    await uploadFile(params.stagingKey, "text/csv", Buffer.from(csv));
    return { rows: [{ memberCount: rows.length }], statistics };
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
    const { stagingKey } = this.params;
    const upload = await createRemoteSavedGroupUpload(
      this.context,
      this.model.savedGroupId,
      stagingKey,
      this.params.fileName,
      { type: "warehouseImport", warehouseImportId: this.model.id },
    ).catch(async (e) => {
      // Nothing retries a failed import, so its staged member ids would stay
      // in storage. A recorded upload has its own copy, so this is safe.
      await deleteFile(stagingKey).catch((err) =>
        this.context.logger.warn(
          err,
          "Could not delete a failed warehouse import's staged file",
        ),
      );
      throw e;
    });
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
    try {
      const updates: UpdateProps<SavedGroupWarehouseImportInterface> = {
        queries,
        status: importStatus,
        error: importStatus === "error" ? (error ?? null) : null,
        memberCount: result?.memberCount ?? null,
        uploadVersion: result?.uploadVersion ?? null,
      };
      if (runStarted) updates.runStarted = runStarted;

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
          this.context.logger.error(
            {
              importId: this.model.id,
              savedGroupId: this.model.savedGroupId,
              uploadVersion: result.uploadVersion,
              status: latest.status,
            },
            "Warehouse import published a Saved Group version after it was no longer running",
          );
        }
        return latest;
      }
      return updated;
    } finally {
      // "running" is saved while the query is still in flight.
      if (importStatus !== "running") this.releaseSlot();
    }
  }
}
