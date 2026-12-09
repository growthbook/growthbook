import type { PriorDecision, SnapshotPriorSelection } from "shared/validators";
import { each, isEqual, omit, pick, uniqBy, uniqWith } from "lodash";
import mongoose, { FilterQuery } from "mongoose";
import uniqid from "uniqid";
import cloneDeep from "lodash/cloneDeep";
import {
  changesetOwnerRef,
  includeExperimentInPayload,
  hasVisualChanges,
  hasCustomJs,
  isCrossOriginRedirect,
  isQaTrackingKey,
  QA_TRACKING_KEY_SUFFIX,
} from "shared/util";
import {
  generateTrackingKey,
  getLatestPhaseVariations,
} from "shared/experiments";
import { v4 as uuidv4 } from "uuid";
import {
  VisualChange,
  VisualChangesetInterface,
} from "shared/types/visual-changeset";
import {
  ExperimentInterfaceExcludingHoldouts,
  ExperimentStatus,
  SCHEDULE_STOP_AFTER_UNITS,
  SCHEDULED_STATUS_UPDATE_TYPES,
  SCHEDULED_STOP_MODES,
  SCHEDULED_STOP_FALLBACKS,
} from "shared/validators";
import {
  Changeset,
  ExperimentInterface,
  ExperimentPhase,
  ExperimentType,
  ExperimentNotification,
  LegacyExperimentInterface,
  Variation,
} from "shared/types/experiment";
import { FeatureInterface } from "shared/types/feature";
import { DiffResult } from "shared/types/events/diff";
import { getDemoDatasourceProjectIdForOrganization } from "shared/demo-datasource";
import {
  getUnsetAnalysisSettings,
  isAnalysisSettingUnset,
  SETTLED_ANALYSIS_SETTINGS,
} from "shared/settings";
import type {
  LegacyExperimentSnapshotInterface,
  ExperimentSnapshotAnalysis,
} from "shared/types/experiment-snapshot";
import { getExperimentReminderResets } from "back-end/src/services/experimentReminderState";
import { ReqContext } from "back-end/types/request";
import {
  assertValidBucketVersions,
  assertValidExperimentPhases,
  assertValidReleasedVariationId,
  determineNextDate,
  toExperimentApiInterface,
} from "back-end/src/services/experiments";
import { getOwnerEmail } from "back-end/src/services/owner";
import {
  assertAutoExperimentFeatureEnabled,
  orgHasAutoExperimentFeature,
} from "back-end/src/services/autoExperiments";
import { logger } from "back-end/src/util/logger";
import { SnapshotPriorConflictError } from "back-end/src/util/errors";
import {
  migrateSnapshot,
  upgradeExperimentDoc,
} from "back-end/src/util/migrations";
import { assertNoLegacyInjectedJs } from "back-end/src/util/visualChanges";
import {
  experimentAllocatesTrafficInNamespace,
  NamespaceUsageExperiment,
} from "back-end/src/util/namespaces";
import { validateMetricOverrides } from "back-end/src/util/priors";
import {
  queueSDKPayloadRefresh,
  URLRedirectExperiment,
  VisualExperiment,
} from "back-end/src/services/features";
import { SDKPayloadKey } from "back-end/types/sdk-payload";
import { getAffectedSDKPayloadKeys } from "back-end/src/util/features";
import {
  getContextForAgendaJobByOrgObject,
  getEnvironmentIdsFromOrg,
} from "back-end/src/services/organizations";
import { ApiReqContext } from "back-end/types/api";
import {
  getCollection,
  removeMongooseFields,
  ToInterface,
} from "back-end/src/util/mongo.util";
import {
  createVercelExperimentationItemFromExperiment,
  updateVercelExperimentationItemFromExperiment,
  deleteVercelExperimentationItemFromExperiment,
} from "back-end/src/services/vercel-native-integration.service";
import {
  generateEmbeddings,
  simpleCompletion,
} from "back-end/src/enterprise/services/ai";
import {
  shouldNotifyLicenseServer,
  notifyLicenseServerEvent,
} from "back-end/src/enterprise/licenseUtil";
import { getObjectDiff } from "back-end/src/events/handlers/webhooks/event-webhooks-utils";
import { runValidateExperimentHooks } from "back-end/src/enterprise/sandbox/sandbox-eval";
import {
  notifyExperimentCreated,
  notifyExperimentStatusTransition,
  notifyExperimentBanditWeightsTransition,
} from "back-end/src/services/experimentNotifications";
import {
  getExperimentReach,
  NO_REACH,
} from "back-end/src/events/relatedEntities";
import { CasConflictError } from "./BaseModel";
import { IdeaDocument } from "./IdeasModel";
import { addTags } from "./TagModel";
import { createEvent } from "./EventModel";
import {
  findVisualChangesets,
  findVisualChangesetsByExperiment,
  VisualChangesetModel,
} from "./VisualChangesetModel";
import { getFeaturesByIds } from "./FeatureModel";

const COLLECTION = "experiments";

type FindOrganizationOptions = {
  experimentId: string;
  context: ReqContext | ApiReqContext;
};

type FilterKeys = ExperimentInterface & { _id: string };

type SortFilter = {
  [key in keyof Partial<FilterKeys>]: 1 | -1;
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
  bestArmProbabilities: [Number],
  additionalReward: Number,
  seed: Number,
  updateMessage: String,
  error: String,
  reweight: Boolean,
  weightsWereUpdated: Boolean,
};

const phaseVariation = {
  _id: false,
  id: String,
  status: String,
};

const experimentSchema = new mongoose.Schema({
  id: String,
  uid: String,
  trackingKey: String,
  organization: {
    type: String,
    index: true,
  },
  project: String,
  owner: String,
  datasource: String,
  userIdType: String,
  exposureQueryId: String,
  exposureQueryIdentifierType: String,
  isClusterExperiment: Boolean,
  clusterSubUnitIdentifier: String,
  hashAttribute: String,
  fallbackAttribute: String,
  hashVersion: Number,
  disableStickyBucketing: Boolean,
  bucketVersion: Number,
  minBucketVersion: Number,
  name: String,
  dateCreated: Date,
  dateUpdated: Date,
  tags: [String],
  description: String,
  // Observations is not used anymore, keeping here so it will continue being saved in Mongo if present
  observations: String,
  hypothesis: String,
  pastNotifications: [String],
  metricOverrides: [
    {
      _id: false,
      id: String,
      windowType: String,
      windowHours: Number,
      delayHours: Number,
      properPriorOverride: Boolean,
      properPriorEnabled: Boolean,
      properPriorMean: Number,
      properPriorStdDev: Number,
      regressionAdjustmentOverride: Boolean,
      regressionAdjustmentEnabled: Boolean,
      regressionAdjustmentDays: Number,
      // deprecated fields
      conversionWindowHours: Number,
      conversionDelayHours: Number,
    },
  ],
  lookbackOverride: {
    type: { type: String, enum: ["date", "window"] },
    value: mongoose.Schema.Types.Mixed, // Date for "date" type, Number for "window" type
    valueUnit: {
      type: String,
      enum: ["minutes", "hours", "days", "weeks"],
    },
  },
  decisionFrameworkSettings: {
    decisionCriteriaId: String,
    decisionFrameworkMetricOverrides: [
      {
        _id: false,
        id: String,
        targetMDE: Number,
      },
    ],
  },
  // These are using {} instead of [String] so Mongoose doesn't prefill them with empty arrays
  // This is necessary for migrations to work properly
  metrics: {},
  guardrails: {},
  goalMetrics: {},
  secondaryMetrics: {},
  guardrailMetrics: {},
  activationMetric: String,
  segment: String,
  queryFilter: String,
  skipPartialData: Boolean,
  attributionModel: String,
  archived: Boolean,
  status: String,
  statusUpdateSchedule: {
    _id: false,
    startAt: Date,
    stopAt: Date,
    stopAfter: {
      _id: false,
      value: Number,
      unit: { type: String, enum: [...SCHEDULE_STOP_AFTER_UNITS] },
    },
    scheduledStopPlan: {
      _id: false,
      mode: { type: String, enum: [...SCHEDULED_STOP_MODES] },
      tiebreakerMetricId: String,
      fallback: { type: String, enum: [...SCHEDULED_STOP_FALLBACKS] },
      fallbackVariationId: String,
    },
  },
  nextScheduledStatusUpdate: {
    _id: false,
    type: { type: String, enum: [...SCHEDULED_STATUS_UPDATE_TYPES] },
    date: Date,
    failedAttempts: Number,
    lastError: String,
    scheduledBy: String,
    scheduledByApiKey: String,
    bypassApproval: Boolean,
    // No default, or every experiment would carry an empty pointer.
    pinnedDrafts: {
      type: [
        {
          _id: false,
          featureId: String,
          revisionVersion: Number,
          dateUpdated: Date,
        },
      ],
      default: undefined,
    },
  },
  scheduledStatusUpdateFailure: {
    _id: false,
    type: { type: String, enum: [...SCHEDULED_STATUS_UPDATE_TYPES] },
    date: Date,
    reason: String,
  },
  results: String,
  analysis: String,
  winner: Number,
  releasedVariationId: String,
  excludeFromPayload: Boolean,
  currentPhase: Number,
  autoAssign: Boolean,
  // Legacy field, no longer used when creating experiments
  implementation: String,
  previewURL: String,
  targetURLRegex: String,
  variations: [
    {
      _id: false,
      id: String,
      name: String,
      description: String,
      key: String,
      value: String,
      screenshots: [
        {
          _id: false,
          path: String,
          width: Number,
          height: Number,
          description: String,
        },
      ],
      css: String,
      dom: [
        {
          _id: false,
          selector: String,
          action: String,
          attribute: String,
          value: String,
        },
      ],
    },
  ],
  metricPriorDecisions: {
    type: [mongoose.Schema.Types.Mixed],
    default: undefined,
  },
  phases: [
    {
      _id: false,
      priorPhaseKey: String,
      dateStarted: Date,
      dateEnded: Date,
      phase: String,
      name: String,
      reason: String,
      coverage: Number,
      condition: String,
      savedGroups: [
        {
          _id: false,
          ids: [String],
          match: String,
        },
      ],
      prerequisites: [
        {
          _id: false,
          id: String,
          condition: String,
        },
      ],
      namespace: {},
      seed: String,
      variationWeights: [Number],
      variations: { type: [phaseVariation], default: undefined },
      groups: [String],
      banditEvents: [
        {
          _id: false,
          date: Date,
          health: {
            _id: false,
            srm: Number,
          },
          banditResult: banditResultObject,
          snapshotId: String,
        },
      ],
      lookbackStartDate: Date,
    },
  ],
  data: String,
  lastSnapshotAttempt: Date,
  nextSnapshotAttempt: Date,
  autoSnapshots: Boolean,
  disableAutoSnapshots: Boolean,
  ideaSource: String,
  regressionAdjustmentEnabled: Boolean,
  postStratificationEnabled: Boolean,
  hasVisualChangesets: Boolean,
  hasURLRedirects: Boolean,
  linkedFeatures: [String],
  attributeScopeAllProjects: Boolean,
  pendingFeatureDrafts: [
    {
      _id: false,
      featureId: String,
      revisionVersion: Number,
    },
  ],
  pendingFeatureUnlinks: [String],
  sequentialTestingEnabled: Boolean,
  sequentialTestingTuningParameter: Number,
  statsEngine: String,
  manualLaunchChecklist: [
    {
      key: String,
      status: {
        type: String,
        enum: ["complete", "incomplete"],
      },
    },
  ],
  type: String,
  banditStage: String,
  banditStageDateStarted: Date,
  banditScheduleValue: Number,
  banditScheduleUnit: String,
  banditBurnInValue: Number,
  banditBurnInUnit: String,
  banditConversionWindowValue: Number,
  banditConversionWindowUnit: String,
  customFields: {},
  templateId: String,
  shareLevel: String,
  analysisSummary: {
    _id: false,
    snapshotId: String,
    phase: Number,
    health: {
      _id: false,
      srm: Number,
      multipleExposures: Number,
      totalUsers: Number,
      srmTotalUnits: Number,
      covariateImbalance: {
        _id: false,
        isImbalanced: Boolean,
      },
      clusterAssignment: {
        _id: false,
        totalClusters: Number,
        mixedClusters: Number,
      },
      clusterSubUnitMapping: {
        _id: false,
        totalUnits: Number,
        multiClusterUnits: Number,
      },
      subUnitMultipleExposures: {
        _id: false,
        totalSubUnits: Number,
        multipleExposedSubUnits: Number,
      },
      power: {
        _id: false,
        type: { type: String, enum: ["error", "success"] },
        errorMessage: String,
        isLowPowered: Boolean,
        additionalDaysNeeded: Number,
      },
    },
    resultsStatus: {
      _id: false,
      settings: {
        _id: false,
        sequentialTesting: Boolean,
      },
      variations: [
        {
          _id: false,
          variationId: String,
          goalMetrics: {},
          guardrailMetrics: {},
        },
      ],
    },
    precomputedDimensions: [String],
  },
  dismissedWarnings: [String],
  holdoutId: String,
  defaultDashboardId: String,
  customMetricSlices: [
    {
      _id: false,
      slices: [
        {
          _id: false,
          column: String,
          levels: [String],
        },
      ],
    },
  ],
  precomputedUnitDimensionIds: [String],
});

