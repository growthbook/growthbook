import { z } from "zod";
import {
  ExplorationConfig,
  ApiAnalyticsExploration,
  ProductAnalyticsExploration,
  productAnalyticsExplorationValidator,
  PopulationInterface,
} from "shared/validators";
import {
  calculateProductAnalyticsDateRange,
  hasTimestampColumn,
  withRequestedDisplayConfig,
} from "shared/enterprise";
import { getValidDate } from "shared/dates";
import {
  JOURNEY_CACHE_CANDIDATE_LIMIT,
  journeyCacheCandidateVerdict,
  journeyResultCanServe,
} from "shared/journeys";
import {
  getQueryById,
  toQueryApiInterface,
} from "back-end/src/models/QueryModel";
import { defineCustomApiHandler } from "back-end/src/api/apiModelHandlers";
import { getExplorationConfigHashes } from "back-end/src/util/explorationConfigHashes";
import {
  getProductAnalyticsExplorationUrl,
  runProductAnalyticsExploration,
} from "back-end/src/enterprise/services/product-analytics";
import analyticsExplorationApiSpec, {
  type makeExplorationEndpoint,
  postMetricExplorationEndpoint,
  postFactTableExplorationEndpoint,
  postDataSourceExplorationEndpoint,
  postSqlExplorationEndpoint,
  postFunnelExplorationEndpoint,
  postJourneyExplorationEndpoint,
  searchProductAnalyticsResourcesEndpoint,
  getProductAnalyticsColumnsEndpoint,
  getProductAnalyticsColumnValuesEndpoint,
  getProductAnalyticsExplorationEndpoint,
} from "back-end/src/api/specs/analytics-exploration.spec";
import {
  getProductAnalyticsColumns,
  getProductAnalyticsColumnValues,
  searchProductAnalyticsResources,
} from "back-end/src/services/product-analytics-tools";
import { resolveOwnerEmails } from "back-end/src/services/owner";
import { getCollection } from "back-end/src/util/mongo.util";
import { getOrgProductAnalyticsRetentionCutoff } from "back-end/src/util/productAnalyticsRetention";
import { MakeModelClass } from "./BaseModel";

function toApiInterface(
  exploration: ProductAnalyticsExploration,
): ApiAnalyticsExploration {
  const client = withRequestedDisplayConfig(exploration, exploration.config);
  if (client.config.type === "population") {
    throw new Error("Population previews are not part of the REST API");
  }
  return {
    id: client.id,
    dateCreated: client.dateCreated.toISOString(),
    dateUpdated: client.dateUpdated.toISOString(),
    datasource: client.datasource,
    status: client.status,
    dateStart: client.dateStart,
    dateEnd: client.dateEnd,
    error: client.error ?? null,
    result: client.result,
    config: client.config,
  };
}

function makeExplorationHandler<
  Exp extends z.ZodType<ApiAnalyticsExploration>,
  Body extends z.ZodType<ExplorationConfig>,
>(endpoint: ReturnType<typeof makeExplorationEndpoint<Exp, Body>>) {
  return defineCustomApiHandler({
    ...endpoint,
    reqHandler: async (req) => {
      const exploration = await runProductAnalyticsExploration(
        req.context,
        req.body,
        { cache: req.query.cache },
      );

      if (!exploration) {
        return {
          exploration: null,
          query: null,
          message:
            'No cached result found for this config. Try again shortly or use cache: "preferred".',
        };
      }

      const queryId = exploration.queries?.[0]?.query;
      const queryDoc = queryId
        ? await getQueryById(req.context, queryId)
        : null;

      return {
        exploration: toApiInterface(exploration),
        query: queryDoc ? toQueryApiInterface(queryDoc) : null,
        explorationUrl: getProductAnalyticsExplorationUrl(req.body),
      };
    },
  });
}

