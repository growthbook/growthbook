import { Request, RequestHandler } from "express";
import rateLimit, { MemoryStore } from "express-rate-limit";
import { z, ZodType, ZodNever, output, core } from "zod";
import {
  ApiPaginationFields,
  ApiErrorCode,
  ConfirmAction,
  type ConfirmationNotice,
  SuperAdminPermission,
} from "shared/validators";
import { routeConfirmation } from "shared/util";
import { hasSuperAdminPermission } from "shared/permissions";
import { UserInterface } from "shared/types/user";
import { OrganizationInterface } from "shared/types/organization";
import {
  ApiEndpointSpec,
  ExampleRequest,
  HttpVerb,
  RequestSchemas,
} from "shared/api-spec";
import { orgHasPremiumFeature } from "back-end/src/enterprise";
import { ApiErrorResponse, ApiRequestLocals } from "back-end/types/api";
import {
  formatGateLine,
  hookErrorText,
  PublishBlockedError,
} from "back-end/src/revisions/publishGates";
import {
  gateNotices,
  holdAtRoute,
  recordRefusal,
} from "back-end/src/services/confirmations";
import { logger } from "back-end/src/util/logger";
import { reportRejection } from "back-end/src/util/rejectionReports";
import {
  ApiError,
  BulkImportPartialFailureError,
  BulkPublishCommitError,
  ChecklistIncompleteError,
  ConfirmationRequiredError,
  CustomHookError,
  DraftLimitError,
  MergeConflictError,
  SoftWarningError,
  UnscopedRuleError,
  ForbiddenError,
} from "./errors";
import { IS_MULTI_ORG } from "./secrets";

export type { ApiEndpointSpec, ExampleRequest, HttpVerb, RequestSchemas };

export type ApiRequest<
  ResponseType = never,
  ParamsSchema extends ZodType = ZodType<never>,
  BodySchema extends ZodType = ZodType<never>,
  QuerySchema extends ZodType = ZodType<never>,
> = ApiRequestLocals &
  Request<
    z.infer<ParamsSchema>,
    { status: number } & ResponseType,
    z.infer<BodySchema>,
    z.infer<QuerySchema>
  >;

type RateLimitCaller = Pick<ApiRequestLocals, "apiKey" | "organization"> & {
  ip?: string;
};

export type RouteRateLimit = {
  middleware: RequestHandler;
  /** Counts one call; returns the 429 body once the caller is over the cap. */
  check: (req: RateLimitCaller) => Promise<{ message: string } | null>;
};

export function createRouteRateLimit(max: number): RouteRateLimit {
  // One store behind both paths, so HTTP and in-process calls share a count.
  const store = new MemoryStore();
  const message = { message: `Too many requests, limit to ${max} per minute` };
  const key = (req: RateLimitCaller) =>
    req.apiKey || req.organization?.id || req.ip || "";
  return {
    middleware: rateLimit({
      windowMs: 60 * 1000,
      max,
      store,
      standardHeaders: true,
      legacyHeaders: false,
      keyGenerator: (req) => key(req as Request & RateLimitCaller),
      message,
    }),
    check: async (req) =>
      (await store.increment(key(req))).totalHits > max ? message : null,
  };
}

// Back-end-only extension of ApiEndpointSpec. Guards are declared here instead
// of as Express middleware, so the HTTP router and the in-process dispatcher
// apply the same ones. The shared type is intentionally framework-agnostic.
export type BackEndApiEndpointSpec<
  ParamsSchema,
  BodySchema,
  QuerySchema,
  ResponseSchema,
> = ApiEndpointSpec<ParamsSchema, BodySchema, QuerySchema, ResponseSchema> & {
  /** `false` makes the route answer like an endpoint that doesn't exist. */
  enabled?: boolean;
  /** Per-caller cap for this route, on top of the router-wide one. */
  rateLimitPerMinute?: number;
  exampleRequest?: ExampleRequest<
    z.infer<ParamsSchema>,
    z.infer<BodySchema>,
    z.infer<QuerySchema>,
    z.infer<ResponseSchema>
  >;
  excludeFromSpec?: boolean;
  deprecated?: boolean;
  /**
   * RFC 8594 `Deprecation` header field value. Accepts either `"true"` (deprecated
   * now, no removal date) or `"@<unix-timestamp>"` (deprecated as of that date).
   */
  deprecationDate?: string;
  /** Error codes this endpoint may throw, used to generate OpenAPI error response schemas. */
  possibleErrors?: readonly ApiErrorCode[];
};