// Compound indexes for API list filtering
experimentSchema.index({ organization: 1, datasource: 1 });
experimentSchema.index({ organization: 1, project: 1 });
experimentSchema.index({ organization: 1, trackingKey: 1 });
experimentSchema.index({ organization: 1, pendingFeatureUnlinks: 1 });
experimentSchema.index(
  { "nextScheduledStatusUpdate.date": 1 },
  { sparse: true },
);
// The lifecycle reminders scan runs across organizations by status.
experimentSchema.index({ status: 1 });
// Public share links look an experiment up by uid, across organizations.
experimentSchema.index({ uid: 1 });

type ExperimentDocument = mongoose.Document & ExperimentInterface;

export const ExperimentModel = mongoose.model<ExperimentInterface>(
  "Experiment",
  experimentSchema,
);

/**
 * Convert the Mongo document to an ExperimentInterface, omitting Mongo default fields __v, _id
 * @param doc
 */
const toInterface: ToInterface<ExperimentInterface> = (doc) => {
  const experiment = removeMongooseFields<Record<string, unknown>>(doc);
  delete experiment.metricPriorDecisions;
  return upgradeExperimentDoc(
    experiment as unknown as LegacyExperimentInterface,
  );
};

type PhaseTime = Pick<ExperimentPhase, "dateStarted" | "priorPhaseKey">;
type StoredPriorDecision = PriorDecision & { phaseKey: string; metric: string };

type ExperimentPriorDocument = {
  id: string;
  organization: string;
  metricPriorDecisions?: StoredPriorDecision[];
};

function phaseKey(phase: PhaseTime, index: number): string {
  return (
    phase.priorPhaseKey ?? `legacy:${index}:${phase.dateStarted?.getTime()}`
  );
}

// REST clients replace the phase list without sending its internal keys.
function reconcilePriorPhaseKeys(
  existing: ExperimentPhase[],
  incoming: ExperimentPhase[],
): ExperimentPhase[] {
  const sanitized = incoming.map((p) => omit(p, "priorPhaseKey"));
  const original = existing.map((p) => omit(p, "priorPhaseKey"));
  if (isEqual(original, sanitized)) return existing;
  const matching = (phases: typeof original, p: ExperimentPhase) =>
    phases.filter(
      (other) => other.dateStarted?.getTime() === p.dateStarted?.getTime(),
    );
  return sanitized.map((phase, i) => {
    const before = matching(original, phase);
    const after = matching(sanitized, phase);
    let match;
    if (before.length === 1 && after.length === 1) {
      match = before[0];
    } else {
      // If two phases started together, only reuse a key when we can tell them apart.
      for (const matches of [
        (p: ExperimentPhase) => isEqual(p, phase),
        (p: ExperimentPhase) => p.name === phase.name,
      ]) {
        const candidates = before.filter(matches);
        if (candidates.length === 1 && after.filter(matches).length === 1) {
          match = candidates[0];
          break;
        }
      }
    }
    const previousIndex = match ? original.indexOf(match) : -1;
    if (previousIndex < 0) return { ...phase, priorPhaseKey: uuidv4() };
    const previous = existing[previousIndex];
    return previousIndex === i && !previous.priorPhaseKey
      ? phase
      : { ...phase, priorPhaseKey: phaseKey(previous, previousIndex) };
  });
}

function hasSuccessfulMetricComparison(
  analysis: ExperimentSnapshotAnalysis,
  metricId: string,
): boolean {
  if (analysis.status !== "success" || analysis.settings.dimensions?.length)
    return false;
  return analysis.results.some(({ variations }) =>
    variations.some(({ metrics }, index) => {
      const result = metrics[metricId];
      return (
        index !== (analysis.settings.baselineVariationIndex ?? 0) &&
        !!result &&
        !result.computeFailed &&
        !result.errorMessage
      );
    }),
  );
}

export async function getPhasePriorDecisions(
  context: ReqContext | ApiReqContext,
  experiment: string,
  index: number,
  metricIds: string[],
  phase: PhaseTime,
) {
  const organization = context.org.id;
  const key = phaseKey(phase, index);
  const doc = await getCollection<ExperimentPriorDocument>(COLLECTION).findOne(
    { organization, id: experiment },
    { projection: { metricPriorDecisions: 1 } },
  );
  const decisions = new Map<string, PriorDecision>(
    (doc?.metricPriorDecisions ?? [])
      .filter((p) => p.phaseKey === key)
      .map((p) => [
        p.metric,
        "version" in p ? { version: p.version } : { skipped: p.skipped },
      ]),
  );
  const unpinned = metricIds.filter((id) => !decisions.has(id));
  if (unpinned.length) {
    const legacy = /^legacy:(\d+):/.exec(key);
    const identity = [
      { "settings.priorPhaseKey": key },
      ...(legacy
        ? [
            {
              "settings.priorPhaseKey": { $exists: false },
              $or: [
                { "settings.phase.index": legacy[1] },
                {
                  "settings.phase.index": { $exists: false },
                  phase: Number(legacy[1]),
                },
              ],
            },
          ]
        : []),
    ];
    const candidates = getCollection("experimentsnapshots")
      .find<LegacyExperimentSnapshotInterface>({
        organization,
        experiment,
        "settings.startDate": phase.dateStarted,
        $or: identity,
        dimension: null,
        type: { $in: ["standard", null] },
        status: { $in: ["success", null] },
        "settings.metricSettings.id": { $in: unpinned },
      })
      .sort({ dateCreated: -1 });
    const remaining = new Set(unpinned);
    for await (const candidate of candidates) {
      const snapshot = migrateSnapshot(candidate);
      if (snapshot.status !== "success") continue;
      const requested = snapshot.settings.metricSettings
        .map(({ id }) => id)
        .filter((id) => remaining.has(id));
      if (!requested.length) continue;
      if (snapshot.hasChunkedAnalyses) {
        await context.models.experimentSnapshotAnalysisChunks.populateChunkedAnalyses(
          [snapshot],
          requested,
        );
      }
      for (const id of requested) {
        if (
          snapshot.analyses.some((analysis) =>
            hasSuccessfulMetricComparison(analysis, id),
          )
        ) {
          decisions.set(id, { skipped: "previouslyUnadjusted" });
          remaining.delete(id);
        }
      }
      if (!remaining.size) break;
    }
  }
  return decisions;
}

export async function pinSnapshotPriors(
  organization: string,
  experiment: string,
  index: number,
  start: Date,
  selections: { metric: string; selection: SnapshotPriorSelection }[],
  priorPhaseKey?: string,
) {
  if (!selections.length) return;
  const key = phaseKey({ dateStarted: start, priorPhaseKey }, index);
  const path = `phases.${index}.priorPhaseKey`;
  const decisions = selections.map(
    ({ metric, selection }): StoredPriorDecision => {
      if ("prior" in selection)
        return { phaseKey: key, metric, version: selection.prior.version };
      if (selection.version)
        return { phaseKey: key, metric, version: selection.version };
      return { phaseKey: key, metric, skipped: selection.skipped };
    },
  );
  const result = await getCollection<ExperimentPriorDocument>(
    COLLECTION,
  ).updateOne(
    {
      organization,
      id: experiment,
      [`phases.${index}.dateStarted`]: start,
      [path]: priorPhaseKey ? key : { $in: [null, key] },
      $nor: decisions.map((p) => ({
        metricPriorDecisions: {
          $elemMatch: {
            phaseKey: key,
            metric: p.metric,
            ...("version" in p
              ? { version: { $ne: p.version } }
              : { skipped: { $ne: p.skipped } }),
          },
        },
      })),
    },
    { $addToSet: { metricPriorDecisions: { $each: decisions } } },
  );
  if (!result.matchedCount) throw new SnapshotPriorConflictError();
}

async function findExperiments(
  context: ReqContext | ApiReqContext,
  query: FilterQuery<ExperimentDocument>,
  limit?: number,
  sortBy?: SortFilter,
): Promise<ExperimentInterface[]> {
  let cursor = getCollection(COLLECTION).find(query);

  if (limit) {
    cursor = cursor.limit(limit);
  }
  if (sortBy) {
    cursor = cursor.sort(sortBy);
  }
  const experiments = (await cursor.toArray()).map(toInterface);

  return experiments.filter((exp) =>
    context.permissions.canReadSingleProjectResource(exp.project),
  );
}

export async function findVisualExperimentsByName(
  context: ReqContext | ApiReqContext,
  name: string,
  limit: number,
): Promise<ExperimentInterface[]> {
  // Escape regex metacharacters so a user's literal text isn't treated as a
  // pattern (and can't inject an expensive/malformed regex).
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return findExperiments(
    context,
    {
      organization: context.org.id,
      name: { $regex: escaped, $options: "i" },
      hasVisualChangesets: true,
    },
    limit,
    { dateUpdated: -1 },
  );
}

export async function getExperimentById(
  context: ReqContext | ApiReqContext,
  id: string,
): Promise<ExperimentInterface | null> {
  if (id && typeof id !== "string") return null;
  const doc = await getCollection(COLLECTION).findOne({
    organization: context.org.id,
    id,
  });

  if (!doc) return null;

  const experiment = toInterface(doc);

  return context.permissions.canReadSingleProjectResource(experiment.project)
    ? experiment
    : null;
}