const COLLECTION_NAME = "analyticsexploration";
const BaseClass = MakeModelClass({
  schema: productAnalyticsExplorationValidator,
  collectionName: COLLECTION_NAME,
  idPrefix: "ae_",
  globallyUniquePrimaryKeys: false,
  additionalIndexes: [
    // expireOldQueries scans running explorations across every org each minute.
    {
      fields: { dateCreated: 1 },
      name: "running_dateCreated",
      partialFilterExpression: { status: "running" },
    },
    // The retention job's per-org range scans. Not a TTL, since retention is
    // opt-in per org and deletes are throttled. Every run writes a new doc, so
    // dateCreated is when its rows were produced.
    { fields: { organization: 1, dateCreated: 1 } },
  ],
  apiConfig: {
    modelKey: "analyticsExplorations",
    openApiSpec: analyticsExplorationApiSpec,
    customHandlers: [
      makeExplorationHandler(postMetricExplorationEndpoint),
      makeExplorationHandler(postFactTableExplorationEndpoint),
      makeExplorationHandler(postDataSourceExplorationEndpoint),
      makeExplorationHandler(postSqlExplorationEndpoint),
      makeExplorationHandler(postFunnelExplorationEndpoint),
      makeExplorationHandler(postJourneyExplorationEndpoint),
      defineCustomApiHandler({
        ...searchProductAnalyticsResourcesEndpoint,
        reqHandler: async (req) => {
          const result = await searchProductAnalyticsResources(
            req.context,
            req.query,
          );
          return {
            ...result,
            matches: await resolveOwnerEmails(result.matches, req.context),
          };
        },
      }),
      defineCustomApiHandler({
        ...getProductAnalyticsColumnsEndpoint,
        reqHandler: (req) => getProductAnalyticsColumns(req.context, req.query),
      }),
      defineCustomApiHandler({
        ...getProductAnalyticsColumnValuesEndpoint,
        reqHandler: (req) =>
          getProductAnalyticsColumnValues(req.context, req.body),
      }),
      defineCustomApiHandler({
        ...getProductAnalyticsExplorationEndpoint,
        reqHandler: async (req) => {
          // Avoid a recursive type dependency through RequestContext while this
          // model's BaseClass initializer is being inferred.
          const { analyticsExplorations } = req.context.models as unknown as {
            analyticsExplorations: {
              getById(id: string): Promise<ProductAnalyticsExploration | null>;
            };
          };
          const exploration = await analyticsExplorations.getById(
            req.params.id,
          );
          if (!exploration || exploration.config.type === "population") {
            return req.context.throwNotFoundError();
          }
          const queryId = exploration.queries?.[0]?.query;
          const query = queryId
            ? await getQueryById(req.context, queryId)
            : null;
          return {
            exploration: toApiInterface(exploration),
            query: query ? toQueryApiInterface(query) : null,
            explorationUrl: getProductAnalyticsExplorationUrl(
              exploration.config,
            ),
          };
        },
      }),
    ],
  },
});

export class AnalyticsExplorationModel extends BaseClass {
  public static async dangerousCountExpiredForOrgs(
    organizations: string[],
    cutoff: Date,
  ): Promise<number> {
    return getCollection(COLLECTION_NAME).countDocuments({
      organization: { $in: organizations },
      dateCreated: { $lt: cutoff },
    });
  }

  public static async dangerousGetOldestDateCreatedForOrgs(
    organizations: string[],
  ): Promise<Date | null> {
    const doc = await getCollection(COLLECTION_NAME).findOne(
      { organization: { $in: organizations } },
      { projection: { dateCreated: 1 }, sort: { dateCreated: 1 } },
    );
    return doc?.dateCreated ?? null;
  }

  // For the retention job, which has no request context
  public static async dangerousDeleteExpiredForOrgs(
    organizations: string[],
    cutoff: Date,
    limit: number,
  ): Promise<number> {
    const collection = getCollection(COLLECTION_NAME);
    const docs = await collection
      .find(
        { organization: { $in: organizations }, dateCreated: { $lt: cutoff } },
        { projection: { _id: 1 }, limit },
      )
      .toArray();
    if (!docs.length) return 0;
    const res = await collection.deleteMany({
      _id: { $in: docs.map((d) => d._id) },
    });
    return res.deletedCount;
  }

