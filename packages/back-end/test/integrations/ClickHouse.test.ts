import { execFileSync } from "child_process";
import { readFileSync } from "fs";
import { mkdtemp, readFile, rm, writeFile } from "fs/promises";
import https from "https";
import os from "os";
import path from "path";
import { createClient } from "@clickhouse/client";
import mongoose from "mongoose";
import type { DataSourceInterface } from "shared/types/datasource";
import { ClickHouseConnectionParams } from "shared/types/integrations/clickhouse";
import {
  getWarehouseTableSchema,
  previewWarehouseColumnValues,
} from "back-end/src/agent/ask-data-tools";
import type { ReqContext } from "back-end/types/request";
import ClickHouse, {
  getClickHouseTLSOptions,
  getClickHouseUrl,
} from "back-end/src/integrations/ClickHouse";
import { disconnectTestMongo, testMongoUri } from "../test-helpers";

jest.mock("@clickhouse/client", () => {
  // By path: the package name maps to a stub in jest.config.js.
  const actual = jest.requireActual(
    "back-end/node_modules/@clickhouse/client/dist/index.js",
  );
  return {
    ClickHouseError: actual.ClickHouseError,
    ClickHouseLogLevel: actual.ClickHouseLogLevel,
    isException: actual.isException,
    isProgressRow: actual.isProgressRow,
    isRow: actual.isRow,
    parseError: actual.parseError,
    createClient: jest.fn(),
  };
});
jest.mock("fs/promises", () => {
  const actual = jest.requireActual("fs/promises");
  return { ...actual, readFile: jest.fn(actual.readFile) };
});
jest.mock("back-end/src/util/secrets", () => ({
  ...jest.requireActual("back-end/src/util/secrets"),
  IS_CLOUD: false,
  IS_MULTI_ORG: false,
}));

const mockSecrets = jest.requireMock<{
  IS_CLOUD: boolean;
  IS_MULTI_ORG: boolean;
}>("back-end/src/util/secrets");
const mockReadFile = jest.mocked(readFile);
const mockCreateClient = createClient as jest.MockedFunction<
  typeof createClient
>;

const CA = "-----BEGIN CERTIFICATE-----\nca\n-----END CERTIFICATE-----";
const CERT = "-----BEGIN CERTIFICATE-----\ncert\n-----END CERTIFICATE-----";
const KEY = "-----BEGIN PRIVATE KEY-----\nkey\n-----END PRIVATE KEY-----";

describe("ClickHouse warehouse names", () => {
  const ctx = {
    org: { id: "org_test" },
    permissions: { canRunSqlExplorerQueries: () => true },
    models: { queryLogs: { create: jest.fn() } },
  } as unknown as ReqContext;
  const datasource = {
    id: "ds_test",
    type: "clickhouse",
    settings: {},
  } as DataSourceInterface;
  const query = jest.fn();
  beforeEach(() => {
    query
      .mockReset()
      .mockResolvedValue({ json: async () => ({ data: [], meta: [] }) });
    mockCreateClient.mockClear().mockReturnValue({
      query,
      close: jest.fn(),
    } as unknown as ReturnType<typeof createClient>);
  });

  describe("schema lookup", () => {
    beforeAll(async () => {
      await mongoose.connect(testMongoUri(), { autoIndex: false });
    });
    afterAll(disconnectTestMongo);

    it("keeps dotted names distinct and reuses exact matches", async () => {
      for (const column_name of ["country", "region"]) {
        query.mockResolvedValueOnce({
          json: async () => ({ data: [{ column_name, data_type: "String" }] }),
        });
      }
      const table = (tableSchema: string, tableName: string) => ({
        databaseName: "db",
        tableSchema,
        tableName,
      });
      const first = table("sales.eu", "events");
      const result = await getWarehouseTableSchema(ctx, datasource, {
        tables: [first, table("sales", "eu.events"), first],
      });
      expect(result).toMatchObject({
        tables: [
          { columns: [{ name: "country" }] },
          { columns: [{ name: "region" }] },
          { columns: [{ name: "country" }] },
        ],
      });
      expect(query).toHaveBeenCalledTimes(2);
    });
  });

  describe.each(["clickhouse", "growthbook_clickhouse"] as const)(
    "%s previews",
    (type) => {
      function preview(
        tableSchema: string,
        tableName: string,
        columns: string[],
      ) {
        return previewWarehouseColumnValues(
          ctx,
          { ...datasource, type },
          {
            databaseName: "analytics",
            tableSchema,
            tableName,
            columns,
            limit: 5,
          },
        );
      }

      it.each([
        ["public", "events", /FROM\s+"public"\."events"\s/],
        ["", "events", /FROM\s+"events"\s/],
        ["public", 'raw."events"', /FROM\s+"public"\."raw\.""events"""\s/],
      ])("quotes schema %j and table %j", async (schema, table, from) => {
        await expect(
          preview(schema, table, ['Order"Total']),
        ).resolves.toMatchObject({ status: "success" });
        const sql = query.mock.calls[0][0].query;
        expect(sql).toMatch(from);
        expect(sql).toContain('"Order""Total"');
      });

      it.each(["bad\\name", "bad\nname"])(
        "rejects column %j before contacting the warehouse",
        async (name) => {
          await expect(
            preview("public", "events", ["Order Total", name]),
          ).rejects.toThrow(/column names cannot contain/i);
          expect(mockCreateClient).not.toHaveBeenCalled();
        },
      );
    },
  );
});

