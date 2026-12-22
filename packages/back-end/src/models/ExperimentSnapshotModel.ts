import type { Queries, QueryRunnerFailureCause } from "shared/types/query";
import mongoose, { FilterQuery } from "mongoose";
import omit from "lodash/omit";
import pick from "lodash/pick";
import isEqual from "lodash/isEqual";
import {
  snapshotSatisfiesBlock,
  blockHasFieldOfType,
  DashboardInterface,
} from "shared/enterprise";
import {
  findAnalysisComputeFailure,
  getSnapshotAnalysis,
  isString,
} from "shared/util";
import {
  fillLegacyPValueCorrection,
  getNewMetricsUpdate,
} from "shared/experiments";
import {
  SnapshotType,
  ExperimentSnapshotAnalysis,
  ExperimentSnapshotInterface,
  LegacyExperimentSnapshotInterface,
  ExperimentSnapshotSettings,
  SnapshotStatusSummary,
} from "shared/types/experiment-snapshot";
import {
  AnalysisKeyType,
  AnalysisMetaEntry,
  buildAnalysisKey,
} from "shared/snapshot-analysis-chunks";
import type { ExperimentSnapshotReportInterface } from "shared/types/report";
import { notifySnapshotUpdateFailure } from "back-end/src/services/experimentSnapshotNotifications";
import { logger } from "back-end/src/util/logger";
import { migrateSnapshot } from "back-end/src/util/migrations";
import { generateId } from "back-end/src/util/uuid";
import { promiseAllChunks } from "back-end/src/util/promise";
import { notifyExperimentChange } from "back-end/src/services/experimentNotifications";
import { updateExperimentAnalysisSummary } from "back-end/src/services/experiments";
import { updateExperimentTimeSeries } from "back-end/src/services/experimentTimeSeries";
import { runEagerExperimentAndUnitDimensionsAnalyses } from "back-end/src/services/experimentDimensionAnalyses";
import {
  ExperimentUpdateExecutionLogger,
  logExperimentUpdated,
  SnapshotConclusion,
} from "back-end/src/services/experimentUpdateExecutionLogger";
import { ReqContext } from "back-end/types/request";
import { ApiReqContext } from "back-end/types/api";
import { queriesSchema } from "./QueryModel";
import { Context } from "./BaseModel";
import { getExperimentById } from "./ExperimentModel";

const experimentSnapshotTrafficObject = {
  _id: false,
  name: String,
  srm: Number,
  variationUnits: [Number],
};

const banditResultObject = {
  _id: false,
  singleVariationResults: [
    {
      _id: false,
      users: Number,
      cr: Number,
      ci: [Number],
    },
  ],
  currentWeights: [Number],
  updatedWeights: [Number],
  srm: Number,
  bestArmProbabilities: [Number],
  additionalReward: Number,
  seed: Number,
  updateMessage: String,
  error: String,
  reweight: Boolean,
  weightsWereUpdated: Boolean,
};

const experimentSnapshotSchema = new mongoose.Schema({
  id: {
    type: String,
    unique: true,
  },
  organization: String,
  experiment: String,
  phase: Number,
  type: { type: String },
  triggeredBy: String,
  retryOf: String,
  report: String,
  runnerKind: String,
  updateScope: new mongoose.Schema(
    {
      kind: String,
      parentSnapshotId: String,
      queriedMetricIds: [String],
      updatesInARow: Number,
      base: new mongoose.Schema(
        {
          dateCreated: Date,
          runStarted: Date,
          cutoffDate: Date,
        },
        { _id: false },
      ),
    },
    { _id: false },
  ),
  dateCreated: Date,
  sourceSnapshotId: String,
  sourceSnapshotDateCreated: Date,
  sourceSnapshotEndDate: Date,
  runStarted: Date,
  manual: Boolean,
  query: String,
  queryLanguage: String,
  error: String,
  queries: queriesSchema,
  dimension: String,
  unknownVariations: [String],
  multipleExposures: Number,
  hasCorrectedStats: Boolean,
  status: String,
  settings: {},
  analyses: {},
  hasChunkedAnalyses: Boolean,
  chunkedAnalysesMeta: {
    type: Map,
    of: {
      _id: false,
      dimensions: [
        {
          _id: false,
          name: String,
          srm: Number,
          variationUsers: [Number],
        },
      ],
    },
  },
  results: [
    {
      _id: false,
      name: String,
      srm: Number,
      variations: [
        {
          _id: false,
          users: Number,
          metrics: {
            type: Map,
            of: {
              _id: false,
              value: Number,
              cr: Number,
              users: Number,
              denominator: Number,
              ci: [Number],
              uplift: {
                dist: String,
                mean: Number,
                stddev: Number,
              },
              stats: {
                users: Number,
                mean: Number,
                count: Number,
                stddev: Number,
                // Cluster experiments only: distinct sub-units behind the clusters
                sub_count: Number,
              },
              expected: Number,
              risk: [Number],
              buckets: [
                {
                  _id: false,
                  x: Number,
                  y: Number,
                },
              ],
              chanceToWin: Number,
              pValue: Number,
              supplementalResults: {},
            },
          },
        },
      ],
    },
  ],
  banditResult: banditResultObject,
  health: {
    _id: false,
    traffic: {
      _id: false,
      overall: experimentSnapshotTrafficObject,
      dimension: {
        type: Map,
        of: [experimentSnapshotTrafficObject],
      },
      error: String,
      multipleExposures: Number,
    },
    // Subdocuments: absent nested paths load as phantom objects that fail re-insert.
    clusterTraffic: new mongoose.Schema(
      {
        overall: experimentSnapshotTrafficObject,
        dimension: {
          type: Map,
          of: [experimentSnapshotTrafficObject],
        },
        error: String,
        multipleExposures: Number,
      },
      { _id: false },
    ),
    clusterUnits: new mongoose.Schema(
      {
        clusters: [
          {
            _id: false,
            id: String,
            variation: Number,
            units: Number,
            pct: Number,
          },
        ],
        error: String,
      },
      { _id: false },
    ),
    clusterAssignment: {
      _id: false,
      totalClusters: Number,
      mixedClusters: Number,
      error: String,
    },
    clusterSubUnitMapping: {
      _id: false,
      totalUnits: Number,
      multiClusterUnits: Number,
      error: String,
    },
    subUnitMultipleExposures: {
      _id: false,
      totalSubUnits: Number,
      multipleExposedSubUnits: Number,
      error: String,
    },
    power: {
      _id: false,
      type: { type: String },
      power: Number,
      isLowPowered: Boolean,
      additionalDaysNeeded: Number,
      metricVariationPowerResults: [
        {
          _id: false,
          metricId: String,
          variation: Number,
          errorMessage: String,
          power: Number,
          isLowPowered: Boolean,
          effectSize: Number,
          additionalDaysNeeded: Number,
        },
      ],
    },
    covariateImbalance: {
      _id: false,
      isImbalanced: Boolean,
      pValueThreshold: Number,
      numGoalMetrics: Number,
      numGoalMetricsImbalanced: Number,
      numGuardrailMetrics: Number,
      numGuardrailMetricsImbalanced: Number,
      numSecondaryMetrics: Number,
      numSecondaryMetricsImbalanced: Number,
      metricVariationCovariateImbalanceResults: [
        {
          _id: false,
          metricId: String,
          variation: Number,
          isImbalanced: Boolean,
          baselineSampleSize: Number,
          variationSampleSize: Number,
          baselineMean: Number,
          variationMean: Number,
          baselineStandardError: Number,
          variationStandardError: Number,
          pValue: Number,
          errorMessage: String,
        },
      ],
    },
  },
  hasRawQueries: Boolean,
  queryFilter: String,
  segment: String,
  activationMetric: String,
  skipPartialData: Boolean,
  statsEngine: String,
  regressionAdjustmentEnabled: Boolean,
  metricRegressionAdjustmentStatuses: [
    {
      _id: false,
      metric: String,
      regressionAdjustmentEnabled: Boolean,
      regressionAdjustmentDays: Number,
      reason: String,
    },
  ],
  sequentialTestingEnabled: Boolean,
  sequentialTestingTuningParameter: Number,
});
experimentSnapshotSchema.index({
  experiment: 1,
  dateCreated: -1,
});
// Backs the bulk-results export: organization + experiment equality, then
// status (bounded by both branches of the query's $or), then dateCreated for
// the window filter and the descending sort.
experimentSnapshotSchema.index({
  organization: 1,
  experiment: 1,
  status: 1,
  dateCreated: -1,
});
// Backs the cross-org stalled-snapshot reaper scan, which runs every minute.
experimentSnapshotSchema.index({
  status: 1,
  dateCreated: -1,
});

