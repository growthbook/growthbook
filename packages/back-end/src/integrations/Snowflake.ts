import { snowflakeCreateTableOptions } from "shared/enterprise";
import { QueryResponse, ExternalIdCallback } from "shared/types/integrations";
import { SnowflakeConnectionParams } from "shared/types/integrations/snowflake";
import { RunQueryMetadata } from "shared/types/query";
import { decryptDataSourceParams } from "back-end/src/services/datasource";
import {
  cancelSnowflakeQuery,
  getSnowflakeQueryStatus,
  runSnowflakeQuery,
} from "back-end/src/services/snowflake";
import { ExternalQueryStatus } from "back-end/src/types/Integration";
import SqlIntegration from "./SqlIntegration";

export default class Snowflake extends SqlIntegration {
  params!: SnowflakeConnectionParams;
  requiresSchema = false;
  setParams(encryptedParams: string) {
    this.params =
      decryptDataSourceParams<SnowflakeConnectionParams>(encryptedParams);
  }
  isWritingTablesSupported(): boolean {
    return true;
  }
  createUnitsTableOptions() {
    if (!this.datasource.settings.pipelineSettings) {
      throw new Error("Pipeline settings are required to create a units table");
    }
    return snowflakeCreateTableOptions(
      this.datasource.settings.pipelineSettings,
    );
  }
  runQuery(
    sql: string,
    setExternalId: ExternalIdCallback | undefined,
    queryMetadata: RunQueryMetadata,
  ): Promise<QueryResponse> {
    return runSnowflakeQuery(this.params, sql, setExternalId, queryMetadata);
  }
  async cancelQuery(externalId: string): Promise<void> {
    await cancelSnowflakeQuery(this.params, externalId);
  }
  getExternalQueryStatus(externalId: string): Promise<ExternalQueryStatus> {
    return getSnowflakeQueryStatus(this.params, externalId);
  }
  supportsLimitZeroColumnValidation(): boolean {
    return true;
  }
  hasQuantileSketch(): boolean {
    return true;
  }
  getInformationSchemaWhereClause(): string {
    return "table_schema NOT IN ('INFORMATION_SCHEMA')";
  }
  protected configuredIdentifier(name: string): string {
    // Only bare connection and pipeline settings follow Snowflake's case folding.
    return /^[a-zA-Z_][a-zA-Z0-9_$]*$/.test(name)
      ? name.toUpperCase()
      : super.configuredIdentifier(name);
  }
  getPreviewTablePath(tableName: string, schema: string, database: string) {
    // Snowflake interprets two-part names as schema.table.
    return super.getPreviewTablePath(
      tableName,
      schema || this.configuredIdentifier(this.params.schema || "PUBLIC"),
      database || this.configuredIdentifier(this.getDefaultDatabase()),
    );
  }
  getDefaultDatabase() {
    return this.params.database || "";
  }
}