describe("getClickHouseTLSOptions", () => {
  it("returns nothing when SSL is off, even if certs are set", async () => {
    expect(
      await getClickHouseTLSOptions({
        ssl: false,
        caCert: CA,
        clientCert: CERT,
        clientKey: KEY,
      }),
    ).toBeUndefined();
  });

  it("returns nothing when SSL is on without certs", async () => {
    expect(await getClickHouseTLSOptions({ ssl: true })).toBeUndefined();
  });

  it("passes a custom CA cert", async () => {
    expect(await getClickHouseTLSOptions({ ssl: true, caCert: CA })).toEqual({
      ca_cert: Buffer.from(CA),
    });
  });

  it("passes a CA cert with a client cert and key for mutual TLS", async () => {
    expect(
      await getClickHouseTLSOptions({
        ssl: true,
        caCert: CA,
        clientCert: CERT,
        clientKey: KEY,
      }),
    ).toEqual({
      ca_cert: Buffer.from(CA),
      cert: Buffer.from(CERT),
      key: Buffer.from(KEY),
    });
  });

  it("rejects a client cert without a key", async () => {
    await expect(
      getClickHouseTLSOptions({ ssl: true, caCert: CA, clientCert: CERT }),
    ).rejects.toThrow("Client cert and client key must be provided together.");
  });

  it("passes a client cert without a CA cert, leaving the default CAs", async () => {
    expect(
      await getClickHouseTLSOptions({
        ssl: true,
        clientCert: CERT,
        clientKey: KEY,
      }),
    ).toStrictEqual({
      cert: Buffer.from(CERT),
      key: Buffer.from(KEY),
    });
  });
});

