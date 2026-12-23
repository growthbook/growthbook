import { Readable } from "stream";
import { SnowflakeConnectionParams } from "shared/types/integrations/snowflake";

jest.mock("snowflake-sdk", () => ({
  createConnection: jest.fn(() => ({})),
}));

// The real module drags in a circular import chain; only TEST_QUERY_SQL is needed.
jest.mock("back-end/src/integrations/SqlIntegration", () => ({
  TEST_QUERY_SQL: "select 1",
}));

type SnowflakeModule = typeof import("back-end/src/services/snowflake");

// IS_CLOUD is captured at module load, so each case builds its own module instance.
const loadModule = (isCloud: boolean, webhookProxy = "") => {
  let buildSnowflakeConnection:
    | SnowflakeModule["buildSnowflakeConnection"]
    | undefined;
  let streamSnowflakeQuery: SnowflakeModule["streamSnowflakeQuery"] | undefined;
  let createConnection: jest.Mock | undefined;
  jest.isolateModules(() => {
    jest.doMock("back-end/src/util/secrets", () => ({
      ...jest.requireActual("back-end/src/util/secrets"),
      IS_CLOUD: isCloud,
      WEBHOOK_PROXY: webhookProxy,
    }));
    ({ buildSnowflakeConnection, streamSnowflakeQuery } =
      jest.requireActual<SnowflakeModule>("back-end/src/services/snowflake"));
    ({ createConnection } = jest.requireMock<{ createConnection: jest.Mock }>(
      "snowflake-sdk",
    ));
  });
  return {
    buildSnowflakeConnection: buildSnowflakeConnection!,
    streamSnowflakeQuery: streamSnowflakeQuery!,
    createConnection: createConnection!,
  };
};

const baseParams: SnowflakeConnectionParams = {
  account: "xy12345",
  username: "GB_USER",
  password: "",
  database: "DB",
  schema: "PUBLIC",
};

describe("buildSnowflakeConnection auth methods", () => {
  const { buildSnowflakeConnection, createConnection } = loadModule(false);
  const connectionOptions = (): Record<string, unknown> =>
    createConnection.mock.calls[0][0];

  beforeEach(() => {
    jest.clearAllMocks();
  });

  it("passes WORKLOAD_IDENTITY and the provider for workload-identity", () => {
    buildSnowflakeConnection({
      ...baseParams,
      authMethod: "workload-identity",
      workloadIdentityProvider: "AWS",
    });

    const opts = connectionOptions();
    expect(opts.authenticator).toBe("WORKLOAD_IDENTITY");
    expect(opts.workloadIdentityProvider).toBe("AWS");
    expect(opts.password).toBeUndefined();
    expect(opts.privateKey).toBeUndefined();
  });

  it("throws before connecting when workload-identity has no provider", () => {
    expect(() =>
      buildSnowflakeConnection({
        ...baseParams,
        authMethod: "workload-identity",
      }),
    ).toThrow("Workload Identity authentication requires a cloud provider");
    expect(createConnection).not.toHaveBeenCalled();
  });

  it("rejects an unsupported workload-identity provider before connecting", () => {
    expect(() =>
      buildSnowflakeConnection({
        ...baseParams,
        authMethod: "workload-identity",
        // @ts-expect-error direct API requests are not constrained by the union type
        workloadIdentityProvider: "aws",
      }),
    ).toThrow("requires a cloud provider");
    expect(createConnection).not.toHaveBeenCalled();
  });

  it("rejects workload-identity on GrowthBook Cloud before connecting", () => {
    const cloud = loadModule(true);
    expect(() =>
      cloud.buildSnowflakeConnection({
        ...baseParams,
        authMethod: "workload-identity",
        workloadIdentityProvider: "AWS",
      }),
    ).toThrow("only supported on self-hosted");
    expect(cloud.createConnection).not.toHaveBeenCalled();
  });

  it("routes a custom access URL through the egress proxy on GrowthBook Cloud", () => {
    const cloud = loadModule(true, "http://smokescreen.test:4750");

    cloud.buildSnowflakeConnection({
      ...baseParams,
      accessUrl: "https://snowflake.example.com",
    });
    expect(cloud.createConnection.mock.calls[0][0]).toMatchObject({
      proxyProtocol: "http",
      proxyHost: "smokescreen.test",
      proxyPort: 4750,
    });

    // An account name can only reach a Snowflake-owned host, so it stays direct
    cloud.buildSnowflakeConnection(baseParams);
    expect(cloud.createConnection.mock.calls[1][0].proxyHost).toBeUndefined();
  });

  it("uses the scheme's port when the egress proxy URL has none", () => {
    const cloud = loadModule(true, "https://smokescreen.test");

    cloud.buildSnowflakeConnection({
      ...baseParams,
      accessUrl: "https://snowflake.example.com",
    });
    expect(cloud.createConnection.mock.calls[0][0].proxyPort).toBe(443);
  });

  it("does not connect to a custom access URL directly when the egress proxy is not configured", () => {
    const cloud = loadModule(true);

    expect(() =>
      cloud.buildSnowflakeConnection({
        ...baseParams,
        accessUrl: "https://snowflake.example.com",
      }),
    ).toThrow("requires WEBHOOK_PROXY");
    expect(cloud.createConnection).not.toHaveBeenCalled();
  });

  it("defaults to password auth when authMethod is unset", () => {
    buildSnowflakeConnection({ ...baseParams, password: "hunter2" });

    const opts = connectionOptions();
    expect(opts.password).toBe("hunter2");
    expect(opts.authenticator).toBeUndefined();
    expect(opts.workloadIdentityProvider).toBeUndefined();
  });
});

