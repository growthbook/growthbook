import { z } from "zod";
import { docsSearchResult } from "shared/validators";
import {
  getModelDescription,
  getOperationSummary,
  loadOpenApiSpec,
  OpenApiDocument,
  OperationSection,
  renderModel,
  renderOperation,
} from "./openApiOperation";
import { mintlifyPage, mintlifySearch, MintlifySearchHit } from "./mintlify";

type DocsSearchResult = z.infer<typeof docsSearchResult>;

const DOCS_ORIGIN = "https://docs.growthbook.io";
const SNIPPET_CHARS = 600;
export const PAGE_CHARS = 20000;

function safeDecode(path: string): string {
  try {
    return decodeURIComponent(path);
  } catch {
    return path;
  }
}

export function normalizeDocsPath(path: string): string {
  return safeDecode(path)
    .trim()
    .replace(/^https?:\/\/docs\.growthbook\.io/, "")
    .replace(/[?#].*$/, "")
    .replace(/\.mdx?$/, "")
    .replace(/^\/+|\/+$/g, "");
}

export function operationIdFromPath(path: string): string | null {
  const m = normalizeDocsPath(path).match(/^api\/[^/]+\/operation\/([^/]+)$/);
  return m ? m[1] : null;
}

export function modelNameFromPath(path: string): string | null {
  const m = normalizeDocsPath(path).match(/^api\/([^/]+)_model$/);
  return m ? m[1] : null;
}

// Mintlify returns raw MDX, including inlined snippet component source.
export function cleanMdx(content: string): string {
  const lines = content.split("\n");
  const out: string[] = [];
  let inFence = false;
  for (let i = 0; i < lines.length; i++) {
    if (/^\s*(```|~~~)/.test(lines[i])) inFence = !inFence;
    if (inFence || /^\s*(```|~~~)/.test(lines[i])) {
      out.push(lines[i]);
      continue;
    }
    if (/^export (const|function|default) /.test(lines[i])) {
      if (/;\s*$/.test(lines[i])) continue;
      while (i < lines.length - 1 && !/^[}\])]+;?\s*$/.test(lines[i])) i++;
      continue;
    }
    if (/^import .+ from ["'].+["'];?\s*$/.test(lines[i])) continue;
    out.push(lines[i]);
  }
  return out
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

export function makeSnippet(content: string, max = SNIPPET_CHARS): string {
  const text = cleanMdx(content)
    .split("\n")
    .filter((l) => !/^(Title|Breadcrumbs): /.test(l))
    .join("\n")
    .replace(/!\[[^\]]*\]\([^)]*\)/g, "")
    .replace(/<\/?[A-Za-z][^>]*>/g, "")
    .replace(/(```\w*) theme=\{null\}/g, "$1")
    .replace(/\s+/g, " ")
    .trim();
  if (text.length <= max) return text;
  const cut = text.slice(0, max);
  const lastSpace = cut.lastIndexOf(" ");
  return `${cut.slice(0, lastSpace > max * 0.7 ? lastSpace : max)}…`;
}

export function paginate(
  content: string,
  offset: number,
  pageChars = PAGE_CHARS,
): { content: string; nextOffset: number | null } {
  if (offset >= content.length) return { content: "", nextOffset: null };
  let end = Math.min(offset + pageChars, content.length);
  if (end < content.length) {
    const newline = content.lastIndexOf("\n", end);
    if (newline > offset + pageChars / 2) end = newline + 1;
  }
  return {
    content: content.slice(offset, end),
    nextOffset: end < content.length ? end : null,
  };
}

export function toSearchResult(
  hit: MintlifySearchHit,
  spec: OpenApiDocument | null,
): DocsSearchResult {
  const path = normalizeDocsPath(hit.path);
  const url = `${DOCS_ORIGIN}/${encodeURI(path)}`;
  const operationId = operationIdFromPath(path);
  const op =
    operationId && spec ? getOperationSummary(spec, operationId) : null;
  const title = hit.metadata.title ?? op?.summary ?? path;
  if (operationId) {
    return {
      title,
      path,
      url,
      type: "api",
      operationId,
      ...(op ? { method: op.method, apiPath: op.path } : {}),
      deprecated:
        op?.deprecated ?? /\bdeprecated\b/i.test(hit.content.slice(0, 400)),
      snippet: op
        ? makeSnippet([op.summary, op.description].join("\n"), 300)
        : makeSnippet(hit.content, 300),
    };
  }
  const model = modelNameFromPath(path);
  if (model) {
    const description = spec ? getModelDescription(spec, model) : null;
    return {
      title,
      path,
      url,
      type: "api",
      model,
      deprecated: false,
      snippet: description
        ? makeSnippet(description, 300)
        : `Schema of the ${model} object`,
    };
  }
  return {
    title,
    path,
    url: `${DOCS_ORIGIN}/${encodeURI(path)}`,
    type: "guide",
    deprecated: false,
    snippet: makeSnippet(hit.content),
  };
}

export async function searchDocs(
  query: string,
  limit: number,
): Promise<DocsSearchResult[]> {
  const hits = await mintlifySearch(query, Math.min(limit + 4, 50));
  const spec = loadOpenApiSpec();
  const seen = new Set<string>();
  const results: DocsSearchResult[] = [];
  for (const hit of hits) {
    const result = toSearchResult(hit, spec);
    if (seen.has(result.path)) continue;
    seen.add(result.path);
    results.push(result);
  }
  const current = results.filter((r) => !r.deprecated);
  const deprecated = results.filter((r) => r.deprecated);
  return [...current, ...deprecated].slice(0, limit);
}

export async function getDocsPage(
  rawPath: string,
  offset: number,
  section: OperationSection,
) {
  const path = normalizeDocsPath(rawPath);
  const url = `${DOCS_ORIGIN}/${encodeURI(path)}`;
  const operationId = operationIdFromPath(path);
  const model = operationId ? null : modelNameFromPath(path);

  let title: string;
  let full: string;
  if (operationId || model) {
    const spec = loadOpenApiSpec();
    let rendered: { title: string; content: string } | null = null;
    if (spec && operationId) {
      rendered = renderOperation(spec, operationId, section);
    } else if (spec && model) {
      rendered = renderModel(spec, model);
    }
    if (!rendered) return null;
    title = rendered.title;
    full = rendered.content;
  } else {
    const raw = await mintlifyPage(path);
    if (raw === null) return null;
    full = cleanMdx(raw);
    title = full.match(/^#\s+(.+)$/m)?.[1]?.trim() ?? path;
  }

  const page = paginate(full, offset);
  return {
    title,
    path,
    url,
    type: operationId || model ? ("api" as const) : ("guide" as const),
    content: page.content,
    offset,
    totalLength: full.length,
    nextOffset: page.nextOffset,
  };
}
