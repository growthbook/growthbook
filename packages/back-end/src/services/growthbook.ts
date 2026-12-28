import { AsyncLocalStorage } from "async_hooks";
import { createHash } from "crypto";
import {
  GrowthBookClient,
  setPolyfills,
  UserContext,
} from "@growthbook/growthbook";
import { growthbookTrackingPlugin } from "@growthbook/growthbook/plugins";
import { EventSource } from "eventsource";
import { NextFunction, Request, Response } from "express";
import { GROWTHBOOK_SECURE_ATTRIBUTE_SALT } from "shared/constants";
import { AppAttributes, AppFeatures } from "shared/types/app-features";
import { OrganizationInterface } from "shared/types/organization";
import { AppEventName, AppEvents } from "back-end/src/types/app-events";
import { getEffectiveAccountPlan } from "back-end/src/enterprise";
import { logger } from "back-end/src/util/logger";
import { AuthRequest } from "back-end/src/types/AuthRequest";
import { ReqContext } from "back-end/types/request";
import type { ApiRequestLocals } from "back-end/types/api";
import {
  GB_SDK_ID,
  IS_CLOUD,
  IS_MULTI_ORG,
  getIngestorHost,
  isGrowthBookTelemetryDebug,
  isGrowthBookTelemetryEnabled,
} from "back-end/src/util/secrets";

// Set up Node.js polyfills for streaming support
setPolyfills({ EventSource });

let gbClient: GrowthBookClient | null = null;
let initPromise: Promise<void> | null = null;
// Where the request whose work is running came from; see runAsRequestSource.
const requestSources = new AsyncLocalStorage<RequestSource>();

function createGrowthBookClient(): GrowthBookClient {
  const client = new GrowthBookClient({
    apiHost: "https://cdn.growthbook.io",
    clientKey: GB_SDK_ID,
    globalAttributes: {
      cloud: IS_CLOUD,
      multiOrg: IS_MULTI_ORG,
      // Requests and jobs set their own; anything else is unmarked.
      requestSource: "unknown",
    },
    plugins: [
      growthbookTrackingPlugin({
        ingestorHost: getIngestorHost(),
        enable: isGrowthBookTelemetryEnabled(),
        debug: isGrowthBookTelemetryDebug(),
        eventFilter: (event) => {
          // Wait for account plan to load before sending events
          if (event.attributes.accountPlan === null) return false;
          return true;
        },
        dedupeKeyAttributes: ["id", "organizationId"],
      }),
    ],
  });

  return client;
}

/**
 * Full page URL for GrowthBook tracking events (userContext.url).
 * Prefers X-GB-Page-Url from the front-end (Referer is origin-only on cross-origin
 * requests under the default strict-origin-when-cross-origin policy).
 */
export function getGrowthBookRequestUrl(
  req: Pick<Request, "protocol" | "get" | "originalUrl">,
): string {
  const pageUrl = req.get(GB_PAGE_URL_HEADER);
  if (pageUrl) {
    return pageUrl;
  }

  const referer = req.get("referer");
  if (referer) {
    return referer;
  }

  const host = req.get("host");
  if (!host) {
    return req.originalUrl;
  }

  return `${req.protocol}://${host}${req.originalUrl}`;
}

const GB_SESSION_ID_HEADER = "x-gb-session-id";
const GB_DEVICE_ID_HEADER = "x-gb-device-id";
const GB_PAGE_ID_HEADER = "x-gb-page-id";
const GB_PAGE_URL_HEADER = "x-gb-page-url";
const GB_PAGE_PATH_HEADER = "x-gb-page-path";
const GB_ANONYMOUS_ID_HEADER = "x-gb-anonymous-id";

/**
 * Session, device, page IDs, and request context for backend SDK tracking events.
 * Cross-origin API calls do not send cookies, so the front-end also sends X-GB-* headers.
 * `ip` and `ua` come from the API request so ingestor geo/UA enrichment uses the end-user, not ECS.
 */
