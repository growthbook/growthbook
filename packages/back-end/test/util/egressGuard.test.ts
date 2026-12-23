import dns from "dns";
import { readFileSync } from "fs";
import http from "http";
import https from "https";
import net from "net";
import path from "path";
import { DEMO_DATASOURCE_HOST } from "shared/demo-datasource";

let mockIsCloud = true;
jest.mock("back-end/src/util/secrets", () => ({
  ...jest.requireActual("back-end/src/util/secrets"),
  get IS_CLOUD() {
    return mockIsCloud;
  },
}));

// Each registry below gets its own logger, so they all report to one mock
const mockWarn = jest.fn();
jest.mock("back-end/src/util/logger", () => {
  const actual = jest.requireActual("back-end/src/util/logger");
  actual.logger.warn = (...args: unknown[]) => mockWarn(...args);
  return actual;
});

// jest.config.js maps every database driver to one shared stub, so each module
// is loaded in its own registry with its real driver in place of that stub.
function loadWithDriver<T>(driver: string, path: string, module: string): T {
  let loaded: T | undefined;
  jest.isolateModules(() => {
    jest.doMock(driver, () =>
      jest.requireActual(`back-end/node_modules/${path}`),
    );
    loaded = jest.requireActual<T>(module);
  });
  return loaded as T;
}

// Loaded here rather than imported, so the mocks above are set up first
const { connectGuarded, createGuardedAgent, internalAddresses } =
  jest.requireActual<typeof import("back-end/src/util/egressGuard")>(
    "back-end/src/util/egressGuard",
  );
const { runPostgresQuery } = jest.requireActual<
  typeof import("back-end/src/services/postgres")
>("back-end/src/services/postgres");
const { default: Mysql } = loadWithDriver<
  typeof import("back-end/src/integrations/Mysql")
>("mysql2/promise", "mysql2/promise.js", "back-end/src/integrations/Mysql");
const { findOrCreateConnection } = loadWithDriver<
  typeof import("back-end/src/util/mssqlPoolManager")
>("mssql", "mssql/index.js", "back-end/src/util/mssqlPoolManager");
const { default: ClickHouse } = loadWithDriver<
  typeof import("back-end/src/integrations/ClickHouse")
>(
  "@clickhouse/client",
  "@clickhouse/client/dist/index.js",
  "back-end/src/integrations/ClickHouse",
);

describe("internalAddresses", () => {
  it.each([
    "0.0.0.0",
    "10.1.2.3",
    "100.64.0.1",
    "127.0.0.1",
    "169.254.169.254",
    "169.254.170.2",
    "172.16.0.1",
    "172.31.255.255",
    "192.168.1.1",
    "224.0.0.1",
    "255.255.255.255",
  ])("blocks %s", (address) => {
    expect(internalAddresses.check(address)).toBe(true);
  });

  it.each([
    "::",
    "::1",
    "::ffff:10.0.0.1",
    "::ffff:169.254.169.254",
    "64:ff9b::a9fe:a9fe",
    "fd00::1",
    "fe80::1",
    "ff02::1",
  ])("blocks %s", (address) => {
    expect(internalAddresses.check(address, "ipv6")).toBe(true);
  });

  it.each([
    "8.8.8.8",
    "11.0.0.1",
    "100.63.255.255",
    "100.128.0.1",
    "169.253.255.255",
    "172.15.255.255",
    "172.32.0.1",
    "223.255.255.255",
  ])("allows %s", (address) => {
    expect(internalAddresses.check(address)).toBe(false);
  });

  it.each(["2606:4700::1111", "::ffff:8.8.8.8"])("allows %s", (address) => {
    expect(internalAddresses.check(address, "ipv6")).toBe(false);
  });
});

