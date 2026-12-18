import { ConnectionOptions, TLSSocket } from "tls";
import { Client, ClientConfig } from "pg";
import { QueryResponse } from "shared/types/integrations";
import { FactTableColumnType } from "shared/types/fact-table";
import { DataSourceType } from "shared/types/datasource";
import { PostgresConnectionParams } from "shared/types/integrations/postgres";
import { DEMO_DATASOURCE_HOST } from "shared/demo-datasource";
import { createGuardedSocket } from "back-end/src/util/egressGuard";
import { logger } from "back-end/src/util/logger";
import { IS_CLOUD } from "back-end/src/util/secrets";

type TLSParams = Pick<
  PostgresConnectionParams,
  "host" | "ssl" | "caCert" | "clientCert" | "clientKey"
>;

export type ServerCertCheck = {
  // Connect even when the server cert fails verification against the CA
  lenient: boolean;
  onChecked?: (authorized: boolean, error: string | null) => void;
};

function usesCaCert(conn: Partial<TLSParams>): boolean {
  return (conn.ssl === true || conn.ssl === "true") && !!conn.caCert;
}

// What verifyServerCert becomes once these params are saved; undefined when
// the data source type has no such setting.
export function getNextVerifyServerCert(
  type: DataSourceType,
  prevParams: object,
  nextParams: object,
  current: boolean | null | undefined,
): boolean | null | undefined {
  if (type !== "postgres" && type !== "redshift" && type !== "vertica") {
    return undefined;
  }
  const prev: Partial<TLSParams> = prevParams;
  const next: Partial<TLSParams> = nextParams;
  if (!usesCaCert(next)) return null;
  if (next.caCert !== prev.caCert) return true;
  // An edit may have fixed a failing source, so let the next query re-check
  return current === true ? true : null;
}

export function getPostgresSSLConfig(
  conn: TLSParams,
  lenient = false,
): false | ConnectionOptions {
  if (conn.ssl !== true && conn.ssl !== "true") return false;
  return {
    // Without a CA the connection is encrypted but unauthenticated (like
    // libpq's sslmode=require): many servers (e.g. RDS) use certs that Node's
    // default trust store rejects.
    rejectUnauthorized: !!conn.caCert && !lenient,
    // pg doesn't tell Node which name to verify when the host is an IP
    // address, and Node then checks the cert against "localhost"
    host: conn.host,
    ...(conn.caCert && { ca: conn.caCert }),
    ...(conn.clientCert && { cert: conn.clientCert }),
    ...(conn.clientKey && { key: conn.clientKey }),
  };
}

export async function runPostgresQuery(
  conn: PostgresConnectionParams,
  sql: string,
  values: string[] = [],
  // Maps a column's Postgres type OID onto a Fact Table column type. Passed in
  // rather than assumed, because not every data source on this driver numbers
  // its OIDs the way Postgres does -- see getFactTableTypeFromPostgresOid.
  // Without it, columns are still reported, just with no datatype.
  getDataType?: (oid: number) => FactTableColumnType | undefined,
  certCheck?: ServerCertCheck,
): Promise<QueryResponse> {
  const ssl = getPostgresSSLConfig(conn, certCheck?.lenient);

  const settings: ClientConfig = {
    ...conn,
    ssl,
    // Give it 10 seconds to connect
    connectionTimeoutMillis: 10000,
  };

  let client = new Client({
    ...settings,
    ...(IS_CLOUD && { stream: () => createGuardedSocket() }),
  });
  // The Sample Data database is ours and shares a network with GrowthBook
  // Cloud, where its public hostname resolves to an internal address. `client`
  // has the host and port pg will dial, whichever setting they came from.
  if (
    IS_CLOUD &&
    client.host === DEMO_DATASOURCE_HOST &&
    client.port === 5432
  ) {
    client = new Client(settings);
  }
  // pg dials a host that starts with "/" as a Unix socket, which has no address to block
  if (IS_CLOUD && client.host.startsWith("/")) {
    throw new Error(
      "Enter a hostname or IP address as the host. Unix socket paths are not supported on GrowthBook Cloud.",
    );
  }

  // Unhandled pg "error" events crash the process; race them into a rejection
  const socketError = new Promise<never>((_, reject) => {
    client.on("error", reject);
  });

  try {
    const res = await Promise.race([
      client.connect().then(() => {
        // Node verifies the cert even when it isn't rejecting on failure
        const stream = (
          client as unknown as { connection?: { stream?: unknown } }
        ).connection?.stream;
        if (usesCaCert(conn) && stream instanceof TLSSocket) {
          certCheck?.onChecked?.(
            stream.authorized,
            stream.authorized ? null : String(stream.authorizationError),
          );
        }
        return client.query(sql, values);
      }),
      socketError,
    ]);
    return {
      rows: res.rows,
      columns: res.fields?.map((field) => {
        const dataType = getDataType?.(field.dataTypeID);
        return { name: field.name, ...(dataType && { dataType }) };
      }),
    };
  } finally {
    try {
      await client.end();
    } catch (e) {
      logger.warn(e, "Failed to close Postgres connection");
    }
  }
}