/** How far into a branch the value validated before failing. */
function branchDepth(branch: readonly core.$ZodIssue[]): number {
  return Math.max(0, ...branch.map((issue) => issue.path.length));
}

/**
 * The branch the value was most plausibly trying to be: it complained least,
 * and among equals matched deepest. Reporting every branch of a union buries
 * the real error under the shapes the value was never meant to satisfy — on a
 * new dashboard block that meant four "add an id" errors around one bad field.
 */
function bestBranch(
  branches: readonly (readonly core.$ZodIssue[])[],
): readonly core.$ZodIssue[] {
  return branches.reduce((best, branch) => {
    if (branch.length !== best.length) {
      return branch.length < best.length ? branch : best;
    }
    return branchDepth(branch) > branchDepth(best) ? branch : best;
  });
}

/** A union issue's own message is just "Invalid input"; the real ones are per-branch in `errors`. */
function specificIssues(
  issue: core.$ZodIssue,
  prefix: PropertyKey[] = [],
): { path: PropertyKey[]; issue: core.$ZodIssue }[] {
  const path = [...prefix, ...issue.path];
  if (issue.code === "invalid_union" && issue.errors.length) {
    return bestBranch(issue.errors).flatMap((inner) =>
      specificIssues(inner, path),
    );
  }
  return [{ path, issue }];
}

// Issue messages can quote the values sent, so a report gets codes only.
function issueReason({
  path,
  issue,
}: {
  path: PropertyKey[];
  issue: core.$ZodIssue;
}): string {
  const fields = path.map((p) => (typeof p === "number" ? "#" : String(p)));
  return `[${fields.join(".")}] ${issue.code}`;
}

function validate<T extends ZodType>(
  schema: T,
  value: unknown,
):
  | {
      success: true;
      data: output<T>;
    }
  | {
      success: false;
      errors: string[];
      reasons: string[];
    } {
  const result = schema.safeParse(value);
  if (!result.success) {
    const issues = result.error.issues.flatMap((i) => specificIssues(i));
    return {
      success: false,
      errors: [
        ...new Set(
          issues.map(
            ({ path, issue }) => `[${path.join(".")}] ${issue.message}`,
          ),
        ),
      ],
      reasons: [...new Set(issues.map(issueReason))],
    };
  }

  return {
    success: true,
    data: result.data,
  };
}

export type WrappedRequestHandler<
  ParamsSchema extends ZodType = ZodType<never>,
  BodySchema extends ZodType = ZodType<never>,
  QuerySchema extends ZodType = ZodType<never>,
  ResponseSchema extends ZodType = ZodType<never>,
> = RequestHandler<
  z.infer<ParamsSchema>,
  ApiErrorResponse | z.infer<ResponseSchema>,
  z.infer<BodySchema>,
  z.infer<QuerySchema>
>;

/**
 * The "raw" business-logic handler an API endpoint is defined with: it reads a
 * request-shaped object and resolves to the response body. This is the function
 * passed into the curried `createApiRequestHandler(...)(handler)` call — the one
 * the Express wrapper closes over. We expose its type so callers that drive the
 * handler without Express (see `runApiHandler` + the in-process dispatcher) get
 * the same contract.
 */
export type RawApiRequestHandler<
  ParamsSchema extends ZodType = ZodType<never>,
  BodySchema extends ZodType = ZodType<never>,
  QuerySchema extends ZodType = ZodType<never>,
  ResponseSchema extends ZodType = ZodType<never>,
> = (
  req: ApiRequest<
    z.infer<ResponseSchema>,
    ParamsSchema,
    BodySchema,
    QuerySchema
  >,
) => Promise<z.infer<ResponseSchema>>;