export type ExperimentSnapshotDocument = mongoose.Document &
  LegacyExperimentSnapshotInterface;

const ExperimentSnapshotModel =
  mongoose.model<LegacyExperimentSnapshotInterface>(
    "ExperimentSnapshot",
    experimentSnapshotSchema,
  );

const toInterface = (
  doc: ExperimentSnapshotDocument,
): ExperimentSnapshotInterface =>
  migrateSnapshot(
    omit(doc.toJSON<ExperimentSnapshotDocument>(), ["__v", "_id"]),
  );

async function prepareSnapshotForAnalysisWrite({
  organization,
  id,
  doc,
}: {
  organization: string;
  id: string;
  doc: ExperimentSnapshotDocument;
}): Promise<ExperimentSnapshotInterface> {
  const legacySnapshot = omit(doc.toJSON<ExperimentSnapshotDocument>(), [
    "__v",
    "_id",
  ]) as LegacyExperimentSnapshotInterface;
  // `migrateSnapshot` adds missing analysisKeys by mutating the analysis
  // objects, so capture the raw on-disk legacy state before calling it.
  const keylessAnalysisPositions = getKeylessAnalysisPositions(
    legacySnapshot.analyses,
  );
  const legacyChunkedAnalysesMeta = getLegacyChunkedAnalysesMeta(
    legacySnapshot.chunkedAnalysesMeta,
  );
  const snapshot = migrateSnapshot(legacySnapshot);

  await persistLegacyAnalysisMigration({
    organization,
    id,
    snapshot,
    legacyChunkedAnalysesMeta,
    keylessAnalysisPositions,
  });

  return snapshot;
}

function getAnalysisIndexBySettings(
  analyses: ExperimentSnapshotAnalysis[],
  settings: ExperimentSnapshotAnalysis["settings"],
) {
  return analyses.findIndex((analysis) => isEqual(analysis.settings, settings));
}

async function populateSnapshotAnalyses(
  context: Context,
  snapshot: ExperimentSnapshotInterface,
  metricIds?: string[],
): Promise<ExperimentSnapshotInterface>;
async function populateSnapshotAnalyses(
  context: Context,
  snapshots: ExperimentSnapshotInterface[],
  metricIds?: string[],
): Promise<ExperimentSnapshotInterface[]>;
async function populateSnapshotAnalyses(
  context: Context,
  snapshotOrSnapshots:
    | ExperimentSnapshotInterface
    | ExperimentSnapshotInterface[],
  metricIds?: string[],
): Promise<ExperimentSnapshotInterface | ExperimentSnapshotInterface[]> {
  const snapshots = Array.isArray(snapshotOrSnapshots)
    ? snapshotOrSnapshots
    : [snapshotOrSnapshots];

  await context.models.experimentSnapshotAnalysisChunks.populateChunkedAnalyses(
    snapshots,
    metricIds,
  );
  const pValueCorrection = context.org.settings?.pValueCorrection ?? null;
  snapshots.forEach((snapshot) =>
    fillLegacyPValueCorrection({
      snapshot,
      pValueCorrection,
      hydratedMetricIds: metricIds,
    }),
  );
  return snapshotOrSnapshots;
}

async function chunkAndStripAnalyses({
  context,
  snapshotId,
  experimentId,
  analyses,
  settings,
}: {
  context: Context;
  snapshotId: string;
  experimentId: string;
  analyses: ExperimentSnapshotAnalysis[];
  settings: ExperimentSnapshotSettings;
}): Promise<{
  strippedAnalyses: ExperimentSnapshotAnalysis[];
  hasChunkedAnalyses: true;
  chunkedAnalysesMeta: Record<AnalysisKeyType, AnalysisMetaEntry>;
  metricIds: string[];
} | null> {
  const hasResults = analyses.some((a) => a.results?.length > 0);
  if (!hasResults) return null;

  const chunkWrite =
    await context.models.experimentSnapshotAnalysisChunks.writeAnalyses({
      snapshotId,
      experimentId,
      analyses,
      settings,
      scope: "all",
    });

  return {
    strippedAnalyses: analyses.map((a) => ({ ...a, results: [] })),
    hasChunkedAnalyses: true,
    chunkedAnalysesMeta: chunkWrite.chunkedAnalysesMeta,
    metricIds: chunkWrite.metricIds,
  };
}

export async function updateSnapshotsOnPhaseDelete(
  context: Context,
  experiment: string,
  phase: number,
) {
  const organization = context.org.id;

  // Delete associated chunks for snapshots being deleted. We avoid filtering
  // by `hasChunkedAnalyses` because single-analysis writers can race and leave
  // the on-disk flag stale-false while chunks still exist (see
  // `buildMetaOpsForAnalysisWrite`). `deleteBySnapshotIds` is a no-op for
  // snapshots without chunks, so enumerating all phase snapshots is safe.
  const snapshotsToDelete = await ExperimentSnapshotModel.find({
    organization,
    experiment,
    phase,
  }).select({ id: 1 });
  if (snapshotsToDelete.length) {
    await context.models.experimentSnapshotAnalysisChunks.deleteBySnapshotIds(
      snapshotsToDelete.map((s) => s.id),
    );
  }

  // Delete all snapshots for the phase
  await ExperimentSnapshotModel.deleteMany({
    organization,
    experiment,
    phase,
  });

  // Decrement the phase index for all later phases
  await ExperimentSnapshotModel.updateMany(
    {
      organization,
      experiment,
      phase: {
        $gt: phase,
      },
    },
    {
      $inc: {
        phase: -1,
      },
    },
  );
}

type SnapshotWriteArgs = {
  context: Context;
  id: string;
  updates: Partial<ExperimentSnapshotInterface>;
  failureCause?: QueryRunnerFailureCause;
  // Who ends the snapshot if this update moves it out of "running"; null for
  // updates that never change its status.
  conclusion: SnapshotConclusion | null;
  experimentUpdateExecutionLogger?: ExperimentUpdateExecutionLogger | null;
};

