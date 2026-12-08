import { z } from "zod";
import { fetch } from "back-end/src/util/http.util";
import {
  MINTLIFY_ASSISTANT_API_KEY,
  MINTLIFY_DOCS_DOMAIN,
} from "back-end/src/util/secrets";

const BASE_URL = "https://api.mintlify.com/discovery/v1";
const TIMEOUT_MS = 10000;

const searchResponse = z.array(
  z.object({
    content: z.string(),
    path: z.string(),
    metadata: z.object({ title: z.string().optional() }).passthrough(),
  }),
);

const pageResponse = z.object({ path: z.string(), content: z.string() });

export type MintlifySearchHit = z.infer<typeof searchResponse>[number];

export class DocsUnavailableError extends Error {
  status = 503;
  constructor(message: string) {
    super(message);
    this.name = "DocsUnavailableError";
  }
}

async function post(kind: "search" | "page", body: unknown): Promise<unknown> {
  if (!MINTLIFY_ASSISTANT_API_KEY) {
    throw new DocsUnavailableError(
      "Docs search is not configured on this server",
    );
  }
  let res: Awaited<ReturnType<typeof fetch>>;
  try {
    res = await fetch(`${BASE_URL}/${kind}/${MINTLIFY_DOCS_DOMAIN}`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${MINTLIFY_ASSISTANT_API_KEY}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(TIMEOUT_MS) as NonNullable<
        Parameters<typeof fetch>[1]
      >["signal"],
    });
  } catch {
    throw new DocsUnavailableError("Docs provider could not be reached");
  }
  // Mintlify answers 404 for "no results" as well as unknown pages.
  if (res.status === 404) return null;
  if (!res.ok) {
    throw new DocsUnavailableError(`Docs provider returned ${res.status}`);
  }
  try {
    return await res.json();
  } catch {
    throw new DocsUnavailableError("Docs provider returned invalid JSON");
  }
}

export async function mintlifySearch(
  query: string,
  pageSize: number,
): Promise<MintlifySearchHit[]> {
  const data = await post("search", { query, pageSize });
  if (data === null) return [];
  const parsed = searchResponse.safeParse(data);
  if (!parsed.success) {
    throw new DocsUnavailableError(
      "Docs provider returned an unexpected response",
    );
  }
  return parsed.data;
}

export async function mintlifyPage(path: string): Promise<string | null> {
  const data = await post("page", { path });
  if (data === null) return null;
  const parsed = pageResponse.safeParse(data);
  if (!parsed.success) {
    throw new DocsUnavailableError(
      "Docs provider returned an unexpected response",
    );
  }
  return parsed.data.content;
}