/**
 * The single source of truth for "validate the three inputs, run the business
 * handler, shape success/error into `{status, body}`". Both the Express wrapper
 * (`createApiRequestHandler`) and the in-process dispatcher call this, so there
 * is exactly one copy of the validation + response/error contract and the two
 * surfaces can never drift.
 *
 * Notes:
 *  - Validation writes the *parsed* (Zod-transformed/coerced/defaulted) output
 *    back onto `req`, so the handler reads the same values it would over HTTP.
 *  - The returned `body` is the in-memory object; callers are responsible for
 *    serialization (`res.json` over HTTP, `JSON.stringify` round-trip for the
 *    dispatcher's on-the-wire fidelity).
 */
export async function runApiHandler(
  req: { params: unknown; query: unknown; body: unknown },
  schemas: {
    params?: ZodType;
    body?: ZodType;
    query?: ZodType;
  },
  handler: (req: never) => Promise<unknown>,
): Promise<{
  status: number;
  body: unknown;
  headers?: Record<string, string>;
  // What a handler's refusal said, for a held retry that skips past it.
  refusal?: ConfirmationNotice[];
  // Names the failed check without any value from the request.
  rejectionReason?: string;
}> {
  const allErrors: string[] = [];
  const reasons: string[] = [];
  if (schemas.params && !(schemas.params instanceof ZodNever)) {
    const validated = validate(schemas.params, req.params);
    if (!validated.success) {
      allErrors.push(`Request params: ` + validated.errors.join(", "));
      reasons.push(...validated.reasons.map((r) => `params ${r}`));
    } else {
      req.params = validated.data;
    }
  }
  if (schemas.query && !(schemas.query instanceof ZodNever)) {
    const validated = validate(schemas.query, req.query);
    if (!validated.success) {
      allErrors.push(`Querystring: ` + validated.errors.join(", "));
      reasons.push(...validated.reasons.map((r) => `query ${r}`));
    } else {
      req.query = validated.data;
    }
  }
  if (schemas.body && !(schemas.body instanceof ZodNever)) {
    const validated = validate(schemas.body, req.body);
    if (!validated.success) {
      allErrors.push(`Request body: ` + validated.errors.join(", "));
      reasons.push(...validated.reasons.map((r) => `body ${r}`));
    } else {
      req.body = validated.data;
    }
  }
  if (allErrors.length > 0) {
    return {
      status: 400,
      body: { message: allErrors.join("\n") },
      rejectionReason: reasons.join(", "),
    };
  }

  try {
    const result = await handler(req as never);
    return { status: 200, body: result };
  } catch (e) {
    if (e instanceof ConfirmationRequiredError) {
      return { status: 202, body: e.body, headers: e.headers };
    }
    const body: ApiErrorResponse = { message: e.message };
    const { isJwtAuth } = req as unknown as ApiRequestLocals;
    if (e instanceof ApiError) {
      body.code = e.code;
      body.details = e.details;
      // Transitional back-compat: mirror conflicts to top level so existing
      // external clients of feature-revision publish/rebase don't break.
      // TODO: remove once clients are reading `details.conflicts` instead.
      if (e instanceof MergeConflictError) {
        body.conflicts = e.details.conflicts;
      }
    }
    // Aggregated publish gates: the typed `gates` list names each blocking
    // gate and the body flag that clears it, plus a flattened `warnings`
    // array so existing SoftWarningError-style retry flows keep working.
    if (e instanceof PublishBlockedError) {
      body.gates = e.gates;
      body.warnings = e.warnings;
    }
    // An experiment start's blockers, on the same model.
    if (e instanceof ChecklistIncompleteError) {
      body.gates = e.gates;
      if (!isJwtAuth) {
        body.message = [e.message, ...e.gates.map(formatGateLine)].join("\n");
      }
    }
    // Bulk-publish commit failures carry per-item outcomes so callers can see
    // which entities compensated cleanly.
    if (e instanceof BulkPublishCommitError) {
      (body as Record<string, unknown>).items = e.items;
    }
    if (e instanceof BulkImportPartialFailureError) {
      Object.assign(body, e.counts, { errors: e.errors });
    }
    // Surface soft warnings so clients can re-submit with ignoreWarnings
    if (e instanceof SoftWarningError) {
      body.warnings = e.warnings;
      // Front-end shows a "Save anyway" dialog and doesn't need a retry hint
      if (!isJwtAuth) {
        body.message =
          e.message +
          '\n\nEither address the warnings or re-send with `"ignoreWarnings": true` in the request body to acknowledge them and proceed.';
      }
    }
    if (!isJwtAuth) {
      if (e instanceof UnscopedRuleError) {
        body.message =
          e.message +
          ' Set specific `environments`, or resend with `"allowUnscopedRules": true` in the request body.';
      }
      if (e instanceof DraftLimitError) {
        body.message =
          e.message +
          " To create a new one anyway, resend with `?overrideDraftLimit=true`.";
      }
    }
    const status = e.status || 400;
    return {
      status,
      body,
      rejectionReason: e instanceof ApiError ? e.code : e.constructor.name,
      // Something missing isn't a check a later try could skip.
      ...(status < 500 && status !== 404 && { refusal: refusalNotices(e) }),
    };
  }
}