async function writeSnapshot({
  context,
  id,
  updates,
  failureCause,
  conclusion,
  experimentUpdateExecutionLogger,
  requireRunning,
}: SnapshotWriteArgs & { requireRunning: boolean }): Promise<boolean> {
  const organization = context.org.id;

  const existingSnapshotModel = await ExperimentSnapshotModel.findOne({
    organization,
    id,
  });
  if (!existingSnapshotModel) {
    if (requireRunning) return false;
    throw "Cannot update snapshot that does not exist.";
  }

  const existingInterface = toInterface(existingSnapshotModel);
  let experimentSnapshot: ExperimentSnapshotInterface = {
    ...existingInterface,
    ...updates,
  };
  const hasAnalysisUpdates = updates.analyses !== undefined;

  experimentUpdateExecutionLogger?.startPhase("persistSnapshot");

  let currentExperimentModel: Awaited<ReturnType<typeof getExperimentById>> =
    null;
  let updatedExperimentModel: Awaited<
    ReturnType<typeof updateExperimentAnalysisSummary>
  > | null = null;
  let shouldRunEagerDimensionAnalyses = false;
  let superseded = false;

  try {
    const updatesForDb: Partial<ExperimentSnapshotInterface> = { ...updates };
    let deleteExistingChunksAfterUpdate = false;
    let chunkResult: Awaited<ReturnType<typeof chunkAndStripAnalyses>> = null;

    // Normalize analysis keys up front: preserve keys by settings-match against
    // the existing on-disk analyses so in-place updates stay on the same
    // sub-path, mint fresh ones for analyses that don't match.
    const normalizedAnalyses = updates.analyses
      ? updates.analyses.map((analysis) => {
          const resolvedKey = resolveAnalysisKey(
            existingInterface.analyses,
            analysis,
          );
          return analysis.analysisKey === resolvedKey
            ? analysis
            : { ...analysis, analysisKey: resolvedKey };
        })
      : undefined;

    // If analyses have results, chunk them into separate documents
    if (normalizedAnalyses) {
      chunkResult = await chunkAndStripAnalyses({
        context,
        snapshotId: id,
        experimentId: experimentSnapshot.experiment,
        analyses: normalizedAnalyses,
        settings: experimentSnapshot.settings,
      });
    }

    if (chunkResult && normalizedAnalyses) {
      deleteExistingChunksAfterUpdate = chunkResult.metricIds.length === 0;
      // Clear results from the main document while keeping the logical snapshot
      // populated for post-success side effects below.
      updatesForDb.analyses = chunkResult.strippedAnalyses;
      updatesForDb.hasChunkedAnalyses = chunkResult.hasChunkedAnalyses;
      updatesForDb.chunkedAnalysesMeta = chunkResult.chunkedAnalysesMeta;
      experimentSnapshot = {
        ...experimentSnapshot,
        analyses: normalizedAnalyses,
        hasChunkedAnalyses: chunkResult.hasChunkedAnalyses,
        chunkedAnalysesMeta: chunkResult.chunkedAnalysesMeta,
      };
    } else if (normalizedAnalyses) {
      deleteExistingChunksAfterUpdate = true;
      updatesForDb.analyses = normalizedAnalyses;
      updatesForDb.hasChunkedAnalyses = false;
      updatesForDb.chunkedAnalysesMeta = {};
      experimentSnapshot = {
        ...experimentSnapshot,
        analyses: normalizedAnalyses,
        hasChunkedAnalyses: false,
        chunkedAnalysesMeta: {},
      };
    }

    const applied = await ExperimentSnapshotModel.updateOne(
      {
        organization,
        id,
        ...(requireRunning ? { status: "running" } : {}),
      },
      {
        $set: updatesForDb,
      },
    );
    if (requireRunning && applied.matchedCount === 0) {
      if (chunkResult) {
        const current = await ExperimentSnapshotModel.findOne(
          { organization, id },
          { hasChunkedAnalyses: 1 },
        ).lean<Pick<
          ExperimentSnapshotInterface,
          "hasChunkedAnalyses"
        > | null>();
        if (!current?.hasChunkedAnalyses) {
          await context.models.experimentSnapshotAnalysisChunks.deleteBySnapshotId(
            id,
          );
        }
      }
      return false;
    }

    if (deleteExistingChunksAfterUpdate) {
      await context.models.experimentSnapshotAnalysisChunks.deleteBySnapshotId(
        id,
      );
    }

    if (experimentSnapshot.hasChunkedAnalyses && !chunkResult) {
      await populateSnapshotAnalyses(context, experimentSnapshot);
    }

    if (
      (experimentSnapshot.status === "error" &&
        existingInterface.status !== "error") ||
      (hasAnalysisUpdates && experimentSnapshot.status === "success")
    ) {
      await notifySnapshotUpdateFailure({
        context,
        snapshot: experimentSnapshot,
        failureCause,
      });
    }

    const newMetricsUpdate = getNewMetricsUpdate(experimentSnapshot);
    superseded =
      !!newMetricsUpdate &&
      experimentSnapshot.status === "success" &&
      !(await isParentStillLatestOverall(
        context,
        experimentSnapshot,
        newMetricsUpdate.parentSnapshotId,
      ));

    const shouldUpdateExperimentAnalysisSummary =
      experimentSnapshot.type === "standard" &&
      experimentSnapshot.status === "success" &&
      findAnalysisComputeFailure(getSnapshotAnalysis(experimentSnapshot)) ===
        null &&
      !superseded;

    shouldRunEagerDimensionAnalyses =
      shouldUpdateExperimentAnalysisSummary && hasAnalysisUpdates;

    if (shouldUpdateExperimentAnalysisSummary) {
      currentExperimentModel = await getExperimentById(
        context,
        experimentSnapshot.experiment,
      );

      const isLatestPhase = currentExperimentModel
        ? experimentSnapshot.phase === currentExperimentModel.phases.length - 1
        : false;

      if (currentExperimentModel && isLatestPhase) {
        updatedExperimentModel = await updateExperimentAnalysisSummary({
          context,
          experiment: currentExperimentModel,
          experimentSnapshot,
        });
      }
    }
  } finally {
    experimentUpdateExecutionLogger?.endPhase("persistSnapshot");
  }

  if (updatedExperimentModel && currentExperimentModel) {
    experimentUpdateExecutionLogger?.startPhase("propagateSnapshot");
    try {
      const notificationsTriggered = await notifyExperimentChange({
        context,
        experiment: updatedExperimentModel,
        snapshot: experimentSnapshot,
        previousAnalysisSummary: currentExperimentModel.analysisSummary,
      });

      try {
        await updateExperimentTimeSeries({
          context,
          experiment: updatedExperimentModel,
          previousAnalysisSummary: currentExperimentModel.analysisSummary,
          experimentSnapshot,
          notificationsTriggered,
        });
      } catch (error) {
        logger.error(
          {
            err: error,
            experimentId: currentExperimentModel.id,
            snapshotId: experimentSnapshot.id,
          },
          "Unable to update experiment time series",
        );
      }

      if (shouldRunEagerDimensionAnalyses) {
        runEagerExperimentAndUnitDimensionsAnalyses({
          context,
          experiment: updatedExperimentModel,
          experimentSnapshot,
        }).catch((error) => {
          logger.error(
            {
              err: error,
              experimentId: currentExperimentModel.id,
              snapshotId: experimentSnapshot.id,
            },
            "Unexpected unhandled rejection from runEagerPrecomputedDimensionAnalyses",
          );
        });
      }
    } finally {
      experimentUpdateExecutionLogger?.endPhase("propagateSnapshot");
    }
  }

  if (
    experimentSnapshot.status !== "running" &&
    experimentSnapshot.status !== "queued" &&
    experimentSnapshot.status !== existingInterface.status
  ) {
    if (conclusion) {
      logExperimentUpdated(context, {
        snapshot: experimentSnapshot,
        snapshotStatus: experimentSnapshot.status,
        conclusion,
        executionLogger: experimentUpdateExecutionLogger ?? null,
      });
    } else {
      logger.warn(
        `Snapshot ${id} moved to "${experimentSnapshot.status}" by an update that passed no conclusion`,
      );
    }
  }

  const updateDashboardWithSnapshot = async (dashboard: DashboardInterface) => {
    let updatedBlock = false;
    const blocks = dashboard.blocks.map((block) => {
      if (
        !blockHasFieldOfType(block, "snapshotId", isString) ||
        !snapshotSatisfiesBlock(experimentSnapshot, block)
      )
        return block;
      updatedBlock = true;
      return { ...block, snapshotId: experimentSnapshot.id };
    });
    if (updatedBlock) {
      await context.models.dashboards.dangerousUpdateBypassPermission(
        dashboard,
        {
          blocks,
        },
      );
    }
  };

  if (
    experimentSnapshot.status === "success" &&
    !superseded &&
    // Only use main snapshots or those triggered automatically for dashboards
    experimentSnapshot.triggeredBy !== "manual-dashboard" &&
    (experimentSnapshot.triggeredBy === "update-dashboards" ||
      experimentSnapshot.type === "standard")
  ) {
    const dashboards = await context.models.dashboards.findByExperiment(
      experimentSnapshot.experiment,
      { enableAutoUpdates: true },
    );
    for (const dashboard of dashboards) {
      await updateDashboardWithSnapshot(dashboard);
    }
  }

  return true;
}

export async function updateSnapshot(args: SnapshotWriteArgs): Promise<void> {
  await writeSnapshot({ ...args, requireRunning: false });
}

