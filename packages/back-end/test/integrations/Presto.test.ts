import http from "http";
import { AddressInfo } from "net";
import { Client } from "presto-client";
// The subpath escapes jest.config.js's stub for "proxy-agent": these tests need the real one.
import { ProxyAgent } from "proxy-agent/dist/index";
import { formatQueryExecutionErrorForApi } from "shared/util";
import Presto, { prestoStateToStatus } from "back-end/src/integrations/Presto";

// These run the real presto-client with patches/presto-client@1.1.0.patch applied.
// If the patch is regenerated or ported to a new version without the coordinator
// pinning or the egress-proxy follow, they fail.
describe("presto-client follow-ups", () => {
  let internalHits: string[] = [];
  let coordinatorPaths: string[] = [];
  let nextUri = "";
  const internal = http.createServer((req, res) => {
    internalHits.push(req.url ?? "");
    res.statusCode = 403;
    res.end("internal-only");
  });
  const coordinator = http.createServer((req, res) => {
    coordinatorPaths.push(`${req.method} ${req.url}`);
    res.setHeader("content-type", "application/json");
    if (req.url === "/v1/statement") {
      res.end(
        JSON.stringify({
          id: "q1",
          infoUri: nextUri,
          nextUri,
          stats: { state: "QUEUED" },
        }),
      );
    } else if (req.url === "/redirect-away") {
      res.writeHead(302, { location: `${origin(internal)}/redirected` });
      res.end();
    } else {
      res.end(
        JSON.stringify({
          id: "q1",
          columns: [{ name: "a", type: "integer" }],
          data: [[1]],
          stats: { state: "FINISHED" },
        }),
      );
    }
  });
  const origin = (server: http.Server) =>
    `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  // An agent stands for the egress proxy, so it also turns on following.
  const run = (agent?: http.Agent) =>
    new Promise<string | null>((resolve) => {
      const client = new Client({
        host: "localhost",
        port: (coordinator.address() as AddressInfo).port,
        user: "u",
        checkInterval: 10,
        agent,
        followNextUriHost: !!agent,
      });
      client.execute({
        query: "SELECT 1",
        success: () => resolve(null),
        error: (error) => resolve(String(error.message)),
      });
    });

  beforeAll(async () => {
    await new Promise<void>((r) => internal.listen(0, "127.0.0.1", r));
    await new Promise<void>((r) => coordinator.listen(0, "127.0.0.1", r));
  });
  afterAll(() => {
    internal.close();
    coordinator.close();
  });
  beforeEach(() => {
    internalHits = [];
    coordinatorPaths = [];
  });

  it("treats case, a trailing dot, IPv6 brackets and default ports as the same coordinator", () => {
    const originOf = (options: ConstructorParameters<typeof Client>[0]) =>
      (new Client(options) as unknown as { origin: string }).origin;
    expect(originOf({ host: "Trino.Example.com.", port: 443, ssl: {} })).toBe(
      "https://trino.example.com",
    );
    expect(originOf({ host: "::1", port: 8080 })).toBe("http://[::1]:8080");
  });

  describe("without an egress proxy, stay on the configured coordinator", () => {
    it("sends a nextUri naming another host to the configured coordinator", async () => {
      nextUri = `${origin(internal)}/v1/statement/q1/1`;
      expect(await run()).toBeNull();
      expect(coordinatorPaths).toContain("GET /v1/statement/q1/1");
      expect(internalHits).toEqual([]);
    });

    it("refuses a redirect away from the coordinator", async () => {
      nextUri = `${origin(coordinator)}/redirect-away`;
      expect(await run()).toMatch(/refusing to follow redirect/);
      expect(internalHits).toEqual([]);
    });
  });

  describe("behind an egress proxy", () => {
    // A cluster host other than the configured one, as some managed services poll on.
    let workerPaths: string[] = [];
    const worker = http.createServer((req, res) => {
      workerPaths.push(`${req.method} ${req.url}`);
      res.setHeader("content-type", "application/json");
      res.end(
        JSON.stringify({ id: "q1", data: [[1]], stats: { state: "FINISHED" } }),
      );
    });
    // Stands in for Smokescreen: forwards plain-HTTP proxy requests and logs
    // them, and refuses the internal server.
    let proxied: string[] = [];
    const proxy = http.createServer((req, res) => {
      proxied.push(`${req.method} ${req.url}`);
      if (req.url?.startsWith(origin(internal))) {
        res.statusCode = 503;
        res.end("denied by proxy");
        return;
      }
      const upstream = http.request(
        req.url ?? "",
        { method: req.method, headers: req.headers },
        (up) => {
          res.writeHead(up.statusCode ?? 502, up.headers);
          up.pipe(res);
        },
      );
      req.pipe(upstream);
    });
    const proxyAgent = () =>
      new ProxyAgent({ getProxyForUrl: () => origin(proxy) });

    beforeAll(async () => {
      await new Promise<void>((r) => worker.listen(0, "127.0.0.1", r));
      await new Promise<void>((r) => proxy.listen(0, "127.0.0.1", r));
    });
    afterAll(() => {
      worker.close();
      proxy.close();
    });
    beforeEach(() => {
      workerPaths = [];
      proxied = [];
    });

    it("follows a nextUri on another host and sends every request through the proxy", async () => {
      nextUri = `${origin(worker)}/v1/statement/q1/1`;
      expect(await run(proxyAgent())).toBeNull();
      expect(workerPaths).toEqual(["GET /v1/statement/q1/1"]);
      expect(coordinatorPaths).toEqual(["POST /v1/statement"]);
      expect(proxied).toEqual([
        expect.stringMatching(/^POST http:\/\/localhost:\d+\/v1\/statement$/),
        `GET ${nextUri}`,
      ]);
    });

    it("falls back to the configured coordinator when the proxy refuses a nextUri host", async () => {
      nextUri = `${origin(internal)}/v1/statement/q1/1`;
      expect(await run(proxyAgent())).toBeNull();
      expect(proxied).toContain(`GET ${nextUri}`);
      expect(coordinatorPaths).toContain("GET /v1/statement/q1/1");
      expect(internalHits).toEqual([]);
    });

    it("still pins a nextUri that changes protocol", async () => {
      nextUri = `https://127.0.0.1:${(worker.address() as AddressInfo).port}/v1/statement/q1/1`;
      expect(await run(proxyAgent())).toBeNull();
      expect(coordinatorPaths).toContain("GET /v1/statement/q1/1");
      expect(workerPaths).toEqual([]);
    });
  });
});