describe("getClickHouseTLSOptions with certificate file paths", () => {
  let dir: string;
  let caCertPath: string;
  let clientCertPath: string;
  let clientKeyPath: string;

  beforeEach(async () => {
    mockSecrets.IS_CLOUD = false;
    mockSecrets.IS_MULTI_ORG = false;
    dir = await mkdtemp(path.join(os.tmpdir(), "clickhouse-tls-"));
    caCertPath = path.join(dir, "ca.crt");
    clientCertPath = path.join(dir, "tls.crt");
    clientKeyPath = path.join(dir, "tls.key");
    await writeFile(caCertPath, CA);
    await writeFile(clientCertPath, CERT);
    await writeFile(clientKeyPath, KEY);
  });

  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it("reads the certs from files", async () => {
    expect(
      await getClickHouseTLSOptions({
        ssl: true,
        caCertPath,
        clientCertPath,
        clientKeyPath,
      }),
    ).toEqual({
      ca_cert: Buffer.from(CA),
      cert: Buffer.from(CERT),
      key: Buffer.from(KEY),
    });
  });

  it("re-reads the files on every call so rotation is picked up", async () => {
    const params = { ssl: true, clientCertPath, clientKeyPath };
    await getClickHouseTLSOptions(params);
    const rotated = CERT.replace("cert", "rotated");
    await writeFile(clientCertPath, rotated);

    expect((await getClickHouseTLSOptions(params))?.cert).toEqual(
      Buffer.from(rotated),
    );
  });

  it("mixes a pasted CA cert with a client cert from files", async () => {
    expect(
      await getClickHouseTLSOptions({
        ssl: true,
        caCert: CA,
        clientCertPath,
        clientKeyPath,
      }),
    ).toEqual({
      ca_cert: Buffer.from(CA),
      cert: Buffer.from(CERT),
      key: Buffer.from(KEY),
    });
  });

  it("sends the chain after a leaf-only client cert", async () => {
    const clientCertChainPath = path.join(dir, "chain.crt");
    await writeFile(clientCertChainPath, CA);

    expect(
      await getClickHouseTLSOptions({
        ssl: true,
        clientCertPath,
        clientKeyPath,
        clientCertChainPath,
      }),
    ).toStrictEqual({
      cert: Buffer.from(`${CERT}\n${CA}`),
      key: Buffer.from(KEY),
    });
  });

  it("ignores the paths when SSL is off", async () => {
    expect(
      await getClickHouseTLSOptions({
        ssl: false,
        caCertPath: path.join(dir, "missing.crt"),
      }),
    ).toBeUndefined();
  });

  it.each<{
    name: string;
    params: () => Partial<ClickHouseConnectionParams>;
    error: RegExp;
  }>([
    {
      name: "a pasted value and a path for the same cert",
      params: () => ({ caCert: CA, caCertPath }),
      error: /either the ClickHouse CA cert or its file path, not both/,
    },
    {
      name: "a chain without a client cert",
      params: () => ({ caCertPath, clientCertChainPath: caCertPath }),
      error: /client cert chain requires a client cert/,
    },
    {
      name: "a client cert path without a key",
      params: () => ({ clientCertPath }),
      error: /must be provided together/,
    },
    {
      name: "a file that can't be read",
      params: () => ({ caCertPath: path.join(dir, "missing.crt") }),
      error: /Unable to read the ClickHouse CA cert file/,
    },
  ])("rejects $name", async ({ params, error }) => {
    await expect(
      getClickHouseTLSOptions({ ssl: true, ...params() }),
    ).rejects.toThrow(error);
  });

  it("re-reads once when a rotation pairs the old cert with the new key", async () => {
    const pair = (name: string) => {
      const [cert, key] = [`${name}.crt`, `${name}.key`].map((f) =>
        path.join(dir, f),
      );
      const args = "req -x509 -newkey rsa:2048 -nodes -days 1 -subj".split(" ");
      execFileSync(
        "openssl",
        [...args, `/CN=${name}`, "-keyout", key, "-out", cert],
        { stdio: "ignore" },
      );
      return { cert: readFileSync(cert), key: readFileSync(key) };
    };
    const current = pair("current");
    const stale = pair("stale");
    await writeFile(clientCertPath, current.cert);
    await writeFile(clientKeyPath, current.key);
    // The first key read lands just after the Secret swapped in a new pair
    const realReadFile = jest.requireActual("fs/promises").readFile;
    let keyReads = 0;
    mockReadFile.mockImplementation((async (file: string) =>
      file === clientKeyPath && keyReads++ === 0
        ? stale.key
        : realReadFile(file)) as typeof readFile);

    try {
      const tls = await getClickHouseTLSOptions({
        ssl: true,
        clientCertPath,
        clientKeyPath,
      });

      expect(keyReads).toBe(2);
      expect(tls).toStrictEqual({ cert: current.cert, key: current.key });
    } finally {
      mockReadFile.mockImplementation(realReadFile);
    }
  });

  it("rejects a path that isn't a regular file", async () => {
    const fifo = path.join(dir, "pipe");
    execFileSync("mkfifo", [fifo]);

    for (const caCertPath of [dir, fifo]) {
      await expect(
        getClickHouseTLSOptions({ ssl: true, caCertPath }),
      ).rejects.toThrow(/expected a regular file/);
    }
  });

  it("rejects a file over 1 MB", async () => {
    const big = path.join(dir, "big.crt");
    await writeFile(big, CA + " ".repeat(1024 * 1024));

    await expect(
      getClickHouseTLSOptions({ ssl: true, caCertPath: big }),
    ).rejects.toThrow(/at most 1 MB/);
  });

  it("rejects an empty file without echoing its contents", async () => {
    const empty = path.join(dir, "empty.key");
    await writeFile(empty, "");

    await expect(
      getClickHouseTLSOptions({
        ssl: true,
        clientCertPath,
        clientKeyPath: empty,
      }),
    ).rejects.toThrow(/client key file .* is empty or not PEM-encoded/);
  });

  it.each(["IS_CLOUD", "IS_MULTI_ORG"] as const)(
    "rejects file paths when %s is set",
    async (flag) => {
      mockSecrets[flag] = true;

      await expect(
        getClickHouseTLSOptions({ ssl: true, caCertPath }),
      ).rejects.toThrow(/single organization/);
    },
  );
});

