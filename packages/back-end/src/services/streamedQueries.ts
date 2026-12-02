import { QueryResponse } from "shared/types/integrations";
import { QueryInterface, QueryType } from "shared/types/query";
import type SqlIntegration from "back-end/src/integrations/SqlIntegration";
import {
  createNewQuery,
  setQueryExternalId,
  updateQueryIfRunning,
} from "back-end/src/models/QueryModel";
import { cancelQueryAndConfirm } from "back-end/src/services/queryCancellation";
import { getErrorMessage } from "back-end/src/util/errors";
import { logger } from "back-end/src/util/logger";
import { ReqContext } from "back-end/types/request";

// Matches QueryRunner, so the stale-query sweep treats both the same
const HEARTBEAT_INTERVAL_MS = 30_000;

/**
 * Runs a query whose result is read a page at a time and never stored. A Query
 * document tracks it like any other query (status, heartbeat, warehouse job ID,
 * statistics and error), and is marked not cacheable since it has no rows to
 * reuse. Read `pages` straight away: the document starts as running, and the
 * stale-query sweep fails it once heartbeats stop.
 */
export async function startStreamedQuery(
  context: ReqContext,
  integration: SqlIntegration,
  {
    sql,
    queryType,
    displayTitle,
    pageSize,
  }: {
    sql: string;
    queryType: QueryType;
    displayTitle?: string;
    pageSize?: number;
  },
): Promise<{
  query: QueryInterface;
  pages: AsyncGenerator<QueryResponse["rows"], void>;
}> {
  const query = await createNewQuery({
    organization: context.org.id,
    datasource: integration.datasource.id,
    language: "sql",
    query: sql,
    displayTitle,
    dependencies: [],
    running: true,
    queryType,
    cacheable: false,
  });
  return {
    query,
    pages: readPages(context, integration, query, queryType, pageSize),
  };
}

async function* readPages(
  context: ReqContext,
  integration: SqlIntegration,
  query: QueryInterface,
  queryType: QueryType,
  pageSize: number | undefined,
): AsyncGenerator<QueryResponse["rows"], void> {
  // Cancelling (or the stale-query sweep) moves the document out of running;
  // the next heartbeat notices, and the read stops before its next page
  let cancelled = false;
  const heartbeat = setInterval(() => {
    updateQueryIfRunning(context, query, { heartbeat: new Date() })
      .then((stillRunning) => {
        if (!stillRunning) cancelled = true;
      })
      .catch((e) =>
        logger.warn(e, `Failed to update heartbeat for query ${query.id}`),
      );
  }, HEARTBEAT_INTERVAL_MS);

  const setExternalId = async (
    externalId: string,
    metadata?: Record<string, string>,
  ) => {
    const status = await setQueryExternalId(
      context,
      query,
      externalId,
      metadata,
    );
    // Cancelled before the warehouse job existed: cancel the job as well
    if (status === null || status === "failed") {
      await cancelQueryAndConfirm(
        integration,
        { externalId, metadata },
        { datasourceId: query.datasource, queryId: query.id },
      );
    }
  };

  const pages = integration.streamQuery(
    query.query,
    setExternalId,
    { queryType, queryId: query.id },
    pageSize,
  );
  let rowsRead = 0;
  let result: Partial<QueryInterface> | null = null;
  try {
    let page = await pages.next();
    while (!page.done) {
      if (cancelled) throw new Error("The query was cancelled");
      rowsRead += page.value.length;
      yield page.value;
      page = await pages.next();
    }
    result = { status: "succeeded", statistics: page.value };
  } catch (e) {
    result = { status: "failed", error: getErrorMessage(e) };
    throw e;
  } finally {
    clearInterval(heartbeat);
    // Closes the warehouse read when the caller stops early; a no-op once it's done
    await pages.return(undefined);
    // No result yet means the caller stopped before the last page
    await updateQueryIfRunning(context, query, {
      finishedAt: new Date(),
      ...(result ?? {
        status: "failed",
        error: `Stopped by GrowthBook after reading ${rowsRead} rows, before the end of the result`,
      }),
    }).catch((e) =>
      logger.error(e, `Failed to record the end of query ${query.id}`),
    );
  }
}
