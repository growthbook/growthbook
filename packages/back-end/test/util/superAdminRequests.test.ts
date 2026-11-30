import {
  isCrossOrgRequest,
  isProxyRequest,
} from "back-end/src/util/superAdminRequests";

const req = (
  method: string,
  path: string,
  query: Record<string, unknown> = {},
  headers: Record<string, unknown> = {},
) => ({ method, path, query, headers });

describe("isCrossOrgRequest", () => {
  it("allows only the instance-wide endpoints", () => {
    expect(isCrossOrgRequest(req("GET", "/v1/organizations"))).toBe(true);
    expect(isCrossOrgRequest(req("POST", "/v1/organizations/"))).toBe(true);
    expect(isCrossOrgRequest(req("PUT", "/v1/organizations/org_1"))).toBe(true);
    expect(
      isCrossOrgRequest(req("GET", "/v1/sdk-connections", { multiOrg: "1" })),
    ).toBe(true);
  });

  it("rejects everything else", () => {
    expect(isCrossOrgRequest(req("DELETE", "/v1/organizations/org_1"))).toBe(
      false,
    );
    expect(isCrossOrgRequest(req("PUT", "/v1/organizations/org_1/x"))).toBe(
      false,
    );
    expect(isCrossOrgRequest(req("GET", "/v1/sdk-connections"))).toBe(false);
    expect(
      isCrossOrgRequest(req("POST", "/v1/sdk-connections", { multiOrg: "1" })),
    ).toBe(false);
    expect(isCrossOrgRequest(req("GET", "/v1/features"))).toBe(false);
  });
});

describe("isProxyRequest", () => {
  it("matches the proxy's connection list and payload fetch", () => {
    expect(
      isProxyRequest(
        req("GET", "/v1/sdk-connections", { multiOrg: "1", withProxy: "1" }),
      ),
    ).toBe(true);
    expect(isProxyRequest(req("GET", "/v1/sdk-connections"))).toBe(true);
    expect(isProxyRequest(req("GET", "/v1/sdk-payload/sdk-abc"))).toBe(true);
  });

  it("rejects everything else", () => {
    const org = { "x-organization": "org_1" };
    expect(isProxyRequest(req("GET", "/v1/features", {}, org))).toBe(false);
    expect(isProxyRequest(req("GET", "/v1/organizations"))).toBe(false);
    expect(isProxyRequest(req("GET", "/v1/sdk-connections/sdk_1"))).toBe(false);
    expect(isProxyRequest(req("POST", "/v1/sdk-connections"))).toBe(false);
    expect(isProxyRequest(req("POST", "/v1/sdk-payload/sdk-abc"))).toBe(false);
    expect(isProxyRequest(req("GET", "/v1/sdk-payload/sdk-abc/x"))).toBe(false);
  });
});
