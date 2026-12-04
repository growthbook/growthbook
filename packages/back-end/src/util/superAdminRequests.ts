type RequestShape = {
  method: string;
  path: string;
  query: Record<string, unknown>;
};

// `/v1/organizations/` -> `/organizations`
const routePath = (path: string) =>
  path.replace(/^\/v\d+/, "").replace(/\/$/, "");

// The requests that act on the whole instance rather than one organization.
// A super admin token can make these without an X-Organization header, and
// nothing else. An endpoint that calls `validateIsSuperUserRequest` and isn't
// listed here can't be reached by a token without that header.
export function isCrossOrgRequest({ method, path, query }: RequestShape) {
  const route = routePath(path);
  if (route === "/organizations") return method === "GET" || method === "POST";
  if (/^\/organizations\/[^/]+$/.test(route)) return method === "PUT";
  return route === "/sdk-connections" && method === "GET" && !!query.multiOrg;
}

// What the GrowthBook Proxy calls with its SECRET_API_KEY to serve SDKs.
export function isProxyRequest({ method, path }: RequestShape) {
  if (method !== "GET") return false;
  const route = routePath(path);
  return route === "/sdk-connections" || /^\/sdk-payload\/[^/]+$/.test(route);
}

// The proxy's remote saved groups loader reporting what it loaded. The only
// write a super admin token can make inside an organization.
export function isProxyLoadReport({ method, path }: RequestShape) {
  return (
    method === "POST" &&
    /^\/saved-groups\/[^/]+\/uploads\/[^/]+\/loads$/.test(routePath(path))
  );
}

// Everything a GrowthBook Proxy calls: the two reads above, plus what its
// remote saved groups loader needs. It's all a super admin token with only
// the `proxy` permission can call, and all a super admin's personal access
// token still gets from the deprecated exception. A new proxy request has to
// be added here first.
export function isProxyTokenRequest(req: RequestShape) {
  if (isProxyRequest(req) || isProxyLoadReport(req)) return true;
  if (req.method !== "GET") return false;
  const route = routePath(req.path);
  if (route === "/saved-groups") return req.query.type === "remote";
  return /^\/saved-groups\/[^/]+(\/uploads\/[^/]+\/file)?$/.test(route);
}