  // Cached results on one datasource, newest first, without their result rows
  // (journeys can be large). Read-filtered, so callers only see what they can read.
  // shortcut: loads every cached row for the datasource; add a
  // { datasource, dateUpdated } index or a cap if the cache grows large.
  public getAllWithoutResultsForDatasource(datasource: string) {
    return this._find(
      { datasource },
      { projection: { result: 0 }, sort: { dateUpdated: -1 } },
    );
  }

  /** See `getExplorationConfigHashes`. */
  public getConfigHashes(
    ...args: Parameters<typeof getExplorationConfigHashes>
  ) {
    return getExplorationConfigHashes(...args);
  }

  public static migrateFunnelSteps(
    steps: Record<string, unknown>[],
  ): Record<string, unknown>[] {
    return steps.map((s) => {
      if ("factTable" in s && !("factTableId" in s)) {
        const { factTable, ...rest } = s;
        return { ...rest, factTableId: factTable };
      }
      return s;
    });
  }

  protected migrate(legacyDoc: unknown): ProductAnalyticsExploration {
    const doc = { ...(legacyDoc as ProductAnalyticsExploration) };
    if (doc.config?.dataset?.type === "funnel") {
      const { dataset } = doc.config;
      if (dataset.steps.some((s) => !("factTableId" in s))) {
        dataset.steps = AnalyticsExplorationModel.migrateFunnelSteps(
          dataset.steps as unknown as Record<string, unknown>[],
        ) as typeof dataset.steps;
      }
    }
    return doc;
  }

  protected canRead(doc: ProductAnalyticsExploration): boolean {
    // Past retention reads as gone on every path, even before the job deletes it
    const cutoff = getOrgProductAnalyticsRetentionCutoff(this.context.org);
    if (cutoff && doc.dateCreated < cutoff) return false;
    const { datasource } = this.getForeignRefs(doc);
    return this.context.permissions.canReadMultiProjectResource(
      datasource?.projects || [],
    );
  }
  protected canCreate(doc: ProductAnalyticsExploration): boolean {
    const { datasource } = this.getForeignRefs(doc);
    if (!datasource) return false;
    return this.context.permissions.canRunProductAnalyticsExplorationQueries(
      datasource,
      doc.config.dataset.type,
    );
  }
  protected canUpdate(existing: ProductAnalyticsExploration): boolean {
    return this.canCreate(existing);
  }
  protected canDelete(doc: ProductAnalyticsExploration): boolean {
    return this.canCreate(doc);
  }