export function getGrowthBookTrackingAttributes(
  req: Pick<Request, "cookies" | "get" | "headers" | "ip">,
): {
  session_id?: string;
  device_id?: string;
  page_id?: string;
  anonymous_id?: string;
  url?: string;
  ip?: string;
  ua?: string;
} {
  const session_id =
    req.get(GB_SESSION_ID_HEADER) || req.cookies["gb_session_id"] || undefined;
  const device_id =
    req.get(GB_DEVICE_ID_HEADER) || req.cookies["gb_device_id"] || undefined;
  const page_id = req.get(GB_PAGE_ID_HEADER) || undefined;
  const anonymous_id = req.get(GB_ANONYMOUS_ID_HEADER) || undefined;
  const url = req.get(GB_PAGE_PATH_HEADER) || undefined;
  const ip = req.ip || undefined;
  const ua = (req.headers["user-agent"] as string) || undefined;

  return {
    ...(session_id ? { session_id } : {}),
    ...(device_id ? { device_id } : {}),
    ...(page_id ? { page_id } : {}),
    ...(anonymous_id ? { anonymous_id } : {}),
    ...(url ? { url } : {}),
    ...(ip ? { ip } : {}),
    ...(ua ? { ua } : {}),
  };
}

const EVENT_REQUEST_COMPLETED = "Request Completed";
const EVENT_AI_USAGE = "AI Usage";
const EVENT_MCP_REQUEST = "MCP Request";

export function parseContentLength(
  value: string | undefined,
): number | undefined {
  if (value === undefined) return undefined;
  const parsed = Number(value);
  return Number.isNaN(parsed) ? undefined : parsed;
}

/**
 * Route pattern (e.g. "/auth/reset/:token") rather than the resolved path, so
 * dynamic segments that carry secrets (tokens, keys, etc.) never appear in the event.
 */
export function getRoutePath(req: {
  path: string;
  baseUrl: string;
  route?: { path?: string };
}): string {
  // No matched route (e.g. a 404) means no safe pattern to bound the path to,
  // so don't fall back to the raw path, which may contain arbitrary user input.
  return req.route?.path ? `${req.baseUrl}${req.route.path}` : "(unmatched)";
}

/**
 * Logs a "Request Completed" event with latency, payload sizes, and status once
 * the response finishes, using the per-request scoped client (`req.gb`, set in
 * auth/index.ts) so the event carries the same user attributes as feature events.
 */
export function trackRequestCompletion(
  req: AuthRequest,
  res: Response,
  next: NextFunction,
) {
  const start = Date.now();

  // Sum the bytes written by handlers. This runs above the compression
  // middleware, so it's the uncompressed payload size (independent of the
  // client's Accept-Encoding), not the on-wire byte count.
  let resContentSize = 0;
  const origWrite = res.write.bind(res);
  const origEnd = res.end.bind(res);
  res.write = ((chunk: unknown, ...rest: unknown[]) => {
    if (chunk) resContentSize += Buffer.byteLength(chunk as string);
    return (origWrite as (...a: unknown[]) => boolean)(chunk, ...rest);
  }) as typeof res.write;
  res.end = ((chunk?: unknown, ...rest: unknown[]) => {
    if (chunk && typeof chunk !== "function")
      resContentSize += Buffer.byteLength(chunk as string);
    return (origEnd as (...a: unknown[]) => Response)(chunk, ...rest);
  }) as typeof res.end;

  // "close" also covers requests the client aborted before "finish" fired
  const onComplete = () => {
    res.removeListener("finish", onComplete);
    res.removeListener("close", onComplete);
    req.gb?.logEvent(EVENT_REQUEST_COMPLETED, {
      path: getRoutePath(req),
      method: req.method,
      statusCode: res.statusCode,
      latencyMs: Date.now() - start,
      reqContentSize: parseContentLength(req.headers["content-length"]),
      resContentSize,
    });
  };
  res.on("finish", onComplete);
  res.on("close", onComplete);
  next();
}