export async function finalizeSnapshotIfRunning(
  args: SnapshotWriteArgs,
): Promise<boolean> {
  return writeSnapshot({ ...args, requireRunning: true });
}

export type AddOrUpdateSnapshotAnalysisParams = {
  context: Context;
  id: string;
  analysis: ExperimentSnapshotAnalysis;
};

export async function addOrUpdateSnapshotAnalysis(
  params: AddOrUpdateSnapshotAnalysisParams,
) {
  const { context, id, analysis } = params;
  const organization = context.org.id;

  // Read the existing snapshot so we can resolve analysisKey deterministically:
  // match by settings to keep in-place updates on the same sub-path, otherwise
  // use the caller's key (or mint one if missing) for the push.
  const existing = await ExperimentSnapshotModel.findOne({ organization, id });
  if (!existing) {
    throw "Cannot update snapshot analysis that does not exist.";
  }
  const existingInterface = await prepareSnapshotForAnalysisWrite({
    organization,
    id,
    doc: existing,
  });

  const existingIndex = getAnalysisIndexBySettings(
    existingInterface.analyses,
    analysis.settings,
  );
  const analysisKey =
    existingIndex !== -1
      ? existingInterface.analyses[existingIndex].analysisKey
      : analysis.analysisKey || buildAnalysisKey();
  const keyedAnalysis: ExperimentSnapshotAnalysis = {
    ...analysis,
    analysisKey,
  };

  // Write the analysis's chunk sub-path atomically. Scoped to
  // `data.<analysisKey>` so concurrent writers for other analyses never
  // contend on the same MongoDB field.
  const hasResults = keyedAnalysis.results.length > 0;
  const { metaEntry } =
    await context.models.experimentSnapshotAnalysisChunks.upsertAnalysis({
      snapshotId: id,
      experimentId: existingInterface.experiment,
      analysis: keyedAnalysis,
      settings: existingInterface.settings,
    });

  // Stripped copy of the analysis (results live in chunk docs once written).
  const strippedAnalysis: ExperimentSnapshotAnalysis = hasResults
    ? { ...keyedAnalysis, results: [] }
    : keyedAnalysis;

  // Decide whether resetting this analysis to empty should also flip the
  // top-level `hasChunkedAnalyses` flag off. Safe when no other analysis has
  // chunks on disk (per `existingInterface`). Benign race: a concurrent
  // populating writer re-sets the flag to true on their write. The meta wipe
  // is always scoped to `analysisKey` so concurrent writers for other keys
  // never lose their meta entry.
  const clearAllMeta =
    !hasResults && isLastPopulatedAnalysis(existingInterface, analysisKey);

  if (existingIndex === -1) {
    // New analysis: atomic $push guarded by $ne on settings (existing idiom)
    // to prevent double-inserts when two writers race on the same settings.
    const { setOps, unsetOps } = buildMetaOpsForAnalysisWrite({
      analysisKey,
      metaEntry,
      hasResults,
      clearAllMeta,
    });
    const updateDoc: Record<string, unknown> = {
      $push: { analyses: strippedAnalysis },
      $set: setOps,
    };
    if (Object.keys(unsetOps).length) updateDoc.$unset = unsetOps;
    const pushRes = await ExperimentSnapshotModel.updateOne(
      {
        organization,
        id,
        "analyses.settings": { $ne: keyedAnalysis.settings },
      },
      updateDoc,
    );
    if (pushRes.matchedCount === 0) {
      // A concurrent writer inserted the same-settings analysis first and
      // won the $push. `upsertAnalysis` already wrote our minted
      // `data.<analysisKey>` sub-path into every metric chunk, and those
      // would orphan forever (the winning writer owns a different key that
      // no one ever migrates to ours). Clean them up before delegating.
      await context.models.experimentSnapshotAnalysisChunks.removeAnalysisChunks(
        id,
        analysisKey,
      );
      await updateSnapshotAnalysis({ context, id, analysis });
    }
    return;
  }

  // Existing analysis: positional $set on the matched settings (existing
  // idiom) keeps the analysis doc aligned with its pre-existing position.
  const { setOps, unsetOps } = buildMetaOpsForAnalysisWrite({
    analysisKey,
    metaEntry,
    hasResults,
    clearAllMeta,
  });
  const updateDoc: Record<string, unknown> = {
    $set: { "analyses.$": strippedAnalysis, ...setOps },
  };
  if (Object.keys(unsetOps).length) updateDoc.$unset = unsetOps;
  await ExperimentSnapshotModel.updateOne(
    {
      organization,
      id,
      "analyses.settings": keyedAnalysis.settings,
    },
    updateDoc,
  );
}

export async function addOrUpdateSnapshotMultipleAnalysis({
  context,
  id,
  analyses,
}: {
  context: Context;
  id: string;
  analyses: ExperimentSnapshotAnalysis[];
}) {
  for (const analysis of analyses) {
    await addOrUpdateSnapshotAnalysis({
      context,
      id,
      analysis,
    });
  }
}

export async function updateSnapshotAnalysis({
  context,
  id,
  analysis,
}: {
  context: Context;
  id: string;
  analysis: ExperimentSnapshotAnalysis;
}) {
  const organization = context.org.id;

  const existing = await ExperimentSnapshotModel.findOne({ organization, id });
  if (!existing) return;
  const existingInterface = await prepareSnapshotForAnalysisWrite({
    organization,
    id,
    doc: existing,
  });

  const existingIndex = getAnalysisIndexBySettings(
    existingInterface.analyses,
    analysis.settings,
  );
  if (existingIndex === -1) return;

  const analysisKey = existingInterface.analyses[existingIndex].analysisKey;
  const keyedAnalysis: ExperimentSnapshotAnalysis = {
    ...analysis,
    analysisKey,
  };

  const hasResults = keyedAnalysis.results.length > 0;
  const { metaEntry } =
    await context.models.experimentSnapshotAnalysisChunks.upsertAnalysis({
      snapshotId: id,
      experimentId: existingInterface.experiment,
      analysis: keyedAnalysis,
      settings: existingInterface.settings,
    });

  const strippedAnalysis: ExperimentSnapshotAnalysis = hasResults
    ? { ...keyedAnalysis, results: [] }
    : keyedAnalysis;

  const clearAllMeta =
    !hasResults && isLastPopulatedAnalysis(existingInterface, analysisKey);
  const { setOps, unsetOps } = buildMetaOpsForAnalysisWrite({
    analysisKey,
    metaEntry,
    hasResults,
    clearAllMeta,
  });
  const updateDoc: Record<string, unknown> = {
    $set: { "analyses.$": strippedAnalysis, ...setOps },
  };
  if (Object.keys(unsetOps).length) updateDoc.$unset = unsetOps;

  await ExperimentSnapshotModel.updateOne(
    {
      organization,
      id,
      "analyses.settings": keyedAnalysis.settings,
    },
    updateDoc,
  );

  // Not notifying on new analysis because new analyses in an existing snapshot
  // are akin to ad-hoc snapshots
}

export async function deleteSnapshotById(context: Context, id: string) {
  await context.models.experimentSnapshotAnalysisChunks.deleteBySnapshotId(id);
  await context.models.dimensionFindings.deleteBySnapshotIds([id]);
  await ExperimentSnapshotModel.deleteOne({
    organization: context.org.id,
    id,
  });
}

export async function deleteSnapshotIfRunning(
  context: Context,
  id: string,
  conclusion: SnapshotConclusion,
): Promise<boolean> {
  const deleted = await ExperimentSnapshotModel.findOneAndDelete({
    organization: context.org.id,
    id,
    status: "running",
  });
  if (!deleted) return false;
  await context.models.experimentSnapshotAnalysisChunks.deleteBySnapshotId(id);
  await context.models.dimensionFindings.deleteBySnapshotIds([id]);
  logExperimentUpdated(context, {
    snapshot: toInterface(deleted),
    snapshotStatus: "deleted",
    conclusion,
    executionLogger: null,
  });
  return true;
}