export async function getExperimentByUid(
  uid: string,
): Promise<ExperimentInterface | null> {
  // An empty uid must never match experiments that have none stored.
  if (!uid || typeof uid !== "string") return null;
  const doc = await getCollection(COLLECTION).findOne({
    uid,
  });

  return doc ? toInterface(doc) : null;
}

type ExperimentListFilters = {
  project?: string;
  includeArchived?: boolean;
  // Tri-state archived filter: true = archived only, false = exclude
  // archived, undefined = fall back to `includeArchived`.
  archived?: boolean;
  type?: ExperimentType;
  datasourceId?: string;
  trackingKey?: string;
  status?: ExperimentStatus;
  // Only these experiments
  ids?: string[];
};

function getExperimentListQuery(
  context: ReqContext | ApiReqContext,
  {
    project,
    includeArchived = false,
    archived,
    type,
    datasourceId,
    trackingKey,
    status,
    ids,
  }: ExperimentListFilters,
): FilterQuery<ExperimentDocument> {
  const query: FilterQuery<ExperimentDocument> = {
    organization: context.org.id,
  };

  if (project) {
    query.project = project;
  }

  if (datasourceId) {
    query.datasource = datasourceId;
  }

  if (trackingKey) {
    query.trackingKey = trackingKey;
  }

  if (archived !== undefined) {
    query.archived = archived ? true : { $ne: true };
  } else if (!includeArchived) {
    query.archived = { $ne: true };
  }

  if (status) {
    query.status = status;
  }

  if (type === "multi-armed-bandit") {
    query.type = "multi-armed-bandit";
  } else if (type === "standard") {
    query.type = { $in: ["standard", null] };
  } else if (type === "holdout") {
    query.type = "holdout";
  } else if (!type) {
    query.type = { $ne: "holdout" };
  }

  if (ids) {
    query.id = { $in: ids };
  }

  return query;
}

export async function getAllExperiments(
  context: ReqContext | ApiReqContext,
  {
    sortBy,
    limit,
    ...filters
  }: ExperimentListFilters & {
    sortBy?: SortFilter;
    // Mongo-cursor-level cap; pair with `sortBy` to get top-N. Without
    // it, large orgs materialize the full result set (each row carries
    // a potentially large analysis blob).
    limit?: number;
  } = {},
): Promise<ExperimentInterface[]> {
  if (filters.ids && !filters.ids.length) return [];
  return await findExperiments(
    context,
    getExperimentListQuery(context, filters),
    limit,
    sortBy,
  );
}

export type ExperimentListKey = Pick<
  ExperimentInterface,
  "id" | "project" | "name" | "dateCreated" | "dateUpdated"
>;

// Lightweight sibling of `getAllExperiments` for sorting and paginating a
// list before loading full experiments. Skips `upgradeExperimentDoc`, which
// does not touch any of the projected fields.
export async function getAllExperimentListKeys(
  context: ReqContext | ApiReqContext,
  filters: ExperimentListFilters = {},
): Promise<ExperimentListKey[]> {
  if (filters.ids && !filters.ids.length) return [];
  const docs = await getCollection<ExperimentListKey>(COLLECTION)
    .find(getExperimentListQuery(context, filters), {
      projection: {
        _id: 0,
        id: 1,
        project: 1,
        name: 1,
        dateCreated: 1,
        dateUpdated: 1,
      },
    })
    .toArray();

  return docs.filter((exp) =>
    context.permissions.canReadSingleProjectResource(exp.project),
  );
}

// For super admin views of another org, which have no ReqContext for it
export async function _dangerousCountExperimentsByOrganization(
  organization: string,
): Promise<number> {
  return ExperimentModel.countDocuments({ organization });
}

// What `countActiveExperimentsUsingNamespace` reads: the projected fields
// `experimentAllocatesTrafficInNamespace` needs, plus the ones it filters on.
// Typed on `getCollection` so neither the filter nor the result needs a cast.
type NamespaceUsageExperimentDoc = NamespaceUsageExperiment & {
  organization: string;
  type?: ExperimentType;
};

// Experiments that currently allocate traffic inside a namespace, per
// `experimentAllocatesTrafficInNamespace` — the same definition of usage the
// namespaces settings page lists. This is a referential-integrity check for
// namespace deletes / re-hashing, so it is deliberately NOT filtered by the
// caller's project read access and only projects the fields the check needs.
//
// Holdouts are excluded to match `getAllExperiments` (and so the settings
// page), which defaults to `type: { $ne: "holdout" }`.
//
// `upgradeExperimentDoc` is skipped for the same reason as
// `getAllExperimentsForStaleGraph`; of the fields read here only
// `releasedVariationId` is derived by that migration, and
// `experimentAllocatesTrafficInNamespace` mirrors its backfill, which is why
// `results`, `winner` and `variations.id` are projected.
export async function countActiveExperimentsUsingNamespace(
  context: ReqContext | ApiReqContext,
  namespaceId: string,
): Promise<number> {
  const docs = await getCollection<NamespaceUsageExperimentDoc>(COLLECTION)
    .find(
      {
        organization: context.org.id,
        archived: { $ne: true },
        type: { $ne: "holdout" },
        "phases.namespace.name": namespaceId,
      },
      {
        projection: {
          _id: 0,
          status: 1,
          hasVisualChangesets: 1,
          hasURLRedirects: 1,
          linkedFeatures: 1,
          excludeFromPayload: 1,
          releasedVariationId: 1,
          results: 1,
          winner: 1,
          "variations.id": 1,
          "phases.namespace": 1,
        },
      },
    )
    .toArray();

  return docs.filter((e) =>
    experimentAllocatesTrafficInNamespace(e, namespaceId),
  ).length;
}

/**
 * Lightweight sibling of {@link getAllExperiments} for the feature
 * stale-detection and dependents graph. Projects only the fields that
 * `buildExperimentDependencyIndex`, `getDependentExperiments`,
 * `includeExperimentInPayload`, and `getTempRolloutStaleReason` read, and
 * skips `upgradeExperimentDoc`. Of
 * the projected fields, only `releasedVariationId` is derived by that
 * migration, so the same backfill is applied inline below. Same permission
 * filter as `getAllExperiments`.
 *
 * NOTE: the return type is `ExperimentInterface[]` for drop-in use by
 * `buildFeatureLookups`, but only the projected fields are populated at
 * runtime. Reach for `getAllExperiments` if you need a complete experiment.
 */
// Which of `ids` are live experiments in the org, unfiltered by the caller's
// read permissions. Used to tell "deleted" from "not visible to you".
export async function getExistingExperimentIds(
  context: ReqContext | ApiReqContext,
  ids: string[],
): Promise<Set<string>> {
  if (!ids.length) return new Set();
  const docs = await getCollection(COLLECTION)
    .find(
      {
        organization: context.org.id,
        id: { $in: ids },
        archived: { $ne: true },
      },
      { projection: { _id: 0, id: 1 } },
    )
    .toArray();
  return new Set(docs.map((d) => d.id as string));
}

export async function getAllExperimentsForStaleGraph(
  context: ReqContext | ApiReqContext,
  {
    includeArchived = false,
    prerequisiteIds,
    ids,
  }: {
    includeArchived?: boolean;
    // Only experiments whose phases name one of these as a prerequisite
    prerequisiteIds?: string[];
    // Only these experiments
    ids?: string[];
  } = {},
): Promise<ExperimentInterface[]> {
  if (prerequisiteIds && !prerequisiteIds.length) return [];
  if (ids && !ids.length) return [];
  const query: FilterQuery<ExperimentDocument> = {
    organization: context.org.id,
    type: { $ne: "holdout" },
  };
  if (!includeArchived) {
    query.archived = { $ne: true };
  }
  if (prerequisiteIds) {
    query["phases.prerequisites.id"] = { $in: prerequisiteIds };
  }
  if (ids) {
    query.id = { $in: ids };
  }

  const docs = await getCollection(COLLECTION)
    .find(query, {
      projection: {
        _id: 0,
        id: 1,
        name: 1,
        project: 1,
        archived: 1,
        status: 1,
        type: 1,
        hasVisualChangesets: 1,
        hasURLRedirects: 1,
        linkedFeatures: 1,
        excludeFromPayload: 1,
        releasedVariationId: 1,
        results: 1,
        winner: 1,
        "variations.id": 1,
        "phases.prerequisites": 1,
        "phases.dateEnded": 1,
        "phases.condition": 1,
        "phases.coverage": 1,
        "phases.savedGroups": 1,
        "phases.namespace": 1,
      },
    })
    .toArray();

  const experiments = docs as unknown as LegacyExperimentInterface[];
  for (const exp of experiments) {
    // Mirror upgradeExperimentDoc's releasedVariationId backfill — the only
    // projected field that migration derives. Keep in sync if that changes.
    if (!("releasedVariationId" in exp)) {
      // upgradeExperimentDoc backfills missing variation ids to their index
      // before deriving releasedVariationId, so do the same here — otherwise a
      // legacy doc without stored variation ids yields "" and is wrongly
      // dropped from the payload by includeExperimentInPayload.
      exp.variations?.forEach((v, i) => {
        if (!v.id) v.id = i + "";
      });
      if (exp.status === "stopped" && exp.results === "lost") {
        exp.releasedVariationId = exp.variations?.[0]?.id || "";
      } else if (exp.status === "stopped" && exp.results === "won") {
        exp.releasedVariationId = exp.variations?.[exp.winner ?? 1]?.id || "";
      } else {
        exp.releasedVariationId = "";
      }
    }
  }

  return (experiments as unknown as ExperimentInterface[]).filter((exp) =>
    context.permissions.canReadSingleProjectResource(exp.project),
  );
}

export async function hasArchivedExperiments(
  context: ReqContext | ApiReqContext,
  project?: string,
): Promise<boolean> {
  const query: FilterQuery<ExperimentDocument> = {
    organization: context.org.id,
    archived: true,
  };

  if (project) {
    query.project = project;
  }

  const e = await getCollection(COLLECTION).findOne(query);
  return !!e;
}

export async function getExperimentByTrackingKey(
  context: ReqContext | ApiReqContext,
  trackingKey: string,
): Promise<ExperimentInterface | null> {
  if (trackingKey && typeof trackingKey !== "string") return null;
  const doc = await getCollection(COLLECTION).findOne({
    organization: context.org.id,
    trackingKey,
  });

  if (!doc) return null;

  const experiment = toInterface(doc);

  return context.permissions.canReadSingleProjectResource(experiment.project)
    ? experiment
    : null;
}

export async function getExperimentsByIds(
  context: ReqContext | ApiReqContext,
  ids: string[],
): Promise<ExperimentInterface[]> {
  if (!ids.length) return [];
  return await findExperiments(context, {
    id: { $in: ids },
    organization: context.org.id,
  });
}

// For guards that must see every experiment, whatever the caller may read.
export async function dangerouslyGetExperimentsByIdsBypassPermission(
  organization: string,
  ids: string[],
): Promise<ExperimentInterface[]> {
  if (!ids.length) return [];
  const docs = await getCollection(COLLECTION)
    .find({ organization, id: { $in: ids } })
    .toArray();
  return docs.map(toInterface);
}