function refusalNotices(e: Error): ConfirmationNotice[] {
  if (e instanceof PublishBlockedError) return gateNotices(e.gates);
  if (e instanceof ChecklistIncompleteError) return gateNotices(e.gates);
  if (e instanceof SoftWarningError) {
    return [
      { severity: "warning", messages: [e.message, ...e.warnings], via: null },
    ];
  }
  if (e instanceof UnscopedRuleError || e instanceof DraftLimitError) {
    return [{ severity: "warning", messages: [e.message], via: null }];
  }
  if (e instanceof CustomHookError) {
    return [
      {
        severity: "error",
        messages: [e.message, ...e.details.hooks.map(hookErrorText)],
        via: null,
      },
    ];
  }
  return [{ severity: "error", messages: [e.message], via: null }];
}

export type OpenApiRoute<
  ParamsSchema extends ZodType = ZodType<unknown>,
  BodySchema extends ZodType = ZodType<unknown>,
  QuerySchema extends ZodType = ZodType<unknown>,
  ResponseSchema extends ZodType = ZodType<unknown>,
> = {
  method: HttpVerb;
  path: string;
  operationId: string;
  handler: WrappedRequestHandler<
    ParamsSchema,
    BodySchema,
    QuerySchema,
    ResponseSchema
  >;
  /**
   * The unwrapped business-logic handler, exposed so in-process callers (the
   * dispatcher) can run it via `runApiHandler` without an Express `res`/`next`.
   * Same function the Express `handler` wraps — so both paths share validation
   * and response/error shaping.
   */
  rawHandler: RawApiRequestHandler<
    ParamsSchema,
    BodySchema,
    QuerySchema,
    ResponseSchema
  >;
  enabled?: boolean;
  rateLimit?: RouteRateLimit;
  /** API version prefix for the OpenAPI spec path (default: "v1"). */
  version?: "v1" | "v2";
  deprecated?: boolean;
  /**
   * RFC 8594 `Deprecation` header field value. Accepts either `"true"` (deprecated
   * now, no removal date) or `"@<unix-timestamp>"` (deprecated as of that date).
   */
  deprecationDate?: string;
  summary?: string;
  description?: string;
  tags?: string[];
  schemas: {
    params?: ParamsSchema;
    body?: BodySchema;
    query?: QuerySchema;
    response?: ResponseSchema;
  };
  exampleRequest?: ExampleRequest<
    z.infer<ParamsSchema>,
    z.infer<BodySchema>,
    z.infer<QuerySchema>,
    z.infer<ResponseSchema>
  >;
  excludeFromSpec?: boolean;
  /** Error codes this endpoint may throw, used to generate OpenAPI error response schemas. */
  possibleErrors?: readonly ApiErrorCode[];
  confirmation?: readonly ConfirmAction[];
};

export function createApiRequestHandler<
  ParamsSchema extends ZodType = ZodType<never>,
  BodySchema extends ZodType = ZodType<never>,
  QuerySchema extends ZodType = ZodType<never>,
  ResponseSchema extends ZodType = ZodType<never>,
