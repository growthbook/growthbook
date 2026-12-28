import { Queries, QueryStatus } from "shared/types/query";
import { UpdateProps } from "shared/types/base-model";
import {
  ContextualBanditInterface,
  ContextualBanditSnapshotInterface,
  ContextualBanditSnapshotSettings,
  ContextualBanditSrmLatestPeriod,
  ContextualBanditAnalysisSummary,
  queryHasContextualBanditSrmColumns,
} from "shared/validators";
import { buildUnitsQuerySettingsFromCb } from "shared/util";
import {
  ExperimentMetricInterface,
  getFactMetricFactTableIds,
  isFactMetric,
} from "shared/experiments";
import {
  ContextualBanditSrmQueryResponseRows,
  ExperimentAggregateUnitsQueryResponseRows,
  ExperimentMetricQueryResponseRows,
  ExperimentUnitsQuerySettings,
} from "shared/types/integrations";
import type {
  ExperimentSnapshotAnalysisSettings,
  ExperimentSnapshotTraffic,
} from "shared/types/experiment-snapshot";
import {
  buildSnapshotSettingsForCb,
  getContextualBanditSettingsForStatsEngine,
  persistContextualBanditEvent,
} from "back-end/src/enterprise/services/contextualBandits";
import { getMetricMap } from "back-end/src/models/MetricModel";
import { getFactTableMap } from "back-end/src/models/FactTableModel";
import { getIntegrationIdentifierQuote } from "back-end/src/services/datasource";
import { hasUsableContextualBanditTargeting } from "back-end/src/integrations/sql/ctes/contextual-bandit-experiment-units-cte";
import { logger } from "back-end/src/util/logger";
import {
  ContextualBanditResult,
  detectUnknownContextualVariations,
  runContextualStatsEngine,
} from "back-end/src/enterprise/services/contextualBanditStats";
import { QueryRunner } from "back-end/src/queryRunners/QueryRunner";
import { QueryMap } from "back-end/src/queryRunners/QueryExecutor";
import { chi2pvalue } from "back-end/src/util/stats";
import { analyzeExperimentTraffic } from "back-end/src/services/stats";

/** Orchestrator-to-runner params; `variationNames` is separate because frozen settings only persist IDs/weights. */
export type ContextualBanditResultsQueryParams = {
  snapshotSettings: ContextualBanditSnapshotSettings;
  variationNames: string[];
};

/** Raw observed vs expected units for one leaf, indexed by variation, for a single bandit period. */
export type ContextualBanditSrmLeafBreakdown =
  ContextualBanditSrmLatestPeriod["leaves"][number];

export type ContextualBanditSrmResult = {
  statistic: number;
  pValue: number;
  degreesOfFreedom: number;
  latestPeriod?: ContextualBanditSrmLatestPeriod;
};

/** The successful output of one CB run. Returned from `runAnalysis`. */
export type ContextualBanditQueryRunResult = ContextualBanditResult & {
  srm?: ContextualBanditSrmResult;
  multipleExposures?: number;
  traffic?: ExperimentSnapshotTraffic;
  unknownVariations?: string[];
};

/** Name of the decision-metric sub-query; shared by `startQueries` and `runAnalysis`. */
export const CONTEXTUAL_BANDIT_ROWS_QUERY_NAME = "contextual-bandit-rows";

/** Name of the optional SQL SRM sub-query; shared by `startQueries` and `runAnalysis`. */
export const CONTEXTUAL_BANDIT_SRM_QUERY_NAME = "contextual-bandit-srm";

/** Name of the traffic/health sub-query; shared by `startQueries` and `runAnalysis`. */
export const CONTEXTUAL_BANDIT_TRAFFIC_QUERY_NAME = "contextual-bandit-traffic";

export class ContextualBanditResultsQueryRunner extends QueryRunner<
  ContextualBanditSnapshotInterface,
  ContextualBanditResultsQueryParams,
  ContextualBanditQueryRunResult