export async function getExperimentsByTrackingKeys(
  context: ReqContext | ApiReqContext,
  trackingKeys: string[],
): Promise<ExperimentInterface[]> {
  return await findExperiments(context, {
    trackingKey: { $in: trackingKeys },
    organization: context.org.id,
  });
}

export async function getSampleExperiment(
  organization: string,
): Promise<ExperimentInterface | null> {
  const exp = await getCollection(COLLECTION).findOne({
    organization,
    id: /^exp_sample_/,
  });

  return exp ? toInterface(exp) : null;
}

function assertNotQaTrackingKey(trackingKey: string) {
  if (isQaTrackingKey(trackingKey)) {
    throw new Error(
      `Tracking key cannot end with "${QA_TRACKING_KEY_SUFFIX}" (reserved for QA overrides)`,
    );
  }
}

export async function createExperiment({
  data,
  context,
}: {
  data: Partial<ExperimentInterface>;
  context: ReqContext | ApiReqContext;
}): Promise<ExperimentInterface> {
  data.organization = context.org.id;

  if (!data.name) throw new Error("Cannot create experiment with empty name!");

  if (!data.trackingKey) {
    data.trackingKey = await generateTrackingKey(
      data,
      async (key: string) => await getExperimentByTrackingKey(context, key),
    );
  }
  assertNotQaTrackingKey(data.trackingKey);

  const nextUpdate = determineNextDate(
    context.org.settings?.updateSchedule || null,
  );

  validateMetricOverrides(data.metricOverrides);
  assertValidExperimentPhases(data.phases ?? []);
  assertValidReleasedVariationId(data);
  assertValidBucketVersions(data);
  assertNoLegacyInjectedJs(data.variations);

  const experimentToCreate = {
    id: uniqid("exp_"),
    // If this is a sample experiment, we'll override the id with data.id
    ...data,
    uid: uuidv4().replace(/-/g, ""),
    // A new experiment starts from the org's CUPED setting.
    regressionAdjustmentEnabled:
      data.regressionAdjustmentEnabled ??
      !!context.org.settings?.regressionAdjustmentEnabled,
    // set the default phase seed to uuid
    phases: data.phases
      ? data.phases.map(({ ...phase }) => {
          return {
            ...omit(phase, "priorPhaseKey"),
            seed: phase.seed || uuidv4(),
          };
        })
      : [],
    dateCreated: new Date(),
    dateUpdated: new Date(),
    autoSnapshots: nextUpdate !== null,
    lastSnapshotAttempt: new Date(),
    nextSnapshotAttempt: nextUpdate ?? undefined,
  } satisfies Partial<ExperimentInterface> as ExperimentInterface;
  Object.assign(
    experimentToCreate,
    getUnsetAnalysisSettings({
      organization: context.org,
      project: await getAnalysisProject(context, data.project),
      experiment: experimentToCreate,
    }),
  );

  if (experimentToCreate.type !== "holdout") {
    await runValidateExperimentHooks({
      context,
      experiment: experimentToCreate,
      original: null,
    });
  }

  const exp = await ExperimentModel.create(experimentToCreate);

  const experiment = toInterface(exp);

  await onExperimentCreate({
    context,
    experiment,
  });

  if (data.tags) {
    await addTags(data.organization, data.tags);
  }

  return experiment;
}

export function hasActualChanges(
  experiment: ExperimentInterface,
  changes: Partial<ExperimentInterface>,
) {
  const changeKeys = Object.keys(changes).filter(
    (key) => key !== "dateUpdated",
  ) as Array<keyof ExperimentInterface>;

  return changeKeys.some((key) => !isEqual(experiment[key], changes[key]));
}

export async function setExperimentNotificationState({
  context,
  experiment,
  type,
  triggered,
}: {
  context: ReqContext | ApiReqContext;
  experiment: ExperimentInterface;
  type: ExperimentNotification;
  triggered: boolean;
}) {
  // Independent alerts must not overwrite each other's delivery state.
  await ExperimentModel.updateOne(
    { id: experiment.id, organization: context.org.id },
    triggered
      ? { $addToSet: { pastNotifications: type } }
      : { $pull: { pastNotifications: type } },
  );
}

// The payload would drop the experiment, so starting it would reach no one.
export async function assertAutoExperimentsCanStart(
  context: ReqContext | ApiReqContext,
  experiment: ExperimentInterface,
): Promise<void> {
  if (experiment.hasVisualChangesets) {
    assertAutoExperimentFeatureEnabled(context, "visualEditor");
    if (!orgHasAutoExperimentFeature(context.org, "customJs")) {
      const changesets = await findVisualChangesetsByExperiment(
        experiment.id,
        context.org.id,
      );
      if (changesets.some((c) => hasCustomJs(c.visualChanges))) {
        assertAutoExperimentFeatureEnabled(context, "customJs");
      }
    }
  }
  if (experiment.hasURLRedirects) {
    assertAutoExperimentFeatureEnabled(context, "urlRedirects");
    if (!orgHasAutoExperimentFeature(context.org, "crossOriginRedirects")) {
      const redirects = await context.models.urlRedirects.findByExperiment(
        experiment.id,
      );
      if (redirects.some(isCrossOriginRedirect)) {
        assertAutoExperimentFeatureEnabled(context, "crossOriginRedirects");
      }
    }
  }
}

export async function updateExperiment({
  context,
  experiment,
  changes,
  bypassWebhooks = false,
  guard,
}: {
  context: ReqContext | ApiReqContext;
  experiment: ExperimentInterface;
  changes: Changeset;
  bypassWebhooks?: boolean;
  // Compare-and-swap clause folded into the write filter, so the decision and the
  // write are one operation. `updateFeature`'s `ifUnchangedSince` is the same shape.
  // A non-match throws `CasConflictError`: the caller computed from a value that is
  // no longer there.
  guard?: Record<string, unknown>;
}): Promise<ExperimentInterface> {
  if (changes.phases) {
    changes = {
      ...changes,
      phases: reconcilePriorPhaseKeys(experiment.phases, changes.phases),
    };
  }
  // If no actual changes, return the experiment as-is
  if (!hasActualChanges(experiment, changes)) {
    return experiment;
  }

  const allChanges = {
    // The public share uid belongs to the server: a caller can never set it.
    ...omit(changes, ["uid", "metricPriorDecisions"]),
    // Experiments from before uids existed get one the first time they go public.
    ...(changes.shareLevel === "public" && !experiment.uid
      ? { uid: uuidv4().replace(/-/g, "") }
      : {}),
    // Staging a scheduled change, clearing one, or a status change made some
    // other way retires the last failure.
    ...(experiment.scheduledStatusUpdateFailure &&
    ("nextScheduledStatusUpdate" in changes ||
      (!!changes.status && changes.status !== experiment.status)) &&
    !("scheduledStatusUpdateFailure" in changes)
      ? { scheduledStatusUpdateFailure: null }
      : {}),
    dateUpdated: new Date(),
  };
  if (allChanges.name === "")
    throw new Error("Cannot set empty name for experiment!");
  if (allChanges.trackingKey) {
    assertNotQaTrackingKey(allChanges.trackingKey);
  }

  validateMetricOverrides(allChanges.metricOverrides);
  const startsRunning =
    allChanges.status === "running" && experiment.status !== "running";
  if (allChanges.phases || startsRunning) {
    assertValidExperimentPhases(
      allChanges.phases ?? experiment.phases,
      experiment.phases,
      startsRunning,
    );
  }
  if (startsRunning) {
    await assertAutoExperimentsCanStart(context, experiment);
  }
  assertValidReleasedVariationId({ ...experiment, ...allChanges }, experiment);
  assertValidBucketVersions({ ...experiment, ...allChanges }, experiment);
  assertNoLegacyInjectedJs(allChanges.variations, experiment.variations);

  const remindersToReset = getExperimentReminderResets(experiment, {
    ...experiment,
    ...allChanges,
  });
  if (remindersToReset.length && allChanges.pastNotifications) {
    allChanges.pastNotifications = allChanges.pastNotifications.filter(
      (type) => !remindersToReset.includes(type),
    );
  }
  /**
   * $set skips an undefined value, so clearing the stored identifier (an
   * implicit selection) needs an $unset or the old one would stay.
   */
  const unsetIdentifierType =
    "exposureQueryIdentifierType" in allChanges &&
    allChanges.exposureQueryIdentifierType === undefined;
  const nextPhaseKeys = allChanges.phases?.map(phaseKey);
  const removesPriorPhase =
    nextPhaseKeys &&
    experiment.phases.some(
      (phase, i) => !nextPhaseKeys.includes(phaseKey(phase, i)),
    );
  const pull = {
    ...(remindersToReset.length && allChanges.pastNotifications === undefined
      ? { pastNotifications: { $in: remindersToReset } }
      : {}),
    ...(removesPriorPhase
      ? { metricPriorDecisions: { phaseKey: { $nin: nextPhaseKeys } } }
      : {}),
  };
  const phaseGuard: Record<string, unknown> = {};
  if (allChanges.phases) {
    phaseGuard[`phases.${experiment.phases.length}`] = { $exists: false };
    experiment.phases.forEach((phase, i) => {
      phaseGuard[`phases.${i}.dateStarted`] = phase.dateStarted;
      phaseGuard[`phases.${i}.priorPhaseKey`] = phase.priorPhaseKey ?? null;
    });
  }
  const writeResult = await ExperimentModel.updateOne(
    {
      id: experiment.id,
      organization: context.org.id,
      ...phaseGuard,
      ...(guard ?? {}),
    },
    {
      $set: unsetIdentifierType
        ? omit(allChanges, "exposureQueryIdentifierType")
        : allChanges,
      ...(unsetIdentifierType
        ? { $unset: { exposureQueryIdentifierType: "" } }
        : {}),
      ...(Object.keys(pull).length ? { $pull: pull } : {}),
    },
  );
  if ((guard || allChanges.phases) && writeResult.matchedCount === 0) {
    throw new CasConflictError();
  }

  const updated = {
    ...experiment,
    ...allChanges,
    ...(remindersToReset.length
      ? {
          pastNotifications: (
            allChanges.pastNotifications ??
            experiment.pastNotifications ??
            []
          ).filter((type) => !remindersToReset.includes(type)),
        }
      : {}),
  };

  await onExperimentUpdate({
    context,
    oldExperiment: experiment,
    newExperiment: updated,
    bypassWebhooks,
  });

  return { ...updated, ...(await settleAnalysisSettings(context, updated)) };
}

const getAnalysisProject = async (
  context: ReqContext | ApiReqContext,
  projectId: string | undefined,
) =>
  (projectId ? await context.models.projects.getById(projectId) : null) ??
  undefined;

// Stores each analysis setting still left to the org or project as it resolves
// now; only where still unset, and outside the update's change set.
async function settleAnalysisSettings(
  context: ReqContext | ApiReqContext,
  experiment: ExperimentInterface,
): Promise<Partial<ExperimentInterface>> {
  if (
    !SETTLED_ANALYSIS_SETTINGS.some((key) =>
      isAnalysisSettingUnset(experiment[key]),
    )
  ) {
    return {};
  }
  const settled = getUnsetAnalysisSettings({
    organization: context.org,
    project: await getAnalysisProject(context, experiment.project),
    experiment,
  });
  await Promise.all(
    Object.entries(settled).map(([key, value]) =>
      ExperimentModel.updateOne(
        {
          id: experiment.id,
          organization: context.org.id,
          // Only the string setting can be stored empty.
          [key]: typeof value === "string" ? { $in: [null, ""] } : null,
        },
        { $set: { [key]: value } },
      ),
    ),
  );
  return settled;
}