describe("getClickHouseUrl", () => {
  it("keeps the existing http default when SSL is off", () => {
    expect(getClickHouseUrl({ url: "clickhouse.local", port: 8123 })).toBe(
      "http://clickhouse.local:8123",
    );
  });

  it("defaults a scheme-less URL to https when SSL is on", () => {
    expect(
      getClickHouseUrl({ url: "clickhouse.local", port: 8443, ssl: true }),
    ).toBe("https://clickhouse.local:8443");
  });

  it("keeps an explicit https URL", () => {
    expect(
      getClickHouseUrl({
        url: "https://clickhouse.local",
        port: 8443,
        ssl: true,
      }),
    ).toBe("https://clickhouse.local:8443");
  });

  it("rejects an http URL when SSL is on", () => {
    expect(() =>
      getClickHouseUrl({
        url: "http://clickhouse.local",
        port: 8123,
        ssl: true,
      }),
    ).toThrow(
      "SSL is required, but the ClickHouse URL uses http://. Use an https:// URL instead.",
    );
  });
});

describe("ClickHouse password with TLS", () => {
  const baseParams = {
    url: "https://clickhouse.local",
    port: 8443,
    username: "growthbook",
    password: "secret",
    database: "analytics",
    ssl: true,
    caCert: CA,
  };

  async function sentOptions(params: Partial<ClickHouseConnectionParams>) {
    mockCreateClient.mockReturnValue({
      query: jest.fn().mockResolvedValue({ json: async () => ({ data: [] }) }),
      close: jest.fn().mockResolvedValue(undefined),
    } as unknown as ReturnType<typeof createClient>);
    // @ts-expect-error -- only the datasource type is needed here
    const integration = new ClickHouse("", { type: "clickhouse" });
    integration.params = { ...baseParams, ...params };
    await integration.runQuery("SELECT 1", undefined, {
      queryType: "connectionTest",
    });
    return mockCreateClient.mock.lastCall?.[0];
  }

  const sentPassword = async (params: Partial<ClickHouseConnectionParams>) =>
    (await sentOptions(params))?.password;

  afterEach(() => {
    jest.clearAllMocks();
    mockSecrets.IS_CLOUD = false;
  });

  it("keeps the password with only a CA cert", async () => {
    expect(await sentPassword({})).toBe("secret");
  });

  it("does not send the password with a client cert", async () => {
    expect(
      await sentPassword({ clientCert: CERT, clientKey: KEY }),
    ).toBeUndefined();
  });

  it("sets up certificate auth itself on Cloud, where its own agent replaces the client's TLS handling", async () => {
    mockSecrets.IS_CLOUD = true;

    const options = await sentOptions({ clientCert: CERT, clientKey: KEY });

    expect(options).toMatchObject({
      set_basic_auth_header: false,
      http_headers: {
        "X-ClickHouse-User": "growthbook",
        "X-ClickHouse-Key": "",
        "X-ClickHouse-SSL-Certificate-Auth": "on",
      },
    });
    expect((options?.http_agent as https.Agent).options).toMatchObject({
      ca: Buffer.from(CA),
      cert: Buffer.from(CERT),
      key: Buffer.from(KEY),
    });
  });

  it("keeps password auth on Cloud with only a CA cert", async () => {
    mockSecrets.IS_CLOUD = true;

    const options = await sentOptions({});

    // The headers the client's own HTTPS connection sends with a CA cert set
    expect(options).toMatchObject({
      password: "secret",
      set_basic_auth_header: false,
      http_headers: {
        "X-ClickHouse-User": "growthbook",
        "X-ClickHouse-Key": "secret",
      },
    });
    expect(options?.http_headers).not.toHaveProperty(
      "X-ClickHouse-SSL-Certificate-Auth",
    );
    expect((options?.http_agent as https.Agent).options.ca).toEqual(
      Buffer.from(CA),
    );
  });

  it("leaves the client's basic auth in place on Cloud without TLS options", async () => {
    mockSecrets.IS_CLOUD = true;

    for (const params of [
      { caCert: undefined },
      { url: "http://clickhouse.example.com", ssl: false },
    ]) {
      const options = await sentOptions(params);
      expect(options?.http_agent).toBeDefined();
      expect(options?.set_basic_auth_header).toBeUndefined();
      expect(options?.http_headers).toBeUndefined();
    }
  });

  it("guards every host on Cloud except those on ClickHouse Cloud's domain", async () => {
    mockSecrets.IS_CLOUD = true;

    const agentFor = async (url: string) =>
      (await sentOptions({ url }))?.http_agent;

    expect(
      await agentFor("https://abc123.us-east-1.aws.clickhouse.cloud"),
    ).toBeUndefined();
    // Names that only look like the domain
    expect(
      await agentFor("https://clickhouse.cloud.example.com"),
    ).toBeDefined();
    expect(await agentFor("https://notclickhouse.cloud")).toBeDefined();
    // The domain as a username, in front of an internal address
    await expect(
      agentFor("https://x.clickhouse.cloud@10.0.0.5"),
    ).rejects.toThrow("host resolves to 10.0.0.5");
  });
});