> {
  private snapshotSettings?: ContextualBanditSnapshotSettings;
  private variationNames: string[] = [];
  private cachedCb?: ContextualBanditInterface;
  private cachedMetricMap?: Map<string, ExperimentMetricInterface>;

  checkPermissions(): boolean {
    return this.context.permissions.canRunExperimentQueries(
      this.integration.datasource,
    );
  }

  async startQueries(
    params: ContextualBanditResultsQueryParams,
  ): Promise<Queries> {
    this.snapshotSettings = params.snapshotSettings;
    this.variationNames = params.variationNames;
    this.integration.setAdditionalQueryMetadata?.({
      experimentId: params.snapshotSettings.experimentId,
    });

    const cb = await this.loadCbDoc();

    const identifierQuote = getIntegrationIdentifierQuote(this.integration);

    // TODO(query-runner): remove need for snapshotSettings
    const expSnapshotSettings = buildSnapshotSettingsForCb(
      this.snapshotSettings,
      identifierQuote,
    );
    const cbUnitsSettings = buildUnitsQuerySettingsFromCb(
      this.snapshotSettings,
      identifierQuote,
    );

    const healthUnitsSettings: ExperimentUnitsQuerySettings = {
      ...cbUnitsSettings,
      perExposure: false,
    };

    if (!hasUsableContextualBanditTargeting(cbUnitsSettings)) {
      logger.warn(
        `Contextual bandit ${this.snapshotSettings.experimentId} (snapshot ${this.model.id}) has no usable targeting attribute columns ` +
          `(configured: [${(
            this.snapshotSettings.contextualAttributes ?? []
          ).join(", ")}]); falling back to a single global context and ` +
          `updating variation weights identically for all users.`,
      );
    }

    const decisionMetricId = this.snapshotSettings.decisionMetric;
    if (!decisionMetricId) {
      throw new Error(
        "Contextual bandit snapshot is missing a decision metric",
      );
    }

    const metricMap = await this.getMetricMapCached();
    const decisionMetric = metricMap.get(decisionMetricId);
    if (!decisionMetric) {
      throw new Error(
        `Contextual bandit decision metric not found: ${decisionMetricId}`,
      );
    }
    if (!isFactMetric(decisionMetric)) {
      throw new Error(
        `Contextual bandit decision metric ${decisionMetricId} must be a fact metric`,
      );
    }
    // The metric's type can be edited after the bandit is saved.
    if (
      decisionMetric.metricType !== "mean" &&
      decisionMetric.metricType !== "proportion"
    ) {
      throw new Error(
        `Contextual bandit decision metric must be a mean or proportion metric: ${decisionMetricId} is a ${decisionMetric.metricType} metric`,
      );
    }
    if (
      !this.integration.getExperimentFactMetricsQuery ||
      !this.integration.runExperimentFactMetricsQuery
    ) {
      throw new Error(
        `Datasource integration does not support fact metric queries required for contextual bandit decision metric ${decisionMetricId}`,
      );
    }
    const factTableMap = await getFactTableMap(this.context);

    const sql = this.integration.getExperimentFactMetricsQuery({
      activationMetric: null,
      dimensions: [],
      metrics: [decisionMetric],
      segment: null,
      settings: expSnapshotSettings,
      unitsSource: "exposureQuery",
      unitsSettings: cbUnitsSettings,
      unitsTableFullName: "",
      factTableMap,
    });

    const queries: Queries = [
      await this.startQuery({
        name: CONTEXTUAL_BANDIT_ROWS_QUERY_NAME,
        query: sql,
        dependencies: [],
        run: async (query, setExternalId, queryMetadata) => {
          const res = await this.integration.runExperimentFactMetricsQuery!(
            query,
            setExternalId,
            queryMetadata,
          );
          return { rows: res.rows as ExperimentMetricQueryResponseRows };
        },
        metadata: { factTableIds: getFactMetricFactTableIds(decisionMetric) },
        queryType: "experimentResults",
      }),
    ];

    const trafficSql = this.integration.getExperimentAggregateUnitsQuery({
      activationMetric: null,
      dimensions: [],
      segment: null,
      settings: expSnapshotSettings,
      unitsSettings: healthUnitsSettings,
      factTableMap,
      useUnitsTable: false,
    });
    queries.push(
      await this.startQuery({
        name: CONTEXTUAL_BANDIT_TRAFFIC_QUERY_NAME,
        query: trafficSql,
        dependencies: [],
        run: async (query, setExternalId, queryMetadata) => {
          const res = await this.integration.runExperimentAggregateUnitsQuery(
            query,
            setExternalId,
            queryMetadata,
          );
          return { rows: res.rows };
        },
        queryType: "experimentTraffic",
      }),
    );

    const canComputeSrm = queryHasContextualBanditSrmColumns(
      healthUnitsSettings.exposureQuery.query,
      identifierQuote,
    );
    if (!canComputeSrm) {
      logger.info(
        `Contextual bandit ${this.snapshotSettings.experimentId} (snapshot ${this.model.id}) assignment query does not select the SRM columns ` +
          `(leaf_id, bandit_version, variation_weights); skipping SRM.`,
      );
    }

    if (
      canComputeSrm &&
      this.integration.getContextualBanditSrmQuery &&
      this.integration.runContextualBanditSrmQuery
    ) {
      const srmSql = this.integration.getContextualBanditSrmQuery({
        settings: healthUnitsSettings,
        variationKeys: Object.fromEntries(
          cb.variations.map((v) => [v.id, v.key]),
        ),
      });
      queries.push(
        await this.startQuery({
          name: CONTEXTUAL_BANDIT_SRM_QUERY_NAME,
          query: srmSql,
          dependencies: [],
          run: async (query, setExternalId, queryMetadata) => {
            const res = await this.integration.runContextualBanditSrmQuery!(
              query,
              setExternalId,
              queryMetadata,
            );
            return { rows: res.rows };
          },
          queryType: "experimentTraffic",
        }),
      );
    }

    return queries;
  }

  async runAnalysis(
    queryMap: QueryMap,
  ): Promise<ContextualBanditQueryRunResult> {
    // TODO(holdout-v1.5): accept both holdout and bandit samples and compute lift alongside per-leaf weights.
    if (!this.snapshotSettings) {
      throw new Error(
        "ContextualBanditResultsQueryRunner: snapshotSettings missing in runAnalysis",
      );
    }

    const queryDoc = queryMap.get(CONTEXTUAL_BANDIT_ROWS_QUERY_NAME);
    if (!queryDoc) {
      throw new Error(
        `ContextualBanditResultsQueryRunner: query "${CONTEXTUAL_BANDIT_ROWS_QUERY_NAME}" missing from queryMap`,
      );
    }
    const rows = (queryDoc.result ??
      queryDoc.rawResult ??
      []) as ExperimentMetricQueryResponseRows;

    const srm = this.extractSrmResult(queryMap);
    const multipleExposures = this.extractMultipleExposures(queryMap);

    const cb = await this.loadCbDoc();

    const keyById = new Map(cb.variations.map((v) => [v.id, v.key]));
    // Both maps derive from cb.variations, so every snapshot variation id should
    // resolve to a key. If one doesn't (snapshot/CB-doc divergence), we fall back
    // to the id below — which won't match warehouse rows, so those observations
    // are silently dropped. Surface that as a warning rather than let it hide.
    const missingKeyIds = this.snapshotSettings.variations
      .map((v) => v.id)
      .filter((id) => !keyById.has(id));
    if (missingKeyIds.length > 0) {
      logger.warn(
        `Contextual bandit ${this.snapshotSettings.experimentId} (snapshot ${this.model.id}): ` +
          `snapshot variation id(s) [${missingKeyIds.join(", ")}] have no matching key in the ` +
          `current CB doc; falling back to the id as the key (their warehouse rows won't map).`,
      );
    }
    const statsSettings = getContextualBanditSettingsForStatsEngine(
      this.snapshotSettings,
      this.snapshotSettings.variations.map((v) => ({
        id: v.id,
        key: keyById.get(v.id) ?? v.id,
      })),
    );

    const expSnapshotSettings = buildSnapshotSettingsForCb(
      this.snapshotSettings,
      getIntegrationIdentifierQuote(this.integration),
    );

    // Traffic rows are tagged with the variation key (emitted by the assignment query),
    // not the internal variation id, so analyzeExperimentTraffic must be
    // keyed by key. Resolve each frozen variation's key by id (via `keyById`),
    // not by position.
    const traffic = this.extractTraffic(
      queryMap,
      this.snapshotSettings.variations.map((v) => ({
        id: keyById.get(v.id) ?? v.id,
        weight: v.weight,
      })),
    );

    const decisionMetricId = this.snapshotSettings.decisionMetric;
    if (!decisionMetricId) {
      throw new Error(
        "Contextual bandit snapshot is missing a decision metric",
      );
    }
    const metricMap = await this.getMetricMapCached();
    const analysisSettings: ExperimentSnapshotAnalysisSettings = {
      dimensions: [],
      statsEngine: "bayesian",
      differenceType: "relative",
      baselineVariationIndex: 0,
      numGoalMetrics: 1,
      numGuardrailMetrics: 0,
    };

    const coverage = this.snapshotSettings.variations.reduce(
      (sum, v) => sum + v.weight,
      0,
    );
    const windowStart = new Date(this.snapshotSettings.startDate).getTime();
    const windowEnd = this.snapshotSettings.endDate
      ? new Date(this.snapshotSettings.endDate).getTime()
      : Date.now();
    const windowLengthDays = Math.max(
      (windowEnd - windowStart) / (1000 * 60 * 60 * 24),
      1 / 24,
    );

    const analysis = await runContextualStatsEngine(statsSettings, rows, {
      snapshotId: this.model.id,
      decisionMetricId,
      snapshotSettings: expSnapshotSettings,
      analysisSettings,
      metricMap,
      variations: this.snapshotSettings.variations.map((v, i) => ({
        id: v.id,
        name: this.variationNames[i] ?? v.id,
        weight: v.weight,
      })),
      coverage,
      phaseLengthDays: windowLengthDays,
    });

    const unknownVariations = detectUnknownContextualVariations(
      rows,
      cb.variations,
    );

    return { ...analysis, srm, multipleExposures, traffic, unknownVariations };
  }

  private extractTraffic(
    queryMap: QueryMap,
    variations: { id: string; weight: number }[],
  ): ExperimentSnapshotTraffic | undefined {
    const trafficDoc = queryMap.get(CONTEXTUAL_BANDIT_TRAFFIC_QUERY_NAME);
    if (!trafficDoc) {
      return undefined;
    }
    const rows = (trafficDoc.result ??
      trafficDoc.rawResult ??
      []) as ExperimentAggregateUnitsQueryResponseRows;
    return analyzeExperimentTraffic({
      rows,
      error: trafficDoc.error,
      variations,
    });
  }

  private getSrmRows(
    queryMap: QueryMap,
  ): ContextualBanditSrmQueryResponseRows | undefined {
    const srmDoc = queryMap.get(CONTEXTUAL_BANDIT_SRM_QUERY_NAME);
    if (!srmDoc) {
      return undefined;
    }
    return (srmDoc.result ??
      srmDoc.rawResult ??
      []) as ContextualBanditSrmQueryResponseRows;
  }

  // Kept separate from the SRM result so the count survives runs with too
  // little data for a p-value.
  private extractMultipleExposures(queryMap: QueryMap): number | undefined {
    const summary = this.getSrmRows(queryMap)?.find(
      (r) => r.row_type === "summary",
    );
    if (!summary) {
      return undefined;
    }
    return Math.max(0, Number(summary.multiple_exposures) || 0);
  }

  private extractSrmResult(
    queryMap: QueryMap,
  ): ContextualBanditSrmResult | undefined {
    const srmRows = this.getSrmRows(queryMap);
    const summary = srmRows?.find((r) => r.row_type === "summary");
    if (!srmRows || !summary) {
      return undefined;
    }
    const degreesOfFreedom = summary.degrees_of_freedom;
    if (!(degreesOfFreedom > 0)) {
      return undefined;
    }
    return {
      statistic: summary.statistic,
      pValue: chi2pvalue(summary.statistic, degreesOfFreedom),
      degreesOfFreedom,
      ...this.extractSrmLatestPeriod(srmRows),
    };
  }

  private extractSrmLatestPeriod(
    srmRows: ContextualBanditSrmQueryResponseRows,
  ): Pick<ContextualBanditSrmResult, "latestPeriod"> {
    const numVariations =
      this.snapshotSettings?.variations.length ?? this.variationNames.length;
    const cellRows = srmRows.filter((r) => r.row_type === "cell");
    if (!cellRows.length) {
      return {};
    }

    const byLeaf = new Map<string, ContextualBanditSrmLeafBreakdown>();
    let banditVersion = "";
    for (const r of cellRows) {
      banditVersion = r.bandit_version || banditVersion;
      const variationIndex = Number(r.variation);
      if (
        !Number.isInteger(variationIndex) ||
        variationIndex < 0 ||
        variationIndex >= numVariations
      ) {
        continue;
      }
      let leaf = byLeaf.get(r.leaf_id);
      if (!leaf) {
        leaf = {
          leafId: r.leaf_id,
          observed: new Array(numVariations).fill(0),
          expected: new Array(numVariations).fill(0),
        };
        byLeaf.set(r.leaf_id, leaf);
      }
      leaf.observed[variationIndex] = r.observed;
      leaf.expected[variationIndex] = r.expected;
    }

    if (!byLeaf.size) {
      return {};
    }

    return {
      latestPeriod: {
        banditVersion,
        leaves: Array.from(byLeaf.values()),
      },
    };
  }

  async getLatestModel(): Promise<ContextualBanditSnapshotInterface> {
    const obj =
      await this.context.models.contextualBanditSnapshots.getBySnapshotIdInOrg(
        this.model.id,
      );
    if (!obj) {
      throw new Error(
        `Could not load contextual bandit snapshot: ${this.model.id}`,
      );
    }
    return obj;
  }

  async updateModel({
    status,
    queries,
    runStarted,
    result,
    error,
  }: {
    status: QueryStatus;
    queries: Queries;
    runStarted?: Date;
    result?: ContextualBanditQueryRunResult;
    error?: string;
  }): Promise<ContextualBanditSnapshotInterface> {
    const decisionQuerySucceeded =
      queries.find((q) => q.name === CONTEXTUAL_BANDIT_ROWS_QUERY_NAME)
        ?.status === "succeeded";
    const partialRunLostDecisionMetric =
      status === "partially-succeeded" && !decisionQuerySucceeded;
    const effectiveStatus: QueryStatus = partialRunLostDecisionMetric
      ? "failed"
      : status;
    const resolvedError =
      error ??
      (partialRunLostDecisionMetric
        ? "Contextual bandit decision-metric query failed; results were not published."
        : undefined);

    const updates: UpdateProps<ContextualBanditSnapshotInterface> = {
      queries,
      ...(runStarted ? { runStarted } : {}),
      ...(resolvedError !== undefined ? { error: resolvedError } : {}),
      status:
        effectiveStatus === "running"
          ? "running"
          : effectiveStatus === "failed"
            ? "error"
            : "success",
    };

    // The lightweight health summary written to the CB doc after the snapshot is
    // linked to its event. Deferred until after the snapshot update so the
    // durable `contextualBanditEventId` link is persisted first.
    let pendingAnalysisSummary: ContextualBanditAnalysisSummary | undefined;

    // A `partially-succeeded` status here means the weights were updated but a health query failed.
    if (
      (effectiveStatus === "succeeded" ||
        effectiveStatus === "partially-succeeded") &&
      result
    ) {
      updates.unknownVariations = result.unknownVariations ?? [];

      const latest = await this.getLatestModel();
      if (!latest.contextualBanditEventId) {
        const cbe = await persistContextualBanditEvent(
          this.context,
          this.model,
          result,
        );
        updates.contextualBanditEventId = cbe.id;
        updates.weightsWereUpdated = cbe.weightsWereUpdated;
        if (result.srm) {
          updates.srm = result.srm;
        }
        if (result.multipleExposures !== undefined) {
          updates.multipleExposures = result.multipleExposures;
        }
        if (result.traffic) {
          updates.traffic = result.traffic;
        }
      }

      // Similar to experiment `analysisSummary` pattern, persist a lightweight health
      // summary on the CB doc so list views can render the shared status without loading
      // the full snapshot. Skipped when the traffic query failed so a flaky run
      // keeps the previous run's summary instead of overwriting it with zeros.
      const traffic = result.traffic;
      const variationIds = this.snapshotSettings?.variations.map((v) => v.id);
      if (traffic && !traffic.error) {
        pendingAnalysisSummary = {
          snapshotId: this.model.id,
          health: {
            srm: result.srm?.pValue ?? null,
            totalUsers: traffic.overall.variationUnits.reduce(
              (sum, n) => sum + n,
              0,
            ),
            multipleExposures: result.multipleExposures ?? 0,
            variationIds,
          },
        };
      } else if (traffic?.error === "NO_ROWS_IN_UNIT_QUERY") {
        // No units means no balance or multiple-exposure signal, regardless of
        // what the separately-filtered SRM query returned.
        pendingAnalysisSummary = {
          snapshotId: this.model.id,
          health: {
            srm: null,
            totalUsers: 0,
            multipleExposures: 0,
            variationIds,
          },
        };
      }
    }

    // Persist the snapshot (including `contextualBanditEventId`) before writing the
    // health summary.
    await this.context.models.contextualBanditSnapshots.updateById(
      this.model.id,
      updates,
    );

    if (pendingAnalysisSummary) {
      await this.context.models.contextualBandits.patchAnalysisSummary(
        this.model.contextualBandit,
        pendingAnalysisSummary,
      );
    }

    return {
      ...this.model,
      ...updates,
    };
  }

  private async loadCbDoc(): Promise<ContextualBanditInterface> {
    if (this.cachedCb) return this.cachedCb;
    if (!this.snapshotSettings) {
      throw new Error(
        "ContextualBanditResultsQueryRunner: snapshotSettings missing in loadCbDoc",
      );
    }
    const cb = await this.context.models.contextualBandits.getById(
      this.snapshotSettings.contextualBanditId,
    );
    if (!cb) {
      throw new Error(
        `No CB doc for experiment ${this.snapshotSettings.experimentId}: ${this.snapshotSettings.contextualBanditId}`,
      );
    }
    this.cachedCb = cb;
    return cb;
  }

  private async getMetricMapCached(): Promise<
    Map<string, ExperimentMetricInterface>
  > {
    if (this.cachedMetricMap) return this.cachedMetricMap;
    this.cachedMetricMap = await getMetricMap(this.context);
    return this.cachedMetricMap;
  }
}