export async function getExperimentsByMetric(
  context: ReqContext | ApiReqContext,
  metricId: string,
): Promise<{ id: string; name: string }[]> {
  const experiments = await findExperiments(context, {
    organization: context.org.id,
    $or: [
      { metrics: metricId },
      { goalMetrics: metricId },
      { guardrails: metricId },
      { guardrailMetrics: metricId },
      { secondaryMetrics: metricId },
      { activationMetric: metricId },
    ],
  });

  return experiments.map((exp) => ({
    id: exp.id,
    name: exp.name,
  }));
}

export async function getExperimentByIdea(
  context: ReqContext | ApiReqContext,
  idea: IdeaDocument,
): Promise<ExperimentInterface | null> {
  const doc = await getCollection(COLLECTION).findOne({
    organization: context.org.id,
    ideaSource: idea.id,
  });

  if (!doc) return null;

  const experiment = toInterface(doc);

  return context.permissions.canReadSingleProjectResource(experiment.project)
    ? experiment
    : null;
}

export async function getExperimentsToUpdate(
  ids: string[],
): Promise<Pick<ExperimentInterface, "id" | "organization">[]> {
  const experiments = await getCollection(COLLECTION)
    .find({
      datasource: {
        $exists: true,
        $ne: "",
      },
      status: "running",
      archived: { $ne: true },
      autoSnapshots: true,
      disableAutoSnapshots: { $ne: true },
      nextSnapshotAttempt: {
        $exists: true,
        $lte: new Date(),
      },
      id: {
        $nin: ids,
      },
    })
    .project({
      id: true,
      organization: true,
    })
    .limit(100)
    .sort({ nextSnapshotAttempt: 1 })
    .toArray();

  return experiments.map((exp) => ({
    id: exp.id,
    organization: exp.organization,
  }));
}

export async function getExperimentsToUpdateLegacy(
  latestDate: Date,
): Promise<Pick<ExperimentInterface, "id" | "organization">[]> {
  const experiments = await getCollection(COLLECTION)
    .find({
      datasource: {
        $exists: true,
        $ne: "",
      },
      status: "running",
      archived: { $ne: true },
      autoSnapshots: true,
      disableAutoSnapshots: { $ne: true },
      nextSnapshotAttempt: {
        $exists: false,
      },
      lastSnapshotAttempt: {
        $lte: latestDate,
      },
    })
    .project({
      id: true,
      organization: true,
    })
    .limit(100)
    .sort({ nextSnapshotAttempt: 1 })
    .toArray();

  return experiments.map((exp) => ({
    id: exp.id,
    organization: exp.organization,
  }));
}

// Lifecycle reminders must include experiments without automatic result
// refreshes. Reminder markers are cleared by updateExperiment when the status
// or schedule changes (see experimentReminderState), so only running
// experiments need a look. Unordered: the caller groups by organization.
export async function* dangerousGetExperimentsForLifecycleReminders(): AsyncGenerator<
  Pick<ExperimentInterface, "id" | "organization">
> {
  const cursor = getCollection(COLLECTION)
    .find({
      status: "running",
      archived: { $ne: true },
      // Holdouts have their own lifecycle notifications.
      type: { $ne: "holdout" },
    })
    .project<Pick<ExperimentInterface, "id" | "organization">>({
      id: 1,
      organization: 1,
      _id: 0,
    })
    .batchSize(100);
  try {
    for await (const experiment of cursor) yield experiment;
  } finally {
    await cursor.close();
  }
}

export async function getExperimentsWithScheduledStatusUpdate(): Promise<
  Pick<ExperimentInterface, "id" | "organization">[]
> {
  const now = new Date();
  const experiments = await getCollection(COLLECTION)
    .find({
      "nextScheduledStatusUpdate.date": {
        $exists: true,
        $ne: null,
        $lte: now,
      },
    })
    .project({
      id: true,
      organization: true,
    })
    .limit(100)
    .sort({ "nextScheduledStatusUpdate.date": 1 })
    .toArray();

  return experiments.map((exp) => ({
    id: exp.id,
    organization: exp.organization,
  }));
}

/**
 * Experiments in Projects the user can't read come back without an id, so the
 * import list can still tell them apart from experiments not yet imported.
 */
export async function getPastExperimentsByDatasource(
  context: ReqContext | ApiReqContext,
  datasource: string,
): Promise<
  (Pick<ExperimentInterface, "trackingKey" | "exposureQueryId"> & {
    id: string | null;
  })[]
> {
  const experiments = await getCollection(COLLECTION)
    .find({
      organization: context.org.id,
      datasource,
    })
    .project({
      _id: false,
      id: true,
      trackingKey: true,
      exposureQueryId: true,
      project: true,
    })
    .toArray();

  return experiments.map((exp) => ({
    id: context.permissions.canReadSingleProjectResource(exp.project)
      ? exp.id
      : null,
    trackingKey: exp.trackingKey,
    exposureQueryId: exp.exposureQueryId,
  }));
}

export async function getExperimentsUsingMetric({
  context,
  metricId,
  excludeMetricGroupIds,
  limit,
}: {
  context: ReqContext | ApiReqContext;
  metricId: string;
  excludeMetricGroupIds?: boolean;
  limit?: number;
}): Promise<ExperimentInterface[]> {
  const metricGroups = excludeMetricGroupIds
    ? undefined
    : await context.models.metricGroups.findByMetric(metricId);

  const metricGroupIds = metricGroups?.map((g) => g.id);
  const allIds = metricGroupIds ? [metricId, ...metricGroupIds] : [metricId];

  const experiments = await findExperiments(
    context,
    {
      organization: context.org.id,
      $or: [
        { metrics: { $in: allIds } },
        { goalMetrics: { $in: allIds } },
        { guardrails: { $in: allIds } },
        { guardrailMetrics: { $in: allIds } },
        { secondaryMetrics: { $in: allIds } },
        { activationMetric: { $in: allIds } },
      ],
      archived: {
        $ne: true,
      },
    },
    // hard cap at 1000 to prevent too many results
    limit !== undefined ? limit : 1000,
    { _id: -1 },
  );

  return experiments;
}

/**
 * Batch version of getExperimentsUsingMetric that efficiently fetches experiments
 * for multiple metrics in a single query.
 *
 * Returns a flat array of experiments that use any of the given metrics
 * (directly or via a metric group). The caller is responsible for filtering
 * the results to determine which experiments use which buific metrics.
 */
export async function getExperimentsUsingMetrics({
  context,
  metricIds,
  metricToGroupIds,
  limit,
}: {
  context: ReqContext | ApiReqContext;
  metricIds: string[];
  // Map from metric ID to group IDs to search for metric usage
  // by including usage via metric groups. If passed in empty,
  // this query will ignore metric usage via metric groups.
  metricToGroupIds: Map<string, string[]>;
  limit?: number;
}): Promise<ExperimentInterface[]> {
  if (metricIds.length === 0) {
    return [];
  }

  // Build the search criteria: for each metric, include the metric itself
  // and any metric groups that contain it
  const allSearchIds: string[] = [];
  for (const metricId of metricIds) {
    const groupIds = metricToGroupIds.get(metricId) || [];
    allSearchIds.push(metricId, ...groupIds);
  }

  // Deduplicate search IDs
  const uniqueSearchIds = [...new Set(allSearchIds)];

  // Build the query
  const query: FilterQuery<ExperimentDocument> = {
    organization: context.org.id,
    $or: [
      { metrics: { $in: uniqueSearchIds } },
      { goalMetrics: { $in: uniqueSearchIds } },
      { guardrails: { $in: uniqueSearchIds } },
      { guardrailMetrics: { $in: uniqueSearchIds } },
      { secondaryMetrics: { $in: uniqueSearchIds } },
      { activationMetric: { $in: uniqueSearchIds } },
    ],
    archived: {
      $ne: true,
    },
  };

  // Query all experiments that use any of these metrics/groups in a single query
  const experiments = await findExperiments(
    context,
    query,
    // hard cap at 10000 to prevent too many results
    limit !== undefined ? limit : 10000,
    { _id: -1 },
  );

  return experiments;
}

export async function getRecentExperimentsUsingMetric(
  context: ReqContext | ApiReqContext,
  metricId: string,
): Promise<
  Pick<
    ExperimentInterface,
    "id" | "name" | "status" | "phases" | "results" | "analysis"
  >[]
> {
  const experiments = await findExperiments(
    context,
    {
      organization: context.org.id,
      $or: [
        { metrics: metricId },
        { goalMetrics: metricId },
        { guardrails: metricId },
        { guardrailMetrics: metricId },
        { secondaryMetrics: metricId },
        { activationMetric: metricId },
      ],
      archived: {
        $ne: true,
      },
    },
    10,
    { _id: -1 },
  );

  return experiments.map((exp) => ({
    id: exp.id,
    name: exp.name,
    status: exp.status,
    phases: exp.phases,
    results: exp.results,
    analysis: exp.analysis,
  }));
}

export async function deleteExperimentSegment(
  context: ReqContext | ApiReqContext,
  segment: string,
): Promise<void> {
  const exps = await getExperimentsUsingSegment(context, segment);

  if (!exps.length) return;

  await ExperimentModel.updateMany(
    { organization: context.org.id, segment },
    {
      $set: { segment: "" },
    },
  );

  exps.forEach((previous) => {
    const current = cloneDeep(previous);
    current.segment = "";

    onExperimentUpdate({
      context,
      oldExperiment: previous,
      newExperiment: current,
      bypassWebhooks: true,
    }).catch((e) => {
      logger.error(e, "Error refreshing SDK Payload on experiment update");
    });
  });
}

export async function getExperimentsForActivityFeed(
  context: ReqContext | ApiReqContext,
  ids: string[],
): Promise<Pick<ExperimentInterface, "id" | "name">[]> {
  const experiments = await getCollection(COLLECTION)
    .find({
      organization: context.org.id,
      id: {
        $in: ids,
      },
    })
    .project({
      _id: false,
      id: true,
      name: true,
      project: true,
    })
    .toArray();

  const filteredExperiments = experiments.filter((exp) =>
    context.permissions.canReadSingleProjectResource(exp.project),
  );

  return filteredExperiments.map((exp) => ({
    id: exp.id,
    name: exp.name,
  }));
}

/**
 * Finds an experiment for an organization
 * @param experimentId
 * @param context
 */
const findExperiment = async ({
  experimentId,
  context,
}: FindOrganizationOptions): Promise<ExperimentInterface | null> => {
  const doc = await getCollection(COLLECTION).findOne({
    id: experimentId,
    organization: context.org.id,
  });

  if (!doc) return null;

  const experiment = toInterface(doc);

  return context.permissions.canReadSingleProjectResource(experiment.project)
    ? experiment
    : null;
};

// region Events