export async function deleteAllSnapshotsForExperiment(
  context: Context,
  experimentId: string,
) {
  const snapshots = await ExperimentSnapshotModel.find({
    organization: context.org.id,
    experiment: experimentId,
  }).select({ id: 1 });
  if (snapshots.length) {
    await context.models.experimentSnapshotAnalysisChunks.deleteBySnapshotIds(
      snapshots.map((s) => s.id),
    );
    await context.models.dimensionFindings.deleteBySnapshotIds(
      snapshots.map((s) => s.id),
    );
  }
  await ExperimentSnapshotModel.deleteMany({
    organization: context.org.id,
    experiment: experimentId,
  });
}

export async function getSnapshotStatusById(
  context: Context,
  id: string,
): Promise<ExperimentSnapshotInterface["status"] | null> {
  if (id && typeof id !== "string") return null;
  const doc = await ExperimentSnapshotModel.findOne(
    { organization: context.org.id, id },
    { status: 1 },
  ).lean<Pick<ExperimentSnapshotInterface, "status"> | null>();
  return doc?.status ?? null;
}

// The two fields that place a snapshot, without hydrating its analyses.
export type SnapshotSummary = Pick<
  ExperimentSnapshotInterface,
  "experiment" | "phase"
> & {
  // Already expanded from any metric groups, unlike the experiment's own lists.
  settings: Pick<
    ExperimentSnapshotSettings,
    "goalMetrics" | "guardrailMetrics"
  >;
};

export async function getSnapshotSummaryById(
  context: Context,
  id: string,
): Promise<SnapshotSummary | null> {
  if (id && typeof id !== "string") return null;
  const doc = await ExperimentSnapshotModel.findOne(
    { organization: context.org.id, id },
    {
      experiment: 1,
      phase: 1,
      "settings.goalMetrics": 1,
      "settings.guardrailMetrics": 1,
    },
  ).lean<Partial<ExperimentSnapshotInterface> | null>();
  if (!doc) return null;
  return {
    experiment: doc.experiment ?? "",
    phase: doc.phase ?? 0,
    settings: {
      goalMetrics: doc.settings?.goalMetrics ?? [],
      guardrailMetrics: doc.settings?.guardrailMetrics ?? [],
    },
  };
}

export async function findSnapshotById(
  context: Context,
  id: string,
): Promise<ExperimentSnapshotInterface | null> {
  if (id && typeof id !== "string") return null;
  const doc = await ExperimentSnapshotModel.findOne({
    organization: context.org.id,
    id,
  });
  if (!doc) return null;
  const snapshot = toInterface(doc);
  return populateSnapshotAnalyses(context, snapshot);
}

export async function findSnapshotsByIds(
  context: ReqContext | ApiReqContext,
  ids: string[],
): Promise<ExperimentSnapshotInterface[]> {
  const docs = await ExperimentSnapshotModel.find({
    organization: context.org.id,
    id: { $in: ids },
  });
  const snapshots = docs.map(toInterface);
  return populateSnapshotAnalyses(context, snapshots);
}

export async function findSnapshotsByExperiment(
  context: ReqContext | ApiReqContext,
  {
    experiment,
    dateStart,
    dateEnd,
    phase,
    type,
    limit,
    offset,
  }: {
    experiment: string;
    dateStart: Date;
    dateEnd: Date;
    phase?: number;
    type?: SnapshotType;
    limit: number;
    offset: number;
  },
): Promise<{ snapshots: ExperimentSnapshotInterface[]; total: number }> {
  const query: FilterQuery<ExperimentSnapshotDocument> = {
    organization: context.org.id,
    experiment,
    dateCreated: { $gte: dateStart, $lte: dateEnd },
    // `status` is derived at read time by migrateSnapshot, so snapshots
    // written before the field existed need the legacy results check too.
    // Both branches pin `status` so the index below can bound them; without
    // that, `status` stops being an equality match and the dateCreated range
    // and sort fall out of the index.
    $or: [
      { status: "success" },
      {
        status: { $exists: false },
        results: { $exists: true, $type: "array", $ne: [] },
      },
    ],
  };
  if (phase !== undefined) {
    query.phase = phase;
  }
  // Only filter by type when requested; by default include every type
  // (standard, exploratory, and report) since this endpoint dumps all runs.
  if (type === "standard") {
    // `type` was added in Oct 2024 and never backfilled; the serializer reads
    // a missing type as "standard", so the filter has to match that.
    query.type = { $in: ["standard", null] };
  } else if (type) {
    query.type = type;
  }

  const total = await ExperimentSnapshotModel.countDocuments(query);

  // Paginate over snapshots at the DB level (backed by the
  // { organization, experiment, status, dateCreated } index) since hydrating
  // chunked analyses per snapshot is expensive.
  const docs = await ExperimentSnapshotModel.find(query, null, {
    sort: { dateCreated: -1 },
    skip: offset,
    limit,
  }).exec();

  const snapshots = await populateSnapshotAnalyses(
    context,
    docs.map(toInterface),
  );

  return { snapshots, total };
}

export async function findRunningSnapshotsByQueryId(ids: string[]) {
  // Only look for matches in the past 24 hours to make the query more efficient
  // Older snapshots should not still be running anyway
  const earliestDate = new Date();
  earliestDate.setDate(earliestDate.getDate() - 1);

  const docs = await ExperimentSnapshotModel.find({
    status: "running",
    dateCreated: { $gt: earliestDate },
    queries: { $elemMatch: { query: { $in: ids }, status: "running" } },
  });

  return docs.map((doc) => toInterface(doc));
}

export async function errorSnapshotIfStillRunning(
  context: Context,
  id: string,
  updates: Partial<ExperimentSnapshotInterface>,
  failureCause: QueryRunnerFailureCause,
  conclusion: SnapshotConclusion,
  // A runner ending its own snapshot passes its logger so the line keeps the
  // plan and timings.
  executionLogger: ExperimentUpdateExecutionLogger | null = null,
): Promise<boolean> {
  const updated = await ExperimentSnapshotModel.findOneAndUpdate(
    {
      organization: context.org.id,
      id,
      status: "running",
    },
    { $set: { ...updates, status: "error" } },
    { new: true },
  );
  if (!updated) return false;
  const snapshot = toInterface(updated);
  logExperimentUpdated(context, {
    snapshot,
    snapshotStatus: "error",
    conclusion,
    executionLogger,
  });
  await notifySnapshotUpdateFailure({ context, snapshot, failureCause });
  return true;
}

/** Claims a queued snapshot for a run. Null when it is no longer queued. */
export async function startQueuedSnapshot(
  context: Context,
  id: string,
): Promise<ExperimentSnapshotInterface | null> {
  const now = new Date();
  const updated = await ExperimentSnapshotModel.findOneAndUpdate(
    { organization: context.org.id, id, status: "queued" },
    // dateCreated moves so the stalled-snapshot reaper times the run, not the wait.
    // Changing this requires substantial changes to the collection indices and
    // the reapers
    { $set: { status: "running", runStarted: now, dateCreated: now } },
    { new: true },
  );
  return updated ? toInterface(updated) : null;
}

export async function errorQueuedSnapshot(
  context: Context,
  id: string,
  error: string,
): Promise<boolean> {
  const updated = await ExperimentSnapshotModel.findOneAndUpdate(
    { organization: context.org.id, id, status: "queued" },
    { $set: { status: "error", error } },
    { new: true },
  );
  if (!updated) return false;
  logExperimentUpdated(context, {
    snapshot: toInterface(updated),
    snapshotStatus: "error",
    conclusion: { concludedBy: "dag" },
    executionLogger: null,
  });
  return true;
}

/** Queued snapshots have no results, so there are no analysis chunks to clean up. */
export async function deleteQueuedSnapshots(
  context: Context,
  filter: { ids: string[] } | { experiment: string; phase: number },
): Promise<void> {
  await ExperimentSnapshotModel.deleteMany({
    organization: context.org.id,
    status: "queued",
    ...("ids" in filter
      ? { id: { $in: filter.ids } }
      : { experiment: filter.experiment, phase: filter.phase }),
  });
}