  public async findLatestByConfig(
    config: ExplorationConfig,
    options?: {
      minUnusedLookahead?: number;
      /** See `getConfigHashes`. */
      savedPopulation?: Pick<PopulationInterface, "steps"> | null;
      metricDefinitions?: Map<string, object> | null;
    },
  ) {
    const { dataset } = config;
    if (!dataset) return null;

    const configHashes = this.getConfigHashes(
      config,
      options?.savedPopulation ?? null,
      options?.metricDefinitions ?? null,
    );
    if (!configHashes) return null;

    const cutoff = getOrgProductAnalyticsRetentionCutoff(this.context.org);
    const query = {
      datasource: config.datasource,
      status: "success" as const,
      configHash: configHashes.generalSettingsHash,
      valueHashes: { $eq: configHashes.valueHashes },
      // The retention job can lag or be off, so never serve an expired doc
      ...(cutoff ? { dateCreated: { $gte: cutoff } } : {}),
    };
    const requestedJourney =
      config.dataset.type === "journey" ? config.dataset : null;

    // 1. Get all possible matches (ignoring date ranges for now)
    if (!requestedJourney) {
      const matches = await this._find(query, {
        sort: { dateCreated: -1 },
        limit: 5,
      });
      if (
        dataset.type === "sql" &&
        !hasTimestampColumn(dataset.timestampColumn)
      ) {
        return matches[0] ?? null;
      }
      return this.pickBestDateRangeMatch(config, matches);
    }

    // Journeys look at many more candidates because a single result can serve a
    // whole family of paths. Decide from the configs alone first — result rows
    // run to MAX_JOURNEY_RESULT_ROWS each, so loading 40 of them to reject 39 on
    // a config mismatch is the expensive way to do it.
    const candidates = await this._find(query, {
      sort: { dateCreated: -1 },
      limit: JOURNEY_CACHE_CANDIDATE_LIMIT,
      projection: { result: 0 },
    });

    const needRows: string[] = [];
    const servable: typeof candidates = [];
    for (const candidate of candidates) {
      if (candidate.config.dataset.type !== "journey") continue;
      const verdict = journeyCacheCandidateVerdict({
        cachedDataset: candidate.config.dataset,
        requestedDataset: requestedJourney,
        minUnusedLookahead: options?.minUnusedLookahead,
      });
      if (verdict === "yes") servable.push(candidate);
      else if (verdict === "needs-rows") needRows.push(candidate.id);
    }

    if (needRows.length) {
      const withRows = await this._find({ id: { $in: needRows } });
      for (const match of withRows) {
        if (match.config.dataset.type !== "journey") continue;
        if (
          journeyResultCanServe({
            cachedDataset: match.config.dataset,
            cachedRows: match.result?.rows ?? [],
            requestedDataset: requestedJourney,
            minUnusedLookahead: options?.minUnusedLookahead,
          })
        ) {
          servable.push(match);
        }
      }
    }

    const best = this.pickBestDateRangeMatch(config, servable);
    // `servable` mixes rows-free candidates with fully loaded ones; re-read the
    // winner so the caller always gets a complete document.
    return best && !best.result ? await this.getById(best.id) : best;
  }

  private pickBestDateRangeMatch(
    config: ExplorationConfig,
    compatible: ProductAnalyticsExploration[],
  ) {
    const requestedDates = calculateProductAnalyticsDateRange(config.dateRange);

    // 2. Find the analysis that best matches the requested date range
    const bestMatch = compatible.reduce(
      (max, current) => {
        const requestedRange =
          requestedDates.endDate.getTime() - requestedDates.startDate.getTime();
        const currentRange =
          getValidDate(current.dateEnd).getTime() -
          getValidDate(current.dateStart).getTime();

        if (!requestedRange || !currentRange) {
          return max;
        }

        // Calculate overlap
        const maxStart = Math.max(
          requestedDates.startDate.getTime(),
          getValidDate(current.dateStart).getTime(),
        );
        const minEnd = Math.min(
          requestedDates.endDate.getTime(),
          getValidDate(current.dateEnd).getTime(),
        );
        const overlap = Math.max(0, minEnd - maxStart);

        // Calculate coverage
        // 1 = full coverage of requested date range, 0 = no coverage
        const coverage = overlap / requestedRange;

        // Calculate precision
        // 1 = no extra data outside of requested range, 0 = more data outside than inside requested range
        const precision = Math.max(
          0,
          1 - (currentRange - overlap) / requestedRange,
        );

        const score = coverage * precision;

        return score > max.score ? { analysis: current, score: score } : max;
      },
      { analysis: null, score: 0 } as {
        analysis: ProductAnalyticsExploration | null;
        score: number;
      },
    );

    // 3. Return if it's a good enough match
    // This is a balance between accurate results and cache hit rates (i.e. query costs)
    if (bestMatch.score >= 0.9) {
      return bestMatch.analysis;
    }

    return null;
  }

  protected async beforeCreate(
    doc: ProductAnalyticsExploration,
  ): Promise<void> {
    // Callers that key on a saved Population compute the hashes themselves.
    if (doc.configHash) return;
    const configHashes = this.getConfigHashes(doc.config);
    if (!configHashes) return;
    doc.configHash = configHashes.generalSettingsHash;
    doc.valueHashes = configHashes.valueHashes;
  }

  public toApiInterface(exploration: ProductAnalyticsExploration) {
    return toApiInterface(exploration);
  }
}