// The event payload: the API shape plus the owner's email when it resolves,
// so deliveries can name the owner without reading the experiment back.
const toExperimentEventPayload = async (
  context: ReqContext | ApiReqContext,
  experiment: ExperimentInterface,
) => {
  const apiExperiment = await toExperimentApiInterface(
    context,
    experiment as ExperimentInterfaceExcludingHoldouts,
  );
  const ownerEmail = await getOwnerEmail(apiExperiment.owner, context);
  return ownerEmail ? { ...apiExperiment, ownerEmail } : apiExperiment;
};

/**
 * @param context
 * @param experiment
 * @return event.id
 */
export const logExperimentCreated = async (
  context: ReqContext | ApiReqContext,
  experiment: ExperimentInterface,
) => {
  if (experiment.type === "holdout") return;

  const apiExperiment = await toExperimentEventPayload(context, experiment);

  // If experiment is part of the SDK payload, it affects all environments
  // Otherwise, it doesn't affect any
  const changedEnvs = includeExperimentInPayload(experiment)
    ? getEnvironmentIdsFromOrg(context.org)
    : [];

  await createEvent({
    context,
    object: "experiment",
    objectId: experiment.id,
    event: "created",
    data: {
      object: apiExperiment,
    },
    projects: [apiExperiment.project],
    tags: apiExperiment.tags,
    environments: changedEnvs,
    containsSecrets: false,
  });
};

/**
 * @param context
 * @param current
 * @return previous
 */
export const logExperimentUpdated = async ({
  context,
  current,
  previous,
}: {
  context: ReqContext | ApiReqContext;
  current: ExperimentInterface;
  previous: ExperimentInterface;
}) => {
  if (current.type === "holdout") return;

  const [previousApiExperiment, currentApiExperiment] = await Promise.all([
    toExperimentEventPayload(context, previous),
    toExperimentEventPayload(context, current),
  ]);
  // Results refreshes change nothing SDKs serve, so they skip the lookup.
  // Flags the actor can't read still count toward where it's served.
  const reach = hasChangesForSDKPayloadRefresh(previous, current)
    ? getExperimentReach(
        current.id,
        [previous, current].some(
          (e) => e.hasVisualChangesets || e.hasURLRedirects,
        ),
        await getFeaturesByIds(getContextForAgendaJobByOrgObject(context.org), [
          ...new Set([
            ...(previous.linkedFeatures ?? []),
            ...(current.linkedFeatures ?? []),
          ]),
        ]),
        {
          environments: getEnvironmentIdsFromOrg(context.org),
          projectIds: await context.getAllProjectIds(),
        },
      )
    : NO_REACH;

  let changes: DiffResult | undefined;
  try {
    changes = getObjectDiff(previousApiExperiment, currentApiExperiment, {
      ignoredKeys: ["dateUpdated"],
      nestedObjectConfigs: [
        {
          key: "phases",
          idField: "__index",
          ignoredKeys: [
            "dateStarted",
            "dateEnded",
            "bucketVersion",
            "minBucketVersion",
          ],
        },
        {
          key: "variations",
          idField: "variationId",
          ignoredKeys: ["screenshots"],
        },
        {
          key: "metricOverrides",
          idField: "id",
        },
      ],
    });
  } catch (e) {
    logger.error(e, "error creating change patch");
  }

  await createEvent({
    context,
    object: "experiment",
    objectId: current.id,
    event: "updated",
    data: {
      object: currentApiExperiment,
      previous_object: previousApiExperiment,
      changes,
    },
    projects: Array.from(
      new Set([previousApiExperiment.project, currentApiExperiment.project]),
    ),
    tags: Array.from(
      new Set([...previousApiExperiment.tags, ...currentApiExperiment.tags]),
    ),
    environments: reach.environments,
    relatedEntities: reach.relatedEntities,
    containsSecrets: false,
  });
};

/**
 * Deletes an experiment by ID and logs the event for the organization
 * @param experiment
 * @param organization
 */
export async function deleteExperimentByIdForOrganization(
  context: ReqContext | ApiReqContext,
  experiment: ExperimentInterface,
) {
  await ExperimentModel.deleteOne({
    id: experiment.id,
    organization: context.org.id,
  });
  await VisualChangesetModel.deleteMany({
    experiment: experiment.id,
    organization: context.org.id,
  });
  // Event fan-out is best-effort; the delete itself is not.
  try {
    await onExperimentDelete(context, experiment);
  } catch (e) {
    logger.error(e);
  }
}

/**
 * Delete experiments belonging to a project
 * @param projectId
 * @param organization
 */
export async function projectHasExperiments(
  context: ReqContext | ApiReqContext,
  projectId: string,
): Promise<boolean> {
  const experiment = await getCollection(COLLECTION).findOne(
    {
      organization: context.org.id,
      project: projectId,
    },
    { projection: { _id: 1 } },
  );
  return !!experiment;
}

export async function deleteAllExperimentsForAProject({
  projectId,
  context,
}: {
  projectId: string;
  context: ReqContext | ApiReqContext;
}) {
  const experimentsToDelete = await getCollection(COLLECTION)
    .find({
      organization: context.org.id,
      project: projectId,
    })
    .toArray();

  for (const experiment of experimentsToDelete) {
    await ExperimentModel.deleteOne({
      id: experiment.id,
      organization: context.org.id,
    });
    await VisualChangesetModel.deleteMany({
      experiment: experiment.id,
      organization: context.org.id,
    });
    await onExperimentDelete(context, toInterface(experiment));
  }
}

/**
 * Removes the tag from any experiments that have it
 * and logs the experiment.updated event
 * @param context
 * @param tag
 */
export const removeTagFromExperiments = async ({
  context,
  tag,
}: {
  context: ReqContext | ApiReqContext;
  tag: string;
}): Promise<void> => {
  const query = { organization: context.org.id, tags: tag };
  const previousExperiments = await findExperiments(context, query);

  await ExperimentModel.updateMany(query, {
    $pull: { tags: tag },
  });

  logAllChanges(context, previousExperiments, (exp) => ({
    ...exp,
    tags: exp.tags.filter((t) => t !== tag),
  }));
};

export async function removeMetricFromExperiments(
  context: ReqContext | ApiReqContext,
  metricId: string,
) {
  const oldExperiments: Record<
    string,
    {
      previous: ExperimentInterface | null;
      current: ExperimentInterface | null;
    }
  > = {};

  const orgId = context.org.id;

  const oldMetricQuery = { organization: orgId, metrics: metricId };
  const oldGuardRailsQuery = { organization: orgId, guardrails: metricId };
  const goalQuery = { organization: orgId, goalMetrics: metricId };
  const secondaryQuery = { organization: orgId, secondaryMetrics: metricId };
  const guardrailQuery = { organization: orgId, guardrailMetrics: metricId };
  const activationMetricQuery = {
    organization: orgId,
    activationMetric: metricId,
  };
  const docsToTrackChanges = await findExperiments(context, {
    $or: [
      oldMetricQuery,
      oldGuardRailsQuery,
      goalQuery,
      secondaryQuery,
      guardrailQuery,
      activationMetricQuery,
    ],
  });

  docsToTrackChanges.forEach((experiment: ExperimentInterface) => {
    if (!oldExperiments[experiment.id]) {
      oldExperiments[experiment.id] = {
        previous: experiment,
        current: null,
      };
    }
  });

  // Remove from metrics
  await ExperimentModel.updateMany(oldMetricQuery, {
    $pull: { metrics: metricId },
  });

  // Remove from guardrails
  await ExperimentModel.updateMany(oldGuardRailsQuery, {
    $pull: { guardrails: metricId },
  });

  // Remove from goalMetrics
  await ExperimentModel.updateMany(goalQuery, {
    $pull: { goalMetrics: metricId },
  });

  // Remove from secondaryMetrics
  await ExperimentModel.updateMany(secondaryQuery, {
    $pull: { secondaryMetrics: metricId },
  });

  // Remove from guardrailMetrics
  await ExperimentModel.updateMany(guardrailQuery, {
    $pull: { guardrailMetrics: metricId },
  });

  // Remove from activationMetric
  await ExperimentModel.updateMany(activationMetricQuery, {
    $set: { activationMetric: "" },
  });

  const ids = Object.keys(oldExperiments);

  const updatedExperiments = await findExperiments(context, {
    organization: context.org.id,
    id: {
      $in: ids,
    },
  });

  // Populate updated experiments
  updatedExperiments.forEach((experiment) => {
    const changeSet = oldExperiments[experiment.id];
    if (changeSet) {
      changeSet.current = experiment;
    }
  });

  // Log all the changes
  each(oldExperiments, (changeSet) => {
    const { previous, current } = changeSet;
    if (current && previous) {
      onExperimentUpdate({
        context,
        oldExperiment: previous,
        newExperiment: current,
        bypassWebhooks: true,
      }).catch((e) => {
        logger.error(e, "Error refreshing SDK Payload on experiment update");
      });
    }
  });
}

export async function removeProjectFromExperiments(
  context: ReqContext | ApiReqContext,
  project: string,
) {
  const query = { organization: context.org.id, project };
  const previousExperiments = await findExperiments(context, query);

  await ExperimentModel.updateMany(query, { $set: { project: "" } });

  logAllChanges(context, previousExperiments, (exp) => ({
    ...exp,
    project: "",
  }));
}

export async function addLinkedFeatureToExperiment(
  context: ReqContext | ApiReqContext,
  experimentId: string,
  featureId: string,
  experiment?: ExperimentInterface | null,
) {
  if (!experiment) {
    experiment = await findExperiment({
      experimentId,
      context,
    });
  }

  if (!experiment) return;

  if (experiment.linkedFeatures?.includes(featureId)) return;

  await ExperimentModel.updateOne(
    {
      id: experimentId,
      organization: context.org.id,
    },
    {
      $addToSet: {
        linkedFeatures: featureId,
      },
    },
  );

  onExperimentUpdate({
    context,
    oldExperiment: experiment,
    newExperiment: {
      ...experiment,
      linkedFeatures: [...(experiment.linkedFeatures || []), featureId],
    },
  }).catch((e) => {
    logger.error(e, "Error refreshing SDK Payload on experiment update");
  });
}

export async function removeLinkedFeatureFromExperiment(
  context: ReqContext | ApiReqContext,
  experimentId: string,
  featureId: string,
) {
  const experiment = await findExperiment({
    experimentId,
    context,
  });

  if (!experiment) return;

  if (!experiment.linkedFeatures?.includes(featureId)) return;

  await ExperimentModel.updateOne(
    {
      id: experimentId,
      organization: context.org.id,
    },
    {
      $pull: {
        linkedFeatures: featureId,
      },
    },
  );

  onExperimentUpdate({
    context,
    oldExperiment: experiment,
    newExperiment: {
      ...experiment,
      linkedFeatures: (experiment.linkedFeatures || []).filter(
        (f) => f !== featureId,
      ),
    },
  }).catch((e) => {
    logger.error(e, "Error refreshing SDK Payload on experiment update");
  });
}

// Removes linkedFeatures + pendingFeatureDrafts for one feature from one experiment.
export async function unlinkFeatureFromExperiment(
  context: ReqContext | ApiReqContext,
  experimentId: string,
  featureId: string,
) {
  const experiment = await findExperiment({ experimentId, context });
  if (!experiment) return;
  await unlinkFeatureFromExperimentDoc(context, experiment, featureId);
}

