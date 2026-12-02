import { Request } from "express";
import rateLimit from "express-rate-limit";
import { getDocsPageValidator, searchDocsValidator } from "shared/validators";
import { ApiRequestLocals } from "back-end/types/api";
import { DOCS_LOOKUP_RATE_LIMIT_MAX } from "back-end/src/util/secrets";
import { createApiRequestHandler } from "back-end/src/util/handler";
import { NotFoundError } from "back-end/src/util/errors";
import { getDocsPage, searchDocs } from "back-end/src/services/docs/docs";

// The router-wide limiter skips logged-in sessions, and every call here can
// spend the shared Mintlify quota.
const docsRateLimit = rateLimit({
  windowMs: 60 * 1000,
  max: DOCS_LOOKUP_RATE_LIMIT_MAX,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: (req) => {
    const { apiKey, organization } = req as Request & ApiRequestLocals;
    return apiKey || organization?.id || req.ip || "";
  },
  message: {
    message: `Too many docs requests, limit to ${DOCS_LOOKUP_RATE_LIMIT_MAX} per minute`,
  },
});

export const searchDocsHandler = createApiRequestHandler({
  ...searchDocsValidator,
  middleware: [docsRateLimit],
})(async (req) => {
  const results = await searchDocs(req.query.q, req.query.limit ?? 8);
  return { results };
});

export const getDocsPageHandler = createApiRequestHandler({
  ...getDocsPageValidator,
  middleware: [docsRateLimit],
})(async (req) => {
  const page = await getDocsPage(
    req.query.path,
    req.query.offset ?? 0,
    req.query.section ?? "all",
  );
  if (!page) {
    throw new NotFoundError(
      "No docs page at that path. Use a `path` from search results.",
    );
  }
  return page;
});
