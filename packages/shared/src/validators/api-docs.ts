import { z } from "zod";

export const docsSearchResult = z
  .object({
    title: z.string(),
    path: z.string(),
    url: z.string(),
    type: z.enum(["guide", "api"]),
    operationId: z.string().optional(),
    model: z.string().optional(),
    method: z.string().optional(),
    apiPath: z.string().optional(),
    deprecated: z.boolean(),
    snippet: z.string(),
  })
  .strict();

export const searchDocsValidator = {
  bodySchema: z.never(),
  querySchema: z
    .object({
      q: z.string().min(1).max(500),
      limit: z.coerce
        .number()
        .int()
        .min(1)
        .max(20)
        .optional()
        .describe("Defaults to 8"),
    })
    .strict(),
  paramsSchema: z.never(),
  responseSchema: z.object({ results: z.array(docsSearchResult) }).strict(),
  summary: "Search the GrowthBook docs and REST API reference",
  description:
    "Returns short snippets. Read a full page with `GET /docs/page?path=`.",
  operationId: "searchDocs",
  tags: ["meta"],
  method: "get" as const,
  path: "/docs/search",
};

export const getDocsPageValidator = {
  bodySchema: z.never(),
  querySchema: z
    .object({
      path: z
        .string()
        .min(1)
        .max(300)
        .describe(
          "A `path` from search results, e.g. `app/sticky-bucketing` or `api/features-v2/operation/postFeatureV2`",
        ),
      offset: z.coerce
        .number()
        .int()
        .min(0)
        .optional()
        .describe("Pass the previous response's `nextOffset` to keep reading"),
      section: z
        .enum(["all", "request", "responses"])
        .optional()
        .describe("API operations only. Defaults to `all`"),
    })
    .strict(),
  paramsSchema: z.never(),
  responseSchema: z
    .object({
      title: z.string(),
      path: z.string(),
      url: z.string(),
      type: z.enum(["guide", "api"]),
      content: z.string(),
      offset: z.number(),
      totalLength: z.number(),
      nextOffset: z.number().nullable(),
    })
    .strict(),
  summary: "Read a GrowthBook docs page or REST API operation",
  description:
    "Content is paginated. Keep calling with `offset=nextOffset` until `nextOffset` is null.",
  operationId: "getDocsPage",
  tags: ["meta"],
  method: "get" as const,
  path: "/docs/page",
};