>(
  data: BackEndApiEndpointSpec<
    ParamsSchema,
    BodySchema,
    QuerySchema,
    ResponseSchema
  >,
) {
  const {
    paramsSchema,
    bodySchema,
    querySchema,
    responseSchema,
    summary,
    description,
    exampleRequest,
    tags,
    operationId,
    method,
    path,
    enabled,
    rateLimitPerMinute,
    excludeFromSpec,
    version,
    deprecated,
    deprecationDate,
    possibleErrors,
    confirmation,
    confirmationInHandler,
    secretBodyFields,
    reportRejections,
  } = data;

  return (
    handler: (
      req: ApiRequest<
        z.infer<ResponseSchema>,
        ParamsSchema,
        BodySchema,
        QuerySchema
      >,
    ) => Promise<z.infer<ResponseSchema>>,
  ) => {
    // Every write is checked before the handler runs, for its own actions and
    // any check it asks to skip, unless the handler holds once it knows what
    // changes. Inside the raw handler, so replays pass the same hold.
    const actions = routeConfirmation(method, tags, confirmation);
    if (method !== "get" && !confirmationInHandler) {
      const inner = handler;
      handler = async (req) => {
        // A super admin token acting on the whole instance has no org
        // context, and no confirmation rules to hold on.
        if (req.context) {
          await holdAtRoute(
            req.context,
            actions,
            tags,
            method,
            path,
            req,
            summary,
            secretBodyFields,
          );
        }
        return inner(req);
      };
    }

    const wrappedHandler: WrappedRequestHandler<
      ParamsSchema,
      BodySchema,
      QuerySchema,
      ResponseSchema
    > = async (req, res, next) => {
      try {
        const { status, body, headers, refusal, rejectionReason } =
          await runApiHandler(
            req,
            {
              params: paramsSchema,
              body: bodySchema,
              query: querySchema,
            },
            handler,
          );
        const { context } = req as unknown as ApiRequestLocals;
        // No context for a super admin token acting on the whole instance
        if (refusal && context) {
          await recordRefusal(context, req, refusal).catch((e) =>
            logger.error(
              e,
              "Failed to keep a refused request for confirmation",
            ),
          );
        }
        if (reportRejections && status >= 400 && status < 500) {
          reportRejection({
            operationId,
            status,
            reason: rejectionReason,
            route: path,
          });
        }
        if (headers) res.set(headers);
        return res
          .status(status)
          .json(body as ApiErrorResponse | z.infer<ResponseSchema>);
      } catch (e) {
        next(e);
      }
    };

    const route: OpenApiRoute<
      ParamsSchema,
      BodySchema,
      QuerySchema,
      ResponseSchema
    > = {
      method,
      path,
      operationId,
      summary,
      description,
      tags,
      exampleRequest,
      enabled,
      rateLimit:
        rateLimitPerMinute !== undefined
          ? createRouteRateLimit(rateLimitPerMinute)
          : undefined,
      version,
      deprecated,
      deprecationDate,
      schemas: {
        params: paramsSchema,
        body: bodySchema,
        query: querySchema,
        response: responseSchema,
      },
      handler: wrappedHandler,
      rawHandler: handler,
      excludeFromSpec,
      possibleErrors,
      confirmation,
    };

    return route;
  };
}

export const statusCodeReturn = z.strictObject({ status: z.number() });

export async function validateIsSuperUserRequest(
  req: {
    user?: UserInterface;
    organization: OrganizationInterface;
    isSuperAdminToken?: boolean;
  },
  permission: SuperAdminPermission,
) {
  if (!IS_MULTI_ORG) {
    throw new Error("This endpoint requires multi-org mode.");
  }

  if (req.organization) {
    if (!orgHasPremiumFeature(req.organization, "multi-org")) {
      throw new Error("This endpoint requires an Enterprise plan.");
    }
  }

  if (!req.user) {
    throw new Error("This endpoint requires a super admin token.");
  }

  // A signed-in super admin's permissions imply `view`, since each one needs
  // the admin page. A token holds exactly what it was given.
  const { superAdmin } = req.user;
  const allowed = req.isSuperAdminToken
    ? Array.isArray(superAdmin) && superAdmin.includes(permission)
    : hasSuperAdminPermission(superAdmin, permission);
  if (!allowed) {
    throw new ForbiddenError(
      `This endpoint requires a super admin token with the ${permission} permission.`,
    );
  }

  return req.user;
}