/** Cross-tenant delete for the DAG job's sweep. */
export async function dangerousDeleteQueuedSnapshotsByIds(
  ids: string[],
): Promise<void> {
  await ExperimentSnapshotModel.deleteMany({
    id: { $in: ids },
    status: "queued",
  });
}

export async function findQueuedSnapshotId(
  context: Context,
  {
    experiment,
    phase,
    dimension,
  }: { experiment: string; phase: number; dimension: string },
): Promise<string | null> {
  const found = await ExperimentSnapshotModel.findOne(
    {
      organization: context.org.id,
      experiment,
      phase,
      dimension,
      status: "queued",
    },
    { id: 1 },
  );
  return found?.id ?? null;
}

// What a retry does with each field of the failed snapshot. A field added
// without a rule fails to compile, and only "keep" fields are carried over.
const RETRY_FIELD_RULES: Record<
  keyof ExperimentSnapshotInterface,
  "keep" | "reset"
> = {
  id: "reset",
  organization: "keep",
  experiment: "keep",
  phase: "keep",
  dimension: "keep",
  error: "reset",
  dateCreated: "reset",
  sourceSnapshotId: "keep",
  sourceSnapshotDateCreated: "keep",
  sourceSnapshotEndDate: "keep",
  runStarted: "reset",
  status: "reset",
  settings: "keep",
  type: "keep",
  triggeredBy: "keep",
  retryOf: "reset",
  report: "keep",
  runnerKind: "keep",
  updateScope: "keep",
  queries: "reset",
  unknownVariations: "reset",
  multipleExposures: "reset",
  analyses: "reset",
  hasChunkedAnalyses: "reset",
  chunkedAnalysesMeta: "reset",
  banditResult: "reset",
  health: "reset",
};

const RETRY_KEPT_FIELDS = (
  Object.keys(RETRY_FIELD_RULES) as (keyof ExperimentSnapshotInterface)[]
).filter((field) => RETRY_FIELD_RULES[field] === "keep");

/** A new queued attempt, under a new ID, of a failed snapshot's plan. */
export function cloneSnapshotAsQueued(
  failed: ExperimentSnapshotInterface,
): ExperimentSnapshotInterface {
  const now = new Date();
  return {
    ...pick(failed, RETRY_KEPT_FIELDS),
    retryOf: failed.id,
    id: generateId("snp_"),
    status: "queued",
    runStarted: null,
    dateCreated: now,
    error: "",
    queries: [],
    unknownVariations: [],
    multipleExposures: 0,
    analyses: failed.analyses.map((analysis) => ({
      ...omit(analysis, "error"),
      dateCreated: now,
      status: "running",
      results: [],
    })),
  };
}

export type SnapshotRunStatus = {
  id: string;
  status: ExperimentSnapshotInterface["status"];
  error: string | null;
  dateCreated: Date | null;
  runStarted: Date | null;
  queryCount: number;
};

/** Run status of snapshots from any organization, without their results. */
export async function dangerousFindSnapshotStatusesByIds(
  ids: string[],
): Promise<SnapshotRunStatus[]> {
  if (!ids.length) return [];
  const docs = await ExperimentSnapshotModel.find(
    { id: { $in: ids } },
    {
      id: 1,
      status: 1,
      error: 1,
      dateCreated: 1,
      runStarted: 1,
      "queries.name": 1,
    },
  )
    .lean<Partial<ExperimentSnapshotInterface>[]>()
    .exec();
  return docs.map((doc) => ({
    id: doc.id ?? "",
    status: doc.status ?? "running",
    error: doc.error || null,
    dateCreated: doc.dateCreated ?? null,
    runStarted: doc.runStarted ?? null,
    queryCount: doc.queries?.length ?? 0,
  }));
}

/** Rewrites only the pointers of a concluded snapshot; status, error and results are left alone. */
export async function reconcileSnapshotQueryPointers(
  context: Context,
  id: string,
  queries: Queries,
): Promise<boolean> {
  const { modifiedCount } = await ExperimentSnapshotModel.updateOne(
    {
      organization: context.org.id,
      id,
      status: { $in: ["success", "error"] },
    },
    { $set: { queries } },
  );
  return modifiedCount > 0;
}

/** Newest successful snapshot a report owns. `experiment` is in the filter so the experiment indexes serve it. */
export async function findLatestSuccessfulReportSnapshotId(
  context: Context,
  report: Pick<ExperimentSnapshotReportInterface, "id" | "experimentId">,
): Promise<string | null> {
  const doc = await ExperimentSnapshotModel.findOne(
    {
      organization: context.org.id,
      report: report.id,
      ...(report.experimentId ? { experiment: report.experimentId } : {}),
      status: "success",
    },
    { id: 1 },
    { sort: { dateCreated: -1 } },
  )
    .lean<{ id: string }>()
    .exec();
  return doc?.id ?? null;
}

const latestSuccessfulOverallQuery = (
  context: Context,
  experiment: string,
  phase: number,
): FilterQuery<ExperimentSnapshotDocument> => ({
  organization: context.org.id,
  experiment,
  phase,
  dimension: null,
  type: "standard",
  status: "success",
});

/** Analysis end date of a phase's newest successful Overall snapshot, read without its analyses. */
export async function findLatestSuccessfulSnapshotEndDate(
  context: Context,
  { experiment, phase }: { experiment: string; phase: number },
): Promise<Date | null> {
  const doc = await ExperimentSnapshotModel.findOne(
    latestSuccessfulOverallQuery(context, experiment, phase),
    { "settings.endDate": 1 },
    { sort: { dateCreated: -1 } },
  )
    .lean<{ settings?: { endDate?: Date | string } }>()
    .exec();
  return doc?.settings?.endDate ? new Date(doc.settings.endDate) : null;
}

/** The latest successful Overall snapshot, without its analysis results. */
export async function findLatestSuccessfulOverallSnapshot(
  context: Context,
  { experiment, phase }: { experiment: string; phase: number },
): Promise<ExperimentSnapshotInterface | null> {
  const doc = await ExperimentSnapshotModel.findOne(
    latestSuccessfulOverallQuery(context, experiment, phase),
    null,
    { sort: { dateCreated: -1 } },
  );
  return doc ? toInterface(doc) : null;
}

export async function getSnapshotQueryPointers(
  context: Context,
  id: string,
): Promise<Queries | null> {
  const doc = await ExperimentSnapshotModel.findOne(
    { organization: context.org.id, id },
    { queries: 1 },
  )
    .lean<Pick<ExperimentSnapshotInterface, "queries">>()
    .exec();
  return doc?.queries ?? null;
}

export type NewMetricsUpdateAncestor = Pick<
  ExperimentSnapshotInterface,
  "id" | "type" | "updateScope" | "queries"
> & {
  settings: Pick<
    ExperimentSnapshotSettings,
    | "metricSettings"
    | "clusterLevelMetricIds"
    | "endDateIsCutoff"
    | "plannedAt"
    | "goalMetrics"
    | "guardrailMetrics"
  >;
};

export async function findNewMetricsUpdateAncestor(
  context: Context,
  id: string,
): Promise<NewMetricsUpdateAncestor | null> {
  return ExperimentSnapshotModel.findOne(
    { organization: context.org.id, id },
    {
      _id: 0,
      id: 1,
      type: 1,
      updateScope: 1,
      queries: 1,
      "settings.metricSettings": 1,
      "settings.clusterLevelMetricIds": 1,
      "settings.endDateIsCutoff": 1,
      "settings.plannedAt": 1,
      "settings.goalMetrics": 1,
      "settings.guardrailMetrics": 1,
    },
  )
    .lean<NewMetricsUpdateAncestor>()
    .exec();
}

/** Whether an incremental Overall Results update started after the given one, however it ended. */
export async function hasNewerIncrementalOverallUpdate(
  context: Context,
  updateId: string,
): Promise<boolean> {
  const organization = context.org.id;
  const update = await ExperimentSnapshotModel.findOne(
    { organization, id: updateId },
    { experiment: 1, phase: 1, dateCreated: 1 },
  ).lean<Pick<
    ExperimentSnapshotInterface,
    "experiment" | "phase" | "dateCreated"
  > | null>();
  if (!update) return false;
  const newer = await ExperimentSnapshotModel.exists({
    organization,
    experiment: update.experiment,
    phase: update.phase,
    runnerKind: { $in: ["incremental-full", "incremental-update"] },
    dateCreated: { $gt: update.dateCreated },
  });
  return newer !== null;
}

