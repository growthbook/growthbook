import { databricksCreateTableOptions } from "shared/enterprise";
import { QueryResponse } from "shared/types/integrations";
import { DatabricksConnectionParams } from "shared/types/integrations/databricks";
import { runDatabricksQuery } from "back-end/src/services/databricks";
import { decryptDataSourceParams } from "back-end/src/services/datasource";
import SqlIntegration from "./SqlIntegration";

export default class Databricks extends SqlIntegration {
  params!: DatabricksConnectionParams;
  requiresDatabase = true;
  requiresSchema = false;
  setParams(encryptedParams: string) {
    const params =
      decryptDataSourceParams<DatabricksConnectionParams>(encryptedParams);
    // Legacy rows predate authType and are always PAT
    params.authType = params.authType ?? "pat";
    this.params = params;
  }
  getPartitionColumnCondition(): string {
    return "partition_index IS NOT NULL";
  }
  isWritingTablesSupported(): boolean {
    return true;
  }
  dropUnitsTable(): boolean {
    return true;
  }
  createUnitsTableOptions() {
    if (!this.datasource.settings.pipelineSettings) {
      throw new Error("Pipeline settings are required to create a units table");
    }
    return databricksCreateTableOptions(
      this.datasource.settings.pipelineSettings,
    );
  }
  runQuery(sql: string): Promise<QueryResponse> {
    return runDatabricksQuery(this.params, sql, this.datasource);
  }
  getDefaultDatabase(): string {
    return this.params.catalog;
  }
}
