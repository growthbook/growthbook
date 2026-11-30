type RequestShape = {
  method: string;
  path: string;
  query: Record<string, unknown>;
  headers: Record<string, unknown>;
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
