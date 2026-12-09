import { decodeSQLResults, encodeSQLResults } from "shared/sql";
import { sqlResultChunkValidator } from "shared/validators";
import { QueryInterface, SqlResultChunkInterface } from "shared/types/query";
import { promiseAllChunks } from "back-end/src/util/promise";
import { getCollection } from "back-end/src/util/mongo.util";
import {
  getOrgProductAnalyticsRetentionCutoff,
  isExpiredProductAnalyticsQuery,
} from "back-end/src/util/productAnalyticsRetention";
import { MakeModelClass } from "./BaseModel";

const COLLECTION_NAME = "sqlresultchunks";

const BaseClass = MakeModelClass({
  schema: sqlResultChunkValidator,
  collectionName: COLLECTION_NAME,
  idPrefix: "sqlres_",
  globallyUniquePrimaryKeys: true,
  additionalIndexes: [
    { fields: { organization: 1, queryId: 1, chunkNumber: 1 }, unique: true },
  ],
});

export class SqlResultChunkModel extends BaseClass {
  // For the retention job, which has no request context
  public static async dangerousDeleteByQueryIds(
    organization: string,
    queryIds: string[],
  ): Promise<number> {
    if (!queryIds.length) return 0;
    const res = await getCollection(COLLECTION_NAME).deleteMany({
      organization,
      queryId: { $in: queryIds },
    });
    return res.deletedCount;
  }

  protected canRead() {
    return true;
  }
  protected canCreate() {
    return true;
  }
  protected canUpdate() {
    return true;
  }
  protected canDelete() {
    return true;
  }

  public async createFromResults(
    queryId: string,
    results: Record<string, unknown>[],
  ) {
    const encodedChunks = encodeSQLResults(results);
    await promiseAllChunks(
      encodedChunks.map((chunk, i) => async () => {
        await this.create({
          queryId,
          chunkNumber: i,
          ...chunk,
        });
      }),
      3,
    );
  }

  public async addResultsToQueries(queries: QueryInterface[]) {
    // Rows past retention are not returned, even before the job deletes them
    const expired = new Set<QueryInterface>();
    const cutoff = getOrgProductAnalyticsRetentionCutoff(this.context.org);
    for (const query of queries) {
      if (cutoff && isExpiredProductAnalyticsQuery(query, cutoff)) {
        expired.add(query);
        delete query.result;
        delete query.rawResult;
      }
    }
    const idsToFetch = queries
      .filter((q) => q.hasChunkedResults && !expired.has(q))
      .map((q) => (q.cachedQueryUsed ? q.cachedQueryUsed : q.id));

    if (!idsToFetch.length) return;

    const allChunks = await this._find(
      {
        queryId: { $in: idsToFetch },
      },
      {
        sort: { queryId: 1, chunkNumber: 1 },
      },
    );
    const chunksByQueryId: Record<string, SqlResultChunkInterface[]> = {};
    for (const chunk of allChunks) {
      if (!chunksByQueryId[chunk.queryId]) {
        chunksByQueryId[chunk.queryId] = [];
      }
      chunksByQueryId[chunk.queryId].push(chunk);
    }
    for (const query of queries) {
      if (expired.has(query)) continue;
      const queryId = query.cachedQueryUsed ? query.cachedQueryUsed : query.id;
      if (chunksByQueryId[queryId]) {
        const result = decodeSQLResults(chunksByQueryId[queryId]);
        query.rawResult = result;
        query.result = result;
      }
    }
  }

  public async getResultsByQueryId(queryId: string) {
    const all = await this._find(
      { queryId },
      {
        sort: { chunkNumber: 1 },
      },
    );
    return decodeSQLResults(all);
  }

  public async deleteAllByQueryId(queryId: string) {
    await this._dangerousGetCollection().deleteMany({
      organization: this.context.org.id,
      queryId,
    });
  }
}