// Sent by the GrowthBook MCP server (github.com/growthbook/growthbook-mcp) on
// every REST API call a tool makes. Values are client-controlled (any API
// caller could set them), so the resulting numbers are best-effort, and values
// are length-capped before being logged.
const MCP_TOOL_HEADER = "x-gb-mcp-tool";
const MCP_VERSION_HEADER = "x-gb-mcp-version";
const MCP_TRANSPORT_HEADER = "x-gb-mcp-transport";
const MCP_CLIENT_HEADER = "x-gb-mcp-client";
const MAX_MCP_HEADER_LENGTH = 200;

function getMcpHeader(
  req: Pick<Request, "get">,
  name: string,
): string | undefined {
  return req.get(name)?.slice(0, MAX_MCP_HEADER_LENGTH) || undefined;
}

export type McpAuthType = "oauth" | "pat" | "secret_key";

/**
 * Logs an "MCP Request" event for REST API calls made by the GrowthBook MCP
 * server. Mount after authenticateApiRequestMiddleware. Requests without the
 * MCP tool header pass through untouched.
 *
 * Identity follows the credential: OAuth (JWT) and personal access tokens carry
 * the user; secret keys have no user, so they're counted per org and by key id.
 * Deliberately doesn't log through `req.gb` (set for JWT requests): its
 * attributes include the resolved request path and URL with query string,
 * which would defeat logging only the route pattern.
 */
export function trackMcpRequestCompletion(
  req: Request & ApiRequestLocals,
  res: Response,
  next: NextFunction,
) {
  const tool = getMcpHeader(req, MCP_TOOL_HEADER);
  if (!tool) return next();

  const start = Date.now();
  const authType: McpAuthType = req.isJwtAuth
    ? "oauth"
    : req.user
      ? "pat"
      : "secret_key";

  const onComplete = () => {
    res.removeListener("finish", onComplete);
    res.removeListener("close", onComplete);
    try {
      const properties: AppEvents["MCP Request"] = {
        tool,
        mcpVersion: getMcpHeader(req, MCP_VERSION_HEADER),
        transport: getMcpHeader(req, MCP_TRANSPORT_HEADER),
        client: getMcpHeader(req, MCP_CLIENT_HEADER),
        authType,
        apiKeyId: req.apiKey || undefined,
        path: getRoutePath(req),
        method: req.method,
        statusCode: res.statusCode,
        latencyMs: Date.now() - start,
      };

      const client = getGrowthBookClient();
      if (!client || !req.organization) return;
      const userId = req.context?.actingUserId || req.user?.id || "";
      client.logEvent(EVENT_MCP_REQUEST, properties, {
        attributes: {
          ...getTrustedOrgAttributes(req.organization),
          id: userId,
          user_id: userId,
          requestSource: "mcp",
        },
      });
    } catch (e) {
      logger.warn(e, "Failed to log MCP request event");
    }
  };
  res.on("finish", onComplete);
  res.on("close", onComplete);
  next();
}

export function hashOrganizationId(orgId: string): string {
  if (!orgId) return "";
  return createHash("sha256")
    .update(GROWTHBOOK_SECURE_ATTRIBUTE_SALT + orgId)
    .digest("hex");
}

// How the call ended, so a cancelled or failed one is visible rather than simply
// absent. Defaults to "success", leaving existing callers unchanged.
export type AIUsageOutcome = "success" | "aborted" | "error";

