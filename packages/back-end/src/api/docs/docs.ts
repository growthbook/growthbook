import { getDocsPageValidator, searchDocsValidator } from "shared/validators";
import { createApiRequestHandler } from "back-end/src/util/handler";
import { NotFoundError } from "back-end/src/util/errors";
import { getDocsPage, searchDocs } from "back-end/src/services/docs/docs";

export const searchDocsHandler = createApiRequestHandler(searchDocsValidator)(
  async (req) => {
    const results = await searchDocs(req.query.q, req.query.limit ?? 8);
    return { results };
  },
);

export const getDocsPageHandler = createApiRequestHandler(getDocsPageValidator)(
  async (req) => {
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
  },
);
