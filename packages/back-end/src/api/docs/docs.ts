import { getDocsPageValidator, searchDocsValidator } from "shared/validators";
import { DOCS_LOOKUP_RATE_LIMIT_MAX } from "back-end/src/util/secrets";
import { createApiRequestHandler } from "back-end/src/util/handler";
import { NotFoundError } from "back-end/src/util/errors";
import { getDocsPage, searchDocs } from "back-end/src/services/docs/docs";

// The router-wide limiter skips logged-in sessions, and every call here can
// spend the shared Mintlify quota. Each route keeps its own count.
export const searchDocsHandler = createApiRequestHandler({
  ...searchDocsValidator,
  rateLimitPerMinute: DOCS_LOOKUP_RATE_LIMIT_MAX,
})(async (req) => {
  const results = await searchDocs(req.query.q, req.query.limit ?? 8);
  return { results };
});

export const getDocsPageHandler = createApiRequestHandler({
  ...getDocsPageValidator,
  rateLimitPerMinute: DOCS_LOOKUP_RATE_LIMIT_MAX,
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