async function unlinkFeatureFromExperimentDoc(
  context: ReqContext | ApiReqContext,
  experiment: ExperimentInterface,
  featureId: string,
) {
  const newExperiment = {
    ...experiment,
    linkedFeatures: (experiment.linkedFeatures || []).filter(
      (f) => f !== featureId,
    ),
    pendingFeatureDrafts: (experiment.pendingFeatureDrafts || []).filter(
      (d) => d.featureId !== featureId,
    ),
    pendingFeatureUnlinks: (experiment.pendingFeatureUnlinks || []).filter(
      (id) => id !== featureId,
    ),
  };

  await ExperimentModel.updateOne(
    { id: experiment.id, organization: context.org.id },
    {
      $pull: {
        linkedFeatures: featureId,
        pendingFeatureDrafts: { featureId },
        pendingFeatureUnlinks: featureId,
      },
    },
  );

  onExperimentUpdate({
    context,
    oldExperiment: experiment,
    newExperiment,
  }).catch((e) => {
    logger.error(e, "Error refreshing SDK payload on experiment update");
  });
}

// Unfiltered: the waiting removal is the decision, whoever's write lands it.
export async function unlinkLandedFeatureRemovals(
  context: ReqContext | ApiReqContext,
  featureId: string,
  referencedExperimentIds: string[],
) {
  const docs = await getCollection(COLLECTION)
    .find({
      organization: context.org.id,
      pendingFeatureUnlinks: featureId,
      id: { $nin: referencedExperimentIds },
    })
    .toArray();
  for (const doc of docs) {
    await unlinkFeatureFromExperimentDoc(context, toInterface(doc), featureId);
  }
}

// Clears pendingFeatureDrafts but leaves linkedFeatures intact (used for archive).
export async function clearPendingFeatureDraftsForFeature(
  context: ReqContext | ApiReqContext,
  featureId: string,
) {
  await ExperimentModel.updateMany(
    {
      organization: context.org.id,
      "pendingFeatureDrafts.featureId": featureId,
    },
    { $pull: { pendingFeatureDrafts: { featureId } } },
  );
}

// Clears both linkedFeatures[] and pendingFeatureDrafts[] for a feature (used for delete).
export async function unlinkFeatureFromAllExperiments(
  context: ReqContext | ApiReqContext,
  featureId: string,
) {
  await ExperimentModel.updateMany(
    {
      organization: context.org.id,
      linkedFeatures: featureId,
    },
    {
      $pull: {
        linkedFeatures: featureId,
        pendingFeatureDrafts: { featureId },
        pendingFeatureUnlinks: featureId,
      },
    },
  );
}

// Marks a Feature Flag to unlink once the experiment's rule is gone from it.
export async function setPendingFeatureUnlink(
  context: ReqContext | ApiReqContext,
  experimentId: string,
  featureId: string,
  pending: boolean,
) {
  await ExperimentModel.updateOne(
    { id: experimentId, organization: context.org.id },
    pending
      ? { $addToSet: { pendingFeatureUnlinks: featureId } }
      : { $pull: { pendingFeatureUnlinks: featureId } },
  );
}

// Queues a draft for auto-publish when the experiment transitions to running.
// $addToSet is atomic and idempotent on exact (featureId, revisionVersion)
// pairs. A start publishes one draft per feature (getLaunchDrafts) and prunes
// the rest.
export async function addPendingFeatureDraftToExperiment(
  context: ReqContext | ApiReqContext,
  experimentId: string,
  featureId: string,
  revisionVersion: number,
) {
  await ExperimentModel.updateOne(
    { id: experimentId, organization: context.org.id },
    {
      $addToSet: {
        pendingFeatureDrafts: { featureId, revisionVersion },
      },
    },
  );
}

// Removes pending draft entries. Pass `revisionVersion` to drop one specific
// row; omit it to drop every row for the feature (used by archive/unlink).
export async function removePendingFeatureDraftFromExperiment(
  context: ReqContext | ApiReqContext,
  experimentId: string,
  featureId: string,
  revisionVersion?: number,
) {
  const pullFilter =
    revisionVersion != null ? { featureId, revisionVersion } : { featureId };

  await ExperimentModel.updateOne(
    { id: experimentId, organization: context.org.id },
    { $pull: { pendingFeatureDrafts: pullFilter } },
  );
}

// Clears pendingFeatureDrafts for all experiments referenced by the revision's experiment-ref rules.
export async function clearPendingFeatureDraftsForRevision(
  context: ReqContext | ApiReqContext,
  featureId: string,
  revisionVersion: number,
  rules:
    | ({ type?: string; experimentId?: string } | null | undefined)[]
    | undefined,
) {
  const experimentIds = new Set<string>();
  for (const rule of rules ?? []) {
    // Defensive: pre-v2 docs persisted via Mongoose `Mixed` can carry
    // sparse `null`/`undefined` rule slots. JIT-boundary filters strip
    // them on read, but guard here so a regression in those filters
    // can't crash the publish pipeline (called from `publishRevision`).
    if (rule?.type === "experiment-ref" && rule.experimentId) {
      experimentIds.add(rule.experimentId);
    }
  }
  if (!experimentIds.size) return;

  await Promise.all(
    [...experimentIds].map((expId) =>
      removePendingFeatureDraftFromExperiment(
        context,
        expId,
        featureId,
        revisionVersion,
      ),
    ),
  );
}

function logAllChanges(
  context: ReqContext | ApiReqContext,
  previousExperiments: ExperimentInterface[],
  applyChanges: (exp: ExperimentInterface) => ExperimentInterface | null,
) {
  previousExperiments.forEach((previous) => {
    const current = applyChanges(cloneDeep(previous));
    if (!current) return;
    onExperimentUpdate({
      context,
      oldExperiment: previous,
      newExperiment: current,
    }).catch((e) => {
      logger.error(e, "Error refreshing SDK Payload on experiment update");
    });
  });
}

export async function getExperimentsUsingSegment(
  context: ReqContext | ApiReqContext,
  id: string,
) {
  return await findExperiments(context, {
    organization: context.org.id,
    segment: id,
  });
}

/**
 * @param context
 * @param experiment
 * @return experiment
 */
export const logExperimentDeleted = async (
  context: ReqContext | ApiReqContext,
  experiment: ExperimentInterface,
) => {
  const apiExperiment = await toExperimentEventPayload(context, experiment);

  // If experiment is part of the SDK payload, it affects all environments
  // Otherwise, it doesn't affect any
  const changedEnvs = includeExperimentInPayload(experiment)
    ? getEnvironmentIdsFromOrg(context.org)
    : [];

  await createEvent({
    context,
    object: "experiment",
    objectId: experiment.id,
    event: "deleted",
    data: {
      object: apiExperiment,
    },
    projects: [apiExperiment.project],
    environments: changedEnvs,
    tags: apiExperiment.tags,
    containsSecrets: false,
  });
};

// type guard
const _isValidVisualExperiment = (
  e: Partial<VisualExperiment>,
): e is VisualExperiment => !!e.experiment && !!e.visualChangeset;

export async function getExperimentMapForFeature(
  context: ReqContext | ApiReqContext,
  featureId: string,
): Promise<Map<string, ExperimentInterface>> {
  const experiments = await findExperiments(context, {
    organization: context.org.id,
    archived: { $ne: true },
    linkedFeatures: featureId,
  });

  return new Map(
    experiments
      .filter((e) => includeExperimentInPayload(e))
      .map((e) => [e.id, e]),
  );
}

export async function getAllPayloadExperiments(
  context: ReqContext | ApiReqContext,
  projects?: string[],
  // Experiments a delivered feature references, wanted whatever project they are in.
  alsoIncludeIds: string[] = [],
): Promise<Map<string, ExperimentInterface>> {
  const scoped =
    !projects || !projects.length
      ? undefined
      : projects.length === 1
        ? { project: projects[0] }
        : { project: { $in: projects } };

  const scopeFilter = !scoped
    ? {}
    : alsoIncludeIds.length
      ? { $and: [{ $or: [scoped, { id: { $in: alsoIncludeIds } }] }] }
      : scoped;

  const experiments = await findExperiments(context, {
    organization: context.org.id,
    ...scopeFilter,
    archived: { $ne: true },
    $or: [
      {
        linkedFeatures: { $exists: true, $ne: [] },
      },
      {
        hasVisualChangesets: true,
      },
      {
        hasURLRedirects: true,
      },
    ],
  });

  return new Map(
    experiments
      // Keep drafts; getFeatureDefinition filters them per connection
      .filter((e) => includeExperimentInPayload(e, [], { includeDrafts: true }))
      .map((e) => [e.id, e]),
  );
}

export const getAllVisualExperiments = async (
  context: ReqContext | ApiReqContext,
  experimentMap: Map<string, ExperimentInterface>,
): Promise<Array<VisualExperiment>> => {
  const visualChangesets = await findVisualChangesets(context.org.id);

  if (!visualChangesets.length) return [];

  const experimentOwned = visualChangesets.filter(
    (c): c is VisualChangesetInterface & { experiment: string } =>
      changesetOwnerRef(c)?.kind === "experiment",
  );

  const visualChangesByExperimentId = experimentOwned.reduce<
    Record<string, Array<VisualChange>>
  >((acc, c) => {
    if (!acc[c.experiment]) acc[c.experiment] = [];
    acc[c.experiment] = acc[c.experiment].concat(c.visualChanges);
    return acc;
  }, {});

  const hasVisualChangesForVariation = (
    experimentId: string,
    variationId: string,
  ): boolean => {
    const changes = visualChangesByExperimentId[experimentId];
    if (!changes) return false;
    return hasVisualChanges(
      changes.filter((vc) => vc.variation === variationId),
    );
  };

  return experimentOwned
    .map<VisualExperiment>((c) => ({
      experiment: experimentMap.get(c.experiment) as ExperimentInterface,
      visualChangeset: c,
      type: "visual",
    }))
    .filter(_isValidVisualExperiment)
    .filter((e) => {
      // Exclude experiments from SDK payload
      if (!includeExperimentInPayload(e.experiment)) return false;

      // Exclude experiments that are stopped and the released variation doesn’t have any visual changes
      if (
        e.experiment.status === "stopped" &&
        !hasVisualChangesForVariation(
          e.experiment.id,
          e.experiment.releasedVariationId,
        )
      ) {
        return false;
      }
      return true;
    });
};

export const getAllURLRedirectExperiments = async (
  context: ReqContext | ApiReqContext,
  experimentMap: Map<string, ExperimentInterface>,
): Promise<Array<URLRedirectExperiment>> => {
  const redirects = await context.models.urlRedirects.getAll();

  if (!redirects.length) return [];

  const exps: URLRedirectExperiment[] = [];

  redirects.forEach((r) => {
    const experiment = experimentMap.get(r.experiment);
    if (!experiment) return;

    // Exclude experiments from SDK payload
    if (!includeExperimentInPayload(experiment)) return;

    // Exclude experiments that are stopped and the released variation doesn’t have a destination URL
    if (experiment.status === "stopped") {
      const destination = r.destinationURLs.find(
        (d) => d.variation === experiment.releasedVariationId,
      );
      if (!destination || !destination.url) return;
    }

    exps.push({
      type: "redirect",
      experiment,
      urlRedirect: r,
    });
  });

  return exps;
};