async function isParentStillLatestOverall(
  context: Context,
  snapshot: Pick<ExperimentSnapshotInterface, "id" | "experiment" | "phase">,
  parentSnapshotId: string,
): Promise<boolean> {
  const latestOther = await ExperimentSnapshotModel.findOne(
    {
      ...latestSuccessfulOverallQuery(
        context,
        snapshot.experiment,
        snapshot.phase,
      ),
      id: { $ne: snapshot.id },
    },
    { id: 1 },
    { sort: { dateCreated: -1 } },
  )
    .lean<{ id: string }>()
    .exec();
  return latestOther?.id === parentSnapshotId;
}

export async function dangerousFindStalledRunningSnapshotsFromAllOrgs(
  stalledBefore: Date,
  limit: number,
  excludeIds: string[] = [],
) {
  // Only look back 24 hours to keep the scan bounded
  const earliestDate = new Date();
  earliestDate.setDate(earliestDate.getDate() - 1);

  const docs = await ExperimentSnapshotModel.find({
    status: "running",
    dateCreated: { $gt: earliestDate, $lt: stalledBefore },
    ...(excludeIds.length ? { id: { $nin: excludeIds } } : {}),
  })
    .sort({ dateCreated: 1 })
    .limit(limit);

  return docs.map((doc) => toInterface(doc));
}

// Defense in depth for values that reach a Mongo filter: anything that is not
// a plain string (e.g. a `{ $ne: "x" }` object parsed from a query string) is
// treated as not provided rather than being interpreted as a query operator.
function stringOrUndefined<T extends string>(
  value: T | undefined,
): T | undefined {
  return typeof value === "string" ? value : undefined;
}

export async function getLatestSuccessfulSnapshot({
  context,
  experiment,
  phase,
  dimension,
  beforeSnapshot,
  type,
  metricIds,
}: {
  context: Context;
  experiment: string;
  phase: number;
  dimension?: string;
  beforeSnapshot?: Pick<ExperimentSnapshotInterface, "dateCreated">;
  type?: SnapshotType;
  // Load only these metrics' analysis chunks; omit for the full snapshot.
  metricIds?: string[];
}): Promise<ExperimentSnapshotInterface | null> {
  dimension = stringOrUndefined(dimension);
  type = stringOrUndefined(type);
  const query: FilterQuery<ExperimentSnapshotDocument> = {
    organization: context.org.id,
    experiment,
    phase,
    dimension: dimension || null,
  };
  if (type) {
    query.type = type;
  } else {
    // never include report types unless specifically looking for them
    query.type = { $ne: "report" };
  }

  // First try getting new snapshots that have a `status` field and are successful
  let all = await ExperimentSnapshotModel.find(
    {
      ...query,
      status: "success",
      ...(beforeSnapshot
        ? { dateCreated: { $lt: beforeSnapshot.dateCreated } }
        : {}),
    },
    null,
    {
      sort: { dateCreated: -1 },
      limit: 1,
    },
  ).exec();

  if (all[0]) {
    const mostRecentSnapshot = all[0];

    return populateSnapshotAnalyses(
      context,
      toInterface(mostRecentSnapshot),
      metricIds,
    );
  }

  // Otherwise, try getting old snapshot records
  query.results = { $exists: true, $type: "array", $ne: [] };

  all = await ExperimentSnapshotModel.find(query, null, {
    sort: { dateCreated: -1 },
    limit: 1,
  }).exec();

  return all[0]
    ? populateSnapshotAnalyses(context, toInterface(all[0]), metricIds)
    : null;
}

// Mongo projection limited to fields needed for SnapshotStatusSummary.
// Loading only these fields skips reading inline analysis blobs from the
// snapshot doc itself, on top of skipping the per-metric chunk decode.
const snapshotStatusProjection = {
  id: 1,
  status: 1,
  error: 1,
  queries: 1,
  runStarted: 1,
  dateCreated: 1,
  multipleExposures: 1,
  health: 1,
  banditResult: 1,
  type: 1,
  triggeredBy: 1,
  updateScope: 1,
} as const;

function toSnapshotStatusSummary(
  raw: Partial<ExperimentSnapshotInterface>,
): SnapshotStatusSummary {
  return {
    id: raw.id ?? "",
    status: raw.status ?? "running",
    error: raw.error,
    queries: raw.queries ?? [],
    runStarted: raw.runStarted ?? null,
    dateCreated: raw.dateCreated ?? new Date(0),
    multipleExposures: raw.multipleExposures ?? 0,
    health: raw.health,
    banditResult: raw.banditResult,
    type: raw.type,
    triggeredBy: raw.triggeredBy,
    updateScope: raw.updateScope,
  };
}

/**
 * Fetches the latest snapshot for an experiment+phase+dimension and
 * returns only `SnapshotStatusSummary` fields. Skips loading per-metric
 * analysis chunks entirely (no `populateSnapshotAnalyses` call) and uses
 * a Mongo projection so the inline snapshot doc itself is read lean.
 */
export async function getLatestSnapshotStatus({
  context,
  experiment,
  phase,
  dimension,
  type,
}: {
  context: Context;
  experiment: string;
  phase: number;
  dimension?: string;
  type?: SnapshotType;
}): Promise<SnapshotStatusSummary | null> {
  dimension = stringOrUndefined(dimension);
  type = stringOrUndefined(type);
  const query: FilterQuery<ExperimentSnapshotDocument> = {
    organization: context.org.id,
    experiment,
    phase,
    dimension: dimension || null,
  };
  if (type) {
    query.type = type;
  } else {
    // never include report types unless specifically looking for them
    query.type = { $ne: "report" };
  }

  // Wen callers don't pin a type, avoid surfacing an error from a
  // scheduled run over an in-progress one.
  const shouldPreferRunningOverScheduledError = !type;

  const mostRecent = await ExperimentSnapshotModel.findOne(
    {
      ...query,
      status: { $in: ["success", "running", "error", "queued"] },
    },
    snapshotStatusProjection,
    { sort: { dateCreated: -1 } },
  )
    .lean<Partial<ExperimentSnapshotInterface>>()
    .exec();

  if (mostRecent) {
    if (
      shouldPreferRunningOverScheduledError &&
      mostRecent.status === "error" &&
      mostRecent.triggeredBy === "schedule" &&
      mostRecent.dateCreated
    ) {
      const windowToConsider = new Date(
        new Date(mostRecent.dateCreated).getTime() - 5 * 60 * 60 * 1000,
      );
      const runningSnapshot = await ExperimentSnapshotModel.findOne(
        {
          ...query,
          status: "running",
          dateCreated: {
            $lt: mostRecent.dateCreated,
            $gt: windowToConsider,
          },
        },
        snapshotStatusProjection,
        { sort: { dateCreated: -1 } },
      )
        .lean<Partial<ExperimentSnapshotInterface>>()
        .exec();

      if (runningSnapshot) return toSnapshotStatusSummary(runningSnapshot);
    }
    return toSnapshotStatusSummary(mostRecent);
  }
  return null;
}

const LATEST_SNAPSHOT_LOOKUP_CONCURRENCY = 20;

