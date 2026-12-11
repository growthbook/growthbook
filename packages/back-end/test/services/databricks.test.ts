import { DatabricksConnectionParams } from "shared/types/integrations/databricks";
import { buildDatabricksConnectionOptions } from "back-end/src/services/databricks";
import { encryptParams } from "back-end/src/services/datasource";
import Databricks from "back-end/src/integrations/Databricks";

jest.mock("back-end/src/util/secrets", () => ({
  ...jest.requireActual("back-end/src/util/secrets"),
  IS_CLOUD: false,
  WEBHOOK_PROXY: "",
}));

// The flag that rolls the egress guard out
let mockMode = "enforce";
jest.mock("back-end/src/services/growthbook", () => ({
  getBackendFeatureValue: () => mockMode,
  hashOrganizationId: (id: string) => id,
}));

const mockSecrets = jest.requireMock<{
  IS_CLOUD: boolean;
  WEBHOOK_PROXY: string;
}>("back-end/src/util/secrets");

const sharedParams = {
  host: "dbc-12345.cloud.databricks.com",
  port: 443,
  path: "/sql/1.0/warehouses/abc123",
  catalog: "main",
  clientId: "MyApp",
} as const;

describe("buildDatabricksConnectionOptions", () => {
  afterEach(() => {
    mockSecrets.IS_CLOUD = false;
    mockSecrets.WEBHOOK_PROXY = "";
    mockMode = "enforce";
  });

  describe("on GrowthBook Cloud", () => {
    const proxyFor = (params: Record<string, unknown>) =>
      buildDatabricksConnectionOptions({
        ...sharedParams,
        authType: "pat",
        token: "dapi-secret-token",
        ...params,
      }).proxy;

    beforeEach(() => {
      mockSecrets.IS_CLOUD = true;
      mockSecrets.WEBHOOK_PROXY = "http://user:pass@smokescreen.test";
    });

    it.each([
      {},
      { host: "adb-123.4.azuredatabricks.net", path: "sql/1.0/endpoints/a1" },
      { host: "123.4.gcp.databricks.com", port: "443" },
    ])("connects directly to a Databricks SQL warehouse: %j", (params) => {
      expect(proxyFor(params)).toBeUndefined();
    });

    it.each([
      { host: "databricks.example.com" },
      { host: "10.0.0.5#.cloud.databricks.com" },
      { host: "10.0.0.5/.cloud.databricks.com" },
      { port: "443@10.0.0.5" },
      { path: "/driver-proxy-api/o/0/cluster/8080" },
      { path: "/sql/protocolv1/o/123/cluster" },
    ])("routes anything else through the egress proxy: %j", (params) => {
      expect(proxyFor(params)).toEqual({
        protocol: "http",
        host: "smokescreen.test",
        port: 80,
        auth: { username: "user", password: "pass" },
      });
    });

    it("does not connect directly when the egress proxy is not configured", () => {
      mockSecrets.WEBHOOK_PROXY = "";
      expect(() => proxyFor({ host: "databricks.example.com" })).toThrow(
        "requires WEBHOOK_PROXY",
      );
    });

    it.each(["report", "off"])(
      "connects directly to any host while the guard is in %s mode",
      (mode) => {
        mockMode = mode;
        mockSecrets.WEBHOOK_PROXY = "";
        expect(proxyFor({ host: "databricks.example.com" })).toBeUndefined();
      },
    );
  });

  it("builds PAT options with a token and no authType (driver default access-token)", () => {
    const conn: DatabricksConnectionParams = {
      ...sharedParams,
      authType: "pat",
      token: "dapi-secret-token",
    };

    const options = buildDatabricksConnectionOptions(conn);

    expect(options).toEqual({
      host: sharedParams.host,
      port: sharedParams.port,
      path: sharedParams.path,
      userAgentEntry: sharedParams.clientId,
      token: "dapi-secret-token",
    });
    expect("authType" in options).toBe(false);
  });

  it("falls back to the token path when authType is absent (legacy record)", () => {
    const legacy = {
      ...sharedParams,
      token: "dapi-legacy-token",
      // authType omitted, as a pre-OAuth row would be
    } as unknown as DatabricksConnectionParams;

    const options = buildDatabricksConnectionOptions(legacy);

    expect(options).toEqual({
      host: sharedParams.host,
      port: sharedParams.port,
      path: sharedParams.path,
      userAgentEntry: sharedParams.clientId,
      token: "dapi-legacy-token",
    });
    expect("authType" in options).toBe(false);
  });

  it("builds OAuth M2M options with the databricks-oauth authType and client credentials", () => {
    const conn: DatabricksConnectionParams = {
      ...sharedParams,
      authType: "oauth-m2m",
      oauthClientId: "service-principal-app-id",
      oauthClientSecret: "oauth-secret",
    };

    const options = buildDatabricksConnectionOptions(conn);

    expect(options).toEqual({
      host: sharedParams.host,
      port: sharedParams.port,
      path: sharedParams.path,
      userAgentEntry: sharedParams.clientId,
      authType: "databricks-oauth",
      oauthClientId: "service-principal-app-id",
      oauthClientSecret: "oauth-secret",
      useDatabricksOAuthInAzure: true,
    });
    expect("token" in options).toBe(false);
  });

  it("shares host/port/path/userAgentEntry across both auth methods and defaults them", () => {
    const base = {
      host: "host.databricks.com",
      path: "/sql/path",
      catalog: "main",
      // port omitted → defaults to 443; userAgentEntry omitted → defaults to "GrowthBook"
    } as unknown as DatabricksConnectionParams;

    const pat = buildDatabricksConnectionOptions({
      ...base,
      authType: "pat",
      token: "t",
    });
    const oauth = buildDatabricksConnectionOptions({
      ...base,
      authType: "oauth-m2m",
      oauthClientId: "id",
      oauthClientSecret: "secret",
    });

    for (const options of [pat, oauth]) {
      expect(options.host).toBe("host.databricks.com");
      expect(options.port).toBe(443);
      expect(options.path).toBe("/sql/path");
      expect(options.userAgentEntry).toBe("GrowthBook");
    }
  });
});

describe("Databricks.setParams legacy authType fallback", () => {
  const storedShape = {
    host: "dbc-12345.cloud.databricks.com",
    port: 443,
    path: "/sql/1.0/warehouses/abc123",
    catalog: "main",
  };

  it("coerces a legacy record with no authType to pat", () => {
    const encrypted = encryptParams({
      ...storedShape,
      token: "dapi-legacy-token",
      // no authType — this is what a pre-OAuth row looks like
    } as unknown as Parameters<typeof encryptParams>[0]);

    // @ts-expect-error -- only datasource.params is exercised by setParams
    const integration = new Databricks("", { params: encrypted });

    expect(integration.params.authType).toBe("pat");
    expect(integration.params.token).toBe("dapi-legacy-token");
  });

  it("preserves an explicit authType rather than overwriting it", () => {
    const encrypted = encryptParams({
      ...storedShape,
      authType: "oauth-m2m",
      oauthClientId: "id",
      oauthClientSecret: "secret",
    } as unknown as Parameters<typeof encryptParams>[0]);

    // @ts-expect-error -- only datasource.params is exercised by setParams
    const integration = new Databricks("", { params: encrypted });

    expect(integration.params.authType).toBe("oauth-m2m");
  });
});
