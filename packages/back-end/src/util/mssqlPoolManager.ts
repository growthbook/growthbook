import { createHash } from "crypto";
import mssql from "mssql";
import { MssqlConnectionParams } from "shared/types/integrations/mssql";
import {
  EgressGuard,
  GuardedDataSource,
  connectGuarded,
  getEgressGuard,
  refusesUnguardable,
} from "back-end/src/util/egressGuard";
import { logger } from "back-end/src/util/logger";

// tedious types the connector without arguments, but calls it with the address
// to dial (the configured server, or one the server redirected it to) and the
// signal for its connect timeout.
const getConnector = (guard: EgressGuard) =>
  ((
    ...[target, , signal]: [
      { host: string; port: number },
      unknown,
      AbortSignal,
    ]
  ) =>
    connectGuarded(
      guard,
      target.port,
      target.host,
      signal,
    )) as () => ReturnType<typeof connectGuarded>;

type PoolEntry = {
  configKey: string;
  pool: mssql.ConnectionPool;
  connected: Promise<mssql.ConnectionPool>;
};

const pools = new Map<string, PoolEntry>();

export function findOrCreateConnection(
  datasourceId: string,
  config: MssqlConnectionParams,
  datasource?: GuardedDataSource,
): Promise<mssql.ConnectionPool> {
  const guard = getEgressGuard(datasource);

  // tedious finds a named instance by asking the server's UDP port 1434, which
  // the connector can't guard
  const options: mssql.config["options"] = config.options;
  if (
    guard &&
    (/\\/.test(config.server) || options?.instanceName) &&
    refusesUnguardable(guard, "a SQL Server named instance")
  ) {
    return Promise.reject(
      new Error(
        "Named instances are not supported on GrowthBook Cloud. Enter the server's hostname and the instance's TCP port.",
      ),
    );
  }

  const existing = pools.get(datasourceId);

  const configKey = createHash("sha256")
    .update(JSON.stringify(config))
    .digest("hex");
  if (existing?.configKey === configKey) {
    return existing.connected;
  }

  // Config changed: replace the stale pool
  if (existing) {
    void closeMssqlPool(datasourceId);
  }

  const pool = new mssql.ConnectionPool({
    ...config,
    // Last, so stored options can't replace the connector. A pool keeps the
    // guard it was created with until it is replaced or the server restarts.
    options: {
      ...config.options,
      ...(guard && { connector: getConnector(guard) }),
    },
  });
  pool.on("error", (err) => {
    logger.warn(err, `MSSQL pool error for datasource ${datasourceId}`);
  });
  const connected = pool.connect().catch((e) => {
    // Evict so the next query retries instead of replaying this rejection
    if (pools.get(datasourceId)?.pool === pool) {
      pools.delete(datasourceId);
    }
    throw e;
  });
  pools.set(datasourceId, { configKey, pool, connected });
  return connected;
}

export async function closeMssqlPool(datasourceId: string): Promise<void> {
  const entry = pools.get(datasourceId);
  if (!entry) return;
  pools.delete(datasourceId);
  // mssql rejects close() while connecting, so wait for connect to settle
  await entry.connected.catch(() => undefined);
  await entry.pool.close().catch((e) => {
    logger.warn(e, `Failed to close MSSQL pool for datasource ${datasourceId}`);
  });
}