describe("snowflakeMonitoringToStatistics", () => {
  // Loaded lazily so it doesn't share a module instance with the IS_CLOUD cases
  let snowflakeMonitoringToStatistics: SnowflakeModule["snowflakeMonitoringToStatistics"];
  beforeAll(() => {
    ({ snowflakeMonitoringToStatistics } = jest.requireActual<SnowflakeModule>(
      "back-end/src/services/snowflake",
    ));
  });

  // Trimmed from real /monitoring/queries/{id} responses
  const response = (query: Record<string, unknown>) => ({
    data: { queries: [query] },
  });

  it("maps warehouse execution stats", () => {
    expect(
      snowflakeMonitoringToStatistics(
        response({
          clusterNumber: 1,
          stats: {
            xpExecTime: 9792,
            scanBytes: 4644879984,
            scanFiles: 2,
            scanOriginalFiles: 291,
            queuedLoadTime: 1479,
          },
        }),
      ),
    ).toEqual({
      executionDurationMs: 9792,
      bytesProcessed: 4644879984,
      partitionsScanned: 2,
      partitionsTotal: 291,
    });
  });

  it("reports zeros for a query that used no warehouse", () => {
    expect(
      snowflakeMonitoringToStatistics(
        response({
          clusterNumber: -1,
          stats: { gsExecTime: 25, compilationTime: 145 },
        }),
      ),
    ).toEqual({
      executionDurationMs: 0,
      bytesProcessed: 0,
      partitionsScanned: 0,
      partitionsTotal: 0,
    });
  });

  it("leaves counters unset when the stats format is unrecognized", () => {
    const statistics = snowflakeMonitoringToStatistics(
      response({
        clusterNumber: 1,
        stats: { renamedExecTime: 9792, renamedScanBytes: 4644879984 },
      }),
    );
    expect(statistics?.executionDurationMs).toBeUndefined();
    expect(statistics?.bytesProcessed).toBeUndefined();
  });

  it("returns undefined for an unexpected response", () => {
    expect(snowflakeMonitoringToStatistics({ data: { queries: [] } })).toBe(
      undefined,
    );
    expect(snowflakeMonitoringToStatistics({ success: false })).toBe(undefined);
    expect(snowflakeMonitoringToStatistics(null)).toBe(undefined);
  });
});

describe("streamSnowflakeQuery", () => {
  const { streamSnowflakeQuery, createConnection } = loadModule(false);

  const mockConnection = (rows: Readable) => {
    const connection = {
      connect: (cb: () => void) => cb(),
      isUp: () => true,
      destroy: jest.fn((cb: () => void) => cb()),
      execute: ({
        complete,
      }: {
        complete: (err: undefined, stmt: unknown) => void;
      }) => complete(undefined, { getQueryId: () => "query_1" }),
      getResultsFromQueryId: jest.fn(
        async ({
          complete,
        }: {
          complete: (
            err: undefined,
            stmt: unknown,
            rows: undefined,
            monitoringData: unknown,
          ) => void;
        }) =>
          complete(undefined, { streamRows: () => rows }, undefined, {
            data: { queries: [{ clusterNumber: 1, stats: { xpExecTime: 5 } }] },
          }),
      ),
    };
    createConnection.mockReturnValue(connection);
    return connection;
  };

  it("registers the query, yields lowercased rows in chunks and returns statistics", async () => {
    const connection = mockConnection(
      Readable.from(Array.from({ length: 2500 }, (_, i) => ({ UNIT_ID: i }))),
    );
    const setExternalId = jest.fn();
    const iter = streamSnowflakeQuery(
      baseParams,
      "SELECT unit_id",
      setExternalId,
      {},
    );
    const chunks: Record<string, unknown>[][] = [];
    let result = await iter.next();
    while (!result.done) {
      chunks.push(result.value);
      result = await iter.next();
    }

    expect(chunks.map((chunk) => chunk.length)).toEqual([1000, 1000, 500]);
    expect(chunks.flat().map((row) => row.unit_id)).toEqual(
      Array.from({ length: 2500 }, (_, i) => i),
    );
    expect(result.value).toMatchObject({ executionDurationMs: 5 });
    // Registered so cancelling the import cancels the Snowflake query.
    expect(setExternalId).toHaveBeenCalledWith("query_1");
    // Without this the SDK loads every row into memory first.
    expect(connection.getResultsFromQueryId).toHaveBeenCalledWith(
      expect.objectContaining({ queryId: "query_1", streamResult: true }),
    );
    expect(connection.destroy).toHaveBeenCalledTimes(1);
  });

  it("stops the download and closes the connection when the caller stops early", async () => {
    const rows = Readable.from(
      Array.from({ length: 2500 }, (_, i) => ({ UNIT_ID: i })),
    );
    const connection = mockConnection(rows);
    for await (const chunk of streamSnowflakeQuery(
      baseParams,
      "SELECT",
      undefined,
      {},
    )) {
      expect(chunk).toHaveLength(1000);
      break;
    }
    expect(rows.destroyed).toBe(true);
    expect(connection.destroy).toHaveBeenCalledTimes(1);
  });

  it("fails and closes the connection when the result stream breaks midway", async () => {
    const connection = mockConnection(
      Readable.from(
        (function* () {
          yield { UNIT_ID: 1 };
          throw new Error("chunk download failed");
        })(),
      ),
    );
    await expect(
      streamSnowflakeQuery(baseParams, "SELECT", undefined, {}).next(),
    ).rejects.toThrow("chunk download failed");
    expect(connection.destroy).toHaveBeenCalledTimes(1);
  });
});