const getTextForEmbedding = (exp: ExperimentInterface): string => {
  return `Name: ${exp.name}\nHypothesis: ${exp.hypothesis}\nDescription: ${
    exp.description
  }\n${exp.analysis ? "\nAnalysis: " + exp.analysis : ""}`;
};

export async function generateExperimentEmbeddings(
  context: ReqContext | ApiReqContext,
  experimentsToGenerateEmbeddings: ExperimentInterface[],
) {
  const batchSize = 15;
  for (let i = 0; i < experimentsToGenerateEmbeddings.length; i += batchSize) {
    const batch = experimentsToGenerateEmbeddings.slice(i, i + batchSize);
    const input = batch.map((exp) => getTextForEmbedding(exp));
    const embeddings = await generateEmbeddings({ context, input });

    for (let j = 0; j < batch.length; j++) {
      const exp = batch[j];
      // save the embeddings back to the experiment:
      try {
        await context.models.vectors.addOrUpdateExperimentVector(exp.id, {
          embeddings: embeddings[j],
        });
      } catch (error) {
        throw new Error("Error updating embeddings");
      }
    }
  }
}

export async function generateExperimentKeywords(
  context: ReqContext | ApiReqContext,
  exp: ExperimentInterface,
) {
  const keywords = await simpleCompletion({
    context,
    prompt: `Generate a list of keywords for the following experiment.\nname: ${
      exp.name
    }\nhypothesis: ${exp.hypothesis}\n description: ${
      exp.description || ""
    }\nanalysisSummary: ${
      exp.analysisSummary
    }\n\nThe keywords should be related to the experiments intent, goal metrics, and area of the product. It will be used to help identify similar experiments. Return just the keywords, comma separated.`,
    type: "generate-experiment-keywords",
    isDefaultPrompt: true,
    temperature: 0.1,
  });
  const keywordsArr = keywords.split(",").map((k) => k.trim());
  // save the keywords back to the experiment:
  await context.models.vectors.addOrUpdateExperimentVector(exp.id, {
    keywords: keywordsArr,
  });
}

export function getPayloadKeysForAllEnvs(
  context: ReqContext | ApiReqContext,
  projects: string[],
) {
  const uniqueProjects = new Set(projects);

  const environments = getEnvironmentIdsFromOrg(context.org);

  const keys: SDKPayloadKey[] = [];
  uniqueProjects.forEach((p) => {
    environments.forEach((e) => {
      keys.push({
        environment: e,
        project: p,
      });
    });
  });
  return keys;
}

export function getPayloadKeys(
  context: ReqContext | ApiReqContext,
  experiment: ExperimentInterface,
  linkedFeatures?: FeatureInterface[],
  // Every org project id — only consulted for linked features that target all projects.
  allProjectIds: string[] = [],
): SDKPayloadKey[] {
  // If experiment is not included in the SDK payload. Drafts count so their
  // edits refresh the payloads serving includeDraftExperimentRefs connections.
  if (
    !includeExperimentInPayload(experiment, linkedFeatures, {
      includeDrafts: true,
    })
  ) {
    return [];
  }

  const environments: string[] = getEnvironmentIdsFromOrg(context.org);
  const project = experiment.project ?? "";

  const keys: SDKPayloadKey[] = [];

  // Visual editor and URL redirect experiments always affect all environments
  if (experiment.hasVisualChangesets || experiment.hasURLRedirects) {
    environments.forEach((e) => {
      // Always update the "no-project" payload
      keys.push({ environment: e, project: "" });
      // If the experiment is in a project, update that payload as well
      if (project) keys.push({ environment: e, project });
    });
  }

  // Linked features serve the experiment, in their own projects, wherever
  // its rule is active
  if (linkedFeatures && linkedFeatures.length > 0) {
    keys.push(
      ...getAffectedSDKPayloadKeys(
        linkedFeatures,
        environments,
        (rule) =>
          rule.type === "experiment-ref" &&
          rule.experimentId === experiment.id &&
          rule.enabled !== false,
        allProjectIds,
      ),
    );
  }

  return uniqBy(keys, (key) => `${key.environment}<>${key.project}`);
}

const getExperimentChanges = (
  experiment: ExperimentInterface,
): Omit<ExperimentInterface, "variations"> & {
  variations: Partial<Variation>[];
} => {
  const importantKeys: Array<keyof ExperimentInterface> = [
    "trackingKey",
    "project",
    "hashAttribute",
    "hashVersion",
    "name",
    "archived",
    "status",
    "releasedVariationId",
    "excludeFromPayload",
    "autoAssign",
    "phases",
    // Schedule dates are emitted into experiment metadata (opt-in per SDK
    // connection), so a schedule-only edit must invalidate the SDK payload.
    "statusUpdateSchedule",
  ];

  return {
    ...pick(experiment, importantKeys),
    variations: getLatestPhaseVariations(experiment).map((v) =>
      pick(v, ["id", "name", "key"]),
    ),
  };
};

const hasChangesForSDKPayloadRefresh = (
  oldExperiment: ExperimentInterface,
  newExperiment: ExperimentInterface,
): boolean => {
  // Skip experiments that don't have linked changes
  if (
    !includeExperimentInPayload(oldExperiment, [], { includeDrafts: true }) &&
    !includeExperimentInPayload(newExperiment, [], { includeDrafts: true })
  ) {
    return false;
  }

  const oldChanges = getExperimentChanges(oldExperiment);
  const newChanges = getExperimentChanges(newExperiment);

  return !isEqual(oldChanges, newChanges);
};

const onExperimentCreate = async ({
  context,
  experiment,
}: {
  context: ReqContext | ApiReqContext;
  experiment: ExperimentInterface;
}) => {
  await logExperimentCreated(context, experiment);

  // Off the request path: the alert reads snapshots and metrics and writes an
  // event, none of which the caller waits on.
  notifyExperimentCreated({ context, experiment }).catch((error: unknown) =>
    logger.error(error, "Failed to notify experiment creation"),
  );

  if (context.org.isVercelIntegration)
    await createVercelExperimentationItemFromExperiment({
      experiment,
      organization: context.org,
    });
};

// Best effort, after the change itself has been saved and its payload refresh
// queued: QA overrides are only served for drafts, so a leftover one is inert.
const deleteQaOverrides = async (
  context: ReqContext | ApiReqContext,
  experimentId: string,
) => {
  try {
    await context.models.experimentQaOverrides.deleteByExperiment(experimentId);
  } catch (e) {
    logger.error(e, "Failed to delete QA overrides for experiment");
  }
};

const onExperimentUpdate = async ({
  context,
  oldExperiment,
  newExperiment,
  bypassWebhooks = false,
}: {
  context: ReqContext | ApiReqContext;
  oldExperiment: ExperimentInterface;
  newExperiment: ExperimentInterface;
  bypassWebhooks?: boolean;
}) => {
  await logExperimentUpdated({
    context,
    current: newExperiment,
    previous: oldExperiment,
  });

  // Alerts run off the request path, after the SDK payload refresh below is
  // queued: a stop or start must reach SDKs before Slack hears about it.
  const notifyAlerts = () => {
    notifyExperimentStatusTransition({
      context,
      previous: oldExperiment,
      experiment: newExperiment,
    }).catch((error: unknown) =>
      logger.error(error, "Failed to notify experiment status transition"),
    );
    notifyExperimentBanditWeightsTransition({
      context,
      previous: oldExperiment,
      experiment: newExperiment,
    }).catch((error: unknown) =>
      logger.error(error, "Failed to notify bandit allocation change"),
    );
  };

  if (
    !bypassWebhooks &&
    hasChangesForSDKPayloadRefresh(oldExperiment, newExperiment)
  ) {
    // Get linked features
    const featureIds = new Set([
      ...(oldExperiment.linkedFeatures || []),
      ...(newExperiment.linkedFeatures || []),
    ]);
    let linkedFeatures: FeatureInterface[] = [];
    if (featureIds.size > 0) {
      linkedFeatures = await getFeaturesByIds(context, [...featureIds]);
    }
    const allProjectIds = await context.getAllProjectIds();

    const oldPayloadKeys = oldExperiment
      ? getPayloadKeys(context, oldExperiment, linkedFeatures, allProjectIds)
      : [];
    const newPayloadKeys = getPayloadKeys(
      context,
      newExperiment,
      linkedFeatures,
      allProjectIds,
    );
    const payloadKeys = uniqWith(
      [...oldPayloadKeys, ...newPayloadKeys],
      isEqual,
    );

    queueSDKPayloadRefresh({
      context,
      payloadKeys,
      auditContext: {
        event: "updated",
        model: "experiment",
        id: newExperiment.id,
      },
    });
  }

  if (
    (oldExperiment.status === "draft" && newExperiment.status !== "draft") ||
    (!oldExperiment.archived && newExperiment.archived)
  ) {
    await deleteQaOverrides(context, newExperiment.id);
  }

  notifyAlerts();

  if (context.org.isVercelIntegration)
    await updateVercelExperimentationItemFromExperiment({
      experiment: newExperiment,
      organization: context.org,
    });

  const licenseKey = context.org.licenseKey || process.env.LICENSE_KEY;

  if (
    oldExperiment.status !== "running" &&
    newExperiment.status === "running" &&
    shouldNotifyLicenseServer(licenseKey)
  ) {
    notifyLicenseServerEvent({
      licenseKey,
      eventName: "experiment_started",
      uniqueId: newExperiment.id,
      metadata: { experiment_id: newExperiment.id },
    });
  }
};

const onExperimentDelete = async (
  context: ReqContext | ApiReqContext,
  experiment: ExperimentInterface,
) => {
  await logExperimentDeleted(context, experiment);
  await deleteQaOverrides(context, experiment.id);

  const featureIds = [...(experiment.linkedFeatures || [])];
  let linkedFeatures: FeatureInterface[] = [];
  if (featureIds.length > 0) {
    linkedFeatures = await getFeaturesByIds(context, featureIds);
  }

  const allProjectIds = await context.getAllProjectIds();
  const payloadKeys = getPayloadKeys(
    context,
    experiment,
    linkedFeatures,
    allProjectIds,
  );
  queueSDKPayloadRefresh({
    context,
    payloadKeys,
    auditContext: {
      event: "deleted",
      model: "experiment",
      id: experiment.id,
    },
  });

  if (context.org.isVercelIntegration)
    await deleteVercelExperimentationItemFromExperiment({
      experiment,
      organization: context.org,
    });

  // Last and non-fatal: a stale watch entry must not undo the cleanup above.
  await context.models.watch
    .removeEntityFromAllWatchers({ type: "experiments", item: experiment.id })
    .catch((e) => {
      logger.error(e, "Error removing watchers on experiment delete");
    });
};

export async function hasNonDemoExperiment(
  context: ReqContext | ApiReqContext,
) {
  const demoProjectId = getDemoDatasourceProjectIdForOrganization(
    context.org.id,
  );
  const exp = await getCollection(COLLECTION).findOne({
    organization: context.org.id,
    project: { $ne: demoProjectId },
  });
  return !!exp;
}
