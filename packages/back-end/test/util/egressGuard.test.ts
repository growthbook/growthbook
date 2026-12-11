import http from "http";
import https from "https";
import net from "net";

let mockIsCloud = true;
jest.mock("back-end/src/util/secrets", () => ({
  ...jest.requireActual("back-end/src/util/secrets"),
  get IS_CLOUD() {
    return mockIsCloud;
  },
}));

// The flag that rolls the guard out
let mockMode = "enforce";
jest.mock("back-end/src/services/growthbook", () => ({
  getBackendFeatureValue: () => mockMode,
  hashOrganizationId: (id: string) => id,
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
    mockMode = "enforce";
    // The ClickHouse client logs each failed request itself
    jest.spyOn(console, "error").mockImplementation(() => undefined);
  });

  afterEach(() => {
    jest.restoreAllMocks();
    mockWarn.mockClear();
  });

  afterAll(() => new Promise((resolve) => server.close(resolve)));

  const blocked = (addresses = "127.0.0.1") =>
    `GrowthBook Cloud does not connect to internal addresses, and this Data Source's host resolves to ${addresses}.`;

  // What the guard logged, without the drivers' own warnings
  const reports = () =>
    mockWarn.mock.calls
      .map(([fields]) => fields)
      .filter((fields) => fields?.target);

  const enforce = { mode: "enforce" as const };

  const request = (mod: typeof http | typeof https, secure: boolean) =>
    new Promise((resolve, reject) => {
      const agent = createGuardedAgent(enforce, secure);
      mod
        .get({ host: "localhost", port, agent }, resolve)
        .on("error", reject)
        .on("close", () => agent.destroy());
    });

  it("are refused by a guarded socket, by IP or by hostname", async () => {
    await expect(connectGuarded(enforce, port, "127.0.0.1")).rejects.toThrow(
      blocked(),
    );
    // Every address the hostname resolves to is checked
    await expect(connectGuarded(enforce, port, "localhost")).rejects.toThrow(
      /resolves to .*127\.0\.0\.1/,
    );
    expect(connections).toBe(0);
  });

  it("are refused by a guarded agent, with and without TLS", async () => {
    await expect(request(http, false)).rejects.toThrow(/127\.0\.0\.1/);
    await expect(request(https, true)).rejects.toThrow(/127\.0\.0\.1/);
    expect(connections).toBe(0);
  });

  it("stop a pending connect when the signal aborts", async () => {
    const controller = new AbortController();
    // TEST-NET-1 is unroutable, so the connect is still pending when aborted
    const pending = connectGuarded(
      enforce,
      port,
      "192.0.2.1",
      controller.signal,
    );
    controller.abort(new Error("Timed out."));
    await expect(pending).rejects.toThrow("Timed out.");
  });

  const context = { models: { queryLogs: { create: jest.fn() } } };
  const datasource = (type: string) => ({
    id: "ds_1",
    type,
    organization: "org_1",
  });

  const postgres = (host: string) =>
    runPostgresQuery(
      {
        host,
        port,
        user: "gb",
        password: "secret",
        database: "analytics",
        ssl: false,
        defaultSchema: "",
      },
      "SELECT 1",
      [],
      undefined,
      undefined,
      // @ts-expect-error -- only the fields the guard reads
      datasource("postgres"),
    );

  const mysql = () => {
    // @ts-expect-error -- only the query log model and connection params are needed here
    const integration = new Mysql(context, datasource("mysql"));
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
    findOrCreateConnection(
      "ds-egress",
      {
        server,
        port,
        user: "gb",
        password: "secret",
        database: "analytics",
        options: { encrypt: false },
      },
      // @ts-expect-error -- only the fields the guard reads
      datasource("mssql"),
    );

  const clickhouse = (protocol: "http" | "https") => {
    // @ts-expect-error -- only the query log model and connection params are needed here
    const integration = new ClickHouse(context, datasource("clickhouse"));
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

  describe("on GrowthBook Cloud, when enforcing", () => {
    it("are refused by Postgres", async () => {
      await expect(postgres("127.0.0.1")).rejects.toThrow(blocked());
      await expect(postgres("localhost")).rejects.toThrow(/127\.0\.0\.1/);
      expect(connections).toBe(0);
    });

    it("are refused by Postgres when the host is a Unix socket path", async () => {
      await expect(postgres("/var/run/postgresql")).rejects.toThrow(
        "Unix socket paths are not supported on GrowthBook Cloud.",
      );
    });

    it("are refused by MySQL", async () => {
      await expect(mysql()).rejects.toThrow(blocked());
      expect(connections).toBe(0);
    });

    it("are refused by SQL Server", async () => {
      await expect(mssql()).rejects.toThrow(blocked());
      expect(connections).toBe(0);
    });

    // tedious would look the instance up over UDP, which the guard can't see
    it("are refused by SQL Server when the server is a named instance", async () => {
      await expect(mssql("127.0.0.1\\SQLEXPRESS")).rejects.toThrow(
        "Named instances are not supported on GrowthBook Cloud.",
      );
    });

    it("are refused by ClickHouse, with and without TLS", async () => {
      await expect(clickhouse("http")).rejects.toThrow(blocked());
      await expect(clickhouse("https")).rejects.toThrow(blocked());
      expect(connections).toBe(0);
    });

    it("are logged with the data source they were refused for", async () => {
      await expect(mysql()).rejects.toThrow();
      expect(reports()).toEqual([
        {
          mode: "enforce",
          target: "127.0.0.1",
          datasource: "ds_1",
          datasourceType: "mysql",
          organization: "org_1",
        },
      ]);
    });
  });

  describe("on GrowthBook Cloud, when reporting", () => {
    beforeEach(() => {
      mockMode = "report";
    });

    it("are still made by every driver, and logged", async () => {
      await expect(postgres("127.0.0.1")).rejects.toThrow();
      await expect(mysql()).rejects.toThrow();
      await expect(mssql()).rejects.toThrow();
      await expect(clickhouse("http")).rejects.toThrow();
      expect(connections).toBe(4);
      expect(
        reports().map(({ mode, target, datasourceType }) => [
          mode,
          target,
          datasourceType,
        ]),
      ).toEqual([
        ["report", "127.0.0.1", "postgres"],
        ["report", "127.0.0.1", "mysql"],
        ["report", "127.0.0.1", "mssql"],
        ["report", "127.0.0.1", "clickhouse"],
      ]);
    });

    it("are not refused for a Unix socket path, only logged", async () => {
      await expect(postgres("/var/run/postgresql")).rejects.not.toThrow(
        "Unix socket paths are not supported",
      );
      expect(reports()).toMatchObject([{ target: "a Unix socket path" }]);
    });
  });

  describe.each([
    ["on GrowthBook Cloud with the flag off", true, "off"],
    ["when self-hosted", false, "enforce"],
  ])("%s", (name, isCloud, mode) => {
    beforeEach(() => {
      mockIsCloud = isCloud;
      mockMode = mode;
    });

    it("are still made by every driver, and nothing is logged", async () => {
      await expect(postgres("127.0.0.1")).rejects.toThrow();
      await expect(mysql()).rejects.toThrow();
      await expect(mssql()).rejects.toThrow();
      await expect(clickhouse("http")).rejects.toThrow();
      expect(connections).toBe(4);
      expect(reports()).toEqual([]);
    });
  });
});