// Gets latest snapshots per experiment-phase pair
export async function getLatestSnapshotMultipleExperiments(
  context: Context,
  experimentPhaseMap: Map<string, number>,
  dimension?: string,
  withResults: boolean = true,
  hydrateMetricIds?: string[],
): Promise<ExperimentSnapshotInterface[]> {
  dimension = stringOrUndefined(dimension);
  const sort = { dateCreated: -1 } as const;

  // One indexed lookup per experiment. A single $match/$sort/$group over all
  // of them can't use the (organization, experiment, status, dateCreated)
  // index for the sort, so it sorts every snapshot of every experiment.
  const docs = await promiseAllChunks(
    Array.from(experimentPhaseMap.entries()).map(
      ([experiment, phase]) =>
        async () => {
          const query: FilterQuery<ExperimentSnapshotDocument> = {
            organization: context.org.id,
            experiment,
            phase,
            dimension: dimension || null,
          };
          if (!withResults) {
            return ExperimentSnapshotModel.findOne(query, null, { sort })
              .lean<ExperimentSnapshotDocument>()
              .exec();
          }

          const latestSuccess = await ExperimentSnapshotModel.findOne(
            { ...query, status: "success" },
            null,
            { sort },
          )
            .lean<ExperimentSnapshotDocument>()
            .exec();
          if (latestSuccess) return latestSuccess;

          // Old snapshots have no `status` field. Pinning that keeps this
          // lookup on the index instead of reading the experiment's history.
          return ExperimentSnapshotModel.findOne(
            {
              ...query,
              status: { $exists: false },
              results: { $exists: true, $type: "array", $ne: [] },
            },
            null,
            { sort },
          )
            .lean<ExperimentSnapshotDocument>()
            .exec();
        },
    ),
    LATEST_SNAPSHOT_LOOKUP_CONCURRENCY,
  );

  // lean() returns the stored document, as the aggregate did. A hydrated one
  // gains an empty `results` default, and migrateSnapshot reads that as a
  // finished legacy snapshot.
  const snapshots = docs.flatMap((doc) =>
    doc ? [migrateSnapshot(omit(doc, ["__v", "_id"]))] : [],
  );

  return populateSnapshotAnalyses(context, snapshots, hydrateMetricIds);
}

export async function createExperimentSnapshotModel({
  context,
  data,
}: {
  context: Context;
  data: ExperimentSnapshotInterface;
}): Promise<ExperimentSnapshotInterface> {
  const hasPopulatedAnalysisResults = data.analyses.some(
    (analysis) => analysis.results?.length > 0,
  );
  if (data.hasChunkedAnalyses && !hasPopulatedAnalysisResults) {
    throw new Error("Snapshot already has chunked analyses.");
  }

  const snapshotData = omit(data, [
    "hasChunkedAnalyses",
    "chunkedAnalysesMeta",
  ]);
  const chunkResult = await chunkAndStripAnalyses({
    context,
    snapshotId: snapshotData.id,
    experimentId: snapshotData.experiment,
    analyses: snapshotData.analyses,
    settings: snapshotData.settings,
  });
  const snapshotForDb = chunkResult
    ? {
        ...snapshotData,
        analyses: chunkResult.strippedAnalyses,
        hasChunkedAnalyses: chunkResult.hasChunkedAnalyses,
        chunkedAnalysesMeta: chunkResult.chunkedAnalysesMeta,
      }
    : snapshotData;

  const created = await ExperimentSnapshotModel.create(snapshotForDb);
  const createdSnapshot = toInterface(created);

  // Populate analyses results from memory instead of recreating
  // from chunks which would involve more DB calls
  return chunkResult
    ? {
        ...createdSnapshot,
        analyses: snapshotData.analyses,
      }
    : createdSnapshot;
}

export const getDefaultAnalysisResults = (
  snapshot: ExperimentSnapshotDocument,
) => snapshot.analyses?.[0]?.results?.[0];

function resolveAnalysisKey(
  existing: ExperimentSnapshotAnalysis[],
  analysis: ExperimentSnapshotAnalysis,
): string {
  if (
    analysis.analysisKey &&
    existing.some((a) => a.analysisKey === analysis.analysisKey)
  ) {
    return analysis.analysisKey;
  }

  const existingIndex = getAnalysisIndexBySettings(existing, analysis.settings);
  if (existingIndex !== -1) return existing[existingIndex].analysisKey;
  return analysis.analysisKey || buildAnalysisKey();
}

// Returns true if every analysis key other than `ignoreKey` has no dimensions
// in meta. Used to decide whether clearing a single analysis leaves nothing
// chunked (so we can clear `hasChunkedAnalyses`/meta). Benign race: if a
// concurrent writer is populating another key, they set the flag back to true
// on their write, so the worst case is a transient stale `hasChunkedAnalyses`.
function isLastPopulatedAnalysis(
  snapshot: ExperimentSnapshotInterface,
  ignoreKey: string,
): boolean {
  const meta = snapshot.chunkedAnalysesMeta ?? {};
  for (const [key, entry] of Object.entries(meta)) {
    if (key === ignoreKey) continue;
    if (entry?.dimensions?.length) return false;
  }
  return true;
}

function getLegacyChunkedAnalysesMeta(
  chunkedAnalysesMeta: unknown,
): unknown[] | Record<string, unknown> | undefined {
  const NUMBER_REGEX = /^\d+$/;
  if (Array.isArray(chunkedAnalysesMeta)) return chunkedAnalysesMeta;
  if (
    chunkedAnalysesMeta != undefined &&
    typeof chunkedAnalysesMeta === "object" &&
    Object.keys(chunkedAnalysesMeta).length > 0 &&
    Object.keys(chunkedAnalysesMeta).every((k) => NUMBER_REGEX.test(k))
  ) {
    return chunkedAnalysesMeta as Record<string, unknown>;
  }
}

function getKeylessAnalysisPositions(analyses: unknown): number[] {
  if (!Array.isArray(analyses)) return [];

  return analyses.flatMap((analysis, position) => {
    if (!analysis || typeof analysis !== "object") return [position];
    const analysisKey = (analysis as { analysisKey?: unknown }).analysisKey;
    return typeof analysisKey === "string" && analysisKey ? [] : [position];
  });
}

async function persistLegacyAnalysisMigration({
  organization,
  id,
  snapshot,
  legacyChunkedAnalysesMeta,
  keylessAnalysisPositions,
}: {
  organization: string;
  id: string;
  snapshot: ExperimentSnapshotInterface;
  legacyChunkedAnalysesMeta?: unknown[] | Record<string, unknown>;
  keylessAnalysisPositions: number[];
}) {
  const setOps: Record<string, unknown> = {};

  if (
    legacyChunkedAnalysesMeta !== undefined ||
    keylessAnalysisPositions.length > 0
  ) {
    setOps.chunkedAnalysesMeta = snapshot.chunkedAnalysesMeta ?? {};
  }

  for (const position of keylessAnalysisPositions) {
    const analysis = snapshot.analyses[position];
    if (analysis?.analysisKey) {
      setOps[`analyses.${position}.analysisKey`] = analysis.analysisKey;
    }
  }

  if (!Object.keys(setOps).length) return;

  const filter: Record<string, unknown> = {
    organization,
    id,
  };
  if (legacyChunkedAnalysesMeta !== undefined) {
    filter.$or = [
      { chunkedAnalysesMeta: { $type: "array" } },
      { chunkedAnalysesMeta: legacyChunkedAnalysesMeta },
    ];
  }

  await ExperimentSnapshotModel.collection.updateOne(filter, {
    $set: setOps,
  });
}

// Build the meta mutation operators for a single-analysis write. The meta
// sub-path (`chunkedAnalysesMeta.<analysisKey>`) is always keyed off
// `analysisKey` — writers for other keys never contend on the same field, so
// a concurrent writer's meta survives our clear. The `hasChunkedAnalyses`
// flag is still written best-effort (benign race; see `migrateSnapshot` for
// read-time derivation safety).
function buildMetaOpsForAnalysisWrite({
  analysisKey,
  metaEntry,
  hasResults,
  clearAllMeta,
}: {
  analysisKey: string;
  metaEntry: AnalysisMetaEntry;
  hasResults: boolean;
  clearAllMeta: boolean;
}): {
  setOps: Record<string, unknown>;
  unsetOps: Record<string, unknown>;
} {
  if (clearAllMeta) {
    return {
      setOps: { hasChunkedAnalyses: false },
      unsetOps: { [`chunkedAnalysesMeta.${analysisKey}`]: "" },
    };
  }
  return {
    setOps: {
      [`chunkedAnalysesMeta.${analysisKey}`]: metaEntry,
      ...(hasResults ? { hasChunkedAnalyses: true } : {}),
    },
    unsetOps: {},
  };
}