/**
 * Given an already paginated list of items, return the pagination fields
 */
export function getPaginationReturnFields<T>(
  items: T[],
  total: number,
  query: { limit: number; offset: number },
): ApiPaginationFields {
  const limit = query.limit;
  const offset = query.offset;
  const nextOffset = offset + limit;
  const hasMore = nextOffset < total;

  return {
    limit,
    offset,
    count: items.length,
    total: total,
    hasMore,
    nextOffset: hasMore ? nextOffset : null,
  };
}

const PAGINATION_LIMIT_DEFAULT = 10;
const PAGINATION_OFFSET_DEFAULT = 0;
const PAGINATION_LIMIT_MIN = 1;
const PAGINATION_LIMIT_MAX = 100;

export type PaginationQuery = {
  limit?: number | undefined;
  offset?: number | undefined;
};

export type PaginationParams = {
  limit: number;
  offset: number;
};

/**
 * Validates limit and offset params from a query. Use before DB-level pagination
 */
export function validatePagination(
  query: PaginationQuery,
  defaults: { limit?: number; offset?: number } = {},
): PaginationParams {
  const limit = query.limit ?? defaults.limit ?? PAGINATION_LIMIT_DEFAULT;
  const offset = query.offset ?? defaults.offset ?? PAGINATION_OFFSET_DEFAULT;
  if (
    Number.isNaN(limit) ||
    limit < PAGINATION_LIMIT_MIN ||
    limit > PAGINATION_LIMIT_MAX
  ) {
    throw new Error("Pagination limit must be between 1 and 100");
  }
  if (Number.isNaN(offset) || offset < 0) {
    throw new Error("Invalid pagination offset");
  }
  return { limit, offset };
}

/**
 * Given an unpaginated list of items and a query object, return the paginated list of items and the pagination fields
 */
export function applyPagination<T>(
  items: T[],
  query: PaginationQuery,
): {
  filtered: T[];
  returnFields: ApiPaginationFields;
} {
  const { limit, offset } = validatePagination(query);

  const filtered = items.slice(offset, limit + offset);
  const nextOffset = offset + limit;
  const hasMore = nextOffset < items.length;

  return {
    filtered,
    returnFields: {
      limit,
      offset,
      count: filtered.length,
      total: items.length,
      hasMore,
      nextOffset: hasMore ? nextOffset : null,
    },
  };
}

/**
 * Like applyPagination, but pages lightweight keys and only loads the full
 * items for the requested page. Items are returned in key order; keys whose
 * item no longer loads are dropped, so `count` can be lower than `limit`.
 */
export async function applyPaginationAndLoad<T extends { id: string }>(
  keys: { id: string }[],
  query: PaginationQuery,
  load: (ids: string[]) => Promise<T[]>,
): Promise<{
  filtered: T[];
  returnFields: ApiPaginationFields;
}> {
  const { filtered: pageKeys, returnFields } = applyPagination(keys, query);
  const ids = pageKeys.map((k) => k.id);
  const byId = new Map(
    (ids.length ? await load(ids) : []).map((item) => [item.id, item]),
  );
  const filtered = ids
    .map((id) => byId.get(id))
    .filter((item): item is T => item !== undefined);

  return {
    filtered,
    returnFields: { ...returnFields, count: filtered.length },
  };
}

export function applyFilter<T>(
  queryValue: T,
  actualValue: T | T[],
  arrayAsFilter: boolean = false,
): boolean {
  // If we're not filtering on anything, return true immediately
  if (queryValue === null || queryValue === undefined) return true;

  // If we are filtering, but the actual value is missing, return false
  if (actualValue === null || actualValue === undefined) return false;

  // If we're checking if the filter value is part of an array
  if (Array.isArray(actualValue)) {
    // Sometimes, arrays are used as a filter and when it's empty that means include everything
    if (arrayAsFilter && actualValue.length === 0) return true;
    return actualValue.includes(queryValue);
  }

  // Otherwise, check if the values are equal
  return queryValue === actualValue;
}
