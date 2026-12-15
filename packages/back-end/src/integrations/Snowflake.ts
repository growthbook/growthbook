import { snowflakeCreateTableOptions } from "shared/enterprise";
import { QueryResponse, ExternalIdCallback } from "shared/types/integrations";
import { SnowflakeConnectionParams } from "shared/types/integrations/snowflake";
import { QueryStatistics, RunQueryMetadata } from "shared/types/query";
import { decryptDataSourceParams } from "back-end/src/services/datasource";
import {
  cancelSnowflakeQuery,
  getSnowflakeQueryStatus,
  runSnowflakeQuery,
  streamSnowflakeQuery,
} from "back-end/src/services/snowflake";
import { ExternalQueryStatus } from "back-end/src/types/Integration";
import SqlIntegration from "./SqlIntegration";

export default class Snowflake extends SqlIntegration {
  params!: SnowflakeConnectionParams;
  requiresSchema = false;
  protected unquotedNameCharacters = "$";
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
  streamQuery(
    sql: string,
    queryMetadata: RunQueryMetadata,
    setExternalId?: ExternalIdCallback,
  ): AsyncGenerator<Record<string, unknown>[], QueryStatistics | undefined> {
    return streamSnowflakeQuery(this.params, sql, queryMetadata, setExternalId);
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
  getDefaultDatabase() {
    return this.params.database || "";
  }
}