describe("a guarded HTTPS agent", () => {
  afterEach(() => jest.restoreAllMocks());

  const resolveTo = (...addresses: string[]) =>
    jest.spyOn(dns, "lookup").mockImplementation(((
      hostname: string,
      options: unknown,
      callback: (e: null, addresses: dns.LookupAddress[]) => void,
    ) =>
      callback(
        null,
        addresses.map((address) => ({ address, family: net.isIP(address) })),
      )) as unknown as typeof dns.lookup);

  const get = (host: string, options: https.RequestOptions = {}) => {
    const agent = createGuardedAgent(new URL(`https://${host}`));
    return new Promise((resolve, reject) =>
      https
        .get({ host, agent, ...options }, (res) => resolve(res.statusCode))
        .on("error", reject)
        .on("close", () => agent.destroy()),
    );
  };

  it("refuses a hostname when any of its addresses is internal", async () => {
    resolveTo("93.184.216.34", "10.0.0.5");
    await expect(get("db.example.com")).rejects.toMatchObject({
      code: "ERR_IP_BLOCKED",
      message:
        "GrowthBook Cloud does not connect to internal addresses, and this Data Source's host resolves to 10.0.0.5.",
    });
    expect(mockWarn).toHaveBeenCalledWith(
      { target: "10.0.0.5" },
      "Refused a data source connection to an internal address",
    );
  });

  // Node does not look up a host that is already an IP address
  it("refuses a host that is an internal IP address", () => {
    const agentFor = (url: string) => () => createGuardedAgent(new URL(url));
    expect(agentFor("https://10.0.0.5")).toThrow("host resolves to 10.0.0.5");
    expect(agentFor("https://[::1]:8443")).toThrow("host resolves to ::1");
    // Other spellings of an IP address
    expect(agentFor("https://2130706433")).toThrow("resolves to 127.0.0.1");
    expect(agentFor("https://0x7f.1")).toThrow("resolves to 127.0.0.1");
    expect(agentFor("https://93.184.216.34")).not.toThrow();
  });

  it("connects over TLS to a hostname whose first address fails", async () => {
    // The only server this test can reach is on loopback
    jest.spyOn(internalAddresses, "check").mockReturnValue(false);
    const pem = readFileSync(
      path.join(__dirname, "../fixtures/bigqueryTransport.pem"),
    );
    const server = https.createServer({ key: pem, cert: pem }, (req, res) =>
      res.end(),
    );
    await new Promise<void>((resolve) =>
      server.listen(0, "127.0.0.1", resolve),
    );
    // Nothing listens on ::1, so the first attempt is refused
    resolveTo("::1", "127.0.0.1");

    const status = await get("customer-proxy.invalid", {
      port: (server.address() as net.AddressInfo).port,
      ca: pem,
    });

    expect(status).toBe(200);
    await new Promise((resolve) => server.close(resolve));
  });
});