describe("ClickHouse streamQuery", () => {
  const params = {
    url: "https://clickhouse.local",
    port: 8443,
    username: "growthbook",
    password: "secret",
    database: "analytics",
    ssl: true,
    caCert: CA,
  };

  function integration(context: unknown = "") {
    // @ts-expect-error -- only the datasource type is needed here
    const clickhouse = new ClickHouse(context, { type: "clickhouse" });
    clickhouse.params = params;
    return clickhouse;
  }

  afterEach(() => jest.clearAllMocks());

  it("rejects a second statement before opening a client", async () => {
    const clickhouse = integration();
    const rows: Record<string, unknown>[][] = [];
    await expect(
      (async () => {
        for await (const chunk of clickhouse.streamQuery!(
          "SELECT 1; SELECT 2",
          { queryType: "connectionTest" },
        )) {
          rows.push(chunk);
        }
      })(),
    ).rejects.toThrow("Multi-statement queries are not supported");
    expect(rows).toEqual([]);
    expect(mockCreateClient).not.toHaveBeenCalled();
  });

  it("yields rows and closes the client when the caller stops", async () => {
    const close = jest.fn().mockResolvedValue(undefined);
    const query = jest.fn().mockResolvedValue({
      stream: () =>
        (async function* () {
          yield [
            { json: () => ({ row: { unit_id: "a" } }) },
            { json: () => ({ row: { unit_id: "b" } }) },
          ];
          yield [{ json: () => ({ row: { unit_id: "c" } }) }];
        })(),
    });
    mockCreateClient.mockReturnValue({
      query,
      close,
    } as unknown as ReturnType<typeof createClient>);

    const clickhouse = integration();
    const iter = clickhouse.streamQuery!("SELECT unit_id", {
      queryType: "connectionTest",
    })[Symbol.asyncIterator]();
    await expect(iter.next()).resolves.toEqual({
      done: false,
      value: [{ unit_id: "a" }, { unit_id: "b" }],
    });
    await iter.return?.();

    expect(query).toHaveBeenCalledWith(
      expect.objectContaining({ format: "JSONEachRowWithProgress" }),
    );
    expect(close).toHaveBeenCalled();
  });

  it("logs a query the caller stopped reading as failed", async () => {
    mockCreateClient.mockReturnValue({
      query: jest.fn().mockResolvedValue({
        stream: () =>
          (async function* () {
            yield [{ json: () => ({ row: { unit_id: "a" } }) }];
            yield [{ json: () => ({ row: { unit_id: "b" } }) }];
          })(),
      }),
      close: jest.fn().mockResolvedValue(undefined),
    } as unknown as ReturnType<typeof createClient>);
    const create = jest.fn().mockResolvedValue(undefined);

    const iter = integration({
      models: { queryLogs: { create } },
    }).streamQuery!("SELECT unit_id", { queryType: "connectionTest" });
    await iter.next();
    await iter.return(undefined);

    expect(create).toHaveBeenCalledWith(
      expect.objectContaining({
        status: "failed",
        error: "The query was stopped before it finished.",
      }),
    );
  });

  it("logs a streamed query's rows and statistics like runQuery's", async () => {
    mockCreateClient.mockReturnValue({
      query: jest.fn().mockResolvedValue({
        stream: () =>
          (async function* () {
            yield [
              { json: () => ({ row: { unit_id: "a" } }) },
              { json: () => ({ row: { unit_id: "b" } }) },
            ];
            yield [
              { json: () => ({ row: { unit_id: "c" } }) },
              {
                json: () => ({
                  progress: {
                    read_rows: "9",
                    read_bytes: "90",
                    elapsed_ns: "1000000",
                  },
                }),
              },
            ];
          })(),
      }),
      close: jest.fn().mockResolvedValue(undefined),
    } as unknown as ReturnType<typeof createClient>);
    const create = jest.fn().mockResolvedValue(undefined);

    for await (const chunk of integration({
      models: { queryLogs: { create } },
    }).streamQuery!("SELECT unit_id", { queryType: "connectionTest" })) {
      expect(chunk.length).toBeGreaterThan(0);
    }

    expect(create).toHaveBeenCalledWith(
      expect.objectContaining({
        status: "succeeded",
        rowsReturned: 3,
        statistics: {
          executionDurationMs: 1,
          rowsProcessed: 9,
          bytesProcessed: 90,
        },
      }),
    );
  });

  it("returns the last progress totals as the query's statistics", async () => {
    const progress = (read_rows: string, elapsed_ns: string) => ({
      json: () => ({
        progress: { read_rows, read_bytes: `${read_rows}0`, elapsed_ns },
      }),
    });
    mockCreateClient.mockReturnValue({
      query: jest.fn().mockResolvedValue({
        stream: () =>
          (async function* () {
            yield [progress("100", "1000000")];
            yield [
              { json: () => ({ row: { unit_id: "a" } }) },
              progress("900", "5000000"),
              { json: () => ({ rows_before_limit_at_least: 1 }) },
            ];
          })(),
      }),
      close: jest.fn().mockResolvedValue(undefined),
    } as unknown as ReturnType<typeof createClient>);

    const iter = integration().streamQuery!("SELECT unit_id", {
      queryType: "connectionTest",
    });
    await expect(iter.next()).resolves.toEqual({
      done: false,
      value: [{ unit_id: "a" }],
    });
    await expect(iter.next()).resolves.toEqual({
      done: true,
      value: {
        executionDurationMs: 5,
        rowsProcessed: 900,
        bytesProcessed: 9000,
      },
    });
  });

  it("fails on the exception row ClickHouse sends for an error after rows", async () => {
    const close = jest.fn().mockResolvedValue(undefined);
    mockCreateClient.mockReturnValue({
      query: jest.fn().mockResolvedValue({
        stream: () =>
          (async function* () {
            yield [{ json: () => ({ row: { unit_id: "a" } }) }];
            yield [
              { json: () => ({ row: { unit_id: "b" } }) },
              {
                json: () => ({
                  exception:
                    "Code: 159. DB::Exception: Timeout exceeded. (TIMEOUT_EXCEEDED)",
                }),
              },
            ];
          })(),
      }),
      close,
    } as unknown as ReturnType<typeof createClient>);

    const rows: Record<string, unknown>[][] = [];
    await expect(
      (async () => {
        for await (const chunk of integration().streamQuery!("SELECT unit_id", {
          queryType: "connectionTest",
        })) {
          rows.push(chunk);
        }
      })(),
    ).rejects.toMatchObject({
      message: expect.stringContaining("Timeout exceeded"),
      // Kept as a ClickHouseError, so toQueryError can map it by code.
      code: "159",
    });
    expect(rows).toEqual([[{ unit_id: "a" }]]);
    expect(close).toHaveBeenCalled();
  });

  it("fails on the exception that servers before 25.1 wrap as a row", async () => {
    const close = jest.fn().mockResolvedValue(undefined);
    mockCreateClient.mockReturnValue({
      query: jest.fn().mockResolvedValue({
        stream: () =>
          (async function* () {
            yield [{ json: () => ({ row: { unit_id: "a" } }) }];
            yield [
              { json: () => ({ row: { unit_id: "b" } }) },
              {
                json: () => ({
                  row: {
                    exception:
                      "Code: 159. DB::Exception: Timeout exceeded. (TIMEOUT_EXCEEDED)",
                  },
                }),
              },
            ];
          })(),
      }),
      close,
    } as unknown as ReturnType<typeof createClient>);

    const rows: Record<string, unknown>[][] = [];
    await expect(
      (async () => {
        for await (const chunk of integration().streamQuery!("SELECT unit_id", {
          queryType: "connectionTest",
        })) {
          rows.push(chunk);
        }
      })(),
    ).rejects.toMatchObject({
      message: expect.stringContaining("Timeout exceeded"),
      // Kept as a ClickHouseError, so toQueryError can map it by code.
      code: "159",
    });
    expect(rows).toEqual([[{ unit_id: "a" }]]);
    expect(close).toHaveBeenCalled();
  });
});