// One event per AI call, whichever key paid. `usedOwnKey` separates BYOK traffic
// from managed-key traffic — only the latter is metered, so without it the event
// stream can't be reconciled against the cap counter.
//
// Fire and forget, never throws: analytics must not fail an AI request. Callers
// hold a `context`, not a `req`, so it builds its own scoped SDK instance.
export function trackAIUsage({
  organizationId,
  userId,
  type,
  model,
  provider,
  numPromptTokensUsed,
  numCompletionTokensUsed,
  numRetriedTokensUsed,
  numCacheReadTokens,
  numCacheWriteTokens,
  spendUsd,
  usedDefaultPrompt,
  usedOwnKey,
  outcome = "success",
}: {
  organizationId: string;
  userId?: string;
  type: string;
  model: string;
  provider?: string;
  numPromptTokensUsed?: number;
  numCompletionTokensUsed?: number;
  // Spent on attempts that produced nothing usable, but still billed.
  numRetriedTokensUsed?: number;
  numCacheReadTokens?: number;
  numCacheWriteTokens?: number;
  spendUsd?: number;
  usedDefaultPrompt: boolean;
  usedOwnKey: boolean;
  outcome?: AIUsageOutcome;
}): void {
  try {
    const client = getGrowthBookClient();
    if (!client) return;

    const gb = client.createScopedInstance({
      attributes: {
        id: userId || "",
        user_id: userId || "",
        organizationId: hashOrganizationId(organizationId),
        cloudOrgId: IS_CLOUD ? organizationId : "",
        requestSource: currentRequestSource(),
      },
    });

    gb.logEvent(EVENT_AI_USAGE, {
      type,
      model,
      provider,
      numPromptTokensUsed,
      numCompletionTokensUsed,
      numRetriedTokensUsed,
      numCacheReadTokens,
      numCacheWriteTokens,
      // Rounded for readable analytics; float noise from summing prices is far below a cent.
      spendUsd:
        spendUsd === undefined ? undefined : Math.round(spendUsd * 1e8) / 1e8,
      usedDefaultPrompt,
      usedOwnKey,
      outcome,
    });
  } catch (e) {
    logger.warn(e, "Failed to log AI usage event");
  }
}

function ensureGrowthBookClient(): GrowthBookClient | null {
  if (!gbClient) {
    gbClient = createGrowthBookClient();
  }

  return gbClient;
}

/**
 * Get the singleton GrowthBookClient instance
 * This provides 3x performance improvement over creating new instances per request
 * by reusing the same core instance across all requests
 */
export function getGrowthBookClient(): GrowthBookClient | null {
  const client = ensureGrowthBookClient();

  if (!initPromise) {
    void initializeGrowthBookClient();
  }

  return client;
}

async function runGrowthBookClientInit(): Promise<void> {
  const client = ensureGrowthBookClient();
  if (!client) return;

  const { success, source, error } = await client.init({
    timeout: 3000,
    streaming: true, // Enable real-time updates via SSE
  });

  if (!success) {
    logger.warn({ source, err: error }, "GrowthBook features not loaded");
    return;
  }

  logger.info(
    { source, streaming: true },
    "GrowthBook client initialized successfully",
  );
}

/**
 * Initialize the GrowthBook client with streaming support
 * Should be called once during application startup
 * Enables real-time feature updates via Server-Sent Events
 */
export async function initializeGrowthBookClient(): Promise<void> {
  if (initPromise) return initPromise;

  initPromise = runGrowthBookClientInit().catch((error) => {
    logger.error({ err: error }, "Failed to initialize GrowthBook client");
    // Don't throw - allow app to continue without feature flags
  });

  return initPromise;
}

/**
 * Evaluate a backend AppFeatures flag using the global singleton client.
 * Usable anywhere (jobs, services) — unlike req.gb, which only exists on
 * authenticated routes. Returns `fallback` when the client or flag isn't
 * loaded, so callers keep safe default behavior during a CDN blip.
 */
export function getBackendFeatureValue<K extends string & keyof AppFeatures>(
  key: K,
  fallback: AppFeatures[K],
  attributes: Record<string, unknown> = {},
): AppFeatures[K] {
  const client = getGrowthBookClient();
  if (!client) return fallback;
  // getFeatureValue widens primitives (e.g. boolean literals); narrow back to
  // the flag's declared type, which is sound for all AppFeatures value types.
  return client.getFeatureValue(key, fallback, {
    attributes,
  }) as AppFeatures[K];
}

/**
 * Whether one of our GrowthBook feature flags is on for a cloud org. Self-hosted doesn't check the
 * flag, since air-gapped installs can't reach our CDN, so it's always on there.
 */
