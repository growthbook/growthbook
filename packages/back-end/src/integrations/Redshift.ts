import { SqlDialect } from "shared/types/sql";
import { QueryResponse } from "shared/types/integrations";
import { PostgresConnectionParams } from "shared/types/integrations/postgres";
import {
  decryptDataSourceParams,
  getServerCertCheck,
} from "back-end/src/services/datasource";
import { runPostgresQuery } from "back-end/src/services/postgres";
import { getFactTableTypeFromPostgresOid } from "back-end/src/util/warehouseColumnTypes";
import SqlIntegration from "./SqlIntegration";

export default class Redshift extends SqlIntegration {
  params!: PostgresConnectionParams;
  setParams(encryptedParams: string) {
    this.params =
      decryptDataSourceParams<PostgresConnectionParams>(encryptedParams);
  }
  getSqlDialect(): SqlDialect {
    return {
      ...super.getSqlDialect(),
      defaultSchema: this.params.defaultSchema || "",
    };
  }
  hasEfficientPercentile(): boolean {
    return false;
  }
  runQuery(sql: string): Promise<QueryResponse> {
    return runPostgresQuery(
      this.params,
      sql,
      [],
      getFactTableTypeFromPostgresOid,
      getServerCertCheck(this.datasource),
    );
  }
  informationSchemaTableUsesPath(): boolean {
    return false;
  }
  getInformationSchemaTable(): string {
    return "SVV_COLUMNS";
  }
}