describe("prestoStateToStatus (status-only mapping)", () => {
  it("maps FINISHED to succeeded", () => {
    expect(prestoStateToStatus({ state: "FINISHED" })).toEqual({
      state: "succeeded",
    });
  });

  it.each([
    "QUEUED",
    "WAITING_FOR_RESOURCES",
    "PLANNING",
    "STARTING",
    "RUNNING",
    "FINISHING",
  ])("maps pre-terminal state %s to running", (state) => {
    expect(prestoStateToStatus({ state })).toEqual({ state: "running" });
  });

  it("maps FAILED with failureInfo.message to failed carrying that message", () => {
    expect(
      prestoStateToStatus({
        state: "FAILED",
        failureInfo: { message: "line 1:8: Column 'x' cannot be resolved" },
      }),
    ).toEqual({
      state: "failed",
      error: "line 1:8: Column 'x' cannot be resolved",
    });
  });

  it("falls back to errorCode.name when failureInfo.message is absent", () => {
    expect(
      prestoStateToStatus({
        state: "FAILED",
        errorCode: { code: 1, name: "SYNTAX_ERROR" },
      }),
    ).toEqual({ state: "failed", error: "SYNTAX_ERROR" });
  });

  it("maps FAILED with no extractable detail to a fallback message", () => {
    expect(prestoStateToStatus({ state: "FAILED" })).toEqual({
      state: "failed",
      error: "Query failed",
    });
  });

  it.each([{ state: "" }, {}, undefined, null])(
    "maps an unusable query-info payload %j to unknown/unrecognized",
    (payload) => {
      expect(prestoStateToStatus(payload)).toEqual({
        state: "unknown",
        reason: "unrecognized",
      });
    },
  );
});

describe("Presto.runQuery failures", () => {
  const trinoError = {
    message:
      "aggregation analysis not yet implemented for: io.trino.sql.tree.CurrentUser",
    errorCode: 65536,
    errorName: "GENERIC_INTERNAL_ERROR",
    errorType: "INTERNAL_ERROR",
    failureInfo: { type: "java.lang.UnsupportedOperationException" },
  };
  const coordinator = http.createServer((req, res) => {
    const base = `http://127.0.0.1:${(coordinator.address() as AddressInfo).port}`;
    res.setHeader("content-type", "application/json");
    res.end(
      JSON.stringify(
        req.url === "/v1/statement"
          ? {
              id: "q1",
              infoUri: `${base}/ui/query.html?q1`,
              nextUri: `${base}/v1/statement/queued/q1/1`,
              stats: { state: "QUEUED" },
            }
          : { id: "q1", stats: { state: "FAILED" }, error: trinoError },
      ),
    );
  });

  beforeAll(async () => {
    await new Promise<void>((r) => coordinator.listen(0, "127.0.0.1", r));
  });
  afterAll(() => {
    coordinator.close();
  });

  it("rejects with Trino's message and error name in a form the API can show", async () => {
    // @ts-expect-error -- the query log is the only use of the context here
    const integration = new Presto({}, { type: "presto", params: "" });
    integration.params = {
      engine: "trino",
      host: "127.0.0.1",
      port: (coordinator.address() as AddressInfo).port,
      authType: "none",
      trinoUser: "u",
      catalog: "tpch",
      schema: "tiny",
    } as Presto["params"];

    const failure = await integration.runQuery("SELECT 1", undefined, {}).then(
      () => null,
      (e: unknown) => e,
    );

    expect(formatQueryExecutionErrorForApi(failure)).toBe(
      `${trinoError.message} (GENERIC_INTERNAL_ERROR)`,
    );
  });
});