export function isCloudFeatureFlagOn(
  key: {
    [K in keyof AppFeatures]: AppFeatures[K] extends boolean ? K : never;
  }[keyof AppFeatures],
  org: OrganizationInterface,
): boolean {
  if (!IS_CLOUD) return true;
  return !!getBackendFeatureValue(key, false, getTrustedOrgAttributes(org));
}

// Server-derived attributes only — never request context, whose url would
// enable query-string variation overrides. Names mirror the front-end.
export function getTrustedOrgAttributes(
  org: OrganizationInterface,
): Record<string, unknown> {
  return {
    organizationId: hashOrganizationId(org.id),
    cloudOrgId: IS_CLOUD ? org.id : "",
    orgDateCreated: org.dateCreated
      ? new Date(org.dateCreated).toISOString()
      : "",
    accountPlan: getEffectiveAccountPlan(org),
    hasLicenseKey: !!org.licenseKey,
    orgOwnerJobTitle: org.demographicData?.ownerJobTitle,
    orgOwnerUsageIntents: org.demographicData?.ownerUsageIntents,
  };
}

export type RequestSource = NonNullable<AppAttributes["requestSource"]>;

// Where a request came from: the app, the REST API or the MCP server calling
// it. The AI assistant's calls and background jobs are set apart where they run.
export function getRequestSource(
  req: Pick<Request, "originalUrl" | "get">,
): "app" | "api" | "mcp" {
  if (!req.originalUrl.startsWith("/api/")) return "app";
  return getMcpHeader(req, MCP_TOOL_HEADER) ? "mcp" : "api";
}

// Runs the rest of a request, or an agent's call, as coming from `source`.
// Everything it logs says so, whichever context logs it, including one made
// to act for someone else (an approval's publish, as its author).
export function runAsRequestSource<T>(source: RequestSource, fn: () => T): T {
  return requestSources.run(source, fn);
}

// Unknown when nothing marked the work: a request path or job that never set it.
export function currentRequestSource(): RequestSource {
  return requestSources.getStore() ?? "unknown";
}

// A signed-in request's own user context, with the user, session and page;
// else the org's, with whoever a key acts for.
function eventUserContext(context: ReqContext): UserContext {
  const req = context.req as AuthRequest | undefined;
  const requestSource = currentRequestSource();
  if (req?.gbUserContext) {
    return {
      ...req.gbUserContext,
      attributes: { ...req.gbUserContext.attributes, requestSource },
    };
  }
  const userId = context.actingUserId;
  return {
    attributes: {
      ...getTrustedOrgAttributes(context.org),
      ...(userId ? { id: userId, user_id: userId } : {}),
      requestSource,
    },
  };
}

export function trackEventForContext<K extends AppEventName>(
  context: ReqContext,
  eventName: K,
  properties: AppEvents[K],
  // Server-derived only, like the attributes these are added to.
  extraAttributes: Record<string, unknown> = {},
): void {
  const userContext = eventUserContext(context);
  logAppEvent(eventName, properties, {
    ...userContext,
    attributes: { ...userContext.attributes, ...extraAttributes },
  });
}

// For background jobs, which have no org or user
export function trackSystemEvent<K extends AppEventName>(
  eventName: K,
  properties: AppEvents[K],
): void {
  logAppEvent(eventName, properties, {
    attributes: { requestSource: "system" },
  });
}

function logAppEvent<K extends AppEventName>(
  eventName: K,
  properties: AppEvents[K],
  userContext: UserContext,
): void {
  try {
    getGrowthBookClient()?.logEvent(eventName, properties, userContext);
  } catch (e) {
    logger.warn({ err: e, eventName }, "Failed to log GrowthBook event");
  }
}

/**
 * Cleanup the GrowthBook client on shutdown
 * Call this during graceful shutdown to close SSE connections
 */
export function destroyGrowthBookClient(): void {
  gbClient?.destroy();
  gbClient = null;
  logger.info("GrowthBook client destroyed");
}