describe("connections to an internal address", () => {
  let server: net.Server;
  let port: number;
  let connections: number;

  beforeAll(async () => {
    server = net.createServer((socket) => {
      connections++;
      socket.on("error", () => undefined);
      socket.destroy();
    });
    await new Promise<void>((resolve) =>
      server.listen(0, "127.0.0.1", resolve),
    );
    port = (server.address() as net.AddressInfo).port;
  });

  beforeEach(() => {
    connections = 0;
    mockIsCloud = true;
    // The ClickHouse client logs each failed request itself
    jest.spyOn(console, "error").mockImplementation(() => undefined);
  });

  afterEach(() => jest.restoreAllMocks());

  afterAll(() => new Promise((resolve) => server.close(resolve)));

  // A hostname with several addresses fails with an AggregateError that has no message
  const blocked = { code: "ERR_IP_BLOCKED" };
  const blockedMessage = "host resolves to 127.0.0.1";

  const request = (mod: typeof http | typeof https, secure: boolean) =>
    new Promise((resolve, reject) => {
      const agent = createGuardedAgent(
        new URL(`${secure ? "https" : "http"}://localhost`),
      );
      mod
        .get({ host: "localhost", port, agent }, resolve)
        .on("error", reject)
        .on("close", () => agent.destroy());
    });

  it("are refused by a guarded socket, by IP or by hostname", async () => {
    await expect(connectGuarded(port, "127.0.0.1")).rejects.toMatchObject({
      ...blocked,
      message:
        "GrowthBook Cloud does not connect to internal addresses, and this Data Source's host resolves to 127.0.0.1.",
    });
    expect(mockWarn).toHaveBeenCalledWith(
      { target: "127.0.0.1" },
      "Refused a data source connection to an internal address",
    );
    await expect(connectGuarded(port, "localhost")).rejects.toMatchObject(
      blocked,
    );
    expect(connections).toBe(0);
  });

  it("are refused by a guarded agent, with and without TLS", async () => {
    await expect(request(http, false)).rejects.toMatchObject(blocked);
    await expect(request(https, true)).rejects.toMatchObject(blocked);
    expect(connections).toBe(0);
  });

  it("stop a pending connect when the signal aborts", async () => {
    const controller = new AbortController();
    // TEST-NET-1 is unroutable, so the connect is still pending when aborted
    const pending = connectGuarded(port, "192.0.2.1", controller.signal);
    controller.abort(new Error("Timed out."));
    await expect(pending).rejects.toThrow("Timed out.");
  });

  const context = { models: { queryLogs: { create: jest.fn() } } };

  const postgres = (host: string, overrides: Record<string, unknown> = {}) =>
    runPostgresQuery(
      {
        host,
        port,
        user: "gb",
        password: "secret",
        database: "analytics",
        ssl: false,
        defaultSchema: "",
        ...overrides,
      },
      "SELECT 1",
    );

  const mysql = () => {
    // @ts-expect-error -- only the query log model and connection params are needed here
    const integration = new Mysql(context, { type: "mysql" });
    integration.params = {
      host: "127.0.0.1",
      port,
      user: "gb",
      password: "secret",
      database: "analytics",
      ssl: false,
    };
    return integration.runQuery("SELECT 1");
  };

  const mssql = (server = "127.0.0.1") =>
    findOrCreateConnection("ds-egress", {
      server,
      port,
      user: "gb",
      password: "secret",
      database: "analytics",
      options: { encrypt: false },
    });

  const clickhouse = (protocol: "http" | "https") => {
    // @ts-expect-error -- only the query log model and connection params are needed here
    const integration = new ClickHouse(context, { type: "clickhouse" });
    integration.params = {
      url: `${protocol}://127.0.0.1`,
      port,
      username: "gb",
      password: "secret",
      database: "analytics",
      ssl: protocol === "https",
    };
    return integration.runQuery("SELECT 1", undefined, {
      queryType: "connectionTest",
    });
  };

  describe("on GrowthBook Cloud", () => {
    it("are refused by Postgres", async () => {
      await expect(postgres("127.0.0.1")).rejects.toMatchObject(blocked);
      await expect(postgres("localhost")).rejects.toMatchObject(blocked);
      expect(connections).toBe(0);
    });

    describe("to the Sample Data host, which is internal from GrowthBook Cloud", () => {
      beforeEach(() => {
        jest
          .spyOn(dns, "lookup")
          .mockImplementation(((
            hostname: string,
            options: unknown,
            callback: (e: null, addresses: dns.LookupAddress[]) => void,
          ) =>
            callback(null, [
              { address: "127.0.0.1", family: 4 },
            ])) as unknown as typeof dns.lookup);
        // Port 5432 may be taken on this machine, so it is sent to the test server
        const connect = net.Socket.prototype.connect;
        jest
          .spyOn(net.Socket.prototype, "connect")
          .mockImplementation(function (this: net.Socket, ...args: unknown[]) {
            const [to, ...rest] = args;
            return connect.apply(this, [
              to === 5432 ? port : to,
              ...rest,
            ] as never);
          });
      });

      it("are allowed on the Postgres port", async () => {
        // The test server hangs up, so the query fails, but only after connecting
        await expect(
          postgres(DEMO_DATASOURCE_HOST, { port: 5432 }),
        ).rejects.not.toMatchObject(blocked);
        expect(connections).toBe(1);
      });

      it("are refused on any other port", async () => {
        await expect(postgres(DEMO_DATASOURCE_HOST)).rejects.toMatchObject(
          blocked,
        );
        expect(connections).toBe(0);
      });

      it("are refused when a connection string names another host", async () => {
        await expect(
          postgres(DEMO_DATASOURCE_HOST, {
            port: 5432,
            connectionString: `postgres://gb:secret@localhost:${port}/analytics`,
          }),
        ).rejects.toMatchObject(blocked);
        await expect(
          postgres(DEMO_DATASOURCE_HOST, {
            port: 5432,
            connectionString:
              "postgres://gb:secret@/analytics?host=/var/run/postgresql",
          }),
        ).rejects.toThrow("Unix socket paths are not supported");
        expect(connections).toBe(0);
      });
    });

    it("are refused by Postgres when the host is a Unix socket path", async () => {
      await expect(postgres("/var/run/postgresql")).rejects.toThrow(
        "Unix socket paths are not supported on GrowthBook Cloud.",
      );
    });

    it("are refused by MySQL", async () => {
      await expect(mysql()).rejects.toThrow(blockedMessage);
      expect(connections).toBe(0);
    });

    it("are refused by SQL Server", async () => {
      await expect(mssql()).rejects.toThrow(blockedMessage);
      expect(connections).toBe(0);
    });

    // tedious would look the instance up over UDP, which the guard can't see
    it("are refused by SQL Server when the server is a named instance", async () => {
      await expect(mssql("127.0.0.1\\SQLEXPRESS")).rejects.toThrow(
        "Named instances are not supported on GrowthBook Cloud.",
      );
    });

    it("are refused by ClickHouse, with and without TLS", async () => {
      await expect(clickhouse("http")).rejects.toThrow(blockedMessage);
      await expect(clickhouse("https")).rejects.toThrow(blockedMessage);
      expect(connections).toBe(0);
    });
  });

  describe("when self-hosted", () => {
    beforeEach(() => {
      mockIsCloud = false;
    });

    it("are still made by every driver", async () => {
      await expect(postgres("127.0.0.1")).rejects.toThrow();
      await expect(mysql()).rejects.toThrow();
      await expect(mssql()).rejects.toThrow();
      await expect(clickhouse("http")).rejects.toThrow();
      expect(connections).toBe(4);
    });
  });
});
