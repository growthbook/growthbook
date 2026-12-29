import {
  isCrossOrgRequest,
  isProxyLoadReport,
  isProxyRequest,
  isProxyTokenRequest,
} from "back-end/src/util/superAdminRequests";

const req = (
  method: string,
  path: string,
  query: Record<string, unknown> = {},
) => ({ method, path, query });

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
    expect(isProxyRequest(req("GET", "/v1/features"))).toBe(false);
    expect(isProxyRequest(req("GET", "/v1/organizations"))).toBe(false);
    expect(isProxyRequest(req("GET", "/v1/sdk-connections/sdk_1"))).toBe(false);
    expect(isProxyRequest(req("POST", "/v1/sdk-connections"))).toBe(false);
    expect(isProxyRequest(req("POST", "/v1/sdk-payload/sdk-abc"))).toBe(false);
    expect(isProxyRequest(req("GET", "/v1/sdk-payload/sdk-abc/x"))).toBe(false);
  });
});

describe("isProxyTokenRequest", () => {
  it("allows the proxy's SDK reads and its remote saved groups loader", () => {
    for (const r of [
      req("GET", "/v1/sdk-connections", { multiOrg: "1" }),
      req("GET", "/v1/sdk-payload/sdk-abc"),
      req("GET", "/v1/saved-groups", { type: "remote", limit: "100" }),
      req("GET", "/v1/saved-groups/grp_1"),
      req("GET", "/v1/saved-groups/grp_1/uploads/3/file"),
      req("POST", "/v1/saved-groups/grp_1/uploads/3/loads"),
    ]) {
      expect(isProxyTokenRequest(r)).toBe(true);
    }
  });

  it("rejects everything else", () => {
    for (const r of [
      req("GET", "/v1/saved-groups"),
      req("GET", "/v1/saved-groups", { type: "list" }),
      req("POST", "/v1/saved-groups"),
      req("POST", "/v1/saved-groups/grp_1"),
      req("DELETE", "/v1/saved-groups/grp_1"),
      req("GET", "/v1/saved-groups/grp_1/uploads"),
      req("GET", "/v1/saved-groups/grp_1/uploads/3"),
      req("GET", "/v1/saved-groups/grp_1/revisions"),
      req("POST", "/v1/saved-groups/grp_1/uploads"),
      req("POST", "/v1/saved-groups/grp_1/upload-url"),
      req("DELETE", "/v1/saved-groups/grp_1/uploads/3"),
      req("PUT", "/v1/saved-groups/grp_1/uploads/3/loads"),
      req("GET", "/v1/features"),
      req("GET", "/v1/organizations"),
    ]) {
      expect(isProxyTokenRequest(r)).toBe(false);
    }
  });
});

describe("isProxyLoadReport", () => {
  it("matches only the load report", () => {
    expect(
      isProxyLoadReport(req("POST", "/v1/saved-groups/grp_1/uploads/3/loads")),
    ).toBe(true);
    expect(
      isProxyLoadReport(req("GET", "/v1/saved-groups/grp_1/uploads/3/loads")),
    ).toBe(false);
    expect(
      isProxyLoadReport(req("POST", "/v1/saved-groups/grp_1/uploads")),
    ).toBe(false);
    expect(
      isProxyLoadReport(
        req("POST", "/v1/saved-groups/grp_1/uploads/3/loads/x"),
      ),
    ).toBe(false);
  });
});
