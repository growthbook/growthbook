import uniqid from "uniqid";
import cronParser from "cron-parser";
import { z } from "zod";
import { isEqual } from "lodash";
import uniq from "lodash/uniq";
import cloneDeep from "lodash/cloneDeep";
import md5 from "md5";
import {
  DEFAULT_LOOKBACK_OVERRIDE_VALUE_UNIT,
  DEFAULT_LOSE_RISK_THRESHOLD,
  DEFAULT_METRIC_CAPPING,
  DEFAULT_METRIC_CAPPING_VALUE,
  DEFAULT_METRIC_WINDOW,
  DEFAULT_METRIC_WINDOW_DELAY_HOURS,
  DEFAULT_P_VALUE_THRESHOLD,
  DEFAULT_POST_STRATIFICATION_ENABLED,
  DEFAULT_PROPER_PRIOR_STDDEV,
  DEFAULT_REGRESSION_ADJUSTMENT_ENABLED,
  DEFAULT_SEQUENTIAL_TESTING_TUNING_PARAMETER,
  DEFAULT_STATS_ENGINE,
  DEFAULT_WIN_RISK_THRESHOLD,
} from "shared/constants";
import { getScopedSettings, ScopedSettings } from "shared/settings";
import {
  mergeResultHasChanges,
  draftHasChangesOutsideTargetRef,
  DRAFT_REVISION_STATUSES,
  entityTrackingKey,
  findAnalysisComputeFailure,
  generateVariationId,
  getAffectedEnvsForExperiment,
  getExperimentAttributeScopeProjectIds,
  getLinkedChangeEnvs,
  getFeatureAttributeScopeWithDrafts,
  getMatchingRules,
  getRequireRegisteredAttributesSettings,
  getNamespaceRanges,
  getSnapshotAnalysis,
  getSnapshotCutoffDate,
  hasPendingScheduledStart,
  isAnalysisAllowed,
  isDefined,
  liveRevisionFromFeature,
  MatchingRule,
  naiveFlattenV1Rules,
  isRevisionEditLockedBySchedule,
  assertExposureQueryDeclaresIdentifierType,
  toApiAssignmentQueryRef,
  resolveAnalysisIdentifierType,
  getExperimentExposureQueryId,
  validateClusterExperimentIdentifiers,
  linkedFeatureEnvStates,
  orgRequiresAnyReview,
} from "shared/util";
import {
  getBanditSRMValue,
  getExperimentSRMValue,
  getExperimentSRMVariationUnits,
  getExperimentVariationUnitsFromHealth,
} from "shared/health";
import {
  needsPercentileCapSubquery,
  expandMetricGroups,
  ExperimentMetricInterface,
  AdjustmentImpactArgs,
  DEFAULT_ADJUSTMENT_IMPACT_SETTINGS,
  getAdjustmentImpactSummaries,
  toMetricResultsList,
  parseAdjustmentImpactSettings,
  SupplementalField,
  getAllMetricIdsFromExperiment,
  getClusterExperimentMetricEligibility,
  getSwitchbackMetricEligibility,
  getSwitchbackScheduleHours,
  getClusterSubUnit,
  ClusterMetricAnalysisLevel,
  getAllExpandedMetricIdsFromExperiment,
  getAllMetricSettingsForSnapshot,
  expandDerivedMetricsInMap,
  getEqualWeights,
  getEffectiveLookbackOverride,
  getFunnelStepMetric,
  getMetricResultStatus,
  getMetricSnapshotSettings,
  isFactFunnelMetric,
  isFactMetric,
  isFactMetricId,
  isFactMetricJoinable,
  isMetricJoinable,
  canonicalizeDimensionId,
  parseDimensionId,
  isSwitchbackBreakdownDimensionId,
  parseFunnelStepMetricId,
  parseSliceMetricId,
  getAllVariations,
  getLatestPhaseVariations,
  getPhaseVariations,
  getVariationsInSnapshotOrder,
  areVariationWeightsValid,
  scheduleWriteNeedsRunPermission,
  sdkConnectionServesProject,
  withScheduledBy,
  isExperimentResultsUpdateDisabled,
  EXPERIMENT_RESULTS_UPDATE_DISABLED_MESSAGE,
  getSnapshotDataAsOfDate,
  getSnapshotSideEffects,
  getNewMetricsUpdate,
  getResultsDateEnd,
  overridesPrecomputedSqlDimensions,
} from "shared/experiments";
import { getValidDate, hoursBetween, resolveScheduledStop } from "shared/dates";
import { buildAnalysisKey } from "shared/snapshot-analysis-chunks";
import { v4 as uuidv4 } from "uuid";
import { differenceInMinutes } from "date-fns";
import { VisualChangesetInterface } from "shared/types/visual-changeset";
import type { AuditInterfaceInput } from "shared/types/audit";
import { SegmentInterface } from "shared/types/segment";
import {
  ExperimentAnalysisSummaryVariationStatus,
  BanditResult,
  ExperimentAnalysisSummary,
  ExperimentAnalysisSummaryResultsStatus,
  ApiVariationInput,
  GoalMetricResult,
  SafeRolloutInterface,
  postExperimentValidator,
  postMetricValidator,
  putMetricValidator,
  updateExperimentValidator,
  SafeRolloutSnapshotAnalysis,
  IncrementalRefreshInterface,
  LookbackOverrideValueUnit,
  ApiExperiment,
  ApiExperimentMetric,
  ApiExperimentResults,
  ApiMetric,
  ScheduledStopPlan,
  resolveSavedGroupsInput,
  DagNode,
  getSwitchbackScheduleErrors,
  isUnsupportedSwitchbackCombination,
  SWITCHBACK_COMBINATION_NOT_SUPPORTED_MESSAGE,
} from "shared/validators";
import { ComboConstituent, Dimension } from "shared/types/integrations";
import {
  ConversionWindowUnit,
  MetricPriorSettings,
} from "shared/types/fact-table";
import {
  DimensionForSnapshot,
  ExperimentAnalysisParamsContextData,
  ExperimentSnapshotAnalysis,
  ExperimentSnapshotAnalysisSettings,
  ExperimentSnapshotInterface,
  ExperimentSnapshotSettings,
  SnapshotQueryRunnerKind,
  SnapshotTriggeredBy,
  SnapshotType,
  SnapshotBanditSettings,
  SnapshotSwitchbackSettings,
  SnapshotMetric,
} from "shared/types/experiment-snapshot";
import { Condition, MetricInterface, Operator } from "shared/types/metric";
import {
  Changeset,
  ExperimentInterface,
  ExperimentInterfaceStringDates,
  ExperimentPhase,
  LinkedChangeEnvState,
  LinkedChangeEnvStates,
  LinkedFeatureEnvInputs,
  LinkedFeatureInfo,
  LinkedFeaturePendingDraft,
  LinkedFeatureState,
  StagedRefDraft,
  Variation,
  ExperimentHealthSettings,
} from "shared/types/experiment";
import { FeatureRevisionInterface } from "shared/types/feature-revision";
import {
  ExperimentUpdateSchedule,
  Namespaces,
  OrganizationInterface,
  OrganizationSettings,
} from "shared/types/organization";
import { DataSourceInterface, ExposureQuery } from "shared/types/datasource";
import {
  ExperimentReportAnalysisSettings,
  MetricSnapshotSettings,
} from "shared/types/report";
import { PValueCorrection, StatsEngine } from "shared/types/stats";
import {
  ContextualBanditRefRule,
  ExperimentRefRule,
  FeatureInterface,
  FeatureRule,
} from "shared/types/feature";
import { ProjectInterface } from "shared/types/project";
import { MetricGroupInterface } from "shared/types/metric-groups";
import { ExperimentQueryMetadata } from "shared/types/query";
import {
  isExperimentCoveredByIncrementalPipeline,
  getUnsupportedIncrementalExperimentTypeReason,
  getUnsupportedIncrementalSwitchbackReason,
  getSnapshotRegressionAdjustmentEnabled,
  resolveDecisionCriteria,
  getHealthSettings,
} from "shared/enterprise";
import { ExperimentChangesetOwner } from "back-end/src/services/changesetOwner";
import { generateId } from "back-end/src/util/uuid";
import { orgHasPremiumFeature } from "back-end/src/enterprise";
import { updateExperiment } from "back-end/src/models/ExperimentModel";
import {
  findVisualChangesetsByExperiment,
  syncVisualChangesWithVariations,
} from "back-end/src/models/VisualChangesetModel";
import { promiseAllChunks } from "back-end/src/util/promise";
import { Context } from "back-end/src/models/BaseModel";
import {
  getMetricById,
  getMetricMap,
  getMetricsByIds,
  insertMetric,
} from "back-end/src/models/MetricModel";
import { addTags } from "back-end/src/models/TagModel";
import {
  addOrUpdateSnapshotAnalysis,
  addOrUpdateSnapshotMultipleAnalysis,
  createExperimentSnapshotModel,
  deleteQueuedSnapshots,
  findSnapshotById,
  getLatestSnapshotMultipleExperiments,
  getLatestSuccessfulSnapshot,
  findQueuedSnapshotId,
  startQueuedSnapshot,
  updateSnapshot,
  updateSnapshotAnalysis,
} from "back-end/src/models/ExperimentSnapshotModel";
import { findDimensionById } from "back-end/src/models/DimensionModel";
import { getPastExperimentsModelByDatasource } from "back-end/src/models/PastExperimentsModel";
import {
  APP_ORIGIN,
  DEFAULT_CONVERSION_WINDOW_HOURS,
  EXPERIMENT_REFRESH_FREQUENCY,
} from "back-end/src/util/secrets";
import { ReqContext } from "back-end/types/request";
import { logger } from "back-end/src/util/logger";
import {
  getBackendFeatureValue,
  getTrustedOrgAttributes,
  trackEventForContext,
} from "back-end/src/services/growthbook";
import { auditDetailsUpdate } from "back-end/src/services/audit";
import { assessRevisionApprovalForAutoPublish } from "back-end/src/services/experiment-feature";
import {
  mergeDraftForAutoPublish,
  type RevisionApprovalState,
} from "back-end/src/services/featurePublishGates";
import { LegacyMetricAnalysisQueryRunner } from "back-end/src/queryRunners/LegacyMetricAnalysisQueryRunner";
import { ExperimentResultsQueryRunner } from "back-end/src/queryRunners/ExperimentResultsQueryRunner";
import { generateExperimentResultQuerySql } from "back-end/src/services/experimentResults/plan/newMetricsUpdateSqlIdentity";
import { getQueryMap } from "back-end/src/queryRunners/QueryExecutor";
import {
  FactTableMap,
  getFactTableMap,
} from "back-end/src/models/FactTableModel";
import {
  getFeatureProjectsByIds,
  getFeature,
  getFeaturesByIds,
} from "back-end/src/models/FeatureModel";
import { findServingSDKConnections } from "back-end/src/models/SdkConnectionModel";
import {
  getRevision,
  getActiveDraftMetadataByFeatureIds,
  getFeatureRevisionsByFeatureIds,
  getLinkageSyncRevisionSummaries,
  getNewestDiscardedRevisionWithExperimentRule,
} from "back-end/src/models/FeatureRevisionModel";
import { getLiveAndBaseRevisionsForFeature } from "back-end/src/services/features";
import {
  draftTakesRuleOut,
  getRuleChangingDraftVersions,
} from "back-end/src/util/featureExperimentSync";
import { ApiReqContext } from "back-end/types/api";
import { getDataSourceById } from "back-end/src/models/DataSourceModel";
import { ExperimentIncrementalRefreshQueryRunner } from "back-end/src/queryRunners/ExperimentIncrementalRefreshQueryRunner";
import { getSignedImageUrl } from "back-end/src/services/files";
import { updateExperimentDashboards } from "back-end/src/enterprise/services/dashboards";
import {
  createDimensionFindingsForUpdate,
  getExposureDimensionIdsForFindings,
  planDimensionFindingsForUpdate,
} from "back-end/src/enterprise/services/dimensionFindings";
import { ExperimentIncrementalRefreshExploratoryQueryRunner } from "back-end/src/queryRunners/ExperimentIncrementalRefreshExploratoryQueryRunner";
import { SourceIntegrationInterface } from "back-end/src/types/Integration";
import {
  isIncrementalOverallUpdate,
  planSnapshotDimensions,
} from "back-end/src/services/dimensions";
import {
  getErrorMessage,
  BadRequestError,
  ExperimentIncrementalPipelineRequiresFullRefreshError,
  QueuedSnapshotSupersededError,
  InvalidTrackingKeyError,
  SnapshotInProgressError,
  SoftWarningError,
} from "back-end/src/util/errors";
import { assertScheduledStartAllows } from "back-end/src/services/experimentChanges/scheduledStartLock";
import { isoOrNull } from "back-end/src/services/experimentChanges/loadedBase";
import {
  getExperimentSettingsHashForIncrementalRefresh,
  legacyDocDescribesPhase,
  assertIncrementalRefreshPrerequisites,
  exploratoryOverallRequiresFullRefresh,
} from "back-end/src/enterprise/services/data-pipeline";
import { ExperimentUpdateExecutionLogger } from "back-end/src/services/experimentUpdateExecutionLogger";
import { PAYLOAD_AFFECTING_EXPERIMENT_FIELDS } from "back-end/src/services/experimentPayloadFields";
import { getScheduledAnalysisEndDate } from "back-end/src/services/scheduledAnalysisEndDate";
import {
  assertIncrementalNewMetricsUpdateBase,
  planNewMetricsUpdate,
} from "back-end/src/services/experimentResults/plan/newMetricsUpdate";
import { interruptIncrementalReaders } from "back-end/src/services/snapshotCancellation";
import type { ResolvedUpdateScope } from "back-end/src/services/experimentResults/plan/updateScope";
import { isStandaloneBreakdownSnapshot } from "back-end/src/queryRunners/unitDimensionQueryNaming";
import { getForcedWindowSettings, getMetricForSnapshot } from "./reports";
import {
  getIntegrationFromDatasourceId,
  getSourceIntegrationObject,
} from "./datasource";
import { getExposureQueriesForDatasource } from "./assignmentQuerySelection";
import {
  analyzeExperimentResults,
  getClusterSwitchbackAnalysisParams,
  getMetricsAndQueryDataForStatsEngine,
  runSnapshotAnalyses,
  writeSnapshotAnalyses,
} from "./stats";
import {
  getContextForAgendaJobByOrgObject,
  getContextForApiKeyIdInOrg,
  getContextForUserIdInOrg,
  getEnvironmentIdsFromOrg,
  getMetricResultStatusSettings,
} from "./organizations";

export const DEFAULT_METRIC_ANALYSIS_DAYS = 90;

export async function createMetric(
  context: Context,
  data: Partial<MetricInterface>,
) {
  const metric = await insertMetric(context, {
    id: uniqid("met_"),
    ...data,
    dateCreated: new Date(),
    dateUpdated: new Date(),
  });

  if (data.tags) {
    await addTags(context.org.id, data.tags);
  }

  return metric;
}

export async function getExperimentMetricById(
  context: Context,
  metricId: string,
): Promise<ExperimentMetricInterface | null> {
  // Funnel step metrics are derived from their parent rather than stored. Check
  // first: parseSliceMetricId reports a step id as a non-slice, which would
  // otherwise send the full `<id>?step=k` to the lookup and miss.
  const stepInfo = parseFunnelStepMetricId(metricId);
  if (stepInfo.isFunnelStepMetric && stepInfo.stepIndex !== null) {
    const parent = await getExperimentMetricById(
      context,
      stepInfo.baseMetricId,
    );
    return parent && isFactFunnelMetric(parent)
      ? getFunnelStepMetric(parent, stepInfo.stepIndex)
      : null;
  }

  // Handle slice metric IDs by extracting the base metric ID
  const sliceInfo = parseSliceMetricId(metricId);
  const actualMetricId = sliceInfo.isSliceMetric
    ? sliceInfo.baseMetricId
    : metricId;

  if (isFactMetricId(actualMetricId)) {
    return context.models.factMetrics.getById(actualMetricId);
  }
  return getMetricById(context, actualMetricId);
}

export async function getExperimentDecisionCriteria(
  context: Context,
  experiment: Pick<ExperimentInterface, "decisionFrameworkSettings">,
) {
  return resolveDecisionCriteria({
    experimentCriteriaId:
      experiment.decisionFrameworkSettings?.decisionCriteriaId,
    orgDefaultCriteriaId: context.org.settings?.defaultDecisionCriteriaId,
    customCriteria: await context.models.decisionCriteria.getAll(),
  });
}

export async function getExperimentMetricsByIds(
  context: Context,
  metricIds: string[],
): Promise<ExperimentMetricInterface[]> {
  const factMetricIds: string[] = [];
  const nonFactMetricIds: string[] = [];
  metricIds.forEach((id) => {
    if (isFactMetricId(id)) {
      factMetricIds.push(id);
    } else {
      nonFactMetricIds.push(id);
    }
  });
  const factMetrics = await context.models.factMetrics.getByIds(factMetricIds);
  const metrics = await getMetricsByIds(context, nonFactMetricIds);
  return [...factMetrics, ...metrics];
}

// Resolve every goal/secondary/guardrail/activation metric attached to an
// experiment (expanding metric groups) into an id-keyed lookup map. Intended
// for callers that need to render or inspect an experiment's metric set
// without fetching the entire org's metrics.
export async function getMetricMapForExperiment(
  context: ReqContext | ApiReqContext,
  experiment: ExperimentInterface,
): Promise<Map<string, ExperimentMetricInterface>> {
  const metricGroups = await context.models.metricGroups.getAll();
  const metricIds = getAllMetricIdsFromExperiment(
    experiment,
    true,
    metricGroups,
  );
  const metrics = await getExperimentMetricsByIds(context, metricIds);
  return new Map(metrics.map((m) => [m.id, m]));
}

// Like getMetricMapForExperiment, but also resolves metrics referenced only by
// the given snapshots (e.g. metrics since removed from the experiment but still
// present in the org). Used to enrich bulk-result display names by id.
export async function getMetricMapForExperimentSnapshots(
  context: ReqContext | ApiReqContext,
  experiment: ExperimentInterface,
  snapshots: ExperimentSnapshotInterface[],
): Promise<Map<string, ExperimentMetricInterface>> {
  const metricGroups = await context.models.metricGroups.getAll();
  const metricIds = new Set(
    getAllMetricIdsFromExperiment(experiment, true, metricGroups),
  );
  for (const snapshot of snapshots) {
    const settings = snapshot.settings;
    settings.metricSettings.forEach((m) => metricIds.add(m.id));
    settings.goalMetrics.forEach((m) => metricIds.add(m));
    settings.secondaryMetrics.forEach((m) => metricIds.add(m));
    settings.guardrailMetrics.forEach((m) => metricIds.add(m));
    if (settings.activationMetric) metricIds.add(settings.activationMetric);
  }
  // Snapshot ids may be slice-metric ids; resolve to base metric ids to fetch.
  const baseMetricIds = Array.from(
    new Set(
      Array.from(metricIds).map((id) => parseSliceMetricId(id).baseMetricId),
    ),
  );
  const metrics = await getExperimentMetricsByIds(context, baseMetricIds);
  return new Map(metrics.map((m) => [m.id, m]));
}

export async function refreshMetric(
  context: Context,
  metric: MetricInterface,
  metricAnalysisDays: number = DEFAULT_METRIC_ANALYSIS_DAYS,
) {
  if (metric.datasource) {
    const integration = await getIntegrationFromDatasourceId(
      context,
      metric.datasource,
      true,
    );

    let segment: SegmentInterface | undefined = undefined;
    if (metric.segment) {
      segment =
        (await context.models.segments.getById(metric.segment)) || undefined;
      if (!segment || segment.datasource !== metric.datasource) {
        throw new Error("Invalid user segment chosen");
      }
    }

    const factTableMap = await getFactTableMap(context);

    let days = metricAnalysisDays;
    if (days < 1) {
      days = DEFAULT_METRIC_ANALYSIS_DAYS;
    }

    const from = new Date();
    from.setDate(from.getDate() - days);
    const to = new Date();
    to.setDate(to.getDate() + 1);

    const queryRunner = new LegacyMetricAnalysisQueryRunner(
      context,
      metric,
      integration,
    );
    await queryRunner.startAnalysis({
      from,
      to,
      name: `Last ${days} days`,
      includeByDate: true,
      segment,
      metric,
      factTableMap,
    });
  } else {
    throw new Error("Cannot analyze manual metrics");
  }
}

export function getDefaultExperimentAnalysisSettings({
  statsEngine,
  experiment,
  organization,
  regressionAdjustmentEnabled,
  postStratificationEnabled,
  dimension,
  pValueThreshold,
  pValueCorrection,
  metricGroups = [],
}: {
  statsEngine: StatsEngine;
  experiment: ExperimentInterface | ExperimentReportAnalysisSettings;
  organization: OrganizationInterface;
  regressionAdjustmentEnabled?: boolean;
  postStratificationEnabled?: boolean;
  dimension?: string;
  pValueThreshold?: number;
  pValueCorrection?: PValueCorrection;
  metricGroups?: MetricGroupInterface[];
}): ExperimentSnapshotAnalysisSettings {
  const hasRegressionAdjustmentFeature = organization
    ? orgHasPremiumFeature(organization, "regression-adjustment")
    : false;
  const hasPostStratificationFeature = organization
    ? orgHasPremiumFeature(organization, "post-stratification")
    : false;
  const hasSequentialTestingFeature = organization
    ? orgHasPremiumFeature(organization, "sequential-testing")
    : false;

  return {
    statsEngine,
    dimensions: dimension ? [dimension] : [],
    regressionAdjusted:
      hasRegressionAdjustmentFeature &&
      (regressionAdjustmentEnabled !== undefined
        ? regressionAdjustmentEnabled
        : (organization.settings?.regressionAdjustmentEnabled ?? false)),
    // The stats engine doesn't post-stratify cluster experiments.
    postStratificationEnabled:
      hasPostStratificationFeature &&
      postStratificationEnabled &&
      !getClusterSubUnit(experiment),
    sequentialTesting:
      hasSequentialTestingFeature &&
      statsEngine === "frequentist" &&
      (experiment?.sequentialTestingEnabled ??
        !!organization.settings?.sequentialTestingEnabled),
    sequentialTestingTuningParameter:
      experiment?.sequentialTestingTuningParameter ??
      organization.settings?.sequentialTestingTuningParameter ??
      DEFAULT_SEQUENTIAL_TESTING_TUNING_PARAMETER,
    baselineVariationIndex: 0,
    differenceType: "relative",
    pValueThreshold:
      pValueThreshold ??
      organization.settings?.pValueThreshold ??
      DEFAULT_P_VALUE_THRESHOLD,
    // Always explicit: an analysis with no value here predates stored
    // corrections and gets one computed when it is read.
    pValueCorrection:
      statsEngine !== "frequentist"
        ? null
        : pValueCorrection !== undefined
          ? pValueCorrection
          : (organization.settings?.pValueCorrection ?? null),
    numGoalMetrics: expandMetricGroups(
      experiment.goalMetrics ?? [],
      metricGroups,
    ).length,
    numGuardrailMetrics: expandMetricGroups(
      experiment.guardrailMetrics ?? [],
      metricGroups,
    ).length,
  };
}

export function getAdditionalExperimentAnalysisSettings(
  defaultAnalysisSettings: ExperimentSnapshotAnalysisSettings,
): ExperimentSnapshotAnalysisSettings[] {
  const additionalAnalyses: ExperimentSnapshotAnalysisSettings[] = [];

  // for default baseline, get difference types
  additionalAnalyses.push({
    ...defaultAnalysisSettings,
    differenceType: "absolute",
  });
  additionalAnalyses.push({
    ...defaultAnalysisSettings,
    differenceType: "scaled",
  });
  additionalAnalyses.push({
    ...defaultAnalysisSettings,
    differenceType: "absolute",
    statsEngine: "frequentist",
    sequentialTesting: false,
    pValueCorrection: null,
    useCovariateAsResponse: true,
  });

  return additionalAnalyses;
}

export function isJoinableMetric({
  metricId,
  metricMap,
  factTableMap,
  identifierType,
  datasource,
}: {
  metricId: string;
  metricMap: Map<string, ExperimentMetricInterface>;
  factTableMap: FactTableMap;
  identifierType?: string;
  datasource?: DataSourceInterface;
}): boolean {
  if (!identifierType || !datasource) {
    // be lenient and allow metrics through
    return true;
  }
  const metric = metricMap.get(metricId);

  if (!metric) {
    // be lenient and allow metrics through
    return true;
  }

  if (isFactMetric(metric)) {
    return isFactMetricJoinable(
      metric,
      identifierType,
      (id) => factTableMap.get(id),
      datasource.settings,
    );
  }

  return isMetricJoinable(
    metric.userIdTypes ?? [],
    identifierType,
    datasource.settings,
  );
}

export type SnapshotMetricEligibility = {
  allowed: boolean;
  reason?: string;
  clusterLevel: ClusterMetricAnalysisLevel | null;
};

/**
 * Metric eligibility must be re-checked every time a snapshot is built, not
 * only when the experiment/report is saved: a metric group can be edited, a
 * metric's type can change to quantile, a fact table can drop a column, or a
 * report's metrics can change through an endpoint with no cluster check.
 */
export function getSnapshotMetricEligibility({
  metricId,
  metricMap,
  factTableMap,
  datasource,
  exposureQueryIdentifierType,
  clusterSubUnitIdentifier,
  isSwitchback,
}: {
  metricId: string;
  metricMap: Map<string, ExperimentMetricInterface>;
  factTableMap: FactTableMap;
  datasource?: DataSourceInterface;
  exposureQueryIdentifierType?: string;
  clusterSubUnitIdentifier?: string | null;
  isSwitchback?: boolean;
}): SnapshotMetricEligibility {
  if (!clusterSubUnitIdentifier) {
    if (
      !isJoinableMetric({
        metricId,
        metricMap,
        factTableMap,
        identifierType: exposureQueryIdentifierType,
        datasource,
      })
    ) {
      return { allowed: false, clusterLevel: null };
    }
    if (isSwitchback) {
      const metric = metricMap.get(metricId);
      // Be lenient with unknown metrics; the query builder surfaces them.
      if (metric) {
        const eligibility = getSwitchbackMetricEligibility(metric);
        if (!eligibility.allowed) {
          return {
            allowed: false,
            reason: eligibility.reason,
            clusterLevel: null,
          };
        }
      }
    }
    return { allowed: true, clusterLevel: null };
  }

  const metric = metricMap.get(metricId);
  if (!metric) {
    // Be lenient and let unknown metrics through; the query builder surfaces
    // missing metrics.
    return { allowed: true, clusterLevel: null };
  }

  if (isSwitchback) {
    const switchbackEligibility = getSwitchbackMetricEligibility(metric);
    if (!switchbackEligibility.allowed) {
      return {
        allowed: false,
        reason: switchbackEligibility.reason,
        clusterLevel: null,
      };
    }
  }

  const eligibility = getClusterExperimentMetricEligibility(metric, {
    clusterIdentifier: exposureQueryIdentifierType,
    clusterSubUnitIdentifier,
    getFactTable: (factTableId) => factTableMap.get(factTableId),
    datasourceSettings: datasource?.settings,
  });
  if (!eligibility.allowed) {
    return { allowed: false, reason: eligibility.reason, clusterLevel: null };
  }
  return { allowed: true, clusterLevel: eligibility.level };
}

export function createMetricEligibilityResolver(params: {
  metricMap: Map<string, ExperimentMetricInterface>;
  factTableMap: FactTableMap;
  datasource?: DataSourceInterface;
  exposureQueryIdentifierType?: string;
  clusterSubUnitIdentifier?: string | null;
  isSwitchback?: boolean;
}): {
  getMetricEligibility: (metricId: string) => SnapshotMetricEligibility;
  isEligible: (metricId: string) => boolean;
} {
  const cache = new Map<string, SnapshotMetricEligibility>();
  const getMetricEligibility = (
    metricId: string,
  ): SnapshotMetricEligibility => {
    const cached = cache.get(metricId);
    if (cached) return cached;
    const eligibility = getSnapshotMetricEligibility({ metricId, ...params });
    cache.set(metricId, eligibility);
    return eligibility;
  };
  return {
    getMetricEligibility,
    isEligible: (metricId: string) => getMetricEligibility(metricId).allowed,
  };
}

type SnapshotSettingsArgs = {
  experiment: ExperimentInterface;
  phaseIndex: number;
  dimension: string | null;
  regressionAdjustmentEnabled: boolean;
  orgPriorSettings: MetricPriorSettings | undefined;
  settingsForSnapshotMetrics: MetricSnapshotSettings[];
  metricMap: Map<string, ExperimentMetricInterface>;
  factTableMap: FactTableMap;
  metricGroups: MetricGroupInterface[];
  reweight?: boolean;
  datasource?: DataSourceInterface;
  useStickyBucketing?: boolean;
  cutoff?: Date | null;
};

export function getSnapshotSettings({
  experiment,
  phaseIndex,
  dimension,
  regressionAdjustmentEnabled,
  orgPriorSettings,
  settingsForSnapshotMetrics,
  metricMap,
  factTableMap,
  metricGroups,
  reweight,
  datasource,
  useStickyBucketing,
  cutoff,
}: SnapshotSettingsArgs): ExperimentSnapshotSettings {
  const phase = experiment.phases[phaseIndex];
  if (!phase) {
    throw new Error("Invalid snapshot phase");
  }

  const defaultPriorSettings = orgPriorSettings ?? {
    override: false,
    proper: false,
    mean: 0,
    stddev: DEFAULT_PROPER_PRIOR_STDDEV,
  };

  const queries = datasource?.settings?.queries?.exposure || [];
  // Resolved here so every runner uses the query the planner did
  const exposureQueryId = getExperimentExposureQueryId(experiment);
  const exposureQuery = queries.find((q) => q.id === exposureQueryId);
  // A missing query is left to the query builder to surface.
  if (exposureQuery) {
    assertExposureQueryDeclaresIdentifierType(
      exposureQuery,
      experiment.exposureQueryIdentifierType,
    );
  }
  const exposureQueryIdentifierType = resolveAnalysisIdentifierType(
    exposureQuery,
    experiment.exposureQueryIdentifierType,
  );

  const clusterSubUnitIdentifier = experiment.isClusterExperiment
    ? experiment.clusterSubUnitIdentifier
    : undefined;

  if (experiment.isSwitchback) {
    if (experiment.variations.length !== 2) {
      throw new Error(
        "Switchback experiments must have exactly 2 variations. Edit the experiment to fix its configuration before analyzing.",
      );
    }
    if (
      isUnsupportedSwitchbackCombination({
        type: experiment.type,
        isSwitchback: experiment.isSwitchback,
      })
    ) {
      throw new Error(SWITCHBACK_COMBINATION_NOT_SUPPORTED_MESSAGE);
    }
  }

  const switchbackSchedule = experiment.isSwitchback
    ? getSwitchbackScheduleHours(experiment)
    : null;
  const switchbackSettings: SnapshotSwitchbackSettings | undefined =
    switchbackSchedule
      ? {
          periodHours: switchbackSchedule.periodHours,
          burnInHours: switchbackSchedule.burnInHours,
          burnOutHours: switchbackSchedule.burnOutHours,
          randomizationUnit: clusterSubUnitIdentifier ? "cluster" : "user",
          periodAnchorDate: phase.dateStarted,
        }
      : undefined;

  if (experiment.isSwitchback && dimension) {
    const isUserRandomized = !clusterSubUnitIdentifier;
    if (!isUserRandomized) {
      throw new Error(
        "Cluster/region switchback experiments don't support dimension breakdowns yet.",
      );
    }
    if (!isSwitchbackBreakdownDimensionId(dimension)) {
      throw new Error(
        "Switchback experiments support only unit-level dimension breakdowns " +
          "(user or exposure-query dimensions). Date, metric-date, and " +
          "activation dimensions, which split a unit across values, aren't allowed.",
      );
    }
  }

  const { getMetricEligibility, isEligible } = createMetricEligibilityResolver({
    metricMap,
    factTableMap,
    datasource,
    exposureQueryIdentifierType,
    clusterSubUnitIdentifier,
    isSwitchback: !!switchbackSettings,
  });

  // expand metric groups and scrub metrics that can't be analyzed
  let goalMetrics = expandMetricGroups(
    experiment.goalMetrics,
    metricGroups,
  ).filter(isEligible);
  let secondaryMetrics = expandMetricGroups(
    experiment.secondaryMetrics,
    metricGroups,
  ).filter(isEligible);
  let guardrailMetrics = expandMetricGroups(
    experiment.guardrailMetrics,
    metricGroups,
  ).filter(isEligible);

  // filter invalid metrics (holdouts)
  if (experiment.type === "holdout") {
    goalMetrics = goalMetrics.filter((m) => {
      const metric = metricMap.get(m);
      return metric?.windowSettings?.type !== "conversion";
    });
    secondaryMetrics = secondaryMetrics.filter((m) => {
      const metric = metricMap.get(m);
      return metric?.windowSettings?.type !== "conversion";
    });
    guardrailMetrics = [];
  }

  // Lookback windows are counted back from the analysis end date, so they are
  // sized from it too.
  const currentDate = new Date();
  const analysisEndDate = phase.dateEnded || cutoff || currentDate;
  // A stopped holdout still sizes its window from now. Sizing it from its end
  // date changes results for every org, so that fix ships on its own.
  const holdoutWindowEndDate = phase.dateEnded ? currentDate : analysisEndDate;

  // Expand all derived metrics (slices and funnel steps) into the metricMap
  expandDerivedMetricsInMap({
    metricMap,
    factTableMap,
    experiment,
    metricGroups,
  });

  const lookbackOverride = getEffectiveLookbackOverride(
    experiment.attributionModel,
    experiment.lookbackOverride,
  );
  const phaseLookbackWindow =
    lookbackOverride?.type === "window"
      ? {
          value: lookbackOverride.value,
          unit: (lookbackOverride.valueUnit ??
            DEFAULT_LOOKBACK_OVERRIDE_VALUE_UNIT) as ConversionWindowUnit,
        }
      : lookbackOverride?.type === "date"
        ? {
            value: Math.max(
              0,
              differenceInMinutes(analysisEndDate, lookbackOverride.value, {
                roundingMethod: "ceil",
              }),
            ),
            unit: "minutes" as const,
          }
        : experiment.type === "holdout" &&
            phase.lookbackStartDate &&
            phase.lookbackStartDate < holdoutWindowEndDate
          ? {
              value: differenceInMinutes(
                holdoutWindowEndDate,
                phase.lookbackStartDate,
                {
                  roundingMethod: "ceil",
                },
              ),
              unit: "minutes" as const,
            }
          : undefined;

  const metricSettings = getAllExpandedMetricIdsFromExperiment({
    exp: {
      goalMetrics,
      secondaryMetrics,
      guardrailMetrics,
      activationMetric: experiment.activationMetric,
    },
    expandedMetricMap: metricMap,
    includeActivationMetric: true,
    metricGroups,
  })
    .map((m) =>
      getMetricForSnapshot({
        id: m,
        metricMap,
        settingsForSnapshotMetrics,
        metricOverrides: experiment.metricOverrides,
        decisionFrameworkSettings: experiment.decisionFrameworkSettings,
        phaseLookbackWindow,
        forcedWindowSettings: getForcedWindowSettings(experiment),
      }),
    )
    .filter(isDefined);

  const clusterLevelMetricIds = clusterSubUnitIdentifier
    ? metricSettings
        .map((m) => m.id)
        .filter((id) => getMetricEligibility(id).clusterLevel === "cluster")
    : [];

  // JIT initialize banditEvents in memory if missing
  if (
    experiment.type === "multi-armed-bandit" &&
    phase &&
    (!phase.banditEvents || phase.banditEvents.length === 0)
  ) {
    logger.warn(
      "JIT initializing banditEvents in memory (getSnapshotSettings)",
    );
    const weights =
      phase.variationWeights ||
      getEqualWeights(getLatestPhaseVariations(experiment).length);
    const initialBanditEvent = {
      date: phase.dateStarted || new Date(),
      banditResult: {
        currentWeights: weights,
        updatedWeights: weights,
        bestArmProbabilities: weights,
      },
    };
    phase.banditEvents = [initialBanditEvent];
  }

  const banditSettings: SnapshotBanditSettings | undefined =
    experiment.type === "multi-armed-bandit"
      ? {
          reweight: !!reweight,
          decisionMetric: experiment.goalMetrics?.[0],
          seed: Math.floor(Math.random() * 100000),
          currentWeights:
            phase?.banditEvents?.[phase.banditEvents.length - 1]?.banditResult
              ?.updatedWeights ??
            phase?.variationWeights ??
            [],
          historicalWeights:
            phase?.banditEvents
              ?.filter(
                // only keep first sign post or reweight event for
                // srm or SQL
                (event, i) => i === 0 || event.banditResult?.reweight,
              )
              .map((event) => ({
                date: event.date,
                weights: event.banditResult.updatedWeights,
                totalUsers:
                  event.banditResult?.singleVariationResults?.reduce(
                    (sum, cur) => sum + (cur.users ?? 0),
                    0,
                  ) ?? 0,
              })) ?? [],
          useFirstExposure: !useStickyBucketing,
          windowSettings:
            !!experiment.banditConversionWindowValue &&
            !!experiment.banditConversionWindowUnit
              ? {
                  type: "conversion",
                  delayValue: 0,
                  delayUnit: "hours",
                  windowValue: experiment.banditConversionWindowValue,
                  windowUnit: experiment.banditConversionWindowUnit,
                }
              : undefined,
        }
      : undefined;

  return {
    activationMetric: experiment.activationMetric || null,
    attributionModel: experiment.attributionModel || "firstExposure",
    lookbackOverride: lookbackOverride,
    skipPartialData: !!experiment.skipPartialData,
    segment: experiment.segment || "",
    queryFilter: experiment.queryFilter || "",
    datasourceId: experiment.datasource || "",
    dimensions: dimension ? [{ id: dimension }] : [],
    startDate: phase.dateStarted,
    endDate: analysisEndDate,
    experimentId: experiment.trackingKey || experiment.id,
    phase: {
      index: phaseIndex + "",
    },
    customFields: experiment.customFields,
    goalMetrics,
    secondaryMetrics,
    guardrailMetrics,
    regressionAdjustmentEnabled: getSnapshotRegressionAdjustmentEnabled({
      isSwitchback: !!switchbackSettings,
      regressionAdjustmentEnabled,
    }),
    defaultMetricPriorSettings: defaultPriorSettings,
    exposureQueryId: exposureQuery?.id ?? experiment.exposureQueryId,
    exposureQueryIdentifierType,
    isClusterExperiment: !!clusterSubUnitIdentifier,
    clusterSubUnitIdentifier,
    ...(clusterLevelMetricIds.length ? { clusterLevelMetricIds } : {}),
    metricSettings,
    variations: getLatestPhaseVariations(experiment).map((v, i) => ({
      id: v.key || i + "",
      weight: phase.variationWeights[i] || 0,
    })),
    coverage: phase.coverage ?? 1,
    banditSettings,
    switchbackSettings,
    ...(cutoff && !phase.dateEnded ? { endDateIsCutoff: true } : {}),
    plannedAt: currentDate,
  };
}

async function parseComboConstituent(
  constituentId: string,
  organization: string,
): Promise<ComboConstituent> {
  const parsed = parseDimensionId(constituentId);
  if (parsed.kind === "experiment") {
    return { type: "experiment", id: parsed.column };
  }
  if (parsed.kind === "user") {
    const obj = await findDimensionById(parsed.id, organization);
    if (obj) {
      return { type: "user", dimension: obj };
    }
    throw new Error(`Dimension "${constituentId}" not found`);
  }
  throw new Error(
    `Invalid combination dimension "${constituentId}". Each must be an Exposure Dimension ("exp:<name>") or a SQL Dimension id`,
  );
}

export async function parseDimension(
  dimension: string | null | undefined,
  slices: string[] | undefined,
  organization: string,
): Promise<Dimension | null> {
  if (!dimension) return null;

  const parsed = parseDimensionId(dimension);
  switch (parsed.kind) {
    case "experiment":
      return {
        type: "experiment",
        id: parsed.column,
        specifiedSlices: slices,
      };
    case "date":
      return { type: "date" };
    case "activation":
      return { type: "activation" };
    case "datecutoff":
      return { type: "datecutoff", cutoff: parsed.cutoff };
    case "combo":
      return {
        type: "combo",
        dimensions: await Promise.all(
          parsed.constituentIds.map((c) =>
            parseComboConstituent(c, organization),
          ),
        ),
      };
    case "invalid":
      throw new Error(parsed.reason);
    case "user": {
      const obj = await findDimensionById(parsed.id, organization);
      if (obj) {
        return { type: "user", dimension: obj };
      }
      return null;
    }
  }
}

export function determineNextDate(schedule: ExperimentUpdateSchedule | null) {
  // Default to every X hours if no organization-specific schedule is set
  let hours = EXPERIMENT_REFRESH_FREQUENCY;

  if (schedule?.type === "never") {
    return null;
  }
  if (schedule?.type === "cron") {
    try {
      const interval = cronParser.parseExpression(schedule?.cron || "");
      const next = interval.next();

      hours = (next.getTime() - Date.now()) / 1000 / 60 / 60;
    } catch (e) {
      logger.warn(e, "Failed to parse cron expression");
    }
  }
  if (schedule?.type === "stale") {
    hours = schedule?.hours || 0;
  }

  // Sanity check to make sure the next update is somewhere between 1 hour and 7 days
  if (!hours) hours = EXPERIMENT_REFRESH_FREQUENCY;
  if (hours < 1) hours = 1;
  if (hours > 168) hours = 168;
  return new Date(Date.now() + hours * 60 * 60 * 1000);
}

/**
 * Latest fact timestamp an incremental refresh may load into its metric
 * sources. The scan's MAX(timestamp) becomes the source watermark, so a running
 * phase must stop at its analysis end date: rows past a lagged cutoff belong to
 * units that aren't in the units table yet, and the next refresh would skip
 * them. An ended phase scans to now so conversion windows can close.
 */
export function getIncrementalMetricScanEnd(
  phase: Pick<ExperimentPhase, "dateEnded"> | undefined,
  settings: Pick<ExperimentSnapshotSettings, "endDate">,
  now: Date = new Date(),
): Date {
  return phase?.dateEnded ? now : settings.endDate;
}

export function determineNextBanditSchedule(exp: ExperimentInterface): Date {
  const start = (
    exp?.banditStageDateStarted ??
    exp.phases?.slice(-1)?.[0]?.dateStarted ??
    new Date()
  ).getTime();

  if (exp.banditBurnInValue === undefined) {
    throw new Error(
      "Cannot schedule next experiment update. banditBurnInValue is unset.",
    );
  }
  if (exp.banditBurnInUnit === undefined) {
    throw new Error(
      "Cannot schedule next experiment update. banditBurnInUnit is unset.",
    );
  }
  if (exp.banditScheduleValue === undefined) {
    throw new Error(
      "Cannot schedule next experiment update. banditScheduleValue is unset.",
    );
  }
  if (exp.banditScheduleUnit === undefined) {
    throw new Error(
      "Cannot schedule next experiment update. banditScheduleUnit is unset.",
    );
  }

  const standardHoursMultiple = exp.banditScheduleUnit === "days" ? 24 : 1;
  const standardInterval =
    exp.banditScheduleValue * standardHoursMultiple * 60 * 60 * 1000;
  const elapsedTime = Date.now() - start;
  const intervalsPassed = Math.floor(elapsedTime / standardInterval);
  const nextStandardRunDate = new Date(
    start + (intervalsPassed + 1) * standardInterval,
  );

  if (exp.banditStage === "explore") {
    const burnInHoursMultiple = exp.banditBurnInUnit === "days" ? 24 : 1;
    const burnInRunDate = new Date(
      start + exp.banditBurnInValue * burnInHoursMultiple * 60 * 60 * 1000,
    );
    if (burnInRunDate < nextStandardRunDate) {
      return burnInRunDate;
    }
  }

  return nextStandardRunDate;
}

export function resetExperimentBanditSettings({
  experiment,
  metricMap,
  changes,
  settings,
  preserveExistingBanditEvents,
}: {
  experiment: ExperimentInterface | Omit<ExperimentInterface, "id">;
  metricMap?: Map<string, ExperimentMetricInterface>;
  changes?: Changeset;
  settings: ScopedSettings;
  preserveExistingBanditEvents?: boolean;
}): Changeset {
  if (!changes) changes = {};
  if (!changes.phases) changes.phases = [...experiment.phases];
  const phase = changes.phases.length - 1;

  // 1 goal metric
  let goalMetric: string | undefined =
    changes.goalMetrics?.[0] || experiment.goalMetrics?.[0];
  changes.goalMetrics = goalMetric ? [goalMetric] : [];

  // No empty datasource allowed. If empty, remove the metric to block starting.
  const dataSource = changes.datasource || experiment.datasource;
  if (!dataSource) {
    goalMetric = undefined;
    changes.goalMetrics = [];
  }

  // Percentile caps on either tail are incompatible with Bandits.
  if (goalMetric && metricMap) {
    const metric = metricMap.get(goalMetric);
    if (metric && needsPercentileCapSubquery(metric)) {
      changes.goalMetrics = [];
    }
  }

  // Scrub invalid settings:
  // stats engine
  changes.statsEngine = "bayesian";
  // activation metric
  changes.activationMetric = undefined;
  // segments
  changes.segment = undefined;
  // conversion windows
  changes.attributionModel = "firstExposure";
  // custom SQL filter
  changes.queryFilter = undefined;
  // metric overrides
  changes.metricOverrides = undefined;

  // Reset bandit stage
  if (!preserveExistingBanditEvents) {
    changes.banditStage = "explore";
    changes.banditStageDateStarted = new Date();

    // Set equal weights, over the variations this change leaves
    const weights = getEqualWeights(
      getLatestPhaseVariations({ ...experiment, ...changes }).length ?? 0,
    );
    // A copy: the phases array is shallow, so its entries are the caller's.
    changes.phases[phase] = {
      ...changes.phases[phase],
      variationWeights: weights,
      // Log first weight change event
      banditEvents: [
        {
          date: new Date(),
          banditResult: {
            currentWeights: weights,
            updatedWeights: weights,
            bestArmProbabilities: weights,
          },
        },
      ],
    };
  } else {
    // Even when preserving existing events, ensure banditEvents exists and has at least one event
    const changesBanditEvents = changes.phases[phase]?.banditEvents;
    const experimentBanditEvents = experiment.phases[phase]?.banditEvents;
    const hasValidBanditEvents =
      (changesBanditEvents && changesBanditEvents.length > 0) ||
      (experimentBanditEvents && experimentBanditEvents.length > 0);

    if (!hasValidBanditEvents) {
      logger.warn(
        "initializing missing banditEvents (resetExperimentBanditSettings)",
      );
      const weights =
        changes.phases[phase].variationWeights ||
        experiment.phases[phase]?.variationWeights ||
        getEqualWeights(getLatestPhaseVariations(experiment).length ?? 0);
      changes.phases[phase] = {
        ...changes.phases[phase],
        banditEvents: [
          {
            date:
              changes.phases[phase].dateStarted ||
              experiment.phases[phase]?.dateStarted ||
              new Date(),
            banditResult: {
              currentWeights: weights,
              updatedWeights: weights,
              bestArmProbabilities: weights,
            },
          },
        ],
      };
    }
  }

  // Scheduling
  // ensure bandit scheduling exists
  changes.banditScheduleValue =
    changes.banditScheduleValue ??
    experiment.banditScheduleValue ??
    settings.banditScheduleValue.value;
  changes.banditScheduleUnit =
    changes.banditScheduleUnit ??
    experiment.banditScheduleUnit ??
    settings.banditScheduleUnit.value;
  changes.banditBurnInValue =
    changes.banditBurnInValue ??
    experiment.banditBurnInValue ??
    settings.banditBurnInValue.value;
  changes.banditBurnInUnit =
    changes.banditBurnInUnit ??
    experiment.banditBurnInUnit ??
    settings.banditBurnInUnit.value;
  // schedule
  changes.nextSnapshotAttempt = determineNextBanditSchedule({
    ...experiment,
    ...changes,
  } as ExperimentInterface);

  return changes;
}

/**
 * Keeps visual changesets and URL redirects aligned when an experiment's
 * variations or phases (e.g. weights) change.
 */
export async function syncVisualChangesetsAndUrlRedirectsForExperiment({
  context,
  updated,
}: {
  context: ReqContext | ApiReqContext;
  updated: ExperimentInterface;
}): Promise<void> {
  const visualChangesets = await findVisualChangesetsByExperiment(
    updated.id,
    context.org.id,
  );

  if (visualChangesets.length) {
    await Promise.all(
      visualChangesets.map((vc) =>
        syncVisualChangesWithVariations({
          visualChangeset: vc,
          owner: new ExperimentChangesetOwner(context, updated),
          context,
        }),
      ),
    );
  }

  const urlRedirects = await context.models.urlRedirects.findByExperiment(
    updated.id,
  );
  if (urlRedirects.length) {
    await Promise.all(
      urlRedirects.map((urlRedirect) =>
        context.models.urlRedirects.syncURLRedirectsWithVariations(
          urlRedirect,
          updated,
        ),
      ),
    );
  }
}

export function updateExperimentBanditSettings({
  experiment,
  changes,
  snapshot,
  reweight = false,
  isScheduled = false,
}: {
  experiment: ExperimentInterface;
  changes?: Changeset;
  snapshot?: ExperimentSnapshotInterface;
  reweight?: boolean;
  isScheduled?: boolean;
}): Changeset {
  const computeFailure = snapshot
    ? findAnalysisComputeFailure(getSnapshotAnalysis(snapshot))
    : null;
  if (computeFailure !== null) {
    throw new Error(
      `Bandit analysis failed: ${
        computeFailure.errorMessage ||
        `Metric ${computeFailure.metricId} failed to compute`
      }`,
    );
  }

  if (!changes) changes = {};
  if (!changes.phases) {
    changes.phases = cloneDeep<ExperimentPhase[]>(experiment.phases);
  }
  const phase = changes.phases.length - 1;

  const banditResult: BanditResult | undefined = snapshot?.banditResult;
  const snapshotDateCreated =
    snapshot?.analyses?.[0]?.dateCreated ?? new Date();

  // Check if we need to move from explore to exploit phase:
  let startNextbanditStage = false;
  if (experiment.banditStage === "explore") {
    if (!isScheduled && reweight) {
      // manual reweights during explore immediately start the exploit phase
      startNextbanditStage = true;
    } else {
      // if we are past the explore period, start the exploit phase
      const banditStageStartDate =
        experiment?.banditStageDateStarted ??
        experiment.phases[phase]?.dateStarted ??
        new Date();
      const hoursMultiple = experiment.banditBurnInUnit === "days" ? 24 : 1;
      const exploitInterval =
        (experiment.banditBurnInValue ?? 0) * hoursMultiple * 60 * 60 * 1000;

      if (
        snapshotDateCreated.getTime() >
        banditStageStartDate.getTime() + exploitInterval
      ) {
        if (isScheduled) reweight = true;
        startNextbanditStage = true;
      }
    }
  }

  if (startNextbanditStage) {
    changes.banditStage = "exploit";
    changes.banditStageDateStarted = new Date();
  }

  // Apply the bandit results:
  if (banditResult) {
    if (reweight) {
      // apply the latest weights (SDK level)
      changes.phases[phase].variationWeights = banditResult.updatedWeights;
      // re-randomize to reduce bias (in cases of multiple exposures / failed sticky bucketing)
      changes.phases[phase].seed = uuidv4();
    } else {
      // ignore (revert) the weight changes
      banditResult.updatedWeights = changes.phases[phase].variationWeights;
    }

    // log weight change event
    if (!changes.phases[phase].banditEvents) {
      changes.phases[phase].banditEvents = [];
    }
    changes.phases[phase].banditEvents?.push({
      date: snapshotDateCreated,
      banditResult: { ...banditResult, reweight },
      snapshotId: snapshot?.id,
    });
  } else if (snapshot) {
    logger.error(
      {
        eid: experiment.id,
        snapshot,
      },
      "No bandit results present, skipping bandit event log",
    );
  }

  // scheduling
  if (
    changes.banditStage === "exploit" ||
    experiment.banditStage === "exploit"
  ) {
    changes.nextSnapshotAttempt = determineNextBanditSchedule({
      ...experiment,
      ...changes,
    } as ExperimentInterface);
  }

  return changes;
}

export function getExperimentQueryMetadata(
  experiment: ExperimentInterface,
): ExperimentQueryMetadata {
  return {
    experimentId: experiment.id,
    experimentOwner: experiment.owner || undefined,
    experimentProject: experiment.project || undefined,
    experimentTags: experiment.tags.length > 0 ? experiment.tags : undefined,
  };
}

export function getSnapshotQueryMetadata(
  snapshot: ExperimentSnapshotInterface,
): Pick<ExperimentQueryMetadata, "snapshotTriggeredBy" | "snapshotType"> {
  return {
    snapshotTriggeredBy: snapshot.triggeredBy,
    snapshotType: snapshot.type,
  };
}

export type ExperimentSnapshotQueryRunner =
  | ExperimentResultsQueryRunner
  | ExperimentIncrementalRefreshQueryRunner
  | ExperimentIncrementalRefreshExploratoryQueryRunner;

type SnapshotQueryRunnerFamily =
  | "results"
  | "incremental"
  | "incremental-exploratory";

export function resolveSnapshotRunner({
  datasource,
  experiment,
  snapshotType,
  hasSnapshotDimensions,
  hasMaterializedUnitsTable,
}: {
  datasource: DataSourceInterface;
  experiment: ExperimentInterface;
  snapshotType: SnapshotType;
  hasSnapshotDimensions: boolean;
  hasMaterializedUnitsTable: boolean;
}): {
  runnerFamily: SnapshotQueryRunnerFamily;
  incrementalFallbackReason: string | null;
  dimensionBlockedOnOverallResults?: true;
} {
  if (
    !isExperimentCoveredByIncrementalPipeline(
      datasource.settings.pipelineSettings,
      experiment.id,
    )
  ) {
    return { runnerFamily: "results", incrementalFallbackReason: null };
  }

  const unsupportedTypeReason = getUnsupportedIncrementalExperimentTypeReason(
    experiment.type,
  );
  if (unsupportedTypeReason) {
    return {
      runnerFamily: "results",
      incrementalFallbackReason: unsupportedTypeReason,
    };
  }

  const unsupportedSwitchbackReason = getUnsupportedIncrementalSwitchbackReason(
    experiment.isSwitchback,
  );
  if (unsupportedSwitchbackReason) {
    return {
      runnerFamily: "results",
      incrementalFallbackReason: unsupportedSwitchbackReason,
    };
  }

  if (snapshotType === "exploratory") {
    // Exploratory snapshots can use the incremental runner only after Overall
    // Results have materialized the units table.
    if (!hasMaterializedUnitsTable) {
      return {
        runnerFamily: "results",
        incrementalFallbackReason:
          "No materialized units table yet for Overall Results.",
        // Only a breakdown is blocked by this. A dimensionless run is what
        // materializes the units table in the first place.
        ...(hasSnapshotDimensions
          ? { dimensionBlockedOnOverallResults: true as const }
          : {}),
      };
    }
    return {
      runnerFamily: hasSnapshotDimensions
        ? "incremental-exploratory"
        : "incremental",
      incrementalFallbackReason: null,
    };
  }

  return { runnerFamily: "incremental", incrementalFallbackReason: null };
}

function getSnapshotQueryRunnerKind({
  runnerFamily,
  fullRefresh,
}: {
  runnerFamily: SnapshotQueryRunnerFamily;
  fullRefresh: boolean;
}): SnapshotQueryRunnerKind {
  switch (runnerFamily) {
    case "results":
      return "results";
    case "incremental":
      return fullRefresh ? "incremental-full" : "incremental-update";
    case "incremental-exploratory":
      return "incremental-exploratory";
    default:
      runnerFamily satisfies never;
      throw new Error(`Unknown snapshot runner family: ${runnerFamily}`);
  }
}

/**
 * Determines if a full refresh is needed for an incremental experiment snapshot.
 *
 * Returns true in the following cases:
 * - A full refresh is explicitly requested (`useCache` is false).
 * - There is no prior incremental state for this experiment.
 * - The state document exists but has no `unitsTableFullName`, meaning
 *   the warehouse units table was never created (e.g., the initial attempt failed).
 */
function resolveFullRefresh(
  useCache: boolean,
  incrementalRefreshModel: IncrementalRefreshInterface | null,
): { fullRefresh: boolean; fullRefreshReason: string | null } {
  if (!useCache) {
    return {
      fullRefresh: true,
      fullRefreshReason: "Full refresh explicitly requested.",
    };
  }

  if (!incrementalRefreshModel) {
    return {
      fullRefresh: true,
      fullRefreshReason:
        "No prior Incremental Pipeline state for this experiment.",
    };
  }

  if (!incrementalRefreshModel.unitsTableFullName) {
    return {
      fullRefresh: true,
      fullRefreshReason: "Units table was never materialized by a prior run.",
    };
  }

  return { fullRefresh: false, fullRefreshReason: null };
}

type IncrementalRefreshPrerequisiteArgs = {
  org: OrganizationInterface;
  integration: SourceIntegrationInterface;
  experiment: ExperimentInterface;
  metricMap: Map<string, ExperimentMetricInterface>;
  snapshotSettings: ExperimentSnapshotSettings;
  incrementalRefreshModel: IncrementalRefreshInterface | null;
};

async function getOverallResultsFullRefreshError({
  prerequisites,
}: {
  prerequisites: IncrementalRefreshPrerequisiteArgs;
}): Promise<string | null> {
  try {
    await assertIncrementalRefreshPrerequisites({
      ...prerequisites,
      analysisType: "main-fullRefresh",
    });
    return null;
  } catch (error) {
    return getErrorMessage(error);
  }
}

/**
 * In case we cannot run an incremental update as planned, we need to determine
 * the best fallback strategy.
 *
 * - If this is from the scheduled job and the error is an
 *   `ExperimentIncrementalPipelineRequiresFullRefreshError`, we can
 *   promote the scheduled job to a full refresh.
 * - Otherwise, we downgrade to the non-incremental results runner.
 */
async function resolveIncrementalPrerequisiteFailure({
  error,
  decision,
  experiment,
  triggeredBy,
  snapshotType,
  fullRefresh,
  fullRefreshReason,
  prerequisites,
  throwOnErrorInsteadOfFallback,
}: {
  error: unknown;
  decision: {
    runnerFamily: SnapshotQueryRunnerFamily;
    incrementalFallbackReason: string | null;
  };
  experiment: ExperimentInterface;
  triggeredBy: SnapshotTriggeredBy;
  snapshotType: SnapshotType;
  fullRefresh: boolean;
  fullRefreshReason: string | null;
  prerequisites: IncrementalRefreshPrerequisiteArgs;
  throwOnErrorInsteadOfFallback: boolean;
}): Promise<{
  runnerFamily: SnapshotQueryRunnerFamily;
  incrementalFallbackReason: string | null;
  fullRefresh: boolean;
  fullRefreshReason: string | null;
}> {
  const validationError =
    error instanceof ExperimentIncrementalPipelineRequiresFullRefreshError
      ? error.details.reason
      : getErrorMessage(error);
  const canPromoteToFullRefresh =
    error instanceof ExperimentIncrementalPipelineRequiresFullRefreshError &&
    triggeredBy === "schedule" &&
    snapshotType === "standard" &&
    !fullRefresh;

  if (canPromoteToFullRefresh) {
    try {
      await assertIncrementalRefreshPrerequisites({
        ...prerequisites,
        analysisType: "main-fullRefresh",
      });
      logger.info(
        `Experiment ${experiment.id}: scheduled incremental refresh requires a full refresh (${validationError}); running a full refresh automatically.`,
      );
      return {
        ...decision,
        incrementalFallbackReason: null,
        fullRefresh: true,
        fullRefreshReason: validationError,
      };
    } catch (fullRefreshError) {
      const fullRefreshValidationError = getErrorMessage(fullRefreshError);
      logger.info(
        `Experiment ${experiment.id} does not support incremental refresh even as a full refresh: ${fullRefreshValidationError}`,
      );
      return {
        runnerFamily: "results",
        incrementalFallbackReason: fullRefreshValidationError,
        fullRefresh,
        fullRefreshReason,
      };
    }
  }

  if (
    throwOnErrorInsteadOfFallback &&
    error instanceof ExperimentIncrementalPipelineRequiresFullRefreshError
  ) {
    throw error;
  }

  logger.info(
    `Experiment ${experiment.id} does not support incremental refresh: ${validationError}`,
  );
  return {
    runnerFamily: "results",
    incrementalFallbackReason: validationError,
    fullRefresh,
    fullRefreshReason,
  };
}

async function planSnapshotQueryRunner({
  organization,
  datasource,
  integration,
  snapshotSettings,
  metricMap,
  experiment,
  incrementalRefreshModel,
  latestOverallSnapshotId,
  snapshotType,
  fullRefresh,
  fullRefreshReason,
  triggeredBy,
  throwOnErrorInsteadOfFallback,
  isLatestPhase,
}: {
  organization: OrganizationInterface;
  datasource: DataSourceInterface;
  integration: SourceIntegrationInterface;
  snapshotSettings: ExperimentSnapshotSettings;
  metricMap: Map<string, ExperimentMetricInterface>;
  experiment: ExperimentInterface;
  incrementalRefreshModel: IncrementalRefreshInterface | null;
  latestOverallSnapshotId: string | null;
  snapshotType: SnapshotType;
  fullRefresh: boolean;
  fullRefreshReason: string | null;
  triggeredBy: SnapshotTriggeredBy;
  throwOnErrorInsteadOfFallback: boolean;
  isLatestPhase: boolean;
}): Promise<{
  runnerFamily: SnapshotQueryRunnerFamily;
  incrementalFallbackReason: string | null;
  fullRefresh: boolean;
  fullRefreshReason: string | null;
}> {
  const decision = resolveSnapshotRunner({
    datasource,
    experiment,
    snapshotType,
    hasSnapshotDimensions: snapshotSettings.dimensions.length > 0,
    hasMaterializedUnitsTable: !!incrementalRefreshModel?.unitsTableFullName,
  });

  const prerequisites: IncrementalRefreshPrerequisiteArgs = {
    org: organization,
    integration,
    experiment,
    metricMap,
    snapshotSettings,
    incrementalRefreshModel,
  };

  if (decision.dimensionBlockedOnOverallResults) {
    const unavailableReason = isLatestPhase
      ? await getOverallResultsFullRefreshError({ prerequisites })
      : null;
    if (isLatestPhase && throwOnErrorInsteadOfFallback && !unavailableReason) {
      throw new ExperimentIncrementalPipelineRequiresFullRefreshError(
        "Overall Results have not been computed yet, so there is no units table for a dimension breakdown to read.",
      );
    }
    return {
      runnerFamily: "results",
      incrementalFallbackReason:
        unavailableReason ?? decision.incrementalFallbackReason,
      fullRefresh,
      fullRefreshReason,
    };
  }

  if (decision.runnerFamily === "results") {
    const { runnerFamily, incrementalFallbackReason } = decision;
    return {
      runnerFamily,
      incrementalFallbackReason,
      fullRefresh,
      fullRefreshReason,
    };
  }

  // Dimension breakdowns read the Overall Results units table. If experiment
  // settings drifted, Overall Results must rebuild that table first.
  if (
    decision.runnerFamily === "incremental-exploratory" &&
    incrementalRefreshModel &&
    exploratoryOverallRequiresFullRefresh({
      snapshotSettings,
      exposureQueries: datasource.settings.queries?.exposure ?? [],
      incrementalRefreshModel,
      latestOverallSnapshotId,
    })
  ) {
    const unavailableReason = isLatestPhase
      ? await getOverallResultsFullRefreshError({ prerequisites })
      : null;
    if (isLatestPhase && throwOnErrorInsteadOfFallback && !unavailableReason) {
      throw new ExperimentIncrementalPipelineRequiresFullRefreshError(
        "Overall Results require a full refresh before Dimension Results can be updated.",
      );
    }
    return {
      runnerFamily: "results",
      incrementalFallbackReason:
        unavailableReason ??
        (isLatestPhase
          ? "Overall Results need a full refresh; running non-incremental update instead of reading stale data."
          : "The requested phase's materialized units table is stale; running a non-incremental update instead."),
      fullRefresh,
      fullRefreshReason,
    };
  }

  try {
    await assertIncrementalRefreshPrerequisites({
      ...prerequisites,
      analysisType: fullRefresh
        ? "main-fullRefresh"
        : snapshotType !== "standard"
          ? "exploratory"
          : "main-update",
    });
    return {
      ...decision,
      fullRefresh,
      fullRefreshReason,
    };
  } catch (error) {
    return resolveIncrementalPrerequisiteFailure({
      error,
      decision,
      experiment,
      triggeredBy,
      snapshotType,
      fullRefresh,
      fullRefreshReason,
      prerequisites,
      throwOnErrorInsteadOfFallback,
    });
  }
}

type RunnableSnapshot = ExperimentSnapshotInterface & {
  runnerKind: SnapshotQueryRunnerKind;
};

export type PlannedSnapshot = {
  snapshot: RunnableSnapshot;
  useCache: boolean;
  fullRefresh: boolean;
  settingsForSnapshotMetrics: MetricSnapshotSettings[];
  incrementalFallbackReason: string | null;
  fullRefreshReason: string | null;
};

export type PlannedResultsUpdate = {
  main: PlannedSnapshot;
  // One per dimension. Its snapshot is stored as queued, and the DAG starts
  // it once the main snapshot succeeds.
  queuedBreakdowns: { dimension: string; snapshot: RunnableSnapshot }[];
  // Stored only when something runs behind the main snapshot
  dag: { nodes: DagNode[] };
};

function shouldIncrementalThrowErrorInsteadOfFallback(
  useCache: boolean,
  triggeredBy: SnapshotTriggeredBy,
  throwIfRequiresFullRefresh?: boolean,
): boolean {
  if (!useCache) {
    return false;
  }

  // A request-path caller will act on the error and resubmit, so surface it
  // instead of guessing from triggeredBy (which a public API caller controls).
  if (throwIfRequiresFullRefresh) {
    return true;
  }

  switch (triggeredBy) {
    case "manual":
      return true;
    case "manual-dashboard":
    case "schedule":
    case "update-dashboards":
    case "dag":
      return false;
    default: {
      triggeredBy satisfies never;
      return false;
    }
  }
}

async function getSnapshotSettingsArgs({
  experiment,
  context,
  datasource,
  type,
  triggeredBy,
  phaseIndex,
  defaultAnalysisSettings,
  settingsForSnapshotMetrics,
  metricMap,
  factTableMap,
  reweight,
  cutoff,
}: {
  experiment: ExperimentInterface;
  context: ReqContext | ApiReqContext;
  datasource: DataSourceInterface;
  type: SnapshotType;
  triggeredBy: SnapshotTriggeredBy;
  phaseIndex: number;
  defaultAnalysisSettings: ExperimentSnapshotAnalysisSettings;
  settingsForSnapshotMetrics: MetricSnapshotSettings[];
  metricMap: Map<string, ExperimentMetricInterface>;
  factTableMap: FactTableMap;
  reweight?: boolean;
  cutoff?: Date | null;
}): Promise<SnapshotSettingsArgs> {
  const { org: organization } = context;
  const dimension = defaultAnalysisSettings.dimensions[0] || null;
  const metricGroups = await context.models.metricGroups.getAll();

  const phase = experiment.phases[phaseIndex];
  const scheduledCutoff =
    triggeredBy === "schedule" &&
    type === "standard" &&
    experiment.type !== "multi-armed-bandit"
      ? getScheduledAnalysisEndDate(
          organization.settings?.updateSchedule ?? null,
        )
      : null;
  return {
    experiment,
    phaseIndex,
    orgPriorSettings: organization.settings?.metricDefaults?.priorSettings,
    dimension,
    regressionAdjustmentEnabled: !!defaultAnalysisSettings.regressionAdjusted,
    settingsForSnapshotMetrics,
    metricMap,
    factTableMap,
    metricGroups,
    reweight,
    datasource,
    useStickyBucketing:
      organization.settings?.useStickyBucketing &&
      !experiment.disableStickyBucketing,
    // `null` is a decided "no cutoff"; only an omitted one is derived here, so
    // the scheduled job's own cutoff and clock are kept. The job skips a cutoff
    // before the phase started; a REST call analyzes through now instead.
    cutoff:
      cutoff !== undefined
        ? cutoff
        : scheduledCutoff &&
            phase &&
            scheduledCutoff > (phase.lookbackStartDate ?? phase.dateStarted)
          ? scheduledCutoff
          : null,
  };
}

async function getIncrementalRefreshModelForPlan({
  context,
  experiment,
  phaseIndex,
  datasource,
  snapshotSettings,
}: {
  context: ReqContext | ApiReqContext;
  experiment: ExperimentInterface;
  phaseIndex: number;
  datasource: DataSourceInterface;
  snapshotSettings: ExperimentSnapshotSettings;
}): Promise<IncrementalRefreshInterface | null> {
  const incrementalRefresh =
    await context.models.incrementalRefresh.getByExperimentIdAndPhase(
      experiment.id,
      phaseIndex,
    );
  if (incrementalRefresh) return incrementalRefresh;

  // A pre-phase document belongs to the phase whose settings hash it matches,
  // not to whatever phase is latest now. The hash reads none of the dimensions
  // that are planned from this document, so it is taken before they are.
  const legacyDoc =
    await context.models.incrementalRefresh.getLegacyByExperimentIdWithoutPhase(
      experiment.id,
    );
  return legacyDoc &&
    legacyDocDescribesPhase({
      legacyDoc,
      snapshotSettings,
      exposureQueries: datasource.settings.queries?.exposure ?? [],
    })
    ? legacyDoc
    : null;
}

function buildSnapshotContent({
  organization,
  experiment,
  phase,
  type,
  dimension,
  snapshotSettings,
  triggeredBy,
  defaultAnalysisSettings,
  additionalAnalysisSettings,
}: {
  organization: string;
  experiment: string;
  phase: number;
  type: SnapshotType;
  dimension: string | null;
  snapshotSettings: ExperimentSnapshotSettings;
  triggeredBy: SnapshotTriggeredBy;
  defaultAnalysisSettings: ExperimentSnapshotAnalysisSettings;
  additionalAnalysisSettings: ExperimentSnapshotAnalysisSettings[];
}): ExperimentSnapshotInterface {
  return {
    id: generateId("snp_"),
    organization,
    experiment,
    runStarted: new Date(),
    error: "",
    dateCreated: new Date(),
    phase,
    queries: [],
    dimension: dimension || null,
    settings: snapshotSettings,
    type,
    triggeredBy,
    unknownVariations: [],
    multipleExposures: 0,
    analyses: [
      {
        analysisKey: buildAnalysisKey(),
        dateCreated: new Date(),
        results: [],
        settings: defaultAnalysisSettings,
        status: "running",
      },
      ...additionalAnalysisSettings
        .filter((a) => isAnalysisAllowed(snapshotSettings, a))
        .map((a) => {
          const analysis: ExperimentSnapshotAnalysis = {
            analysisKey: buildAnalysisKey(),
            dateCreated: new Date(),
            results: [],
            settings: a,
            status: "running",
          };
          return analysis;
        }),
    ],
    status: "running",
  };
}

async function resolveSnapshotRunnerAndSource({
  context,
  experiment,
  datasource,
  snapshotSettings,
  metricMap,
  incrementalRefreshModel,
  type,
  triggeredBy,
  phaseIndex,
  useCache,
  throwIfRequiresFullRefresh,
}: {
  context: ReqContext | ApiReqContext;
  experiment: ExperimentInterface;
  datasource: DataSourceInterface;
  snapshotSettings: ExperimentSnapshotSettings;
  metricMap: Map<string, ExperimentMetricInterface>;
  incrementalRefreshModel: IncrementalRefreshInterface | null;
  type: SnapshotType;
  triggeredBy: SnapshotTriggeredBy;
  phaseIndex: number;
  useCache: boolean;
  throwIfRequiresFullRefresh?: boolean;
}): Promise<{
  runnerPlan: Awaited<ReturnType<typeof planSnapshotQueryRunner>>;
  sourceSnapshot: ExperimentSnapshotInterface | null;
}> {
  const {
    fullRefresh: standardFullRefresh,
    fullRefreshReason: standardFullRefreshReason,
  } = resolveFullRefresh(useCache, incrementalRefreshModel);
  const fullRefresh = type === "standard" ? standardFullRefresh : false;
  const fullRefreshReason =
    type === "standard" ? standardFullRefreshReason : null;

  const integration = getSourceIntegrationObject(context, datasource, true);

  let latestOverallSnapshotId: string | null = null;
  if (
    type === "exploratory" &&
    incrementalRefreshModel?.materializedBySnapshotId
  ) {
    const latestOverallSnapshot = await getLatestSuccessfulSnapshot({
      context,
      experiment: experiment.id,
      phase: phaseIndex,
    });
    latestOverallSnapshotId = latestOverallSnapshot?.id ?? null;
  }

  const runnerPlan = await planSnapshotQueryRunner({
    organization: context.org,
    datasource,
    integration,
    snapshotSettings,
    metricMap,
    experiment,
    incrementalRefreshModel,
    latestOverallSnapshotId,
    snapshotType: type,
    fullRefresh,
    fullRefreshReason,
    triggeredBy,
    throwOnErrorInsteadOfFallback: shouldIncrementalThrowErrorInsteadOfFallback(
      useCache,
      triggeredBy,
      throwIfRequiresFullRefresh,
    ),
    isLatestPhase: phaseIndex === experiment.phases.length - 1,
  });

  if (runnerPlan.runnerFamily !== "incremental-exploratory") {
    return { runnerPlan, sourceSnapshot: null };
  }

  // The snapshot whose run materialized the tables this breakdown reads is
  // the source of its freshness date. Absent for legacy docs that predate the
  // field; the UI falls back to the breakdown's own dateCreated in that case.
  const materializedBySnapshotId =
    incrementalRefreshModel?.materializedBySnapshotId;
  const sourceSnapshot = materializedBySnapshotId
    ? await findSnapshotById(context, materializedBySnapshotId)
    : null;
  if (!sourceSnapshot && materializedBySnapshotId) {
    logger.error(
      { experimentId: experiment.id, phaseIndex, materializedBySnapshotId },
      "Source snapshot for exploratory dimension breakdown not found",
    );
  }
  return { runnerPlan, sourceSnapshot };
}

function setSourceSnapshot(
  data: ExperimentSnapshotInterface,
  sourceSnapshot: ExperimentSnapshotInterface,
): void {
  data.sourceSnapshotId = sourceSnapshot.id;
  const sourceDataAsOf = getSnapshotDataAsOfDate(sourceSnapshot);
  data.sourceSnapshotDateCreated = sourceDataAsOf;
  // The source's data ends at its cutoff, otherwise at its run time.
  data.sourceSnapshotEndDate =
    getSnapshotCutoffDate(sourceSnapshot.settings) ?? sourceDataAsOf;
}

export async function planResultsUpdate({
  experiment,
  context,
  type,
  triggeredBy,
  phaseIndex,
  useCache = false,
  defaultAnalysisSettings,
  additionalAnalysisSettings,
  settingsForSnapshotMetrics,
  metricMap,
  factTableMap,
  reweight,
  throwIfRequiresFullRefresh,
  cutoff,
}: {
  experiment: ExperimentInterface;
  context: ReqContext | ApiReqContext;
  type: SnapshotType;
  triggeredBy: SnapshotTriggeredBy;
  phaseIndex: number;
  useCache?: boolean;
  defaultAnalysisSettings: ExperimentSnapshotAnalysisSettings;
  additionalAnalysisSettings: ExperimentSnapshotAnalysisSettings[];
  settingsForSnapshotMetrics: MetricSnapshotSettings[];
  metricMap: Map<string, ExperimentMetricInterface>;
  factTableMap: FactTableMap;
  reweight?: boolean;
  throwIfRequiresFullRefresh?: boolean;
  cutoff?: Date | null;
}): Promise<PlannedResultsUpdate> {
  const datasource = await getDataSourceById(context, experiment.datasource);
  if (!datasource) {
    throw new Error("Could not load data source");
  }

  const snapshotSettingsArgs = await getSnapshotSettingsArgs({
    experiment,
    context,
    datasource,
    type,
    triggeredBy,
    phaseIndex,
    defaultAnalysisSettings,
    settingsForSnapshotMetrics,
    metricMap,
    factTableMap,
    reweight,
    cutoff,
  });
  const definition = getSnapshotSettings(snapshotSettingsArgs);
  const incrementalRefreshModel = useCache
    ? await getIncrementalRefreshModelForPlan({
        context,
        experiment,
        phaseIndex,
        datasource,
        snapshotSettings: definition,
      })
    : null;

  const { runnerPlan, sourceSnapshot } = await resolveSnapshotRunnerAndSource({
    context,
    experiment,
    datasource,
    // The runner is chosen from the definition alone: the planned dimensions
    // depend on it.
    snapshotSettings: definition,
    metricMap,
    incrementalRefreshModel,
    type,
    triggeredBy,
    phaseIndex,
    useCache,
    throwIfRequiresFullRefresh,
  });
  const runnerKind = getSnapshotQueryRunnerKind({
    runnerFamily: runnerPlan.runnerFamily,
    fullRefresh: runnerPlan.fullRefresh,
  });
  const {
    queuedExposureDimensions,
    queuedStandaloneDimensions,
    ...dimensionSettings
  } = await planSnapshotDimensions({
    context,
    experiment,
    datasource,
    runnerKind,
    snapshotType: type,
    dimension: snapshotSettingsArgs.dimension,
    unitsTableDimensions: incrementalRefreshModel?.unitsDimensions ?? null,
  });
  const data = buildSnapshotContent({
    organization: experiment.organization,
    experiment: experiment.id,
    phase: phaseIndex,
    type,
    dimension: snapshotSettingsArgs.dimension,
    snapshotSettings: { ...definition, ...dimensionSettings },
    triggeredBy,
    defaultAnalysisSettings,
    additionalAnalysisSettings,
  });
  if (sourceSnapshot) {
    setSourceSnapshot(data, sourceSnapshot);
    // The tables hold nothing past the source's cutoff, so daily rates and
    // lookback windows must be sized from it too, not from now.
    const sourceCutoff = getSnapshotCutoffDate(sourceSnapshot.settings);
    if (sourceCutoff && !snapshotSettingsArgs.cutoff) {
      data.settings = {
        ...getSnapshotSettings({
          ...snapshotSettingsArgs,
          cutoff: sourceCutoff,
        }),
        ...dimensionSettings,
      };
    }
  }

  const snapshot = { ...data, runnerKind };

  return planUpdateSnapshots({
    main: {
      snapshot,
      incrementalFallbackReason: runnerPlan.incrementalFallbackReason,
      useCache,
      fullRefresh: runnerPlan.fullRefresh,
      fullRefreshReason: runnerPlan.fullRefreshReason,
      settingsForSnapshotMetrics,
    },
    queuedDimensions: [
      ...queuedExposureDimensions,
      ...queuedStandaloneDimensions.map((id) => ({ id })),
    ],
    queuedSettings: definition,
  });
}

export function planUpdateSnapshots({
  main,
  queuedDimensions,
  queuedSettings,
}: {
  main: PlannedSnapshot;
  queuedDimensions: DimensionForSnapshot[];
  queuedSettings: ExperimentSnapshotSettings;
}): PlannedResultsUpdate {
  const mainNode: DagNode = {
    id: "main",
    dependsOn: [],
    type: "experiment-snapshot",
    targetId: main.snapshot.id,
    previousTargetIds: [],
    maxAttempts: 1,
  };
  const mainAnalysisSettings = main.snapshot.analyses[0]?.settings;
  if (!queuedDimensions.length || !mainAnalysisSettings) {
    return { main, queuedBreakdowns: [], dag: { nodes: [mainNode] } };
  }
  const queuedBreakdowns = queuedDimensions.map((dimension) => ({
    dimension: dimension.id,
    snapshot: planQueuedSnapshot({
      dimension,
      settings: queuedSettings,
      mainSnapshot: main.snapshot,
      mainAnalysisSettings,
    }),
  }));

  const nodes: DagNode[] = [
    mainNode,
    ...queuedBreakdowns.map(
      ({ dimension, snapshot }): DagNode => ({
        id: dimension,
        dependsOn: ["main"],
        type: "experiment-snapshot",
        targetId: snapshot.id,
        previousTargetIds: [],
        maxAttempts: 3,
      }),
    ),
  ];
  return { main, queuedBreakdowns, dag: { nodes } };
}

// The runner and parent snapshot are set here rather than resolved
// because the main update this breakdown waits for has not run yet.
function planQueuedSnapshot({
  dimension,
  settings,
  mainSnapshot,
  mainAnalysisSettings,
}: {
  dimension: DimensionForSnapshot;
  settings: ExperimentSnapshotSettings;
  mainSnapshot: RunnableSnapshot;
  mainAnalysisSettings: ExperimentSnapshotAnalysisSettings;
}): RunnableSnapshot {
  // Copied rather than derived again: a breakdown may only read the tables
  // if it hashes to the same settings as the run that built them, and
  // regression adjustment is part of that hash.
  const defaultAnalysisSettings = {
    ...mainAnalysisSettings,
    dimensions: [dimension.id],
  };
  const data = buildSnapshotContent({
    organization: mainSnapshot.organization,
    experiment: mainSnapshot.experiment,
    phase: mainSnapshot.phase,
    type: "exploratory",
    dimension: dimension.id,
    snapshotSettings: { ...settings, dimensions: [dimension] },
    triggeredBy: "dag",
    defaultAnalysisSettings,
    additionalAnalysisSettings: getAdditionalExperimentAnalysisSettings(
      defaultAnalysisSettings,
    ),
  });
  setSourceSnapshot(data, mainSnapshot);
  return {
    ...data,
    status: "queued",
    runStarted: null,
    runnerKind: "incremental-exploratory",
  };
}

// Swaps in a rewritten main snapshot. The queued snapshots take their source
// dates from the main one, so they are stamped again.
export function replaceMainSnapshot(
  { main, queuedBreakdowns, dag }: PlannedResultsUpdate,
  snapshot: RunnableSnapshot,
): PlannedResultsUpdate {
  return {
    main: { ...main, snapshot },
    queuedBreakdowns: queuedBreakdowns.map((queued) => {
      const stamped = { ...queued.snapshot };
      setSourceSnapshot(stamped, snapshot);
      return { ...queued, snapshot: stamped };
    }),
    dag,
  };
}

// Incremental full/update mutates the per-experiment pipeline tables
// (DROP/CREATE/RENAME on units + metric-source tables), so they take the
// lock as the one writer and concurrent triggers (scheduled auto-refresh +
// manual Update) cannot race. Exploratory only _reads_ those tables, so
// breakdowns share the lock as readers; a writer never waits for them and
// interrupts them instead. The results runner only writes per-snapshot
// ephemeral tables, so it does not need this lock.
function getIncrementalRefreshLockRole(
  runnerKind: SnapshotQueryRunnerKind,
): "writer" | "reader" | null {
  switch (runnerKind) {
    case "incremental-full":
    case "incremental-update":
      return "writer";
    case "incremental-exploratory":
      return "reader";
    case "results":
      return null;
    default:
      runnerKind satisfies never;
      throw new Error(`Unknown snapshot runner kind: ${runnerKind}`);
  }
}

// Takes the lock a snapshot's runner needs. Returns the role now held, or null
// when the runner needs no lock, and throws when the lock is refused.
async function acquireIncrementalRefreshLock({
  context,
  experiment,
  datasource,
  snapshot,
}: {
  context: ReqContext | ApiReqContext;
  experiment: ExperimentInterface;
  datasource: DataSourceInterface;
  snapshot: RunnableSnapshot;
}): Promise<"writer" | "reader" | null> {
  const lockRole = getIncrementalRefreshLockRole(snapshot.runnerKind);
  if (lockRole === null) return null;

  const lockParams = {
    experimentId: experiment.id,
    phase: snapshot.phase,
    snapshotId: snapshot.id,
    legacyExperimentSettingsHash:
      getExperimentSettingsHashForIncrementalRefresh(
        snapshot.settings,
        datasource.settings.queries?.exposure ?? [],
      ),
  };
  const acquired =
    lockRole === "reader"
      ? await context.models.incrementalRefresh.acquireReaderLock({
          ...lockParams,
          request: {
            type: "dimension",
            // Planning only picks this runner for a single-dimension breakdown.
            dimension:
              snapshot.dimension ??
              snapshot.settings.dimensions.map((d) => d.id).join(","),
          },
        })
      : await context.models.incrementalRefresh.acquireLock(lockParams);
  if (!acquired) {
    const state =
      await context.models.incrementalRefresh.getByExperimentIdAndPhase(
        experiment.id,
        snapshot.phase,
      );
    const holder = state?.currentExecutionSnapshotId ?? null;
    // A phase deletion holds the lock under a token that is no snapshot.
    throw new SnapshotInProgressError(
      holder?.startsWith("snp_") ? holder : null,
    );
  }
  return lockRole;
}

// Builds the query runner for a snapshot that is now running and starts its
// analysis. `planned` is the snapshot as planned; `snapshot` is its stored
// copy, which the runner updates.
async function startSnapshotQueryRunner({
  context,
  experiment,
  integration,
  planned,
  snapshot,
  useCache,
  experimentUpdateExecutionLogger,
  metricMap,
  factTableMap,
}: {
  context: ReqContext | ApiReqContext;
  experiment: ExperimentInterface;
  integration: SourceIntegrationInterface;
  planned: RunnableSnapshot;
  snapshot: ExperimentSnapshotInterface;
  useCache: boolean;
  experimentUpdateExecutionLogger: ExperimentUpdateExecutionLogger;
  metricMap: Map<string, ExperimentMetricInterface>;
  factTableMap: FactTableMap;
}): Promise<ExperimentSnapshotQueryRunner> {
  const { runnerKind } = planned;
  const snapshotType = planned.type;
  if (!snapshotType) {
    throw new Error("Snapshot plan is missing a snapshot type");
  }

  let queryRunner: ExperimentSnapshotQueryRunner;
  switch (runnerKind) {
    case "incremental-exploratory":
      queryRunner = new ExperimentIncrementalRefreshExploratoryQueryRunner(
        context,
        snapshot,
        integration,
        false, // TODO(incremental-refresh): allow cache + cache override for exploratory queries
      );
      break;
    case "incremental-full":
    case "incremental-update":
      queryRunner = new ExperimentIncrementalRefreshQueryRunner(
        context,
        snapshot,
        integration,
        false, // always ignore cache for incremental refresh queries
      );
      break;
    case "results":
      queryRunner = new ExperimentResultsQueryRunner(
        context,
        snapshot,
        integration,
        useCache,
      );
      break;
    default:
      runnerKind satisfies never;
      throw new Error(`Unknown snapshot runner kind: ${runnerKind}`);
  }

  queryRunner.setExperimentUpdateExecutionLogger(
    experimentUpdateExecutionLogger,
  );

  const analysisProps = {
    snapshotType,
    snapshotSettings: planned.settings,
    variationNames: getLatestPhaseVariations(experiment).map((v) => v.name),
    metricMap,
    queryParentId: queryRunner.model.id,
    factTableMap,
    experimentQueryMetadata: {
      ...getExperimentQueryMetadata(experiment),
      ...getSnapshotQueryMetadata(planned),
    },
  };

  if (isIncrementalOverallUpdate(runnerKind)) {
    await (
      queryRunner as ExperimentIncrementalRefreshQueryRunner
    ).startAnalysis({
      ...analysisProps,
      experimentId: experiment.id,
      incrementalRefreshStartTime: getNewMetricsUpdate(planned)
        ? planned.settings.endDate
        : getIncrementalMetricScanEnd(
            experiment.phases[planned.phase],
            planned.settings,
          ),
      mode: { kind: runnerKind === "incremental-full" ? "full" : "update" },
    });
  } else if (runnerKind === "incremental-exploratory") {
    await (
      queryRunner as ExperimentIncrementalRefreshExploratoryQueryRunner
    ).startAnalysis({
      ...analysisProps,
      experimentId: experiment.id,
      incrementalRefreshStartTime: new Date(),
    });
  } else {
    await (queryRunner as ExperimentResultsQueryRunner).startAnalysis(
      analysisProps,
    );
  }

  return queryRunner;
}

// Releases the lock of a snapshot that failed to start and, if the snapshot
// was already stored as running, marks it as failed.
async function cleanUpFailedSnapshotStart({
  context,
  experiment,
  snapshotId,
  hasLock,
  isRunning,
  error,
  experimentUpdateExecutionLogger,
}: {
  context: ReqContext | ApiReqContext;
  experiment: ExperimentInterface;
  snapshotId: string;
  hasLock: boolean;
  isRunning: boolean;
  error: string;
  experimentUpdateExecutionLogger: ExperimentUpdateExecutionLogger | null;
}): Promise<void> {
  if (hasLock) {
    await context.models.incrementalRefresh
      .releaseLock(experiment.id, snapshotId)
      .catch((releaseErr) =>
        context.logger.warn(
          releaseErr,
          "Failed to release incremental refresh lock during error cleanup",
        ),
      );
  }

  if (isRunning) {
    await updateSnapshot({
      context,
      id: snapshotId,
      updates: { status: "error", error },
      conclusion: { concludedBy: "runner" },
      experimentUpdateExecutionLogger,
    });
  }
}

// Creates the snapshots queued behind this Overall Results update and the DAG
// that starts them.
async function createQueuedSnapshots({
  plan,
  context,
}: {
  plan: PlannedResultsUpdate;
  context: ReqContext | ApiReqContext;
}): Promise<void> {
  const findings = planDimensionFindingsForUpdate({
    context,
    experimentId: plan.main.snapshot.experiment,
    snapshot: plan.main.snapshot,
    dimensionIds: [
      ...getExposureDimensionIdsForFindings(plan.main.snapshot.settings),
      ...plan.queuedBreakdowns.map(({ dimension }) => dimension),
    ],
  });
  // The main snapshot alone runs without a stored DAG
  if (!plan.queuedBreakdowns.length && !findings) return;

  const nodes: DagNode[] = [...plan.dag.nodes];
  if (findings) {
    nodes.push({
      id: "cleanup",
      dependsOn: plan.dag.nodes.map((node) => node.id),
      startsWhenDependencies: "finished",
      type: "dimension-findings-cleanup",
      targetId: findings.id,
      previousTargetIds: [],
      maxAttempts: 1,
    });
  }
  // Create the DAG before anything it names: a node whose target was never
  // stored counts as finished, but a target with no DAG is never cleaned up.
  await context.models.dags.create({ status: "active", nodes });
  // Before the breakdowns, whose runners fill it in
  if (findings) await createDimensionFindingsForUpdate(context, findings);
  for (const { snapshot: data } of plan.queuedBreakdowns) {
    try {
      await createExperimentSnapshotModel({ context, data });
    } catch (e) {
      // The DAG treats a node whose snapshot is missing as finished, so the
      // other breakdowns still run
      logger.error(
        { err: e, experimentId: data.experiment, dimension: data.dimension },
        "Failed to queue a breakdown of an Overall Results update",
      );
    }
  }
}

export async function startPlannedResultsUpdate({
  plan,
  context,
  experiment,
  metricMap,
  factTableMap,
}: {
  plan: PlannedResultsUpdate;
  context: ReqContext | ApiReqContext;
  experiment: ExperimentInterface;
  metricMap: Map<string, ExperimentMetricInterface>;
  factTableMap: FactTableMap;
}): Promise<ExperimentSnapshotQueryRunner> {
  const { main } = plan;
  const datasource = await getDataSourceById(context, experiment.datasource);
  if (!datasource) {
    throw new Error("Could not load data source");
  }
  const integration = getSourceIntegrationObject(context, datasource, true);

  // The queued snapshot will produce these results, so a second run of the
  // same breakdown is refused whichever runner it would use. A dashboard's
  // run is let through: its blocks only take results from a run of their
  // own, never from the queued one.
  if (
    main.snapshot.dimension &&
    main.snapshot.triggeredBy !== "update-dashboards" &&
    main.snapshot.triggeredBy !== "manual-dashboard"
  ) {
    const queuedId = await findQueuedSnapshotId(context, {
      experiment: experiment.id,
      phase: main.snapshot.phase,
      dimension: main.snapshot.dimension,
    });
    if (queuedId) throw new SnapshotInProgressError(queuedId);
  }

  const lockRole = await acquireIncrementalRefreshLock({
    context,
    experiment,
    datasource,
    snapshot: main.snapshot,
  });

  let isRunning = false;
  let experimentUpdateExecutionLogger: ExperimentUpdateExecutionLogger | null =
    null;

  const newMetricsUpdate = getNewMetricsUpdate(main.snapshot);
  const sideEffects = getSnapshotSideEffects(main.snapshot);
  try {
    // Planning read the units table's dimensions before the lock was held. An
    // update that writes fewer of them than the table now holds would drop
    // the rest until the next full refresh.
    if (main.snapshot.runnerKind === "incremental-update") {
      const state =
        await context.models.incrementalRefresh.getLockedBySnapshotId(
          experiment.id,
          main.snapshot.id,
        );
      const unitsTableDimensions = state?.unitsDimensions ?? [];
      const exposureQuery = datasource.settings.queries?.exposure?.find(
        (q) => q.id === experiment.exposureQueryId,
      );
      const unitsQueryDimensions = (
        main.snapshot.settings.exposureDimensions?.unitsQuery ?? []
      ).map((d) => d.id);
      if (
        !isEqual(
          unitsQueryDimensions,
          (exposureQuery?.dimensions ?? []).filter((id) =>
            unitsTableDimensions.includes(id),
          ),
        )
      ) {
        throw new Error(
          "The units table's dimensions changed after this update was planned. Run the update again.",
        );
      }
    }

    if (newMetricsUpdate && lockRole !== null) {
      await assertIncrementalNewMetricsUpdateBase({
        context,
        snapshot: main.snapshot,
        newMetricsUpdate,
      });
    }

    if (lockRole === "writer") {
      await interruptIncrementalReaders(
        context,
        experiment.id,
        main.snapshot.id,
      );
    }

    let scheduleNextSnapshot = sideEffects.advanceUpdateSchedule;
    if (
      experiment.type === "multi-armed-bandit" &&
      main.snapshot.type !== "standard"
    ) {
      // explore tab actions should never trigger the next schedule for bandits
      scheduleNextSnapshot = false;
    }

    if (scheduleNextSnapshot) {
      const nextUpdate =
        experiment.type !== "multi-armed-bandit"
          ? determineNextDate(context.org.settings?.updateSchedule || null)
          : determineNextBanditSchedule(experiment);

      await updateExperiment({
        context,
        experiment,
        changes: {
          lastSnapshotAttempt: new Date(),
          ...(nextUpdate ? { nextSnapshotAttempt: nextUpdate } : {}),
          autoSnapshots: nextUpdate !== null,
        },
      });
    }

    const snapshot = await createExperimentSnapshotModel({
      context,
      data: main.snapshot,
    });
    isRunning = true;

    if (isIncrementalOverallUpdate(main.snapshot.runnerKind)) {
      try {
        // Whatever is still queued belongs to the cycle this update supersedes
        await deleteQueuedSnapshots(context, {
          experiment: experiment.id,
          phase: main.snapshot.phase,
        });
        await createQueuedSnapshots({ plan, context });
      } catch (e) {
        logger.error(
          { err: e, experimentId: experiment.id, snapshotId: snapshot.id },
          "Failed to queue the breakdowns of an Overall Results update",
        );
      }
    }

    experimentUpdateExecutionLogger = new ExperimentUpdateExecutionLogger(
      {
        runnerKind: main.snapshot.runnerKind,
        incrementalFallbackReason: main.incrementalFallbackReason,
        useCache: main.useCache,
        fullRefresh: main.fullRefresh,
        fullRefreshReason: main.fullRefreshReason,
      },
      { datasource },
    );

    const queryRunner = await startSnapshotQueryRunner({
      context,
      experiment,
      integration,
      planned: main.snapshot,
      snapshot,
      useCache: main.useCache,
      experimentUpdateExecutionLogger,
      metricMap,
      factTableMap,
    });

    const runningSnapshot = queryRunner.model;
    // Whenever the standard snapshot for an experiment is refreshed, also refresh the associated dashboards in the background
    if (
      sideEffects.refreshDashboards &&
      runningSnapshot.type === "standard" &&
      runningSnapshot.triggeredBy !== "manual-dashboard"
    ) {
      const defaultAnalysisSettings = runningSnapshot.analyses[0]?.settings;
      if (!defaultAnalysisSettings) {
        throw new Error("Snapshot is missing its default analysis settings");
      }

      updateExperimentDashboards({
        context,
        experiment,
        mainSnapshot: runningSnapshot,
        statsEngine: defaultAnalysisSettings.statsEngine,
        regressionAdjustmentEnabled:
          defaultAnalysisSettings.regressionAdjusted ??
          DEFAULT_REGRESSION_ADJUSTMENT_ENABLED,
        postStratificationEnabled:
          defaultAnalysisSettings.postStratificationEnabled ??
          DEFAULT_POST_STRATIFICATION_ENABLED,
        settingsForSnapshotMetrics: main.settingsForSnapshotMetrics,
        metricMap,
        factTableMap,
      });
    }

    return queryRunner;
  } catch (e) {
    await cleanUpFailedSnapshotStart({
      context,
      experiment,
      snapshotId: main.snapshot.id,
      hasLock: lockRole !== null,
      isRunning,
      error: e.message,
      experimentUpdateExecutionLogger,
    });
    throw e;
  }
}

// Starts a breakdown that an Overall Results update planned and stored as
// queued. The stored snapshot is the plan, so nothing is planned again here,
// and that update already scheduled the experiment's next one.
export async function startQueuedBreakdown({
  queued,
  context,
  experiment,
}: {
  queued: RunnableSnapshot;
  context: ReqContext | ApiReqContext;
  experiment: ExperimentInterface;
}): Promise<ExperimentSnapshotQueryRunner> {
  const datasource = await getDataSourceById(context, experiment.datasource);
  if (!datasource) {
    throw new Error("Could not load data source");
  }
  const integration = getSourceIntegrationObject(context, datasource, true);

  const metricMap = await getMetricMap(context);
  const factTableMap = await getFactTableMap(context);
  expandDerivedMetricsInMap({
    metricMap,
    factTableMap,
    experiment,
    metricGroups: await context.models.metricGroups.getAll(),
  });

  const lockRole = await acquireIncrementalRefreshLock({
    context,
    experiment,
    datasource,
    snapshot: queued,
  });

  let isRunning = false;
  let experimentUpdateExecutionLogger: ExperimentUpdateExecutionLogger | null =
    null;

  try {
    // Checked under the lock: the Overall Results run marks its snapshot
    // successful before it records itself here, and only then releases.
    const incrementalRefresh =
      await context.models.incrementalRefresh.getByExperimentIdAndPhase(
        experiment.id,
        queued.phase,
      );
    if (
      !queued.sourceSnapshotId ||
      incrementalRefresh?.materializedBySnapshotId !== queued.sourceSnapshotId
    ) {
      throw new QueuedSnapshotSupersededError(
        "The tables were not built by the Overall Results update this breakdown was queued for.",
      );
    }

    const snapshot = await startQueuedSnapshot(context, queued.id);
    if (!snapshot) {
      throw new Error("Snapshot is no longer queued");
    }
    isRunning = true;

    experimentUpdateExecutionLogger = new ExperimentUpdateExecutionLogger(
      {
        runnerKind: queued.runnerKind,
        incrementalFallbackReason: null,
        useCache: true,
        fullRefresh: false,
        fullRefreshReason: null,
      },
      { datasource },
    );

    return await startSnapshotQueryRunner({
      context,
      experiment,
      integration,
      planned: queued,
      snapshot,
      useCache: true,
      experimentUpdateExecutionLogger,
      metricMap,
      factTableMap,
    });
  } catch (e) {
    await cleanUpFailedSnapshotStart({
      context,
      experiment,
      snapshotId: queued.id,
      hasLock: lockRole !== null,
      isRunning,
      error: e.message,
      experimentUpdateExecutionLogger,
    });
    throw e;
  }
}

export async function startResultsUpdate({
  experiment,
  context,
  type,
  triggeredBy,
  phaseIndex,
  useCache = false,
  defaultAnalysisSettings,
  additionalAnalysisSettings,
  settingsForSnapshotMetrics,
  metricMap,
  factTableMap,
  reweight,
  cutoff,
}: {
  experiment: ExperimentInterface;
  context: ReqContext | ApiReqContext;
  type: SnapshotType;
  triggeredBy: SnapshotTriggeredBy;
  phaseIndex: number;
  useCache?: boolean;
  defaultAnalysisSettings: ExperimentSnapshotAnalysisSettings;
  additionalAnalysisSettings: ExperimentSnapshotAnalysisSettings[];
  settingsForSnapshotMetrics: MetricSnapshotSettings[];
  metricMap: Map<string, ExperimentMetricInterface>;
  factTableMap: FactTableMap;
  reweight?: boolean;
  cutoff?: Date | null;
}): Promise<ExperimentSnapshotQueryRunner> {
  const plan = await planResultsUpdate({
    experiment,
    context,
    type,
    triggeredBy,
    phaseIndex,
    useCache,
    defaultAnalysisSettings,
    additionalAnalysisSettings,
    settingsForSnapshotMetrics,
    metricMap,
    factTableMap,
    reweight,
    cutoff,
  });

  return startPlannedResultsUpdate({
    plan,
    context,
    experiment,
    metricMap,
    factTableMap,
  });
}

const inUnitInterval = (n: number) => n >= 0 && n <= 1;

// A write may keep an invalid value its phase already stores but not introduce
// one, so legacy data never blocks stopping the experiment, ending a phase or
// editing one. Phases have no id: an unchanged phase is its stored self
// wherever a deletion moved it, an edited one is the stored phase at its index.
// A phase that starts serving gets no pass: an appended one, or the latest one
// when the experiment starts or resumes. Every path that does either lets the
// user fix the values.
export function assertValidExperimentPhases(
  phases: ExperimentPhase[],
  existing: ExperimentPhase[] = [],
  startsRunning = false,
): void {
  phases.forEach((phase, i) => {
    const startsServing =
      i >= existing.length || (startsRunning && i === phases.length - 1);
    const stored = startsServing
      ? null
      : (existing.find((p) => isEqual(p, phase)) ?? existing[i]);
    if (
      !inUnitInterval(phase.coverage) &&
      stored?.coverage !== phase.coverage
    ) {
      throw new BadRequestError(
        `invalid_coverage: phase ${i} coverage must be between 0 and 1`,
      );
    }
    const weights = phase.variationWeights;
    if (
      !areVariationWeightsValid(weights) &&
      !isEqual(stored?.variationWeights, weights)
    ) {
      throw new BadRequestError(
        `invalid_variation_weights: phase ${i} variation weights must each be between 0 and 1 and sum to 1`,
      );
    }
  });
}

// A change that touches a payload field needs run-experiments permission in the
// environments the experiment affects (on both the current project and, if it
// moves, the new one); other edits need only the update permission the caller
// has already been checked for. Shared by the dashboard POST /experiment/:id
// and the REST POST /api/v1/experiments/:id so the two agree on which fields
// count.
export async function assertCanRunExperimentChanges(
  context: ReqContext | ApiReqContext,
  experiment: ExperimentInterface,
  changes: Changeset,
): Promise<void> {
  // A schedule that will start, stop or ship is a deferred status change;
  // so is re-timing or clearing one that is still pending.
  const needsRunExperimentsPermission =
    PAYLOAD_AFFECTING_EXPERIMENT_FIELDS.some((key) => key in changes) ||
    ("statusUpdateSchedule" in changes &&
      scheduleWriteNeedsRunPermission(
        experiment,
        changes.statusUpdateSchedule,
      ));
  if (!needsRunExperimentsPermission) return;

  await assertCanRunExperimentInAffectedEnvironments(
    context,
    experiment,
    "project" in changes ? [changes.project || undefined] : [],
  );
}

// The environments the experiment serves now plus those its pending drafts
// reach once it starts, so a launch is gated like the live change it makes.
export async function getExperimentAffectedEnvs(
  context: ReqContext | ApiReqContext,
  experiment: ExperimentInterface,
): Promise<string[]> {
  const linkedFeatureIds = experiment.linkedFeatures || [];
  const linkedFeatures = await getFeaturesByIds(context, linkedFeatureIds);

  // getFeaturesByIds drops features the caller cannot read. A feature we cannot
  // see still serves the experiment, so if any real one is missing we ask for
  // permission in every environment. Ids of deleted features don't count.
  let hasUnreadableFeature = false;
  if (linkedFeatures.length < linkedFeatureIds.length) {
    const existingFeatures = await getFeatureProjectsByIds(
      context,
      linkedFeatureIds,
    );
    hasUnreadableFeature = existingFeatures.size > linkedFeatures.length;
  }

  const pendingDrafts = await loadPendingFeatureDrafts(
    context,
    experiment,
    linkedFeatures,
  );

  return getAffectedEnvsForExperiment({
    experiment,
    orgEnvironments: context.org.settings?.environments || [],
    // Passing undefined here makes it return __ALL__ envs.
    linkedFeatures: hasUnreadableFeature ? undefined : linkedFeatures,
    pendingDrafts,
  });
}

// The principal a staged status change runs as: whoever armed it, user or org
// API key, with the rights they hold now, project restrictions included.
// Nobody recorded means nobody to run as.
export async function getScheduledStatusContext(
  context: ReqContext | ApiReqContext,
  experiment: Pick<ExperimentInterface, "nextScheduledStatusUpdate" | "owner">,
): Promise<ReqContext | ApiReqContext | null> {
  const staged = experiment.nextScheduledStatusUpdate;
  if (staged?.scheduledBy) {
    return getContextForUserIdInOrg(context.org, staged.scheduledBy);
  }
  if (staged?.scheduledByApiKey) {
    return getContextForApiKeyIdInOrg(context.org, staged.scheduledByApiKey);
  }
  // A stop staged before armers were recorded runs as the owner, as it did
  // then; a start would publish drafts, so it has nobody to run as.
  if (staged?.type === "stop" && experiment.owner) {
    return getContextForUserIdInOrg(context.org, experiment.owner);
  }
  return null;
}

// The drafts a start publishes, with the features they land on.
async function loadPendingFeatureDrafts(
  context: ReqContext | ApiReqContext,
  experiment: ExperimentInterface,
  linkedFeatures: FeatureInterface[] = [],
): Promise<
  { feature: FeatureInterface; revision: FeatureRevisionInterface }[]
> {
  const pendingDrafts: {
    feature: FeatureInterface;
    revision: FeatureRevisionInterface;
  }[] = [];
  for (const {
    featureId,
    revisionVersion,
  } of experiment.pendingFeatureDrafts ?? []) {
    const feature =
      linkedFeatures.find((f) => f.id === featureId) ??
      (await getFeature(context, featureId));
    if (!feature) continue;
    const revision = await getRevision({
      context,
      organization: context.org.id,
      featureId,
      feature,
      version: revisionVersion,
    });
    if (revision && !["published", "discarded"].includes(revision.status)) {
      pendingDrafts.push({ feature, revision });
    }
  }
  return pendingDrafts;
}

// The fire publishes the pending drafts as the armer, so the arm asks the same
// question up front. Loaded org-wide: a draft the armer cannot read is refused.
export async function assertCanPublishPendingFeatureDrafts(
  context: ReqContext | ApiReqContext,
  experiment: ExperimentInterface,
): Promise<void> {
  const orgEnvironments = context.org.settings?.environments || [];
  const drafts = await loadPendingFeatureDrafts(
    getContextForAgendaJobByOrgObject(context.org),
    experiment,
  );
  for (const draft of drafts) {
    const envs = getAffectedEnvsForExperiment({
      experiment: {
        ...experiment,
        hasVisualChangesets: false,
        hasURLRedirects: false,
      },
      orgEnvironments,
      linkedFeatures: [],
      pendingDrafts: [draft],
    });
    if (!context.permissions.canPublishFeature(draft.feature, envs)) {
      context.permissions.throwPermissionError();
    }
  }
}

// Run-experiments permission over the affected environments, on the
// experiment's project and on any additional (e.g. destination) project.
export async function assertCanRunExperimentInAffectedEnvironments(
  context: ReqContext | ApiReqContext,
  experiment: ExperimentInterface,
  additionalProjects: (string | undefined)[] = [],
): Promise<void> {
  const envs = await getExperimentAffectedEnvs(context, experiment);
  if (envs.length > 0) {
    const projects = [experiment.project || undefined, ...additionalProjects];
    // check user's permission on existing experiment project and the updated project, if changed
    for (const project of projects) {
      if (!context.permissions.canRunExperiment({ project }, envs)) {
        context.permissions.throwPermissionError();
      }
    }
  }
}

// On the experiment's project and on any the same save moves it to.
export function assertCanRunLinkedChanges(
  context: ReqContext | ApiReqContext,
  experiment: Pick<ExperimentInterface, "project">,
  additionalProjects: (string | undefined)[] = [],
): void {
  const envs = getLinkedChangeEnvs();
  for (const project of [
    experiment.project || undefined,
    ...additionalProjects,
  ]) {
    if (!context.permissions.canRunExperiment({ project }, envs)) {
      context.permissions.throwPermissionError();
    }
  }
}

// The write already landed, so a failed audit is logged, not surfaced.
export function auditVisualChangeEditAfterStart(
  audit: (data: AuditInterfaceInput) => Promise<void>,
  experiment: ExperimentInterface,
  visualChangesetId: string,
): Promise<void> {
  return audit({
    event: "experiment.update",
    entity: { object: "experiment", id: experiment.id },
    details: auditDetailsUpdate(experiment, experiment, {
      visualChangesetId,
      liveVisualChangeEdit: true,
    }),
  }).catch((err) =>
    logger.error(
      { err, experimentId: experiment.id, visualChangesetId },
      "Failed to audit a live visual change edit",
    ),
  );
}

// Visual Editor changes stay editable once the experiment starts or stops,
// but not while its start is scheduled.
export function assertVisualChangesEditable(
  context: ReqContext | ApiReqContext,
  experiment: Pick<
    ExperimentInterface,
    "archived" | "status" | "nextScheduledStatusUpdate" | "project"
  >,
): void {
  if (experiment.archived) {
    throw new BadRequestError(
      "Unarchive the experiment to change its AI Visual Editor changes.",
    );
  }
  assertScheduledStartAllows(experiment, "AI Visual Editor changes");
  assertCanRunLinkedChanges(context, experiment);
}

type ReleasedVariationFields = Pick<
  ExperimentInterface,
  "releasedVariationId" | "variations"
>;

// A mismatched releasedVariationId silently drops the release from the SDK
// payload. Only a write that introduces the mismatch is rejected; a
// pre-existing one is left alone.
export function assertValidReleasedVariationId(
  updated: Partial<ReleasedVariationFields>,
  existing?: ReleasedVariationFields,
): void {
  const releasedVariationId = updated.releasedVariationId || "";
  if (!releasedVariationId) return;

  const variationIds = new Set((updated.variations ?? []).map((v) => v.id));
  if (variationIds.has(releasedVariationId)) return;

  const previousReleasedVariationId = existing?.releasedVariationId || "";
  const idChanged = previousReleasedVariationId !== releasedVariationId;
  const wasValid =
    !!existing && existing.variations.some((v) => v.id === releasedVariationId);

  if (idChanged || wasValid) {
    throw new BadRequestError(
      "invalid_released_variation_id: releasedVariationId must match one of the experiment's variation ids",
    );
  }
}

type BucketVersionFields = Pick<
  ExperimentInterface,
  "bucketVersion" | "minBucketVersion"
>;

// A minBucketVersion above bucketVersion blocks every sticky-bucketed user after
// their first exposure. Only a write that introduces a bad pair is rejected; a
// pre-existing one is left alone.
export function assertValidBucketVersions(
  updated: Partial<BucketVersionFields>,
  existing?: Partial<BucketVersionFields>,
): void {
  const bucketVersion = updated.bucketVersion ?? 0;
  const minBucketVersion = updated.minBucketVersion ?? 0;
  if (
    existing &&
    (existing.bucketVersion ?? 0) === bucketVersion &&
    (existing.minBucketVersion ?? 0) === minBucketVersion
  ) {
    return;
  }

  for (const [field, value] of [
    ["bucketVersion", bucketVersion],
    ["minBucketVersion", minBucketVersion],
  ] as const) {
    if (!Number.isInteger(value) || value < 0) {
      throw new BadRequestError(
        `invalid_bucket_version: ${field} must be a non-negative integer`,
      );
    }
  }
  if (minBucketVersion > bucketVersion) {
    throw new BadRequestError(
      "invalid_bucket_version: minBucketVersion cannot be greater than bucketVersion",
    );
  }
}

export async function assertExperimentKeyFormat(
  context: ReqContext | ApiReqContext,
  trackingKey: string | undefined,
  datasourceId: string | undefined,
) {
  const { experimentKeyRegexValidator: pattern, experimentKeyExample } =
    context.org.settings ?? {};
  if (!pattern) return;
  const example = experimentKeyExample ?? "";
  if (!trackingKey) {
    throw new InvalidTrackingKeyError(
      "Your organization requires an experiment tracking key to be entered.",
      pattern,
      example,
    );
  }
  if (new RegExp(pattern).test(trackingKey)) return;
  // Keys discovered in the Data Source can't be renamed, so they're exempt
  const pastExperiments = datasourceId
    ? await getPastExperimentsModelByDatasource(context.org.id, datasourceId)
    : null;
  if (pastExperiments?.experiments?.some((e) => e.trackingKey === trackingKey))
    return;
  throw new InvalidTrackingKeyError(
    `Experiment tracking key must match the regex validator. '${pattern}' Example: '${example}'`,
    pattern,
    example,
  );
}

// Assigns missing ids and keys, then checks both are unique. On an update
// (`existing`), an omitted id keeps the stored one by key, else by position,
// so linked feature rules keep pointing at the same variations.

export function validateVariationIds(
  variations: Partial<Pick<ApiVariationInput, "id" | "variationId" | "key">>[],
  existing?: Pick<Variation, "id" | "key">[],
) {
  if (existing && existing.length === variations.length) {
    const claimed = new Set(variations.map((v) => v.id || v.variationId));
    const idByKey = new Map(existing.map((v) => [v.key, v.id]));
    variations.forEach((v, i) => {
      if (v.id || v.variationId) return;
      const stored = [
        v.key === undefined ? undefined : idByKey.get(v.key),
        existing[i].id,
      ].find((id) => id && !claimed.has(id));
      if (stored) {
        v.variationId = stored;
        claimed.add(stored);
      }
    });
  }
  variations.forEach((variation, i) => {
    if (!variation.id) {
      variation.id = variation.variationId || uniqid("var_");
    }
    if (!variation.key) {
      variation.key = i + "";
    }
  });
  const ids = variations.map((v) => v.id);
  if (ids.length !== new Set(ids).size) {
    throw new Error("Variation IDs must be unique.");
  }
  const keys = variations.map((v) => v.key);
  if (keys.length !== new Set(keys).size) {
    throw new Error("Variation keys must be unique");
  }
}

function getSnapshotType({
  experiment,
  dimension,
  phaseIndex,
}: {
  experiment: ExperimentInterface;
  dimension: string | undefined;
  phaseIndex: number;
}): SnapshotType {
  // dimension analyses are ad-hoc
  if (dimension) {
    return "exploratory";
  }

  // analyses of old phases are ad-hoc
  if (phaseIndex !== experiment.phases.length - 1) {
    return "exploratory";
  }

  return "standard";
}

export async function startExperimentResultsUpdate({
  context,
  experiment,
  datasource,
  dimension,
  phase,
  useCache = true,
  triggeredBy,
  type,
  reweight,
  bypassResultsUpdateDisabled,
  updateScope,
}: {
  context: ReqContext;
  experiment: ExperimentInterface;
  datasource: DataSourceInterface;
  dimension: string | undefined;
  phase: number;
  useCache?: boolean;
  triggeredBy?: SnapshotTriggeredBy;
  type?: SnapshotType;
  reweight?: boolean;
  bypassResultsUpdateDisabled?: boolean;
  updateScope?: ResolvedUpdateScope;
}): Promise<{
  snapshot: ExperimentSnapshotInterface;
  queryRunner: ExperimentSnapshotQueryRunner;
}> {
  const plan = await planExperimentResultsUpdate({
    context,
    experiment,
    datasource,
    dimension,
    phase,
    useCache,
    triggeredBy,
    type,
    reweight,
    bypassResultsUpdateDisabled,
    updateScope,
  });

  return startPlannedExperimentResultsUpdate({
    plan,
    context,
    experiment,
  });
}

export async function startPlannedExperimentResultsUpdate({
  plan,
  context,
  experiment,
}: {
  plan: PlannedResultsUpdate;
  context: ReqContext;
  experiment: ExperimentInterface;
}): Promise<{
  snapshot: ExperimentSnapshotInterface;
  queryRunner: ExperimentSnapshotQueryRunner;
}> {
  const metricMap = await getMetricMap(context);
  const factTableMap = await getFactTableMap(context);
  const metricGroups = await context.models.metricGroups.getAll();

  expandDerivedMetricsInMap({
    metricMap,
    factTableMap,
    experiment,
    metricGroups,
  });

  const queryRunner = await startPlannedResultsUpdate({
    plan,
    context,
    experiment,
    metricMap,
    factTableMap,
  });
  return { snapshot: queryRunner.model, queryRunner };
}

export async function planExperimentResultsUpdate({
  context,
  experiment,
  datasource,
  dimension,
  phase,
  useCache = true,
  triggeredBy,
  type,
  reweight,
  throwIfRequiresFullRefresh,
  bypassResultsUpdateDisabled,
  updateScope = { kind: "all_metrics" },
}: {
  context: ReqContext;
  experiment: ExperimentInterface;
  datasource: DataSourceInterface;
  dimension: string | undefined;
  phase: number;
  useCache?: boolean;
  triggeredBy?: SnapshotTriggeredBy;
  type?: SnapshotType;
  reweight?: boolean;
  throwIfRequiresFullRefresh?: boolean;
  // Skip the org "disable updating results for stopped experiments" setting.
  bypassResultsUpdateDisabled?: boolean;
  updateScope?: ResolvedUpdateScope;
}): Promise<PlannedResultsUpdate> {
  if (
    !bypassResultsUpdateDisabled &&
    !context.ignoreWarnings &&
    isExperimentResultsUpdateDisabled(experiment, context.org.settings ?? {})
  ) {
    throw new SoftWarningError(EXPERIMENT_RESULTS_UPDATE_DISABLED_MESSAGE, [
      EXPERIMENT_RESULTS_UPDATE_DISABLED_MESSAGE,
    ]);
  }

  dimension = dimension && canonicalizeDimensionId(dimension);

  const snapshotType =
    type ??
    getSnapshotType({
      experiment,
      dimension,
      phaseIndex: phase,
    });

  const metricGroups = await context.models.metricGroups.getAll();
  const metricIds = getAllMetricIdsFromExperiment(
    experiment,
    false,
    metricGroups,
  );

  if (metricIds.length === 0) {
    throw new BadRequestError(
      "Experiment must have at least 1 metric selected to be analyzed.",
    );
  }

  let project = null;
  if (experiment.project) {
    project = await context.models.projects.getById(experiment.project);
  }

  const { org } = context;
  const orgSettings: OrganizationSettings =
    org.settings as OrganizationSettings;
  const { settings } = getScopedSettings({
    organization: org,
    project: project ?? undefined,
    experiment,
  });
  const statsEngine = settings.statsEngine.value;
  const postStratificationEnabled = settings.postStratificationEnabled.value;

  const metricMap = await getMetricMap(context);
  const allExperimentMetrics = metricIds.map(
    (metricId) => metricMap.get(metricId) ?? null,
  );
  if (!allExperimentMetrics.some(isDefined)) {
    throw new BadRequestError(
      "Experiment must have at least 1 metric selected to be analyzed.",
    );
  }

  const denominatorMetricIds = uniq<string>(
    allExperimentMetrics
      .map((m) => m?.denominator)
      .filter((d) => d && typeof d === "string") as string[],
  );
  const denominatorMetrics = denominatorMetricIds
    .map((m) => metricMap.get(m) || null)
    .filter(isDefined) as MetricInterface[];

  const factTableMap = await getFactTableMap(context);

  const { settingsForSnapshotMetrics, regressionAdjustmentEnabled } =
    getAllMetricSettingsForSnapshot({
      allExperimentMetrics,
      denominatorMetrics,
      orgSettings,
      experimentRegressionAdjustmentEnabled:
        experiment.regressionAdjustmentEnabled,
      experimentMetricOverrides: experiment.metricOverrides,
      datasourceType: datasource?.type,
      hasRegressionAdjustmentFeature: true,
      ...(experiment.type === "multi-armed-bandit"
        ? {
            banditConversionWindowValue:
              experiment.banditConversionWindowValue ?? undefined,
            banditConversionWindowUnit:
              experiment.banditConversionWindowUnit ?? undefined,
          }
        : {}),
    });

  const analysisSettings = getDefaultExperimentAnalysisSettings({
    statsEngine,
    experiment,
    organization: org,
    regressionAdjustmentEnabled,
    postStratificationEnabled,
    dimension,
    pValueThreshold: settings.pValueThreshold.value,
    pValueCorrection: settings.pValueCorrection.value,
    metricGroups,
  });

  const planResultsUpdateArgs = {
    experiment,
    context,
    phaseIndex: phase,
    useCache,
    defaultAnalysisSettings: analysisSettings,
    additionalAnalysisSettings:
      getAdditionalExperimentAnalysisSettings(analysisSettings),
    settingsForSnapshotMetrics,
    metricMap,
    factTableMap,
    reweight,
    type: snapshotType,
    triggeredBy: triggeredBy ?? "manual",
    throwIfRequiresFullRefresh,
  };
  if (updateScope.kind === "new_metrics") {
    const integration = getSourceIntegrationObject(context, datasource, true);
    const { update, snapshot } = await planNewMetricsUpdate({
      context,
      experiment,
      datasource,
      phase,
      dimension,
      useCache,
      metricGroups,
      statsEngine,
      pValueThreshold: settings.pValueThreshold.value,
      metricMap,
      factTableMap,
      planResultsUpdateAt: (cutoff) =>
        planResultsUpdate({ ...planResultsUpdateArgs, cutoff }),
      generateResultQuerySql: ({ settings, queryParentId, scope }) =>
        generateExperimentResultQuerySql(
          context,
          {
            snapshotType: "standard",
            snapshotSettings: settings,
            variationNames: getLatestPhaseVariations(experiment).map(
              (v) => v.name,
            ),
            metricMap,
            factTableMap,
            queryParentId,
            experimentQueryMetadata: null,
          },
          integration,
          scope,
        ),
    });
    return replaceMainSnapshot(update, snapshot);
  }
  return planResultsUpdate(planResultsUpdateArgs);
}

export type SnapshotAnalysisParams = {
  experiment: ExperimentInterface;
  analysisSettings: ExperimentSnapshotAnalysisSettings;
  metricMap: Map<string, ExperimentMetricInterface>;
  snapshot: ExperimentSnapshotInterface;
};

export async function _getSnapshots(
  context: ReqContext | ApiReqContext,
  experimentObjs: ExperimentInterface[],
  dimension?: string,
  withResults: boolean = true,
  hydrateMetricIds?: string[],
): Promise<ExperimentSnapshotInterface[]> {
  const experimentPhaseMap: Map<string, number> = new Map();
  experimentObjs.forEach((e) => {
    if (e.organization !== context.org.id) {
      throw new Error("You do not have access to view this experiment");
    }
    // get the latest phase
    experimentPhaseMap.set(e.id, e.phases.length - 1);
  });
  return await getLatestSnapshotMultipleExperiments(
    context,
    experimentPhaseMap,
    dimension,
    withResults,
    hydrateMetricIds,
  );
}

async function getSnapshotAnalyses(
  context: ReqContext,
  params: SnapshotAnalysisParams[],
) {
  const analysisParamsMap = new Map<
    string,
    ExperimentAnalysisParamsContextData
  >();
  const factTableMap = await getFactTableMap(context);
  const metricGroups = await context.models.metricGroups.getAll();

  // get queryMap for all snapshots
  const queryMap = await getQueryMap(
    context,
    params.map((p) => p.snapshot.queries).flat(),
  );

  const createAnalysisPromises: (() => Promise<void>)[] = [];
  params.forEach(({ experiment, analysisSettings, metricMap, snapshot }, i) => {
    const expandedMetricMap = new Map(metricMap);
    // Ensure derived metrics from existing snapshot query results can always
    // be resolved during re-analysis, regardless of caller behavior.
    expandDerivedMetricsInMap({
      metricMap: expandedMetricMap,
      factTableMap,
      experiment,
      metricGroups,
    });

    // check if analysis is possible
    if (!isAnalysisAllowed(snapshot.settings, analysisSettings)) {
      logger.error(`Analysis not allowed with this snapshot: ${snapshot.id}`);
      return;
    }

    const totalQueries = snapshot.queries.length;
    const failedQueries = snapshot.queries.filter((q) => q.status === "failed");
    const runningQueries = snapshot.queries.filter(
      (q) => q.status === "running",
    );

    if (runningQueries.length > 0 || failedQueries.length >= totalQueries / 2) {
      logger.error(
        `Snapshot queries not available for analysis: ${snapshot.id}`,
      );
      return;
    }
    const analysis: ExperimentSnapshotAnalysis = {
      analysisKey: buildAnalysisKey(),
      results: [],
      status: "running",
      settings: analysisSettings,
      dateCreated: new Date(),
    };

    // promise to add analysis to mongo record if it does not exist, overwrite if it does
    createAnalysisPromises.push(() =>
      addOrUpdateSnapshotAnalysis({
        context,
        id: snapshot.id,
        analysis,
      }),
    );

    const mdat = getMetricsAndQueryDataForStatsEngine(
      queryMap,
      expandedMetricMap,
      snapshot.settings,
    );
    const id = `${i}_${experiment.id}_${snapshot.id}`;
    const variationNames = getLatestPhaseVariations(experiment).map(
      (v) => v.name,
    );
    const { queryResults, metricSettings, unknownVariations } = mdat;

    analysisParamsMap.set(id, {
      params: {
        id,
        coverage: snapshot.settings.coverage ?? 1,
        ...getClusterSwitchbackAnalysisParams(snapshot.settings),
        phaseLengthHours: Math.max(
          hoursBetween(snapshot.settings.startDate, snapshot.settings.endDate),
          1,
        ),
        variations: snapshot.settings.variations.map((v, i) => ({
          ...v,
          index: i,
          name: variationNames[i] || v.id,
        })),
        analyses: [analysisSettings],
        queryResults: queryResults,
        metrics: metricSettings,
      },
      context: {
        // extra settings for multiple experiment approach
        snapshotSettings: snapshot.settings,
        organization: context.org.id,
        snapshot: snapshot.id,
      },
      data: {
        unknownVariations: unknownVariations,
        analysisObj: analysis,
      },
    });
  });

  // write running snapshots to db
  if (createAnalysisPromises.length > 0) {
    await promiseAllChunks(createAnalysisPromises, 10);
  }

  return analysisParamsMap;
}

export async function createSnapshotAnalyses(
  params: SnapshotAnalysisParams[],
  context: ReqContext,
): Promise<void> {
  // creates snapshot analyses in mongo and gets analysis parameters
  const analysisParamsMap = await getSnapshotAnalyses(context, params);

  // calls stats engine to run analyses
  const results = await runSnapshotAnalyses(
    Array.from(analysisParamsMap.values()).map((v) => v.params),
  );

  // parses results and writes to mongo
  await writeSnapshotAnalyses(context, results, analysisParamsMap);
}

export async function createSnapshotAnalysis(
  context: ReqContext | ApiReqContext,
  params: SnapshotAnalysisParams,
): Promise<ExperimentSnapshotAnalysis> {
  const { snapshot, analysisSettings, experiment, metricMap } = params;
  // check if analysis is possible
  if (!isAnalysisAllowed(snapshot.settings, analysisSettings)) {
    throw new Error("Analysis not allowed with this snapshot");
  }

  const totalQueries = snapshot.queries.length;
  const failedQueries = snapshot.queries.filter((q) => q.status === "failed");
  const runningQueries = snapshot.queries.filter((q) => q.status === "running");

  if (runningQueries.length > 0 || failedQueries.length >= totalQueries / 2) {
    throw new Error("Snapshot queries not available for analysis");
  }
  const analysis: ExperimentSnapshotAnalysis = {
    analysisKey: buildAnalysisKey(),
    results: [],
    status: "running",
    settings: analysisSettings,
    dateCreated: new Date(),
  };
  // and analysis to mongo record if it does not exist, overwrite if it does
  await addOrUpdateSnapshotAnalysis({
    context,
    id: snapshot.id,
    analysis,
  });

  // Format data correctly
  const queryMap = await getQueryMap(context, snapshot.queries);

  // Run the analysis
  const { results } = await analyzeExperimentResults({
    queryData: queryMap,
    snapshotSettings: snapshot.settings,
    analysisSettings: [analysisSettings],
    variationNames: getLatestPhaseVariations(experiment).map((v) => v.name),
    metricMap: metricMap,
    isStandaloneBreakdown: isStandaloneBreakdownSnapshot(snapshot),
  });
  analysis.results = results[0]?.dimensions || [];
  analysis.status = "success";
  analysis.error = undefined;

  await updateSnapshotAnalysis({
    context,
    id: snapshot.id,
    analysis,
  });

  return analysis;
}

export async function createSnapshotAnalysesBatched(
  context: ReqContext | ApiReqContext,
  {
    experiment,
    snapshot,
    metricMap,
    analysisSettingsList,
  }: {
    experiment: ExperimentInterface;
    snapshot: ExperimentSnapshotInterface;
    metricMap: Map<string, ExperimentMetricInterface>;
    analysisSettingsList: ExperimentSnapshotAnalysisSettings[];
  },
): Promise<ExperimentSnapshotAnalysis[]> {
  if (analysisSettingsList.length === 0) return [];

  for (const settings of analysisSettingsList) {
    if (!isAnalysisAllowed(snapshot.settings, settings)) {
      throw new Error("Analysis not allowed with this snapshot");
    }
  }

  const totalQueries = snapshot.queries.length;
  const failedQueries = snapshot.queries.filter((q) => q.status === "failed");
  const runningQueries = snapshot.queries.filter((q) => q.status === "running");
  if (runningQueries.length > 0 || failedQueries.length >= totalQueries / 2) {
    throw new Error("Snapshot queries not available for analysis");
  }

  const analyses: ExperimentSnapshotAnalysis[] = analysisSettingsList.map(
    (settings) => ({
      analysisKey: buildAnalysisKey(),
      results: [],
      status: "running",
      settings,
      dateCreated: new Date(),
    }),
  );

  const queryMap = await getQueryMap(context, snapshot.queries);

  // Single gbstats call -- all analyses share the same queryResults and
  // metric settings, so we can use a single python process
  let completedAnalyses: ExperimentSnapshotAnalysis[];
  try {
    const { results } = await analyzeExperimentResults({
      queryData: queryMap,
      snapshotSettings: snapshot.settings,
      analysisSettings: analysisSettingsList,
      variationNames: getLatestPhaseVariations(experiment).map((v) => v.name),
      metricMap,
      isStandaloneBreakdown: isStandaloneBreakdownSnapshot(snapshot),
    });

    completedAnalyses = analyses.map((analysis, i) => ({
      ...analysis,
      results: results[i]?.dimensions ?? [],
      status: "success" as const,
      error: undefined,
    }));
  } catch (e) {
    const error = e instanceof Error ? e.message : String(e);
    completedAnalyses = analyses.map((analysis) => ({
      ...analysis,
      results: [],
      status: "error" as const,
      error,
    }));
  }

  await addOrUpdateSnapshotMultipleAnalysis({
    context,
    id: snapshot.id,
    analyses: completedAnalyses,
  });

  return completedAnalyses;
}

function getExperimentMetric(
  experiment: ExperimentInterface,
  id: string,
): ApiExperimentMetric {
  // For slice metrics, use the base metric ID for lookups
  const { baseMetricId } = parseSliceMetricId(id);
  const overrides = experiment.metricOverrides?.find(
    (o) => o.id === baseMetricId,
  );
  const ret: ApiExperimentMetric = {
    metricId: id,
    overrides: {},
  };

  if (!overrides) {
    return ret;
  }

  if (overrides.delayHours !== undefined) {
    ret.overrides.delayHours = overrides.delayHours;
  }
  if (overrides.windowHours !== undefined) {
    ret.overrides.windowHours = overrides.windowHours;
  }
  if (overrides.windowType !== undefined) {
    ret.overrides.window = overrides.windowType;
  }
  if (overrides.properPriorOverride !== undefined) {
    ret.overrides.properPriorOverride = overrides.properPriorOverride;
  }
  if (overrides.properPriorEnabled !== undefined) {
    ret.overrides.properPriorEnabled = overrides.properPriorEnabled;
  }
  if (overrides.properPriorMean !== undefined) {
    ret.overrides.properPriorMean = overrides.properPriorMean;
  }
  if (overrides.properPriorStdDev !== undefined) {
    ret.overrides.properPriorStdDev = overrides.properPriorStdDev;
  }
  if (overrides.regressionAdjustmentOverride !== undefined) {
    ret.overrides.regressionAdjustmentOverride =
      overrides.regressionAdjustmentOverride;
  }
  if (overrides.regressionAdjustmentEnabled !== undefined) {
    ret.overrides.regressionAdjustmentEnabled =
      overrides.regressionAdjustmentEnabled;
  }
  if (overrides.regressionAdjustmentDays !== undefined) {
    ret.overrides.regressionAdjustmentDays = overrides.regressionAdjustmentDays;
  }

  return ret;
}

export async function toExperimentApiInterface(
  context: ReqContext | ApiReqContext,
  experiment: ExperimentInterface,
  projectMap?: Map<string, ProjectInterface>,
): Promise<ApiExperiment> {
  const appOrigin = (APP_ORIGIN ?? "").replace(/\/$/, "");

  let project: ProjectInterface | null = null;
  const organization = context.org;
  if (experiment.project) {
    // Use pre-loaded project from map if available, otherwise fetch individually
    project =
      projectMap?.get(experiment.project) ??
      (await context.models.projects.getById(experiment.project));
  }
  const { settings: scopedSettings } = getScopedSettings({
    organization,
    project: project ?? undefined,
    experiment,
  });
  const experimentType = experiment.type || "standard";

  const activationMetric = experiment.activationMetric;
  const apiExperiment: ApiExperiment = {
    id: experiment.id,
    trackingKey: experiment.trackingKey,
    name: experiment.name || "",
    type: experimentType,
    project: experiment.project || "",
    hypothesis: experiment.hypothesis || "",
    description: experiment.description || "",
    tags: experiment.tags || [],
    owner: experiment.owner || "",
    dateCreated: experiment.dateCreated.toISOString(),
    dateUpdated: experiment.dateUpdated.toISOString(),
    archived: !!experiment.archived,
    status: experiment.status,
    autoRefresh: !!experiment.autoSnapshots && !experiment.disableAutoSnapshots,
    hashAttribute: experiment.hashAttribute || "id",
    fallbackAttribute: experiment.fallbackAttribute,
    hashVersion: experiment.hashVersion || 2,
    disableStickyBucketing: experiment.disableStickyBucketing,
    bucketVersion: experiment.bucketVersion,
    minBucketVersion: experiment.minBucketVersion,
    variations: await Promise.all(
      getAllVariations(experiment).map(async (v) => ({
        variationId: v.id,
        key: v.key,
        name: v.name || "",
        description: v.description || "",
        screenshots: await Promise.all(
          v.screenshots.map(async (s) => {
            try {
              return await getSignedImageUrl(s.path, experiment.organization);
            } catch (e) {
              return s.path;
            }
          }),
        ),
      })),
    ),
    phases: experiment.phases.map((p) => ({
      name: p.name,
      // dateStarted is required by the API but some legacy phases might not have one
      dateStarted: p.dateStarted?.toISOString() ?? "",
      dateEnded: p.dateEnded?.toISOString() ?? "",
      reasonForStopping: p.reason || "",
      seed: p.seed || experiment.trackingKey,
      coverage: p.coverage,
      trafficSplit: getLatestPhaseVariations(experiment).map((v, i) => ({
        variationId: v.id,
        weight: p.variationWeights[i] || 0,
      })),
      targetingCondition: p.condition || "",
      prerequisites: p.prerequisites || [],
      savedGroupTargeting: (p.savedGroups || []).map((s) => ({
        matchType: s.match,
        savedGroups: s.ids,
      })),
      namespace: p.namespace?.enabled
        ? (() => {
            const ranges = getNamespaceRanges(p.namespace);
            return {
              namespaceId: p.namespace.name,
              enabled: p.namespace.enabled,
              range: ranges[0] ?? [0, 0],
              ranges,
            };
          })()
        : undefined,
    })),
    settings: {
      datasourceId: experiment.datasource || "",
      assignmentQuery: toApiAssignmentQueryRef(
        experiment.exposureQueryId,
        experiment.exposureQueryIdentifierType,
        await getExposureQueriesForDatasource(context, experiment.datasource),
      ),
      assignmentQueryId: experiment.exposureQueryId || "",
      ...(experiment.isClusterExperiment !== undefined
        ? { isClusterExperiment: experiment.isClusterExperiment }
        : {}),
      ...(experiment.isSwitchback !== undefined
        ? { isSwitchback: experiment.isSwitchback }
        : {}),
      ...(experiment.switchbackScheduleValue !== undefined
        ? { switchbackScheduleValue: experiment.switchbackScheduleValue }
        : {}),
      ...(experiment.switchbackScheduleUnit
        ? { switchbackScheduleUnit: experiment.switchbackScheduleUnit }
        : {}),
      ...(experiment.switchbackBurnInValue !== undefined
        ? { switchbackBurnInValue: experiment.switchbackBurnInValue }
        : {}),
      ...(experiment.switchbackBurnInUnit
        ? { switchbackBurnInUnit: experiment.switchbackBurnInUnit }
        : {}),
      ...(experiment.switchbackBurnOutValue !== undefined
        ? { switchbackBurnOutValue: experiment.switchbackBurnOutValue }
        : {}),
      ...(experiment.switchbackBurnOutUnit
        ? { switchbackBurnOutUnit: experiment.switchbackBurnOutUnit }
        : {}),
      ...(experiment.clusterSubUnitIdentifier
        ? { clusterSubUnitIdentifier: experiment.clusterSubUnitIdentifier }
        : {}),
      experimentId: experiment.trackingKey,
      segmentId: experiment.segment || "",
      queryFilter: experiment.queryFilter || "",
      inProgressConversions: experiment.skipPartialData ? "exclude" : "include",
      attributionModel: experiment.attributionModel || "firstExposure",
      lookbackOverride: experiment.lookbackOverride
        ? experiment.lookbackOverride.type === "date"
          ? {
              type: "date" as const,
              value: experiment.lookbackOverride?.value.toISOString(),
            }
          : {
              type: "window" as const,
              value: experiment.lookbackOverride?.value,
              valueUnit: experiment.lookbackOverride?.valueUnit,
            }
        : undefined,
      statsEngine: scopedSettings.statsEngine.value || DEFAULT_STATS_ENGINE,
      goals: experiment.goalMetrics.map((m) =>
        getExperimentMetric(experiment, m),
      ),
      secondaryMetrics: experiment.secondaryMetrics.map((m) =>
        getExperimentMetric(experiment, m),
      ),
      guardrails: experiment.guardrailMetrics.map((m) =>
        getExperimentMetric(experiment, m),
      ),
      regressionAdjustmentEnabled:
        experiment.regressionAdjustmentEnabled ??
        scopedSettings.regressionAdjustmentEnabled.value,
      sequentialTestingEnabled:
        experiment.sequentialTestingEnabled ??
        scopedSettings.sequentialTestingEnabled.value,
      sequentialTestingTuningParameter:
        experiment.sequentialTestingTuningParameter ??
        scopedSettings.sequentialTestingTuningParameter.value ??
        DEFAULT_SEQUENTIAL_TESTING_TUNING_PARAMETER,
      ...(activationMetric
        ? {
            activationMetric: getExperimentMetric(experiment, activationMetric),
          }
        : null),
      postStratificationEnabled:
        experiment.postStratificationEnabled !== undefined
          ? experiment.postStratificationEnabled
          : null,
      decisionFrameworkSettings: experiment.decisionFrameworkSettings ?? {},
      metricOverrides: experiment.metricOverrides ?? [],
    },
    ...(experiment.status === "stopped" && experiment.results
      ? {
          resultSummary: {
            status: experiment.results,
            winner:
              getAllVariations(experiment)[experiment.winner ?? 0]?.id || "",
            conclusions: experiment.analysis || "",
            releasedVariationId: experiment.releasedVariationId || "",
            excludeFromPayload: !!experiment.excludeFromPayload,
          },
        }
      : null),
    shareLevel: experiment.shareLevel || "organization",
    ...(experiment.shareLevel === "public" && experiment.uid
      ? {
          publicUrl: `${appOrigin}/public/e/${experiment.uid}`,
        }
      : null),
    ...(experimentType === "multi-armed-bandit"
      ? {
          banditScheduleValue: experiment.banditScheduleValue ?? 1,
          banditScheduleUnit: experiment.banditScheduleUnit ?? "days",
          banditBurnInValue: experiment.banditBurnInValue ?? 1,
          banditBurnInUnit: experiment.banditBurnInUnit ?? "days",
          banditConversionWindowValue:
            experiment.banditConversionWindowValue ?? undefined,
          banditConversionWindowUnit:
            experiment.banditConversionWindowUnit ?? undefined,
        }
      : null),
    linkedFeatures: experiment.linkedFeatures || [],
    attributeScopeAllProjects: experiment.attributeScopeAllProjects || false,
    hasVisualChangesets: experiment.hasVisualChangesets || false,
    hasURLRedirects: experiment.hasURLRedirects || false,
    customFields: experiment.customFields ?? {},
    customMetricSlices: experiment.customMetricSlices ?? [],
    precomputedUnitDimensionIds: experiment.precomputedUnitDimensionIds ?? [],
    overridePrecomputedUnitDimensions:
      !!experiment.overridePrecomputedUnitDimensions,
    defaultDashboardId: experiment.defaultDashboardId,
    templateId: experiment.templateId || undefined,
    statusUpdateSchedule: (() => {
      const s = experiment.statusUpdateSchedule;
      if (!s) return s === undefined ? undefined : null;
      const out = {
        ...(s.startAt ? { startAt: s.startAt.toISOString() } : {}),
        ...(s.stopAt ? { stopAt: s.stopAt.toISOString() } : {}),
        ...(s.stopAfter ? { stopAfter: s.stopAfter } : {}),
        ...(s.scheduledStopPlan
          ? { scheduledStopPlan: s.scheduledStopPlan }
          : {}),
      };
      return Object.keys(out).length > 0 ? out : null;
    })(),
    nextScheduledStatusUpdate: experiment.nextScheduledStatusUpdate
      ? {
          type: experiment.nextScheduledStatusUpdate.type,
          date: experiment.nextScheduledStatusUpdate.date.toISOString(),
        }
      : experiment.nextScheduledStatusUpdate === undefined
        ? undefined
        : null,
  };
  return apiExperiment;
}

// Round to 20 decimal places to avoid returning subnormal floats (e.g. 2.7e-313)
// that break many real-world JSON parsers. Emits 0 rather than null for missing
// values to preserve this serializer's established API contract.
function safeFloat(n: number | undefined, fallback = 0): number {
  if (n == null || !isFinite(n)) return fallback;
  return parseFloat(n.toFixed(20));
}

// Round to 20 decimal places to avoid returning subnormal floats (e.g. 2.7e-313)
// that break many real-world JSON parsers.
export function safeFloatOrNull(n: number | undefined): number | null {
  if (n === undefined || !Number.isFinite(n)) return null;
  return parseFloat(n.toFixed(20));
}

export function toApiDimension(
  dimensionId: string | null | undefined,
): ApiExperimentResults["dimension"] {
  if (!dimensionId) return { type: "none" };
  const parsed = parseDimensionId(dimensionId);
  switch (parsed.kind) {
    case "experiment":
      return { type: "experiment", id: parsed.column };
    case "date":
      return { type: "date" };
    case "activation":
      return { type: "activation" };
    case "datecutoff":
      return { type: "datecutoff", id: parsed.cutoff.toISOString() };
    case "combo":
      return {
        type: "combo",
        dimensions: parsed.constituentIds.map((c) => {
          const constituent = parseDimensionId(c);
          return constituent.kind === "experiment"
            ? { type: "experiment", id: constituent.column }
            : { type: "user", id: c };
        }),
      };
    case "invalid":
      // Preserve legacy output for unrecognized "pre:*" ids stored on old snapshots
      return { type: dimensionId.replace(/^pre:/, "") };
    case "user":
      return { type: "user", id: parsed.id };
  }
}

export function getHealthSettingsForOrg(
  context: ReqContext | ApiReqContext,
): ExperimentHealthSettings {
  return getHealthSettings(
    context.org.settings,
    orgHasPremiumFeature(context.org, "decision-framework"),
  );
}

// The phase variation each of a snapshot's results belongs to; null where the
// variation is no longer in the phase.
export function getPhaseVariationsInSnapshotOrder(
  experiment: ExperimentInterface,
  snapshot: ExperimentSnapshotInterface,
) {
  // A snapshot saved before its settings were gets placeholder variations from
  // migrateSnapshot: positions for ids, and no weights. Those are not keys.
  const savedVariations = snapshot.settings.variations.some((v) => v.weight > 0)
    ? snapshot.settings.variations
    : [];
  return getVariationsInSnapshotOrder(
    getPhaseVariations(experiment, snapshot.phase),
    savedVariations,
  );
}

export function toSnapshotApiInterface(
  experiment: ExperimentInterface,
  snapshot: ExperimentSnapshotInterface,
  metricsById: Map<string, ExperimentMetricInterface>,
  exposureQueries: ExposureQuery[],
): ApiExperimentResults {
  const dimension = toApiDimension(snapshot.dimension);

  const phase = experiment.phases[snapshot.phase];

  const activationMetric =
    snapshot.settings.activationMetric || experiment.activationMetric;

  // Get all variations from the experiment, even if looking at old
  // phase since we don't allow variation names to vary between phases
  // A result whose variation is no longer in the phase gets no id or name.
  const variationIds: string[] = [];
  const variationNames: string[] = [];
  getPhaseVariationsInSnapshotOrder(experiment, snapshot).forEach((v, i) => {
    if (!v) return;
    variationIds[i] = v.id;
    variationNames[i] = v.name;
  });

  // Get the default analysis
  const analysis = getSnapshotAnalysis(snapshot);

  // Get all metric IDs from the snapshot results
  const metricIds = new Set<string>();
  (analysis?.results || []).forEach((s) => {
    s.variations.forEach((v) => {
      Object.keys(v.metrics).forEach((m) => metricIds.add(m));
    });
  });

  // Resolve display names for every metric that appears in the results, using
  // the canonical "Parent (col: val, ...)" format for slice metrics so the
  // payload is self-describing.
  const baseMetricIds = Array.from(
    new Set(
      Array.from(metricIds).map((id) => parseSliceMetricId(id).baseMetricId),
    ),
  );
  const baseMetricsById = new Map(
    baseMetricIds.flatMap((id) => {
      const m = metricsById.get(id);
      return m ? [[id, m]] : [];
    }),
  );
  const getMetricName = (id: string): string | undefined => {
    const { baseMetricId, sliceLevels } = parseSliceMetricId(id);
    const baseName = baseMetricsById.get(baseMetricId)?.name;
    if (!baseName) return undefined;
    if (!sliceLevels.length) return baseName;
    const sliceContext = sliceLevels
      .map(
        (s) =>
          `${s.column}: ${s.levels.length ? s.levels.join(" OR ") : "other"}`,
      )
      .join(", ");
    return `${baseName} (${sliceContext})`;
  };

  return {
    id: snapshot.id,
    dateUpdated: getSnapshotDataAsOfDate(snapshot).toISOString(),
    experimentId: snapshot.experiment,
    phase: snapshot.phase + "",
    dimension: dimension,
    dateStart: phase?.dateStarted?.toISOString() || "",
    dateEnd: getResultsDateEnd(snapshot, phase)?.toISOString() ?? "",
    settings: {
      datasourceId: experiment.datasource || "",
      /**
       * Legacy contract: settings describe the current experiment, not the
       * snapshot (bulk results are the snapshot-authoritative view).
       */
      assignmentQuery: toApiAssignmentQueryRef(
        experiment.exposureQueryId,
        experiment.exposureQueryIdentifierType,
        exposureQueries,
      ),
      assignmentQueryId: experiment.exposureQueryId || "",
      experimentId: experiment.trackingKey,
      segmentId: snapshot.settings.segment,
      queryFilter: snapshot.settings.queryFilter,
      inProgressConversions: snapshot.settings.skipPartialData
        ? "exclude"
        : "include",
      attributionModel: experiment.attributionModel || "firstExposure",
      statsEngine: analysis?.settings?.statsEngine || DEFAULT_STATS_ENGINE,
      goals: experiment.goalMetrics.map((m) =>
        getExperimentMetric(experiment, m),
      ),
      secondaryMetrics: experiment.secondaryMetrics.map((m) =>
        getExperimentMetric(experiment, m),
      ),
      guardrails: experiment.guardrailMetrics.map((m) =>
        getExperimentMetric(experiment, m),
      ),
      ...(activationMetric
        ? {
            activationMetric: getExperimentMetric(experiment, activationMetric),
          }
        : null),
    },
    queryIds: snapshot.queries.map((q) => q.query),
    results: (analysis?.results || []).map((s) => {
      return {
        dimension: s.name,
        totalUsers: s.variations.reduce((sum, v) => sum + v.users, 0),
        checks: {
          srm: s.srm,
        },
        metrics: Array.from(metricIds).map((m) => {
          const metricName = getMetricName(m);
          return {
            metricId: m,
            ...(metricName ? { metricName } : null),
            variations: s.variations.map((v, i) => {
              const data = v.metrics[m];
              const variationName = variationNames[i];
              return {
                variationId: variationIds[i],
                ...(variationName ? { variationName } : null),
                users: v.users,
                analyses: [
                  {
                    engine:
                      analysis?.settings?.statsEngine || DEFAULT_STATS_ENGINE,
                    numerator: safeFloat(data?.value),
                    denominator: safeFloat(data?.denominator ?? data?.users),
                    mean: safeFloat(data?.stats?.mean),
                    stddev: safeFloat(data?.stats?.stddev),
                    percentChange: safeFloat(data?.expected),
                    effectStandardError: safeFloat(data?.uplift?.stddev),
                    ciLow: safeFloat(data?.ci?.[0]),
                    ciHigh: safeFloat(data?.ci?.[1]),
                    pValue: safeFloat(data?.pValue),
                    risk: safeFloat(data?.risk?.[1]),
                    chanceToBeatControl: safeFloat(data?.chanceToWin),
                    ...(data?.errorMessage
                      ? { errorMessage: data.errorMessage }
                      : null),
                  },
                ],
              };
            }),
          };
        }),
      };
    }),
  };
}

/**
 * While the `postMetricValidator` can detect the presence of values, it cannot figure out the correctness.
 * @param payload
 * @param datasource
 */
export function postMetricApiPayloadIsValid(
  payload: z.infer<typeof postMetricValidator.bodySchema>,
  datasource: Pick<DataSourceInterface, "type">,
): { valid: true } | { valid: false; error: string } {
  const { type, sql, sqlBuilder, mixpanel, behavior } = payload;

  // Validate query format: sql, sqlBuilder, mixpanel
  let queryFormatCount = 0;
  if (sqlBuilder) {
    queryFormatCount++;
  }
  if (sql) {
    queryFormatCount++;
  }
  if (mixpanel) {
    queryFormatCount++;
  }
  if (queryFormatCount !== 1) {
    return {
      valid: false,
      error: "Can only specify one of: sql, sqlBuilder, mixpanel",
    };
  }

  // Validate behavior
  if (behavior) {
    // Validate conversion window
    const { conversionWindowEnd, conversionWindowStart } = behavior;
    const conversionWindowEndExists =
      typeof conversionWindowEnd !== "undefined";
    const conversionWindowStartExists =
      typeof conversionWindowStart !== "undefined";
    if (conversionWindowEndExists !== conversionWindowStartExists) {
      return {
        valid: false,
        error:
          "Must specify both `behavior.conversionWindowStart` and `behavior.conversionWindowEnd` or neither",
      };
    }

    if (conversionWindowEndExists && conversionWindowStartExists) {
      // Enforce conversion window end is greater than start
      if (conversionWindowEnd <= conversionWindowStart)
        return {
          valid: false,
          error:
            "`behavior.conversionWindowEnd` must be greater than `behavior.conversionWindowStart`",
        };
    }

    // Min/max percentage change
    const { maxPercentChange, minPercentChange } = behavior;
    const maxPercentExists = typeof maxPercentChange !== "undefined";
    const minPercentExists = typeof minPercentChange !== "undefined";
    // Enforce both max/min percent or neither
    if (maxPercentExists !== minPercentExists)
      return {
        valid: false,
        error:
          "Must specify both `behavior.maxPercentChange` and `behavior.minPercentChange` or neither",
      };

    if (maxPercentExists && minPercentExists) {
      // Enforce max is greater than min
      if (maxPercentChange <= minPercentChange)
        return {
          valid: false,
          error:
            "`behavior.maxPercentChange` must be greater than `behavior.minPercentChange`",
        };
    }

    // Check capping args + capping values
    const { cappingSettings } = behavior;

    const cappingExists =
      typeof cappingSettings !== "undefined" && !!cappingSettings.type;
    const capValueExists = typeof cappingSettings?.value !== "undefined";
    if (cappingExists !== capValueExists) {
      return {
        valid: false,
        error:
          "Must specify both `behavior.cappingSettings.type` (as non-null) and `behavior.cappingSettings.value` or neither.",
      };
    }
    if (
      cappingSettings?.type === "percentile" &&
      (cappingSettings?.value || 0) > 1
    ) {
      return {
        valid: false,
        error:
          "When using percentile capping, `behavior.capValue` must be between 0 and 1.",
      };
    }
  }

  // Validate for payload.sql
  if (sql) {
    // Validate binomial metrics
    if (type === "binomial" && typeof sql.userAggregationSQL !== "undefined")
      return {
        valid: false,
        error: "Binomial metrics cannot have userAggregationSQL",
      };
  }

  // Validate payload.mixpanel
  if (mixpanel) {
    // Validate binomial metrics
    if (type === "binomial" && typeof mixpanel.eventValue !== "undefined")
      return {
        valid: false,
        error: "Binomial metrics cannot have an eventValue",
      };

    if (datasource.type !== "mixpanel")
      return {
        valid: false,
        error: "Mixpanel datasources must provide `mixpanel`",
      };
  }

  // Validate payload.sqlBuilder
  if (sqlBuilder) {
    // Validate binomial metrics
    if (
      type === "binomial" &&
      typeof sqlBuilder.valueColumnName !== "undefined"
    )
      return {
        valid: false,
        error: "Binomial metrics cannot have a valueColumnName",
      };
  }

  return {
    valid: true,
  };
}

export function putMetricApiPayloadIsValid(
  payload: z.infer<typeof putMetricValidator.bodySchema>,
): { valid: true } | { valid: false; error: string } {
  const { type, sql, sqlBuilder, mixpanel, behavior } = payload;

  // Validate query format: sql, sqlBuilder, mixpanel
  let queryFormatCount = 0;
  if (sqlBuilder) {
    queryFormatCount++;
  }
  if (sql) {
    queryFormatCount++;
  }
  if (mixpanel) {
    queryFormatCount++;
  }
  if (queryFormatCount > 1) {
    return {
      valid: false,
      error: "Can only specify one of: sql, sqlBuilder, mixpanel",
    };
  }

  // Validate behavior
  if (behavior) {
    // Validate conversion window
    const { conversionWindowEnd, conversionWindowStart } = behavior;
    const conversionWindowEndExists =
      typeof conversionWindowEnd !== "undefined";
    const conversionWindowStartExists =
      typeof conversionWindowStart !== "undefined";
    if (conversionWindowEndExists !== conversionWindowStartExists) {
      return {
        valid: false,
        error:
          "Must specify both `behavior.conversionWindowStart` and `behavior.conversionWindowEnd` or neither",
      };
    }

    if (conversionWindowEndExists && conversionWindowStartExists) {
      // Enforce conversion window end is greater than start
      if (conversionWindowEnd <= conversionWindowStart)
        return {
          valid: false,
          error:
            "`behavior.conversionWindowEnd` must be greater than `behavior.conversionWindowStart`",
        };
    }

    // Min/max percentage change
    const { maxPercentChange, minPercentChange } = behavior;
    const maxPercentExists = typeof maxPercentChange !== "undefined";
    const minPercentExists = typeof minPercentChange !== "undefined";
    // Enforce both max/min percent or neither
    if (maxPercentExists !== minPercentExists)
      return {
        valid: false,
        error:
          "Must specify both `behavior.maxPercentChange` and `behavior.minPercentChange` or neither",
      };

    if (maxPercentExists && minPercentExists) {
      // Enforce max is greater than min
      if (maxPercentChange <= minPercentChange)
        return {
          valid: false,
          error:
            "`behavior.maxPercentChange` must be greater than `behavior.minPercentChange`",
        };
    }

    // Check capping args + capping values
    const { capping, capValue } = behavior;

    const cappingExists = typeof capping !== "undefined" && capping !== null;
    const capValueExists = typeof capValue !== "undefined";
    if (cappingExists !== capValueExists) {
      return {
        valid: false,
        error:
          "Must specify `behavior.capping` (as non-null) and `behavior.capValue` or neither.",
      };
    }
    if (capping === "percentile" && (capValue || 0) > 1) {
      return {
        valid: false,
        error:
          "When using percentile capping, `behavior.capValue` must be between 0 and 1.",
      };
    }
  }

  // Validate for payload.sql
  if (sql) {
    // Validate binomial metrics
    if (type === "binomial" && typeof sql.userAggregationSQL !== "undefined")
      return {
        valid: false,
        error: "Binomial metrics cannot have userAggregationSQL",
      };
  }

  // Validate payload.mixpanel
  if (mixpanel) {
    // Validate binomial metrics
    if (type === "binomial" && typeof mixpanel.eventValue !== "undefined")
      return {
        valid: false,
        error: "Binomial metrics cannot have an eventValue",
      };
  }

  // Validate payload.sqlBuilder
  if (sqlBuilder) {
    // Validate binomial metrics
    if (
      type === "binomial" &&
      typeof sqlBuilder.valueColumnName !== "undefined"
    )
      return {
        valid: false,
        error: "Binomial metrics cannot have a valueColumnName",
      };
  }

  return {
    valid: true,
  };
}

/**
 * Converts the OpenAPI POST /metric payload to a {@link MetricInterface}
 * @param payload
 * @param organization
 * @param datasource
 */
export function postMetricApiPayloadToMetricInterface(
  payload: z.infer<typeof postMetricValidator.bodySchema>,
  organization: OrganizationInterface,
  datasource: Pick<DataSourceInterface, "type">,
): Omit<MetricInterface, "dateCreated" | "dateUpdated" | "id"> {
  const {
    datasourceId,
    name,
    description = "",
    type,
    behavior,
    owner = "",
    sql,
    sqlBuilder,
    mixpanel,
    tags = [],
    projects = [],
    managedBy = "",
  } = payload;

  const metric: Omit<MetricInterface, "dateCreated" | "dateUpdated" | "id"> = {
    datasource: datasourceId,
    description,
    managedBy,
    name,
    organization: organization.id,
    owner,
    tags,
    projects,
    inverse: behavior?.goal === "decrease",
    ignoreNulls: false,
    queries: [],
    runStarted: null,
    cappingSettings: {
      type: DEFAULT_METRIC_CAPPING,
      value: DEFAULT_METRIC_CAPPING_VALUE,
    },
    windowSettings: {
      type: DEFAULT_METRIC_WINDOW,
      delayValue: DEFAULT_METRIC_WINDOW_DELAY_HOURS,
      delayUnit: "hours",
      windowValue: DEFAULT_CONVERSION_WINDOW_HOURS,
      windowUnit: "hours",
    },
    priorSettings: {
      override: false,
      proper: false,
      mean: 0,
      stddev: DEFAULT_PROPER_PRIOR_STDDEV,
    },
    type,
    userIdColumns: (sqlBuilder?.identifierTypeColumns || []).reduce<
      Record<string, string>
    >((acc, { columnName, identifierType }) => {
      acc[columnName] = identifierType;
      return acc;
    }, {}),
  };

  // Assign all undefined behavior fields to the metric
  if (behavior) {
    if (typeof behavior.cappingSettings !== "undefined") {
      const cs = behavior.cappingSettings;
      metric.cappingSettings = {
        type: cs.type === "none" ? "" : (cs.type ?? ""),
        value: cs.value ?? DEFAULT_METRIC_CAPPING_VALUE,
        ignoreZeros: cs.ignoreZeros,
      };
      // handle old post requests
    } else if (typeof behavior.capping !== "undefined") {
      metric.cappingSettings.type = behavior.capping ?? "";
      metric.cappingSettings.value =
        behavior.capValue ?? DEFAULT_METRIC_CAPPING_VALUE;
    } else if (typeof behavior.cap !== "undefined" && behavior.cap) {
      metric.cappingSettings.type = "absolute";
      metric.cappingSettings.value = behavior.cap;
    }

    if (typeof behavior.windowSettings !== "undefined") {
      metric.windowSettings = {
        type:
          behavior.windowSettings.type === "none"
            ? ""
            : (behavior?.windowSettings?.type ?? DEFAULT_METRIC_WINDOW),
        delayUnit: behavior.windowSettings.delayUnit ?? "hours",
        delayValue:
          behavior.windowSettings.delayValue ??
          behavior.windowSettings.delayHours ??
          DEFAULT_METRIC_WINDOW_DELAY_HOURS,
        windowUnit: behavior.windowSettings.windowUnit ?? "hours",
        windowValue:
          behavior.windowSettings.windowValue ??
          DEFAULT_CONVERSION_WINDOW_HOURS,
      };
    } else if (typeof behavior.conversionWindowStart !== "undefined") {
      // The start of a Conversion Window relative to the exposure date, in hours. This is equivalent to the Conversion Delay
      metric.windowSettings.delayValue = behavior.conversionWindowStart;
      metric.windowSettings.delayUnit = "hours";

      // The end of a Conversion Window relative to the exposure date, in hours.
      // This is equivalent to the Conversion Delay + Conversion Window Hours settings in the UI. In other words,
      // if you want a 48 hour window starting after 24 hours, you would set conversionWindowStart to 24 and
      // conversionWindowEnd to 72 (24+48).
      if (typeof behavior.conversionWindowEnd !== "undefined") {
        metric.windowSettings.windowValue =
          behavior.conversionWindowEnd - behavior.conversionWindowStart;
      }
    }

    if (typeof behavior.maxPercentChange !== "undefined") {
      metric.maxPercentChange = behavior.maxPercentChange;
    }

    if (typeof behavior.minPercentChange !== "undefined") {
      metric.minPercentChange = behavior.minPercentChange;
    }

    if (typeof behavior.minSampleSize !== "undefined") {
      metric.minSampleSize = behavior.minSampleSize;
    }
  }

  let queryFormat: undefined | "builder" | "sql" = undefined;
  if (sqlBuilder) {
    queryFormat = "builder";
  } else if (sql) {
    queryFormat = "sql";
  }
  metric.queryFormat = queryFormat;

  // Conditions
  metric.conditions =
    datasource.type == "mixpanel"
      ? (mixpanel?.conditions || []).map(({ operator, property, value }) => ({
          column: property,
          operator: operator as Operator,
          value: value,
        }))
      : ((sqlBuilder?.conditions || []) as Condition[]);

  if (sqlBuilder) {
    // conditions are handled above in the Conditions section
    metric.table = sqlBuilder.tableName;
    metric.timestampColumn = sqlBuilder.timestampColumnName;
    metric.column = sqlBuilder.valueColumnName;
  }

  if (sql) {
    metric.aggregation = sql.userAggregationSQL;
    metric.denominator = sql.denominatorMetricId;
    metric.userIdTypes = sql.identifierTypes;
    metric.sql = sql.conversionSQL;
  }

  if (mixpanel) {
    metric.aggregation = mixpanel.userAggregation;
    metric.table = mixpanel.eventName;
    metric.column = mixpanel.eventValue;
  }

  return metric;
}

/**
 * Converts the OpenAPI PUT /metric payload to a {@link MetricInterface}
 * @param payload
 * @param organization
 * @param datasource
 */
export function putMetricApiPayloadToMetricInterface(
  payload: z.infer<typeof putMetricValidator.bodySchema>,
): Partial<MetricInterface> {
  const {
    behavior,
    sql,
    sqlBuilder,
    mixpanel,
    description,
    name,
    owner,
    tags,
    projects,
    type,
    managedBy,
    archived,
  } = payload;

  const metric: Partial<MetricInterface> = {
    ...(typeof description !== "undefined" ? { description } : {}),
    ...(typeof name !== "undefined" ? { name } : {}),
    ...(typeof owner !== "undefined" ? { owner } : {}),
    ...(typeof tags !== "undefined" ? { tags } : {}),
    ...(typeof projects !== "undefined" ? { projects } : {}),
    ...(typeof type !== "undefined" ? { type } : {}),
    ...(typeof archived !== "undefined"
      ? { status: archived ? "archived" : "active" }
      : {}),
  };

  // Assign all undefined behavior fields to the metric
  if (behavior) {
    if (typeof behavior.goal !== "undefined") {
      metric.inverse = behavior.goal === "decrease";
    }

    if (typeof behavior.cappingSettings !== "undefined") {
      const cs = behavior.cappingSettings;
      metric.cappingSettings = {
        type: cs.type === "none" ? "" : (cs.type ?? ""),
        value: cs.value ?? DEFAULT_METRIC_CAPPING_VALUE,
        ignoreZeros: cs.ignoreZeros,
      };
    } else if (typeof behavior.capping !== "undefined") {
      metric.cappingSettings = {
        type: behavior.capping ?? DEFAULT_METRIC_CAPPING,
        value: behavior.capValue ?? DEFAULT_METRIC_CAPPING_VALUE,
      };
    }

    if (typeof behavior.windowSettings !== "undefined") {
      metric.windowSettings = {
        type:
          behavior.windowSettings?.type == "none"
            ? ""
            : (behavior.windowSettings?.type ?? DEFAULT_METRIC_WINDOW),
        delayValue:
          behavior.windowSettings?.delayValue ??
          behavior.windowSettings?.delayHours ??
          DEFAULT_METRIC_WINDOW_DELAY_HOURS,
        delayUnit: behavior.windowSettings?.delayUnit ?? "hours",
        windowValue:
          behavior.windowSettings?.windowValue ??
          DEFAULT_CONVERSION_WINDOW_HOURS,
        windowUnit: behavior.windowSettings?.windowUnit ?? "hours",
      };
    } else if (typeof behavior.conversionWindowStart !== "undefined") {
      // The start of a Conversion Window relative to the exposure date, in hours. This is equivalent to the Conversion Delay
      metric.windowSettings = {
        type: DEFAULT_METRIC_WINDOW,
        delayValue: behavior.conversionWindowStart,
        delayUnit: "hours",
        windowValue: DEFAULT_CONVERSION_WINDOW_HOURS,
        windowUnit: "hours",
      };

      // The end of a Conversion Window relative to the exposure date, in hours.
      // This is equivalent to the Conversion Delay + Conversion Window Hours settings in the UI. In other words,
      // if you want a 48 hour window starting after 24 hours, you would set conversionWindowStart to 24 and
      // conversionWindowEnd to 72 (24+48).
      if (typeof behavior.conversionWindowEnd !== "undefined") {
        metric.windowSettings.windowValue =
          behavior.conversionWindowEnd - behavior.conversionWindowStart;
      }
    }

    if (typeof behavior.maxPercentChange !== "undefined") {
      metric.maxPercentChange = behavior.maxPercentChange;
    }

    if (typeof behavior.minPercentChange !== "undefined") {
      metric.minPercentChange = behavior.minPercentChange;
    }

    if (typeof behavior.minSampleSize !== "undefined") {
      metric.minSampleSize = behavior.minSampleSize;
    }
  }

  if (sqlBuilder) {
    metric.queryFormat = "builder";
  } else if (sql) {
    metric.queryFormat = "sql";
  }

  // Conditions
  if (mixpanel?.conditions) {
    metric.conditions = mixpanel.conditions.map(
      ({ operator, property, value }) => ({
        column: property,
        operator: operator as Operator,
        value: value,
      }),
    );
  } else if (sqlBuilder?.conditions) {
    metric.conditions = sqlBuilder.conditions as Condition[];
  }

  if (sqlBuilder) {
    if (typeof sqlBuilder.tableName !== "undefined") {
      metric.table = sqlBuilder.tableName;
    }
    if (typeof sqlBuilder.timestampColumnName !== "undefined") {
      metric.timestampColumn = sqlBuilder.timestampColumnName;
    }
    if (typeof sqlBuilder.valueColumnName !== "undefined") {
      metric.column = sqlBuilder.valueColumnName;
    }
    if (typeof sqlBuilder.identifierTypeColumns !== "undefined") {
      metric.userIdColumns = (sqlBuilder?.identifierTypeColumns || []).reduce<
        Record<string, string>
      >((acc, { columnName, identifierType }) => {
        acc[columnName] = identifierType;
        return acc;
      }, {});
    }
  }

  if (sql) {
    if (typeof sql.userAggregationSQL !== "undefined") {
      metric.aggregation = sql.userAggregationSQL;
    }
    if (typeof sql.denominatorMetricId !== "undefined") {
      metric.denominator = sql.denominatorMetricId;
    }
    if (typeof sql.identifierTypes !== "undefined") {
      metric.userIdTypes = sql.identifierTypes;
    }
    if (typeof sql.conversionSQL !== "undefined") {
      metric.sql = sql.conversionSQL;
    }
  }

  if (mixpanel) {
    if (typeof mixpanel.userAggregation !== "undefined") {
      metric.aggregation = mixpanel.userAggregation;
    }
    if (typeof mixpanel.eventName !== "undefined") {
      metric.table = mixpanel.eventName;
    }
    if (typeof mixpanel.eventValue !== "undefined") {
      metric.column = mixpanel.eventValue;
    }
  }

  if (managedBy !== undefined) {
    metric.managedBy = managedBy;
  }

  return metric;
}

export function toMetricApiInterface(
  organization: OrganizationInterface,
  metric: MetricInterface,
  datasource: DataSourceInterface | null,
): ApiMetric {
  const metricDefaults = organization.settings?.metricDefaults;

  const obj: ApiMetric = {
    id: metric.id,
    managedBy: metric.managedBy || "",
    name: metric.name,
    description: metric.description || "",
    dateCreated: metric.dateCreated?.toISOString() || "",
    dateUpdated: metric.dateUpdated?.toISOString() || "",
    archived: metric.status === "archived",
    datasourceId: datasource?.id || "",
    owner: metric.owner || "",
    projects: metric.projects || [],
    tags: metric.tags || [],
    type: metric.type,
    behavior: {
      goal: metric.inverse ? "decrease" : "increase",
      cappingSettings: metric.cappingSettings
        ? {
            ...metric.cappingSettings,
            type: metric.cappingSettings.type || "none",
            ignoreZeros: metric.cappingSettings.ignoreZeros ?? undefined,
          }
        : {
            type: DEFAULT_METRIC_CAPPING || "none",
            value: DEFAULT_METRIC_CAPPING_VALUE,
          },
      minPercentChange:
        metric.minPercentChange ?? metricDefaults?.minPercentageChange ?? 0.005,
      maxPercentChange:
        metric.maxPercentChange ?? metricDefaults?.maxPercentageChange ?? 0.5,
      minSampleSize:
        metric.minSampleSize ?? metricDefaults?.minimumSampleSize ?? 150,
      targetMDE: metric.targetMDE ?? metricDefaults?.targetMDE ?? 0.1,
      riskThresholdDanger: DEFAULT_LOSE_RISK_THRESHOLD,
      riskThresholdSuccess: DEFAULT_WIN_RISK_THRESHOLD,
      windowSettings: metric.windowSettings
        ? {
            ...metric.windowSettings,
            type: metric.windowSettings.type || "none",
          }
        : metricDefaults?.windowSettings
          ? {
              ...metricDefaults.windowSettings,
              type: metricDefaults.windowSettings.type || "none",
            }
          : {
              type: DEFAULT_METRIC_WINDOW || "none",
              delayValue: metric.earlyStart
                ? -0.5
                : DEFAULT_METRIC_WINDOW_DELAY_HOURS,
              delayUnit: "hours",
              windowValue: DEFAULT_CONVERSION_WINDOW_HOURS,
              windowUnit: "hours",
            },
    },
  };

  if (datasource) {
    if (datasource.type === "mixpanel") {
      obj.mixpanel = {
        eventName: metric.table || "",
        eventValue: metric.column || "",
        userAggregation: metric.aggregation || "sum(values)",
        conditions: (metric.conditions || []).map((c) => ({
          property: c.column,
          operator: c.operator,
          value: c.value,
        })),
      };
    } else if (datasource.type !== "google_analytics") {
      const identifierTypes = metric.userIdTypes ?? ["user_id"];
      obj.sql = {
        identifierTypes,
        // TODO: if builder mode is selected, use that to generate the SQL here
        conversionSQL: metric.sql || "",
        userAggregationSQL: metric.aggregation || "SUM(value)",
        denominatorMetricId: metric.denominator || "",
      };

      if (metric.queryFormat === "builder") {
        obj.sqlBuilder = {
          identifierTypeColumns: identifierTypes.map((t) => ({
            identifierType: t,
            columnName: metric.userIdColumns?.[t] || t,
          })),
          tableName: metric.table || "",
          valueColumnName: metric.column || "",
          timestampColumnName: metric.timestampColumn || "timestamp",
          conditions: metric.conditions || [],
        };
      }
    }
  }

  return obj;
}

export const toNamespaceRange = (
  raw: number[] | undefined,
): [number, number] => [raw?.[0] ?? 0, raw?.[1] ?? 1];

/**
 * Converts an API namespace input to the internal NamespaceValue shape.
 *
 * Transparent to callers: if only the legacy `range` field is provided and the
 * org namespace is multiRange, the single range is promoted automatically. If
 * `ranges` is provided it is used as-is. Legacy namespaces always use `range`.
 */
function toPhaseNamespaceValue(
  apiNs:
    | {
        namespaceId: string;
        range?: number[];
        ranges?: [number, number][];
        enabled?: boolean;
      }
    | null
    | undefined,
  orgNamespaces: Namespaces[] | undefined,
): ExperimentPhase["namespace"] {
  if (!apiNs) {
    return { enabled: false, name: "", range: [0, 1] };
  }
  const name = apiNs.namespaceId;
  const enabled = apiNs.enabled ?? false;
  const orgNs = orgNamespaces?.find((n) => n.name === name);

  if (name && orgNamespaces?.length && !orgNs) {
    throw new Error(
      `Namespace "${name}" not found. Verify the namespaceId matches an existing namespace in your organization settings.`,
    );
  }

  if (orgNs?.format === "multiRange") {
    const ranges: [number, number][] =
      apiNs.ranges ?? (apiNs.range ? [toNamespaceRange(apiNs.range)] : []);
    return {
      enabled,
      name,
      format: "multiRange",
      hashAttribute: orgNs.hashAttribute,
      ranges,
    };
  }

  // Legacy namespace: multiple ranges are not supported.
  if (apiNs.ranges && apiNs.ranges.length > 1) {
    throw new Error(
      `Namespace "${name}" uses the legacy single-range format and does not support multiple ranges. ` +
        `Use a multiRange namespace or provide a single range via the "range" field.`,
    );
  }

  return {
    enabled,
    name,
    range: toNamespaceRange(apiNs.range ?? apiNs.ranges?.[0]),
  };
}

/**
 * Maps the GET-response `trafficSplit` shape ([{ variationId, weight }]) back
 * to the internal `variationWeights` array, ordered to match `variationIds`.
 * Each weight is resolved by `variationId` so a reordered/filtered trafficSplit
 * is still assigned correctly, falling back to positional order when an id has
 * no match (e.g. create, where variation ids are freshly generated). Returns
 * undefined when no trafficSplit is provided so callers can fall through to
 * their own default (e.g. an even split).
 */
function phaseWeightsFromTrafficSplit(
  trafficSplit: { variationId: string; weight: number }[] | undefined,
  variationIds: string[],
): number[] | undefined {
  if (!trafficSplit) return undefined;
  return variationIds.map(
    (id, i) =>
      (trafficSplit.find((e) => e.variationId === id) ?? trafficSplit[i])
        ?.weight ?? 0,
  );
}

/**
 * Converts an API lookbackOverride payload to the internal representation.
 * Validates that "date" values are strings (not raw numbers) and that
 * "window" values are non-negative numbers with a valid unit.
 */
function toLookbackOverrideForSave(lookbackOverride: {
  type: string;
  value: string | number;
  valueUnit?: LookbackOverrideValueUnit;
}): NonNullable<ExperimentInterface["lookbackOverride"]> {
  if (lookbackOverride.type === "date") {
    if (typeof lookbackOverride.value === "number") {
      throw new Error(
        "lookbackOverride date value must be an ISO 8601 string, not a number",
      );
    }
    const d = new Date(lookbackOverride.value);
    if (isNaN(d.getTime())) {
      throw new Error("lookbackOverride date value is not a valid date string");
    }
    return { type: "date", value: d };
  } else if (lookbackOverride.type === "window") {
    const num =
      typeof lookbackOverride.value === "string"
        ? parseFloat(lookbackOverride.value)
        : lookbackOverride.value;
    if (!Number.isFinite(num) || num < 0) {
      throw new Error(
        "lookbackOverride window value must be a non-negative number",
      );
    }
    return {
      type: "window",
      value: num,
      valueUnit:
        lookbackOverride.valueUnit ?? DEFAULT_LOOKBACK_OVERRIDE_VALUE_UNIT,
    };
  }
  throw new Error("Invalid lookbackOverride.type");
}

/**
 * Converts the OpenAPI POST /experiment payload to a {@link ExperimentInterface}
 * @param payload
 * @param organization
 * @param datasource
 * @param userId
 */
// Map an API statusUpdateSchedule payload to the internal (Date-based) shape.
// Returns null for an empty/removed schedule, undefined when the key is absent.
function apiScheduleToInterface(
  s:
    | {
        startAt?: string;
        stopAt?: string;
        stopAfter?: { value: number; unit: "hours" | "days" };
        scheduledStopPlan?: ScheduledStopPlan;
      }
    | null
    | undefined,
): ExperimentInterface["statusUpdateSchedule"] {
  if (s === undefined) return undefined;
  if (s === null) return null;
  const dates = {
    ...(s.startAt ? { startAt: getValidDate(s.startAt) } : {}),
    ...(s.stopAt ? { stopAt: getValidDate(s.stopAt) } : {}),
    ...(s.stopAfter ? { stopAfter: s.stopAfter } : {}),
  };
  if (Object.keys(dates).length === 0) return null;
  // The stop plan only fires at a scheduled end, so keep it only when there is
  // one; an inert plan on a start-only schedule is dropped.
  const hasScheduledEnd = !!(s.stopAt || s.stopAfter);
  return {
    ...dates,
    ...(hasScheduledEnd && s.scheduledStopPlan
      ? { scheduledStopPlan: s.scheduledStopPlan }
      : {}),
  };
}

export type PostExperimentApiPayload = z.infer<
  typeof postExperimentValidator.bodySchema
> & {
  /**
   * Internal-only: the handler resolves this from assignmentQuery or a
   * template.
   */
  assignmentQueryIdentifierType?: string;
};

export function assertCanEnableClusterExperiment(context: ReqContext) {
  if (!context.hasPremiumFeature("cluster-experiments")) {
    context.throwPlanDoesNotAllowError(
      "Cluster experiments require a Pro plan or higher.",
    );
  }
}

export function assertClusterExperimentMetricsSupported({
  goalMetrics,
  secondaryMetrics,
  guardrailMetrics,
  activationMetric,
  metricMap,
  metricGroups,
  clusterIdentifier,
  clusterSubUnitIdentifier,
  factTableMap,
  datasource,
}: {
  goalMetrics?: string[];
  secondaryMetrics?: string[];
  guardrailMetrics?: string[];
  activationMetric?: string | null;
  metricMap: Map<string, ExperimentMetricInterface>;
  metricGroups: MetricGroupInterface[];
  clusterIdentifier?: string | null;
  clusterSubUnitIdentifier?: string | null;
  factTableMap: FactTableMap;
  datasource: DataSourceInterface;
}): void {
  if (activationMetric) {
    throw new Error(
      "Activation metrics aren't supported for cluster experiments.",
    );
  }

  const metricIds = getAllMetricIdsFromExperiment(
    { goalMetrics, secondaryMetrics, guardrailMetrics },
    false,
    metricGroups,
  );
  for (const id of metricIds) {
    const metric = metricMap.get(id);
    // Existence/datasource are validated separately; only check known metrics.
    if (!metric) continue;
    const eligibility = getClusterExperimentMetricEligibility(metric, {
      clusterIdentifier,
      clusterSubUnitIdentifier,
      getFactTable: (factTableId) => factTableMap.get(factTableId),
      datasourceSettings: datasource.settings,
    });
    if (!eligibility.allowed) {
      throw new Error(
        `Metric "${metric.name || id}" cannot be used in a cluster experiment. ${eligibility.reason}`,
      );
    }
  }
}

export type ClusterExperimentConfigFields = {
  isClusterExperiment?: boolean | null;
  datasource?: string | null;
  exposureQueryId?: string;
  exposureQueryIdentifierType?: string;
  clusterSubUnitIdentifier?: string | null;
  goalMetrics?: string[];
  secondaryMetrics?: string[];
  guardrailMetrics?: string[];
  activationMetric?: string | null;
};

function clusterMetricListChanged(a?: string[], b?: string[]): boolean {
  return !isEqual([...(a ?? [])].sort(), [...(b ?? [])].sort());
}

function clusterConfigRequiresRevalidation(
  current: ClusterExperimentConfigFields,
  previous: ClusterExperimentConfigFields,
  currentIdentifier: string | undefined,
  previousIdentifier: string | undefined,
): boolean {
  return (
    !!current.isClusterExperiment !== !!previous.isClusterExperiment ||
    (current.datasource ?? null) !== (previous.datasource ?? null) ||
    (current.clusterSubUnitIdentifier ?? null) !==
      (previous.clusterSubUnitIdentifier ?? null) ||
    (current.exposureQueryId ?? null) !== (previous.exposureQueryId ?? null) ||
    (currentIdentifier ?? null) !== (previousIdentifier ?? null) ||
    (current.activationMetric ?? null) !==
      (previous.activationMetric ?? null) ||
    clusterMetricListChanged(current.goalMetrics, previous.goalMetrics) ||
    clusterMetricListChanged(
      current.secondaryMetrics,
      previous.secondaryMetrics,
    ) ||
    clusterMetricListChanged(
      current.guardrailMetrics,
      previous.guardrailMetrics,
    )
  );
}

export async function assertValidClusterExperimentConfig({
  context,
  datasource,
  current,
  previous,
  metricMap,
  metricGroups,
  factTableMap,
  wrapIdentifierError,
}: {
  context: ReqContext | ApiReqContext;
  datasource: DataSourceInterface | null;
  current: ClusterExperimentConfigFields;
  previous?: ClusterExperimentConfigFields;
  metricMap?: Map<string, ExperimentMetricInterface>;
  metricGroups?: MetricGroupInterface[];
  factTableMap?: FactTableMap;
  wrapIdentifierError?: (message: string) => string;
}): Promise<void> {
  if (!current.isClusterExperiment) return;

  const exposureQueries = datasource?.settings.queries?.exposure ?? [];
  const currentQuery = exposureQueries.find(
    (q) => q.id === current.exposureQueryId,
  );
  const clusterIdentifier = resolveAnalysisIdentifierType(
    currentQuery,
    current.exposureQueryIdentifierType,
  );

  if (previous) {
    const previousQuery = exposureQueries.find(
      (q) => q.id === previous.exposureQueryId,
    );
    const previousIdentifier = resolveAnalysisIdentifierType(
      previousQuery,
      previous.exposureQueryIdentifierType,
    );
    if (
      !clusterConfigRequiresRevalidation(
        current,
        previous,
        clusterIdentifier,
        previousIdentifier,
      )
    ) {
      return;
    }
  }

  if (!datasource) {
    throw new Error("Datasource not found.");
  }

  const identifierValidation = validateClusterExperimentIdentifiers(
    currentQuery,
    datasource,
    clusterIdentifier,
    current.clusterSubUnitIdentifier ?? undefined,
  );
  if (!identifierValidation.ok) {
    throw new Error(
      wrapIdentifierError
        ? wrapIdentifierError(identifierValidation.error)
        : identifierValidation.error,
    );
  }

  const resolvedMetricMap = metricMap ?? (await getMetricMap(context));
  const resolvedMetricGroups =
    metricGroups ?? (await context.models.metricGroups.getAll());
  const resolvedFactTableMap = factTableMap ?? (await getFactTableMap(context));

  assertClusterExperimentMetricsSupported({
    goalMetrics: current.goalMetrics,
    secondaryMetrics: current.secondaryMetrics,
    guardrailMetrics: current.guardrailMetrics,
    activationMetric: current.activationMetric,
    metricMap: resolvedMetricMap,
    metricGroups: resolvedMetricGroups,
    clusterIdentifier,
    clusterSubUnitIdentifier: current.clusterSubUnitIdentifier,
    factTableMap: resolvedFactTableMap,
    datasource,
  });
}

export type SwitchbackPhaseWeights = {
  variationWeights?: number[];
  trafficSplit?: { weight: number }[];
};

export type SwitchbackSchedule = {
  switchbackScheduleValue?: number | null;
  switchbackScheduleUnit?: "hours" | "days" | null;
  switchbackBurnInValue?: number | null;
  switchbackBurnInUnit?: "hours" | "days" | null;
  switchbackBurnOutValue?: number | null;
  switchbackBurnOutUnit?: "hours" | "days" | null;
};

export type SwitchbackExperimentConfigFields = {
  isSwitchback?: boolean | null;
  variationCount: number;
  phases: SwitchbackPhaseWeights[];
  schedule?: SwitchbackSchedule;
  goalMetrics?: string[];
  secondaryMetrics?: string[];
  guardrailMetrics?: string[];
  activationMetric?: string | null;
};

function switchbackMetricListChanged(a?: string[], b?: string[]): boolean {
  return !isEqual([...(a ?? [])].sort(), [...(b ?? [])].sort());
}

function switchbackPhaseWeightsChanged(
  a: SwitchbackPhaseWeights[],
  b: SwitchbackPhaseWeights[],
): boolean {
  const normalize = (phases: SwitchbackPhaseWeights[]) =>
    phases.map(
      (phase) =>
        phase.variationWeights ?? phase.trafficSplit?.map((t) => t.weight),
    );
  return !isEqual(normalize(a), normalize(b));
}

function switchbackScheduleChanged(
  a?: SwitchbackSchedule,
  b?: SwitchbackSchedule,
): boolean {
  return (
    (a?.switchbackScheduleValue ?? null) !==
      (b?.switchbackScheduleValue ?? null) ||
    (a?.switchbackScheduleUnit ?? null) !==
      (b?.switchbackScheduleUnit ?? null) ||
    (a?.switchbackBurnInValue ?? null) !== (b?.switchbackBurnInValue ?? null) ||
    (a?.switchbackBurnInUnit ?? null) !== (b?.switchbackBurnInUnit ?? null) ||
    (a?.switchbackBurnOutValue ?? null) !==
      (b?.switchbackBurnOutValue ?? null) ||
    (a?.switchbackBurnOutUnit ?? null) !== (b?.switchbackBurnOutUnit ?? null)
  );
}

function switchbackConfigRequiresRevalidation(
  current: SwitchbackExperimentConfigFields,
  previous: SwitchbackExperimentConfigFields,
): boolean {
  return (
    !!current.isSwitchback !== !!previous.isSwitchback ||
    current.variationCount !== previous.variationCount ||
    (current.activationMetric ?? null) !==
      (previous.activationMetric ?? null) ||
    switchbackScheduleChanged(current.schedule, previous.schedule) ||
    switchbackPhaseWeightsChanged(current.phases, previous.phases) ||
    switchbackMetricListChanged(current.goalMetrics, previous.goalMetrics) ||
    switchbackMetricListChanged(
      current.secondaryMetrics,
      previous.secondaryMetrics,
    ) ||
    switchbackMetricListChanged(
      current.guardrailMetrics,
      previous.guardrailMetrics,
    )
  );
}

export const SWITCHBACK_ACTIVATION_METRIC_UNSUPPORTED =
  "Activation metrics aren't supported for switchback experiments.";

export async function assertValidSwitchbackExperimentConfig({
  context,
  isSwitchback,
  variationCount,
  phases,
  schedule,
  goalMetrics,
  secondaryMetrics,
  guardrailMetrics,
  activationMetric,
  previous,
  metricMap,
  metricGroups,
}: {
  context: ReqContext | ApiReqContext;
  isSwitchback?: boolean | null;
  variationCount: number;
  phases: SwitchbackPhaseWeights[];
  schedule?: SwitchbackSchedule;
  goalMetrics?: string[];
  secondaryMetrics?: string[];
  guardrailMetrics?: string[];
  activationMetric?: string | null;
  previous?: SwitchbackExperimentConfigFields;
  metricMap?: Map<string, ExperimentMetricInterface>;
  metricGroups?: MetricGroupInterface[];
}): Promise<void> {
  if (!isSwitchback) return;

  if (previous) {
    const current: SwitchbackExperimentConfigFields = {
      isSwitchback,
      variationCount,
      phases,
      schedule,
      goalMetrics,
      secondaryMetrics,
      guardrailMetrics,
      activationMetric,
    };
    if (!switchbackConfigRequiresRevalidation(current, previous)) {
      return;
    }
  }

  if (variationCount !== 2) {
    throw new Error("Switchback experiments must have exactly 2 variations.");
  }

  if (schedule) {
    const scheduleError = getSwitchbackScheduleErrors(schedule)[0];
    if (scheduleError) {
      throw new Error(scheduleError);
    }
  }

  for (const phase of phases) {
    const weights =
      phase.variationWeights ?? phase.trafficSplit?.map((t) => t.weight);
    // Unspecified weights default to equal downstream, so only reject weights
    // that are explicitly set and not a 50/50 split.
    if (
      weights &&
      (weights.length !== 2 || Math.abs(weights[0] - weights[1]) > 1e-6)
    ) {
      throw new Error(
        "Switchback experiments require equal variation weights (50/50) in every phase.",
      );
    }
  }

  if (activationMetric) {
    throw new Error(SWITCHBACK_ACTIVATION_METRIC_UNSUPPORTED);
  }

  const resolvedMetricMap = metricMap ?? (await getMetricMap(context));
  const resolvedMetricGroups =
    metricGroups ?? (await context.models.metricGroups.getAll());

  const metricIds = getAllMetricIdsFromExperiment(
    { goalMetrics, secondaryMetrics, guardrailMetrics },
    false,
    resolvedMetricGroups,
  );
  for (const id of metricIds) {
    const metric = resolvedMetricMap.get(id);
    // Existence/datasource are validated separately; only check known metrics.
    if (!metric) continue;
    const eligibility = getSwitchbackMetricEligibility(metric);
    if (!eligibility.allowed) {
      throw new Error(`Metric "${metric.name || id}": ${eligibility.reason}`);
    }
  }
}

export function postExperimentApiPayloadToInterface(
  payload: PostExperimentApiPayload,
  organization: OrganizationInterface,
  datasource: DataSourceInterface | null,
): Omit<ExperimentInterface, "dateCreated" | "dateUpdated" | "id"> {
  const variationIds = payload.variations.map(
    (variation) =>
      variation.id || variation.variationId || generateVariationId(),
  );

  const toPhaseVariations = (variationIds: string[]) =>
    variationIds.map((id) => ({ id, status: "active" as const }));

  const phases: ExperimentPhase[] = payload.phases?.map((p) => {
    // Accept the GET-response field names as aliases so a GET -> POST
    // round-trip is lossless. The POST-only fields take precedence when set.
    const condition = p.condition || p.targetingCondition || "{}";

    return {
      ...p,
      dateStarted: new Date(p.dateStarted),
      dateEnded: p.dateEnded ? new Date(p.dateEnded) : undefined,
      reason: p.reason || p.reasonForStopping || "",
      coverage: p.coverage != null ? p.coverage : 1,
      condition,
      prerequisites: p.prerequisites || [],
      savedGroups: resolveSavedGroupsInput(p) ?? [],
      namespace: toPhaseNamespaceValue(
        p.namespace,
        organization.settings?.namespaces,
      ),
      variationWeights:
        p.variationWeights ||
        phaseWeightsFromTrafficSplit(p.trafficSplit, variationIds) ||
        payload.variations.map(() => 1 / payload.variations.length),
      variations: toPhaseVariations(variationIds),
    };
  }) || [
    {
      coverage: 1,
      dateStarted: new Date(),
      name: "Main",
      reason: "",
      variationWeights: payload.variations.map(
        () => 1 / payload.variations.length,
      ),
      variations: toPhaseVariations(variationIds),
      condition: "",
      savedGroups: [],
      namespace: {
        enabled: false,
        name: "",
        range: [0, 1],
      },
    },
  ];
  const obj: Omit<ExperimentInterface, "dateCreated" | "dateUpdated" | "id"> = {
    organization: organization.id,
    datasource: datasource?.id ?? "",
    archived: payload.archived ?? false,
    hashAttribute: payload.hashAttribute ?? "",
    fallbackAttribute: payload.fallbackAttribute || "",
    ...(payload.attributeScopeAllProjects !== undefined
      ? { attributeScopeAllProjects: payload.attributeScopeAllProjects }
      : {}),
    hashVersion: payload.hashVersion ?? 2,
    disableStickyBucketing:
      payload.disableStickyBucketing ??
      !organization.settings?.stickyBucketingOnByDefault,
    ...(payload.bucketVersion !== undefined
      ? { bucketVersion: payload.bucketVersion }
      : {}),
    ...(payload.minBucketVersion !== undefined
      ? { minBucketVersion: payload.minBucketVersion }
      : {}),
    // autoSnapshots is system-managed (createExperiment derives it from the
    // org update schedule). An explicit autoRefresh:false from the API maps to
    // the user-only disableAutoSnapshots override so the system never
    // overwrites it.
    autoSnapshots: true,
    ...(payload.autoRefresh === false ? { disableAutoSnapshots: true } : {}),
    project: payload.project,
    owner: payload.owner || "",
    trackingKey: payload.trackingKey || "",
    exposureQueryId:
      payload.assignmentQueryId ||
      datasource?.settings.queries?.exposure?.[0]?.id ||
      "",
    /** Parsed by the caller, which has the data source's queries. */
    exposureQueryIdentifierType: payload.assignmentQueryIdentifierType,
    ...(payload.isClusterExperiment !== undefined
      ? { isClusterExperiment: payload.isClusterExperiment }
      : {}),
    ...(payload.clusterSubUnitIdentifier !== undefined
      ? { clusterSubUnitIdentifier: payload.clusterSubUnitIdentifier }
      : {}),
    ...(payload.isSwitchback !== undefined
      ? { isSwitchback: payload.isSwitchback }
      : {}),
    ...(payload.switchbackScheduleValue !== undefined
      ? { switchbackScheduleValue: payload.switchbackScheduleValue }
      : {}),
    ...(payload.switchbackScheduleUnit !== undefined
      ? { switchbackScheduleUnit: payload.switchbackScheduleUnit }
      : {}),
    ...(payload.switchbackBurnInValue !== undefined
      ? { switchbackBurnInValue: payload.switchbackBurnInValue }
      : {}),
    ...(payload.switchbackBurnInUnit !== undefined
      ? { switchbackBurnInUnit: payload.switchbackBurnInUnit }
      : {}),
    ...(payload.switchbackBurnOutValue !== undefined
      ? { switchbackBurnOutValue: payload.switchbackBurnOutValue }
      : {}),
    ...(payload.switchbackBurnOutUnit !== undefined
      ? { switchbackBurnOutUnit: payload.switchbackBurnOutUnit }
      : {}),
    name: payload.name || "",
    type: payload.type || "standard",
    phases,
    tags: payload.tags || [],
    description: payload.description || "",
    hypothesis: payload.hypothesis || "",
    goalMetrics: payload.metrics || [],
    secondaryMetrics: payload.secondaryMetrics || [],
    guardrailMetrics: payload.guardrailMetrics || [],
    activationMetric: payload.activationMetric || "",
    metricOverrides: payload.metricOverrides ?? [],
    decisionFrameworkSettings: payload.decisionFrameworkSettings ?? {},
    segment: payload.segmentId || "",
    queryFilter: payload.queryFilter || "",
    skipPartialData: payload.inProgressConversions === "strict",
    attributionModel: payload.attributionModel || "firstExposure",
    ...(payload.lookbackOverride
      ? {
          lookbackOverride: toLookbackOverrideForSave(payload.lookbackOverride),
        }
      : {}),
    ...(payload.statsEngine ? { statsEngine: payload.statsEngine } : {}),
    // Note: attributionModel + lookbackOverride consistency is validated by the controller
    variations:
      payload.variations.map((v, i) => ({
        ...v,
        id: variationIds[i],
        screenshots: v.screenshots || [],
      })) || [],
    // Legacy field, no longer used when creating experiments
    implementation: "code",
    status: payload.status || "draft",
    analysis: "",
    releasedVariationId: payload.releasedVariationId || "",
    excludeFromPayload: !!payload.excludeFromPayload,
    autoAssign: false,
    previewURL: "",
    targetURLRegex: "",
    ideaSource: "",
    sequentialTestingEnabled: payload.sequentialTestingEnabled,
    sequentialTestingTuningParameter: payload.sequentialTestingTuningParameter,
    regressionAdjustmentEnabled: payload.regressionAdjustmentEnabled,
    ...(payload.postStratificationEnabled !== undefined
      ? { postStratificationEnabled: payload.postStratificationEnabled }
      : {}),
    shareLevel: payload.shareLevel,
    customMetricSlices: payload.customMetricSlices || [],
    precomputedUnitDimensionIds: payload.precomputedUnitDimensionIds || [],
    overridePrecomputedUnitDimensions:
      overridesPrecomputedSqlDimensions(payload),
    customFields: payload.customFields,
    templateId: payload.templateId || undefined,
    ...(payload.defaultDashboardId !== undefined
      ? { defaultDashboardId: payload.defaultDashboardId }
      : {}),
    statusUpdateSchedule: apiScheduleToInterface(payload.statusUpdateSchedule),
  };

  const { settings } = getScopedSettings({
    organization,
  });

  if (payload.type === "multi-armed-bandit") {
    Object.assign(
      obj,
      resetExperimentBanditSettings({
        experiment: obj as unknown as ExperimentInterface,
        settings,
      }),
    );
    // Preserve conversion window fields from payload if provided
    // If value is provided, unit must also be provided
    if (payload.banditConversionWindowValue !== undefined) {
      if (payload.banditConversionWindowUnit === undefined) {
        throw new Error(
          "banditConversionWindowUnit is required when banditConversionWindowValue is provided",
        );
      }
      obj.banditConversionWindowValue = payload.banditConversionWindowValue;
      obj.banditConversionWindowUnit = payload.banditConversionWindowUnit;
    }
  }

  return obj;
}

export type UpdateExperimentApiPayload = z.infer<
  typeof updateExperimentValidator.bodySchema
>;

function toActivePhaseVariations(
  canonicalVariations: ExperimentInterface["variations"],
): ExperimentPhase["variations"] {
  return canonicalVariations.map((v) => ({
    id: v.id,
    status: "active",
  }));
}

// If there is no variations payload, this returns the existing phase variations
// If there is a variations payload, this returns the will return the "all active"
// status for those variations to be set on the phase
function resolvePhaseVariationsForPayloadPhase({
  hasVariationPayload,
  canonicalVariations,
  existingPhaseVariations,
}: {
  hasVariationPayload: boolean;
  canonicalVariations: ExperimentInterface["variations"];
  existingPhaseVariations: ExperimentPhase["variations"] | undefined;
}): ExperimentPhase["variations"] {
  const experimentLevelVariationsForPhase =
    toActivePhaseVariations(canonicalVariations);

  if (hasVariationPayload) {
    return experimentLevelVariationsForPhase;
  }

  return existingPhaseVariations || experimentLevelVariationsForPhase;
}

/**
 * Maps REST update payload fields `phases` and/or `variations` into experiment changes.
 *
 * **Validation (only when `phases` is present):** Each phase’s `condition` and every
 * prerequisite’s `condition` are validated; invalid JSON/expressions throw with a clear error.
 *
 * **Top-level variations:** If the payload includes `variations`, merged entries get
 * `screenshots: []` when omitted and a new `id` via `generateVariationId()` when omitted.
 *
 * **Phase-level `variations` (id + status envelope):**
 * - With a `phases` payload: per phase index, keep the existing phase’s variation envelope
 *   when the request does *not* send top-level `variations`; otherwise replace the envelope
 *   with all top-level experiment variations and set every status to `"active"`. If the
 *   existing phase had no envelope, fall back to that same active list from top-level variations.
 * - With top-level `variations` but *no* `phases` payload: only the **last** phase’s envelope
 *   is updated to match the new top-level order/ids; earlier phases are left unchanged
 *   (historical phases keep their stored envelopes).
 *
 * **Weights:** When a phase in the payload omits `variationWeights`, weights default to
 * equal splits across that phase’s resolved `variations` list.
 */
function resolveExperimentUpdateVariationsAndPhases(
  phases: UpdateExperimentApiPayload["phases"],
  variations: UpdateExperimentApiPayload["variations"],
  experiment: ExperimentInterface,
  orgNamespaces: Namespaces[] | undefined,
): Partial<ExperimentInterface> {
  const hasPhasePayload = phases !== undefined;
  const hasVariationPayload = variations !== undefined;

  const resolvedVariations: ExperimentInterface["variations"] | undefined =
    hasVariationPayload
      ? variations.map((v) => ({
          ...v,
          id: v.id || generateVariationId(),
          screenshots: v.screenshots || [],
        }))
      : undefined;
  const canonicalVariations = resolvedVariations ?? experiment.variations;
  let resolvedPhases: ExperimentInterface["phases"] | undefined;

  if (hasPhasePayload) {
    resolvedPhases = phases.map((p, phaseIndex) => {
      // Accept the GET-response field names as aliases so a GET -> POST
      // round-trip is lossless. The POST-only fields take precedence when set.
      const condition = p.condition || p.targetingCondition || "{}";

      // Update phase variations to match new variations payload if it exists
      // otherwise, use the existing phase variations
      const phaseVariations = resolvePhaseVariationsForPayloadPhase({
        hasVariationPayload,
        canonicalVariations,
        existingPhaseVariations: experiment.phases[phaseIndex]?.variations,
      });

      const variationWeights =
        p.variationWeights ||
        phaseWeightsFromTrafficSplit(
          p.trafficSplit,
          phaseVariations.map((v) => v.id),
        ) ||
        phaseVariations.map((_) => 1 / phaseVariations.length);
      return {
        ...p,
        dateStarted: new Date(p.dateStarted),
        dateEnded: p.dateEnded ? new Date(p.dateEnded) : undefined,
        reason: p.reason || p.reasonForStopping || "",
        coverage: p.coverage != null ? p.coverage : 1,
        condition,
        prerequisites: p.prerequisites || [],
        savedGroups: resolveSavedGroupsInput(p) ?? [],
        namespace: toPhaseNamespaceValue(p.namespace, orgNamespaces),
        variationWeights,
        variations: phaseVariations,
      };
    });
  } else if (hasVariationPayload) {
    // If user is not explicitly updating the phases, but they are updating the variations,
    // then only update the last phase to have the new variations
    const syncedPhaseVariations = toActivePhaseVariations(canonicalVariations);

    resolvedPhases = experiment.phases.map((phase, i, arr) =>
      i === arr.length - 1
        ? {
            ...phase,
            variations: syncedPhaseVariations,
            // A variation added or removed evens out the split.
            ...(phase.variationWeights.length !==
              syncedPhaseVariations.length && {
              variationWeights: getEqualWeights(syncedPhaseVariations.length),
            }),
          }
        : phase,
    );
  }

  return {
    ...(resolvedVariations ? { variations: resolvedVariations } : {}),
    ...(resolvedPhases ? { phases: resolvedPhases } : {}),
  };
}

/**
 * Normalize `statusUpdateSchedule` / `nextScheduledStatusUpdate` on an in-progress
 * Changeset:
 *  - Explicit null clears both the schedule and any staged start.
 *  - An object resolves `startAt` via getValidDate; missing startAt is treated
 *    as "clear the schedule"; any existing staged start is reset so the schedule
 *    must be re-staged. An unchanged schedule is no change: a staged start stays.
 *  - If `statusUpdateSchedule` is not in the payload but `status` is moving out
 *    of draft, clear any pending staged start so the agenda job won't fire it.
 */
export function normalizeStatusUpdateScheduleChanges(
  experiment: ExperimentInterface,
  changes: Changeset,
  by?: { userId?: string; apiKey?: string },
): void {
  if ("statusUpdateSchedule" in changes) {
    const incoming = changes.statusUpdateSchedule;
    if (incoming === null) {
      changes.statusUpdateSchedule = null;
      changes.nextScheduledStatusUpdate = null;
    } else {
      const startAt = incoming?.startAt
        ? getValidDate(incoming.startAt)
        : undefined;
      // Key off the ACTUAL current status, not `changes.status`: a draft→running
      // transition must NOT resolve/stage here — executeExperimentStart resolves
      // a relative stopAfter off the real start time. Resolving off the pre-start
      // draft (stale/absent dateStarted) would produce a wrong stopAt.
      const running = experiment.status === "running";
      const dateStarted =
        experiment.phases[experiment.phases.length - 1]?.dateStarted;
      const { stopAt, stopAfter, stagedStop } = resolveScheduledStop({
        stopAt: incoming?.stopAt,
        stopAfter: incoming?.stopAfter,
        base: dateStarted ? getValidDate(dateStarted) : new Date(),
        active: running,
      });

      // Past stopAts (whether absolute or a stopAfter that resolves into the
      // past) are never staged for the scheduler; validateScheduleUpdate
      // rejects them up front, so here we just build the normalized schedule.
      // The stop plan only fires at a scheduled end, so it's kept only when
      // there is one; an inert plan on a start-only schedule is dropped.
      changes.statusUpdateSchedule =
        startAt || stopAt || stopAfter
          ? {
              ...(startAt ? { startAt } : {}),
              ...(stopAt ? { stopAt } : {}),
              ...(stopAfter ? { stopAfter } : {}),
              ...((stopAt || stopAfter) && incoming?.scheduledStopPlan
                ? { scheduledStopPlan: incoming.scheduledStopPlan }
                : {}),
            }
          : null;
      if (
        isEqual(changes.statusUpdateSchedule, experiment.statusUpdateSchedule)
      ) {
        // An echoed schedule is no change, and leaves an armed start armed.
        delete changes.statusUpdateSchedule;
      } else {
        // Re-stage the single pending action from the new schedule:
        //  - running experiment: (re)stage the stop from the resolved stopAt
        //  - otherwise (draft): clear any staged start; it must be re-approved
        changes.nextScheduledStatusUpdate = withScheduledBy(stagedStop, by);
      }
    }
  }
  if (
    !("statusUpdateSchedule" in changes) &&
    changes.status &&
    changes.status !== "draft" &&
    experiment.nextScheduledStatusUpdate
  ) {
    changes.nextScheduledStatusUpdate = null;
  }
}

/**
 * Converts the OpenAPI POST /experiment/:id payload to a {@link ExperimentInterface}
 * @param payload
 * @param organization
 * @param datasource
 * @param userId
 */
export function updateExperimentApiPayloadToInterface(
  payload: UpdateExperimentApiPayload,
  experiment: ExperimentInterface,
  metricMap: Map<string, ExperimentMetricInterface>,
  organization: OrganizationInterface,
): Partial<ExperimentInterface> {
  const {
    trackingKey,
    project,
    owner,
    datasourceId,
    assignmentQueryId,
    isClusterExperiment,
    clusterSubUnitIdentifier,
    hashAttribute,
    hashVersion,
    disableStickyBucketing,
    bucketVersion,
    minBucketVersion,
    name,
    type,
    tags,
    description,
    hypothesis,
    metrics,
    guardrailMetrics,
    activationMetric,
    segmentId,
    queryFilter,
    archived,
    status,
    phases,
    variations,
    releasedVariationId,
    excludeFromPayload,
    results,
    winner,
    analysis,
    inProgressConversions,
    attributionModel,
    lookbackOverride,
    statsEngine,
    regressionAdjustmentEnabled,
    sequentialTestingEnabled,
    sequentialTestingTuningParameter,
    secondaryMetrics,
    shareLevel,
    customMetricSlices,
    precomputedUnitDimensionIds,
    overridePrecomputedUnitDimensions,
    customFields,
    autoRefresh,
    banditScheduleValue,
    banditScheduleUnit,
    banditBurnInValue,
    banditBurnInUnit,
    metricOverrides,
    decisionFrameworkSettings,
    postStratificationEnabled,
    defaultDashboardId,
    statusUpdateSchedule,
  } = payload;

  let changes: ExperimentInterface = {
    ...(trackingKey ? { trackingKey } : {}),
    ...(project !== undefined ? { project } : {}),
    ...(owner !== undefined ? { owner } : {}),
    ...(datasourceId ? { datasource: datasourceId } : {}),
    ...(assignmentQueryId ? { exposureQueryId: assignmentQueryId } : {}),
    ...(isClusterExperiment !== undefined ? { isClusterExperiment } : {}),
    ...(clusterSubUnitIdentifier !== undefined
      ? { clusterSubUnitIdentifier }
      : {}),
    ...(payload.isSwitchback !== undefined
      ? { isSwitchback: payload.isSwitchback }
      : {}),
    ...(payload.switchbackScheduleValue !== undefined
      ? { switchbackScheduleValue: payload.switchbackScheduleValue }
      : {}),
    ...(payload.switchbackScheduleUnit !== undefined
      ? { switchbackScheduleUnit: payload.switchbackScheduleUnit }
      : {}),
    ...(payload.switchbackBurnInValue !== undefined
      ? { switchbackBurnInValue: payload.switchbackBurnInValue }
      : {}),
    ...(payload.switchbackBurnInUnit !== undefined
      ? { switchbackBurnInUnit: payload.switchbackBurnInUnit }
      : {}),
    ...(payload.switchbackBurnOutValue !== undefined
      ? { switchbackBurnOutValue: payload.switchbackBurnOutValue }
      : {}),
    ...(payload.switchbackBurnOutUnit !== undefined
      ? { switchbackBurnOutUnit: payload.switchbackBurnOutUnit }
      : {}),
    ...(hashAttribute ? { hashAttribute } : {}),
    ...(hashVersion ? { hashVersion } : {}),
    ...(payload.attributeScopeAllProjects !== undefined
      ? { attributeScopeAllProjects: payload.attributeScopeAllProjects }
      : {}),
    ...(disableStickyBucketing !== undefined ? { disableStickyBucketing } : {}),
    ...(bucketVersion !== undefined ? { bucketVersion } : {}),
    ...(minBucketVersion !== undefined ? { minBucketVersion } : {}),
    ...(name ? { name } : {}),
    ...(type ? { type } : {}),
    ...(tags ? { tags } : {}),
    ...(description !== undefined ? { description } : {}),
    ...(hypothesis !== undefined ? { hypothesis } : {}),
    ...(metrics ? { goalMetrics: metrics } : {}),
    ...(guardrailMetrics ? { guardrailMetrics } : {}),
    ...(secondaryMetrics ? { secondaryMetrics } : {}),
    ...(activationMetric !== undefined ? { activationMetric } : {}),
    ...(segmentId !== undefined ? { segment: segmentId } : {}),
    ...(queryFilter !== undefined ? { queryFilter } : {}),
    ...(archived !== undefined ? { archived } : {}),
    ...(status ? { status } : {}),
    ...(releasedVariationId !== undefined ? { releasedVariationId } : {}),
    ...(excludeFromPayload !== undefined ? { excludeFromPayload } : {}),
    ...(results !== undefined ? { results } : {}),
    ...(winner !== undefined ? { winner } : {}),
    ...(analysis !== undefined ? { analysis } : {}),
    ...(inProgressConversions !== undefined
      ? { skipPartialData: inProgressConversions === "strict" }
      : {}),
    ...(attributionModel !== undefined ? { attributionModel } : {}),
    ...(lookbackOverride !== undefined
      ? { lookbackOverride: toLookbackOverrideForSave(lookbackOverride) }
      : {}),
    ...(statsEngine !== undefined ? { statsEngine } : {}),
    ...(regressionAdjustmentEnabled !== undefined
      ? { regressionAdjustmentEnabled }
      : {}),
    ...(sequentialTestingEnabled !== undefined
      ? { sequentialTestingEnabled }
      : {}),
    ...(sequentialTestingTuningParameter !== undefined
      ? { sequentialTestingTuningParameter }
      : {}),
    ...resolveExperimentUpdateVariationsAndPhases(
      phases,
      variations,
      experiment,
      organization.settings?.namespaces,
    ),
    ...(shareLevel !== undefined ? { shareLevel } : {}),
    ...(customMetricSlices !== undefined ? { customMetricSlices } : {}),
    ...(precomputedUnitDimensionIds !== undefined
      ? { precomputedUnitDimensionIds }
      : {}),
    ...(overridePrecomputedUnitDimensions !== undefined ||
    precomputedUnitDimensionIds?.length
      ? {
          overridePrecomputedUnitDimensions: overridesPrecomputedSqlDimensions({
            overridePrecomputedUnitDimensions,
            precomputedUnitDimensionIds,
          }),
        }
      : {}),
    ...(customFields !== undefined ? { customFields } : {}),
    ...(autoRefresh !== undefined
      ? {
          disableAutoSnapshots: !autoRefresh,
          // An explicit user opt-in must also clear the system-managed flag,
          // otherwise PUT autoRefresh:true can't recover from a cron failure
          // or an org schedule of "never" (both set autoSnapshots:false).
          ...(autoRefresh ? { autoSnapshots: true } : {}),
        }
      : {}),
    ...(banditScheduleValue !== undefined ? { banditScheduleValue } : {}),
    ...(banditScheduleUnit !== undefined ? { banditScheduleUnit } : {}),
    ...(banditBurnInValue !== undefined ? { banditBurnInValue } : {}),
    ...(banditBurnInUnit !== undefined ? { banditBurnInUnit } : {}),
    ...(payload.banditConversionWindowValue !== undefined
      ? { banditConversionWindowValue: payload.banditConversionWindowValue }
      : {}),
    ...(payload.banditConversionWindowUnit !== undefined
      ? { banditConversionWindowUnit: payload.banditConversionWindowUnit }
      : {}),
    ...(metricOverrides !== undefined ? { metricOverrides } : {}),
    ...(decisionFrameworkSettings !== undefined
      ? { decisionFrameworkSettings }
      : {}),
    ...(postStratificationEnabled !== undefined
      ? { postStratificationEnabled }
      : {}),
    ...(defaultDashboardId !== undefined ? { defaultDashboardId } : {}),
    ...(statusUpdateSchedule !== undefined ? { statusUpdateSchedule } : {}),
    dateUpdated: new Date(),
  } as ExperimentInterface;

  const { settings } = getScopedSettings({
    organization,
  });

  // Clean up some vars for bandits, but only if safe to do so...
  // If it's a draft, hasn't been run as a bandit before, and is/will be a MAB:
  if (
    experiment.status === "draft" &&
    experiment.banditStage === undefined &&
    ((changes.type === undefined && experiment.type === "multi-armed-bandit") ||
      changes.type === "multi-armed-bandit")
  ) {
    changes = resetExperimentBanditSettings({
      experiment,
      metricMap,
      changes,
      settings,
    }) as ExperimentInterface;
  }
  // If it's already a bandit and..
  if (experiment.type === "multi-armed-bandit") {
    // ...the schedule has changed, recompute next run
    if (
      changes.banditScheduleUnit !== undefined ||
      changes.banditScheduleValue !== undefined ||
      changes.banditBurnInUnit !== undefined ||
      changes.banditBurnInValue !== undefined
    ) {
      changes.nextSnapshotAttempt = determineNextBanditSchedule({
        ...experiment,
        ...changes,
      } as ExperimentInterface);
    }
  }

  return changes;
}

export async function getSettingsForSnapshotMetrics(
  context: ReqContext | ApiReqContext,
  experiment: ExperimentInterface,
): Promise<{
  regressionAdjustmentEnabled: boolean;
  settingsForSnapshotMetrics: MetricSnapshotSettings[];
}> {
  let regressionAdjustmentEnabled = false;
  const settingsForSnapshotMetrics: MetricSnapshotSettings[] = [];
  const metricMap = await getMetricMap(context);

  const metricGroups = await context.models.metricGroups.getAll();
  const allExperimentMetricIds = getAllMetricIdsFromExperiment(
    experiment,
    false,
    metricGroups,
  );
  const allExperimentMetrics = allExperimentMetricIds
    .map((id) => metricMap.get(id))
    .filter(isDefined);

  const denominatorMetrics = allExperimentMetrics
    .filter((m) => m && !isFactMetric(m) && m.denominator)
    .map((m: ExperimentMetricInterface) =>
      metricMap.get(m.denominator as string),
    )
    .filter(Boolean) as MetricInterface[];

  for (const metric of allExperimentMetrics) {
    if (!metric) continue;
    const { metricSnapshotSettings } = getMetricSnapshotSettings({
      metric: metric,
      denominatorMetrics: denominatorMetrics,
      experimentRegressionAdjustmentEnabled:
        experiment.regressionAdjustmentEnabled ??
        DEFAULT_REGRESSION_ADJUSTMENT_ENABLED,
      organizationSettings: context.org.settings,
      metricOverrides: experiment.metricOverrides,
    });
    if (metricSnapshotSettings.regressionAdjustmentEnabled) {
      regressionAdjustmentEnabled = true;
    }
    settingsForSnapshotMetrics.push(metricSnapshotSettings);
  }
  if (!experiment.regressionAdjustmentEnabled) {
    regressionAdjustmentEnabled = false;
  }
  return { regressionAdjustmentEnabled, settingsForSnapshotMetrics };
}

export function visualChangesetsHaveChanges({
  oldVisualChangeset,
  newVisualChangeset,
}: {
  oldVisualChangeset: VisualChangesetInterface;
  newVisualChangeset: VisualChangesetInterface;
}): boolean {
  // If there are visual change differences
  const oldVisualChanges = oldVisualChangeset.visualChanges.map(
    ({ css, js, domMutations }) => ({ css, js, domMutations }),
  );
  const newVisualChanges = newVisualChangeset.visualChanges.map(
    ({ css, js, domMutations }) => ({ css, js, domMutations }),
  );
  if (!isEqual(oldVisualChanges, newVisualChanges)) {
    return true;
  }

  // If there are URL targeting differences
  if (
    !isEqual(oldVisualChangeset.urlPatterns, newVisualChangeset.urlPatterns)
  ) {
    return true;
  }

  // Otherwise, there are no meaningful changes
  return false;
}

/**
 * Generic linked-feature enrichment shared by Experiments and Contextual
 * Bandits. `matchRule` selects the ref rules that point at the parent entity
 * (experiment-ref / contextual-bandit-ref). Returns the same `LinkedFeatureInfo`
 * shape for both, so the detail-page UI can be reused.
 */
export async function getRefLinkedFeatureInfo({
  context,
  linkedFeatureIds,
  refIsDraft,
  matchRule,
  pendingUnlinks = [],
  includeOtherPendingDrafts = false,
  includeValueGroups = false,
  relinkExperimentId,
  publisher = context,
}: {
  context: ReqContext | ApiReqContext;
  linkedFeatureIds: string[];
  refIsDraft: boolean;
  matchRule: (rule: FeatureRule) => boolean;
  // Flags the experiment is removing, waiting on a draft to take the rule out.
  pendingUnlinks?: string[];
  // Only the Setup page chooses between drafts; each one costs a merge.
  includeOtherPendingDrafts?: boolean;
  // Only the Setup page shows disagreeing rules as separate groups.
  includeValueGroups?: boolean;
  // Only the Setup page links a removed flag again, from this experiment's rule.
  relinkExperimentId?: string;
  // Who a start would publish each draft as; null when nobody can be resolved.
  publisher?: ReqContext | ApiReqContext | null;
}): Promise<LinkedFeatureInfo[]> {
  if (!linkedFeatureIds.length) return [];
  // Assessing a draft's approval costs a lookup; with no review rule on
  // anywhere, none can need it.
  const anyReviewRequired = orgRequiresAnyReview(
    context.org.settings,
    context.hasPremiumFeature("require-approvals"),
  );

  const features = await getFeaturesByIds(context, linkedFeatureIds);

  const featuresByFeatureId = Object.fromEntries(
    features.map((f) => [f.id, f]),
  );
  const [revisionsByFeatureId, draftMetadataByFeatureId] = await Promise.all([
    getFeatureRevisionsByFeatureIds(
      context,
      context.org.id,
      linkedFeatureIds,
      featuresByFeatureId,
    ),
    getActiveDraftMetadataByFeatureIds(context.org.id, linkedFeatureIds),
  ]);

  const environments = getEnvironmentIdsFromOrg(context.org);

  const refRulesForEntity = (rules: unknown): FeatureRule[] =>
    naiveFlattenV1Rules(rules).filter(matchRule);

  const linkedFeatureInfo = await Promise.all(
    features.map(async (feature) => {
      const revisions = revisionsByFeatureId[feature.id] || [];

      const liveMatches = getMatchingRules(feature, matchRule, environments);
      const liveRefRules = refRulesForEntity(feature.rules);

      const activeDrafts = revisions
        .filter((r) => DRAFT_REVISION_STATUSES.includes(r.status))
        .sort((a, b) => b.version - a.version);
      const withMatches = (revision: (typeof revisions)[0]) => ({
        revision,
        matches: getMatchingRules(feature, matchRule, environments, revision),
      });
      const draftsWithMatches = activeDrafts
        .map(withMatches)
        .filter(({ matches }) => matches.length > 0);

      // The drafts that change the rule, newest first, judged on what a start
      // reads so the page offers exactly the draft that launches.
      const { openDrafts, liveRevision } =
        await getLinkageSyncRevisionSummaries(context.org.id, feature.id);
      const differingDrafts = getRuleChangingDraftVersions(
        matchRule,
        openDrafts,
        liveRevision,
      ).flatMap((version) => {
        const revision = activeDrafts.find((r) => r.version === version);
        return revision ? [withMatches(revision)] : [];
      });
      // Drafts without the rule while live has it, for a removal in progress.
      const withoutRule =
        pendingUnlinks.includes(feature.id) && liveRefRules.length > 0
          ? activeDrafts.filter((r) => !refRulesForEntity(r.rules).length)
          : [];
      const removalDraft = withoutRule.find((revision) =>
        draftTakesRuleOut(
          (rules) => refRulesForEntity(rules).length > 0,
          revision,
          openDrafts.find((d) => d.version === revision.version)?.base,
        ),
      );
      // Without a changing draft, while live has the rule: the newest draft
      // carrying it. Over an empty live, an old copy adds nothing.
      const chosenDraft =
        differingDrafts[0] ??
        (liveRefRules.length > 0 ? draftsWithMatches[0] : undefined);
      const matchedDraftRevision = chosenDraft?.revision;
      const draftMatches: MatchingRule[] = chosenDraft?.matches ?? [];
      const hasPendingDraft = differingDrafts.length > 0;

      let state: LinkedFeatureState = "discarded";
      let matches: MatchingRule[] = [];
      if (feature.archived) {
        state = "archived";
      } else if (hasPendingDraft && refIsDraft) {
        // Render uses draft values so the user sees what publishing will produce.
        state = "draft";
        matches = draftMatches;
      } else if (liveMatches.length > 0) {
        state = "live";
        matches = liveMatches;
      } else if (draftMatches.length > 0) {
        state = "draft";
        matches = draftMatches;
      }

      // The newest discarded draft that still holds this rule, to link the
      // flag again as it was.
      let relinkFrom: LinkedFeatureInfo["relinkFrom"];
      if (state === "discarded" && relinkExperimentId) {
        const discarded = await getNewestDiscardedRevisionWithExperimentRule(
          context,
          feature,
          relinkExperimentId,
        );
        const rule = refRulesForEntity(discarded?.rules)[0];
        if (rule?.type === "experiment-ref") {
          relinkFrom = {
            values: rule.variations,
            sparse: !!rule.sparse,
            allEnvironments: rule.allEnvironments !== false,
            environments: rule.environments ?? [],
          };
        }
      }

      // Also when `state` is "draft": the two can disagree when a live rule is
      // scoped to a deleted environment.
      const needsDraftFacts = hasPendingDraft || state === "draft";

      type DraftFacts = {
        hasChanges: boolean;
        hasMergeConflict: boolean;
        hasUnrelatedDraftChanges: boolean;
        rebaseRequired: boolean;
        // The schema the draft would publish, where it changes the live one.
        jsonSchema?: FeatureInterface["jsonSchema"];
        // Not `revision.status`: an approved draft can still be short of a
        // required team or an environment.
        approval?: RevisionApprovalState;
      };
      const draftFacts = async (
        revision: (typeof revisions)[0],
      ): Promise<DraftFacts> => {
        const result: DraftFacts = {
          hasChanges: true,
          hasMergeConflict: false,
          hasUnrelatedDraftChanges: false,
          rebaseRequired: false,
        };
        try {
          const { live, base } = await getLiveAndBaseRevisionsForFeature({
            context,
            feature,
            revision,
          });
          const { mergeResult, rebaseRequired } = mergeDraftForAutoPublish(
            context,
            feature,
            revision,
            live,
            base,
          );
          // The publish gate's own test.
          result.hasChanges = mergeResultHasChanges(mergeResult);
          result.rebaseRequired = rebaseRequired;
          if (!mergeResult.success) {
            result.hasMergeConflict = true;
          } else {
            result.jsonSchema = mergeResult.result.metadata?.jsonSchema;
            result.hasUnrelatedDraftChanges = draftHasChangesOutsideTargetRef(
              revision,
              liveRevisionFromFeature(live, feature),
              matchRule,
            );
          }
          // Last: a failure here must not cost the conflict flags above.
          if (anyReviewRequired) {
            result.approval = await assessRevisionApprovalForAutoPublish(
              context,
              feature,
              revision,
              live,
              base,
              mergeResult,
            );
          }
        } catch (e) {
          logger.warn(
            { featureId: feature.id, err: e },
            "[getRefLinkedFeatureInfo] draft cleanliness check failed",
          );
        }
        return result;
      };
      const facts: DraftFacts | null =
        needsDraftFacts && matchedDraftRevision
          ? await draftFacts(matchedDraftRevision)
          : null;
      // Keyed on `state`: the checklist filters this without a state gate.
      const pendingApproval =
        state === "draft" && facts?.approval?.requiresReview ? true : undefined;

      const refRuleValues = (rule: FeatureRule | undefined) =>
        (rule as ExperimentRefRule | ContextualBanditRefRule | undefined)
          ?.variations || [];

      const valuesKey = (rule: FeatureRule) =>
        JSON.stringify(
          [...refRuleValues(rule)].sort((a, b) =>
            b.variationId.localeCompare(a.variationId),
          ),
        );

      // `getMatchingRules` reports live enablement even for a revision, which stages its own.
      const envEnabledIn = (
        environmentId: string,
        revision?: FeatureRevisionInterface,
      ): boolean =>
        revision?.environmentsEnabled?.[environmentId] ??
        !!feature.environmentSettings?.[environmentId]?.enabled;

      const buildEnvironmentInputs = (
        from: MatchingRule[],
        revision?: FeatureRevisionInterface,
      ) => {
        const inputs: Record<string, LinkedFeatureEnvInputs> = {};
        environments.forEach(
          (env) =>
            (inputs[env] = {
              flagEnabled: envEnabledIn(env, revision),
              rule: "missing",
            }),
        );
        from.forEach((match) => {
          const input = inputs[match.environmentId];
          if (!input) return;
          if (match.rule.enabled !== false) input.rule = "on";
          else if (input.rule !== "on") input.rule = "off";
        });
        return inputs;
      };
      const buildEnvironmentStates = (
        from: MatchingRule[],
        revision?: FeatureRevisionInterface,
      ) => linkedFeatureEnvStates(buildEnvironmentInputs(from, revision));
      // Only a draft the feature actually resolved to stages its own enablement.
      const statesRevision =
        state === "draft" ? matchedDraftRevision : undefined;
      const attributeScopeProjects = getFeatureAttributeScopeWithDrafts(
        feature,
        draftMetadataByFeatureId[feature.id] || [],
      );

      // A draft whose rule runs in no environment still launches it.
      const ruleShown = (
        from: MatchingRule[],
        revision: FeatureRevisionInterface | undefined,
      ) =>
        from[0]?.rule ??
        (revision && !withMatches(revision).matches.length
          ? refRulesForEntity(revision.rules)[0]
          : undefined);

      // What the page shows and saves against for one open draft of the rule.
      const pendingDraftFor = (
        revision: (typeof revisions)[0],
        revisionMatches: MatchingRule[],
        draftFactsOf: DraftFacts,
      ): LinkedFeaturePendingDraft => {
        const rule = ruleShown(revisionMatches, revision) as
          | ExperimentRefRule
          | undefined;
        return {
          version: revision.version,
          dateUpdated: isoOrNull(revision.dateUpdated),
          lockedBySchedule: isRevisionEditLockedBySchedule(revision),
          status: revision.status,
          values: refRuleValues(rule),
          sparse: !!rule?.sparse,
          allEnvironments: !!rule?.allEnvironments,
          title: revision.title,
          pendingApproval: !!draftFactsOf.approval?.requiresReview,
          defaultValue: revision.defaultValue,
          ...(draftFactsOf.jsonSchema && {
            jsonSchema: draftFactsOf.jsonSchema,
          }),
          ...(draftFactsOf.approval && {
            approval: { satisfied: draftFactsOf.approval.satisfied },
          }),
          hasChanges: draftFactsOf.hasChanges,
          hasMergeConflict: draftFactsOf.hasMergeConflict,
          hasUnrelatedDraftChanges: draftFactsOf.hasUnrelatedDraftChanges,
          rebaseRequired: draftFactsOf.rebaseRequired,
          // From the draft's matches: where the unpublished edit would run.
          environmentStates: buildEnvironmentStates(revisionMatches, revision),
          environmentInputs: buildEnvironmentInputs(revisionMatches, revision),
        };
      };
      // Each one costs a merge, so read once for every group below.
      const otherDrafts =
        includeOtherPendingDrafts &&
        hasPendingDraft &&
        matchedDraftRevision &&
        facts
          ? await Promise.all(
              differingDrafts
                .filter((d) => d.revision !== matchedDraftRevision)
                .map(async (d) => ({
                  ...d,
                  facts: await draftFacts(d.revision),
                })),
            )
          : [];

      // What the page shows for the experiment's rules, or a group of them.
      const buildInfo = (
        keep: (match: MatchingRule) => boolean,
      ): Omit<LinkedFeatureInfo, "feature"> => {
        const scoped = matches.filter(keep);
        const shownRule = ruleShown(scoped, statesRevision);
        const scopedLive = liveMatches.filter(keep);
        const uniqueValues = new Set(scoped.map((m) => valuesKey(m.rule)));
        const environmentStates = buildEnvironmentStates(
          scoped,
          statesRevision,
        );
        const cannotPublish =
          state === "draft" && !!matchedDraftRevision
            ? !publisher ||
              !publisher.permissions.canPublishFeature(
                feature,
                scoped
                  .filter((m) => envEnabledIn(m.environmentId, statesRevision))
                  .map((m) => m.environmentId),
              )
            : undefined;

        const stagedDrafts: StagedRefDraft[] =
          state === "live"
            ? differingDrafts.map((d) => ({
                version: d.revision.version,
                status: d.revision.status,
                values: refRuleValues(
                  ruleShown(d.matches.filter(keep), d.revision),
                ),
              }))
            : [];
        // The first staged draft is the chosen one, so its facts are in hand.
        if (stagedDrafts.length > 0 && facts) {
          if (facts.hasMergeConflict) {
            stagedDrafts[0].hasMergeConflict = true;
          } else if (facts.hasUnrelatedDraftChanges) {
            stagedDrafts[0].hasUnrelatedDraftChanges = true;
          }
        }

        const pendingDraft =
          hasPendingDraft && matchedDraftRevision && facts
            ? pendingDraftFor(
                matchedDraftRevision,
                draftMatches.filter(keep),
                facts,
              )
            : undefined;
        const otherPendingDrafts = pendingDraft
          ? otherDrafts.map((d) =>
              pendingDraftFor(d.revision, d.matches.filter(keep), d.facts),
            )
          : [];

        return {
          state,
          environmentStates,
          environmentInputs: buildEnvironmentInputs(scoped, statesRevision),
          attributeScopeProjects,
          values: refRuleValues(shownRule),
          sparse: !!(shownRule as ExperimentRefRule | undefined)?.sparse,
          valuesFrom: scoped[0]?.environmentId || "",
          ...(relinkFrom && { relinkFrom }),
          rulesAbove: scoped.some((m) => m.i > 0),
          inconsistentValues: uniqueValues.size > 1,
          liveHasMatchingRule: scopedLive.length > 0,
          ...(scopedLive.length > 0 && {
            liveValues: refRuleValues(scopedLive[0].rule),
            liveSparse: !!(scopedLive[0].rule as ExperimentRefRule).sparse,
            liveAllEnvironments: !!(scopedLive[0].rule as ExperimentRefRule)
              .allEnvironments,
            liveEnvironmentStates: buildEnvironmentStates(scopedLive),
            liveEnvironmentInputs: buildEnvironmentInputs(scopedLive),
          }),
          ...(pendingDraft && { pendingDraft }),
          ...(otherPendingDrafts.length > 0 && { otherPendingDrafts }),
          ...(removalDraft && {
            pendingRemoval: {
              version: removalDraft.version,
              status: removalDraft.status,
            },
          }),
          ...(pendingApproval !== undefined && { pendingApproval }),
          ...(matchedDraftRevision &&
            state === "draft" && {
              draftRevisionVersion: matchedDraftRevision.version,
              draftRevisionStatus: matchedDraftRevision.status,
              ...(facts?.approval && {
                draftApprovalSatisfied: facts.approval.satisfied,
              }),
            }),
          ...(state === "draft" &&
            facts?.hasMergeConflict && { hasMergeConflict: true }),
          ...(state === "draft" &&
            facts?.hasUnrelatedDraftChanges && {
              hasUnrelatedDraftChanges: true,
            }),
          ...(stagedDrafts.length > 0 && { stagedDrafts }),
          ...(cannotPublish !== undefined && { cannotPublish }),
        };
      };

      const info: LinkedFeatureInfo = { feature, ...buildInfo(() => true) };
      if (includeValueGroups && info.inconsistentValues) {
        const ruleIdsByValues = new Map<string, Set<string>>();
        matches.forEach((m) => {
          const key = valuesKey(m.rule);
          ruleIdsByValues.set(
            key,
            (ruleIdsByValues.get(key) ?? new Set()).add(m.rule.id),
          );
        });
        info.valueGroups = [...ruleIdsByValues.values()].map((ruleIds) => {
          const keep = (m: MatchingRule) => ruleIds.has(m.rule.id);
          return {
            ...buildInfo(keep),
            ruleIds: [...ruleIds],
            environments: [
              ...new Set(matches.filter(keep).map((m) => m.environmentId)),
            ],
          };
        });
      }

      return info;
    }),
  );

  return linkedFeatureInfo;
}

export async function getLinkedFeatureInfo(
  context: ReqContext | ApiReqContext,
  experiment: ExperimentInterface,
  {
    includeOtherPendingDrafts = false,
    includeValueGroups = false,
    includeRelinkFrom = false,
    publisher,
  }: {
    includeOtherPendingDrafts?: boolean;
    includeValueGroups?: boolean;
    includeRelinkFrom?: boolean;
    publisher?: ReqContext | ApiReqContext;
  } = {},
) {
  // Once a start is armed the drafts publish as the armer, so judge as them;
  // a caller about to arm replaces the armer and is judged as itself.
  const judgedAs =
    publisher ??
    (hasPendingScheduledStart(experiment)
      ? await getScheduledStatusContext(context, experiment)
      : context);
  return getRefLinkedFeatureInfo({
    context,
    linkedFeatureIds: experiment.linkedFeatures || [],
    refIsDraft: experiment.status === "draft",
    matchRule: (rule) =>
      rule.type === "experiment-ref" && rule.experimentId === experiment.id,
    pendingUnlinks: experiment.pendingFeatureUnlinks,
    includeOtherPendingDrafts,
    includeValueGroups,
    ...(includeRelinkFrom && { relinkExperimentId: experiment.id }),
    publisher: judgedAs,
  });
}

// Enforcement scope for `assertRegisteredAttributes`; undefined = unscoped.
// The `attributeScopeAllProjects` picker preference never loosens this.
export async function getExperimentAttributeScopeProjects(
  context: ReqContext | ApiReqContext,
  experiment: Pick<ExperimentInterface, "project" | "linkedFeatures">,
  preloadedFeatures?: FeatureInterface[],
): Promise<string[] | undefined> {
  const { isOn, requireProjectScoping } =
    getRequireRegisteredAttributesSettings(
      context.org.settings?.requireRegisteredAttributes,
    );
  if (!isOn || !requireProjectScoping) return undefined;
  if (!experiment.project) {
    return undefined;
  }

  const linkedFeatureIds = experiment.linkedFeatures || [];
  const scopes: Array<string[] | null> = [];
  if (linkedFeatureIds.length) {
    const [features, draftMetadataByFeatureId] = await Promise.all([
      preloadedFeatures
        ? Promise.resolve(
            preloadedFeatures.filter((f) => linkedFeatureIds.includes(f.id)),
          )
        : getFeaturesByIds(context, linkedFeatureIds),
      getActiveDraftMetadataByFeatureIds(context.org.id, linkedFeatureIds),
    ]);
    for (const feature of features) {
      scopes.push(
        getFeatureAttributeScopeWithDrafts(
          feature,
          draftMetadataByFeatureId[feature.id] || [],
        ),
      );
    }
  }

  return getExperimentAttributeScopeProjectIds(experiment, scopes) ?? undefined;
}

export async function getLinkedChangeEnvironmentStates(
  context: ReqContext,
  experiment: ExperimentInterface,
): Promise<{
  visualChangesetEnvStates: LinkedChangeEnvStates;
  urlRedirectEnvStates: LinkedChangeEnvStates;
}> {
  const environments = getEnvironmentIdsFromOrg(context.org);
  const connections = await findServingSDKConnections(context);

  const visualChangesetEnvStates: Record<string, LinkedChangeEnvState> = {};
  const urlRedirectEnvStates: Record<string, LinkedChangeEnvState> = {};

  for (const env of environments) {
    const envConnections = connections.filter((c) => c.environment === env);
    visualChangesetEnvStates[env] = envConnections.some(
      (c) =>
        c.includeVisualExperiments &&
        sdkConnectionServesProject(c, experiment.project),
    )
      ? "active"
      : "no-sdk-connection";
    urlRedirectEnvStates[env] = envConnections.some(
      (c) =>
        c.includeRedirectExperiments &&
        sdkConnectionServesProject(c, experiment.project),
    )
      ? "active"
      : "no-sdk-connection";
  }

  return { visualChangesetEnvStates, urlRedirectEnvStates };
}

export async function getChangesToStartExperiment(
  context: ReqContext | ApiReqContext,
  experiment: ExperimentInterface,
) {
  const phases = [...experiment.phases];
  const lastIndex = phases.length - 1;

  const changes: Changeset = {};

  // If the experiment doesn't have any results yet, reset the phase start date to now
  if (!experiment.analysisSummary?.snapshotId) {
    phases[lastIndex] = {
      ...phases[lastIndex],
      dateStarted: new Date(),
    };
    changes.phases = phases;
  }

  // Bandit-specific changes
  if (experiment.type === "multi-armed-bandit") {
    const { settings } = getScopedSettings({
      organization: context.org,
      experiment,
    });

    // Multiple events (not just the seed 0th event) means this bandit phase was already running somehow.
    // If multiple events, don't flush.
    const preserveExistingBanditEvents =
      (phases[lastIndex]?.banditEvents?.length ?? 0) > 1;
    Object.assign(
      changes,
      resetExperimentBanditSettings({
        experiment,
        changes,
        settings,
        preserveExistingBanditEvents,
      }),
    );

    // validate datasources
    let datasource: DataSourceInterface | null = null;
    if (!experiment.datasource) {
      throw new Error("Missing datasource");
    }
    datasource = await getDataSourceById(context, experiment.datasource);
    if (!datasource) {
      throw new Error("Invalid datasource: " + experiment.datasource);
    }

    // validate goal metric
    if (!experiment?.goalMetrics?.[0]) {
      throw new Error("Missing goal metric");
    }

    const metric = await getExperimentMetricById(
      context,
      experiment.goalMetrics[0],
    );
    if (!metric) {
      throw new Error("Invalid metric: " + experiment.goalMetrics[0]);
    }
    if (needsPercentileCapSubquery(metric)) {
      throw new Error("Goal metric must not use percentile capping");
    }
  }

  changes.status = "running";

  return changes;
}

export async function getExperimentAnalysisSummary({
  context,
  experiment,
  experimentSnapshot,
}: {
  context: ReqContext;
  experiment: ExperimentInterface;
  experimentSnapshot: ExperimentSnapshotInterface;
}): Promise<ExperimentAnalysisSummary> {
  const analysisSummary: ExperimentAnalysisSummary = {
    snapshotId: experimentSnapshot.id,
    phase: experimentSnapshot.phase,
    precomputedDimensions: experimentSnapshot.settings.dimensions.map(
      (d) => d.id,
    ),
  };

  const snapshotHealthPower = experimentSnapshot.health?.power;
  const snapshotCovariateImbalance =
    experimentSnapshot.health?.covariateImbalance;

  const totalUsers =
    getExperimentVariationUnitsFromHealth(experimentSnapshot)?.reduce(
      (acc, a) => acc + a,
      0,
    ) ?? null;

  const srmTotalUnits =
    getExperimentSRMVariationUnits(experimentSnapshot)?.reduce(
      (acc, a) => acc + a,
      0,
    ) ?? null;

  const srm =
    experiment.type === "multi-armed-bandit"
      ? getBanditSRMValue(experimentSnapshot)
      : getExperimentSRMValue(experimentSnapshot);

  const clusterAssignment = experimentSnapshot.health?.clusterAssignment;
  const clusterSubUnitMapping =
    experimentSnapshot.health?.clusterSubUnitMapping;
  const subUnitMultipleExposures =
    experimentSnapshot.health?.subUnitMultipleExposures;
  const hasClusterHealthIssue =
    (!!clusterAssignment &&
      !clusterAssignment.error &&
      clusterAssignment.mixedClusters > 0) ||
    (!!clusterSubUnitMapping &&
      !clusterSubUnitMapping.error &&
      clusterSubUnitMapping.multiClusterUnits > 0);

  if (srm !== undefined || hasClusterHealthIssue) {
    analysisSummary.health = {
      srm: srm ?? 1,
      multipleExposures: experimentSnapshot.multipleExposures,
      totalUsers,
      srmTotalUnits,
    };

    if (snapshotHealthPower?.type === "error") {
      const errorMessage = snapshotHealthPower.metricVariationPowerResults.find(
        (r) => r.errorMessage !== undefined,
      )?.errorMessage;

      analysisSummary.health.power = {
        type: "error",
        errorMessage:
          errorMessage ?? "An error occurred while calculating power",
      };
    } else if (snapshotHealthPower?.type === "success") {
      analysisSummary.health.power = {
        type: "success",
        isLowPowered: snapshotHealthPower.isLowPowered,
        additionalDaysNeeded: snapshotHealthPower.additionalDaysNeeded,
      };
    }

    if (snapshotCovariateImbalance) {
      analysisSummary.health.covariateImbalance = {
        isImbalanced: snapshotCovariateImbalance.isImbalanced,
      };
    }

    if (clusterAssignment && !clusterAssignment.error) {
      analysisSummary.health.clusterAssignment = {
        totalClusters: clusterAssignment.totalClusters,
        mixedClusters: clusterAssignment.mixedClusters,
      };
    }
    if (clusterSubUnitMapping && !clusterSubUnitMapping.error) {
      analysisSummary.health.clusterSubUnitMapping = {
        totalUnits: clusterSubUnitMapping.totalUnits,
        multiClusterUnits: clusterSubUnitMapping.multiClusterUnits,
      };
    }
    if (subUnitMultipleExposures && !subUnitMultipleExposures.error) {
      analysisSummary.health.subUnitMultipleExposures = {
        totalSubUnits: subUnitMultipleExposures.totalSubUnits,
        multipleExposedSubUnits:
          subUnitMultipleExposures.multipleExposedSubUnits,
      };
    }
  }

  const relativeAnalysis = experimentSnapshot.analyses.find(
    (v) => v.settings.differenceType === "relative",
  );

  // by default, we compute experiment results status on relative analysis
  if (relativeAnalysis) {
    const overallResults = relativeAnalysis.results?.[0];
    // redundant check for dimension
    if (overallResults && overallResults.name === "") {
      const resultsStatus = await computeResultsStatus({
        context,
        analysis: relativeAnalysis,
        experiment,
        // Telemetry only, so it runs after the results status has been returned.
        onComputed: (inputs) =>
          setImmediate(() =>
            trackAdjustmentImpact({
              context,
              experimentId: experiment.id,
              ...inputs,
            }),
          ),
      });

      if (resultsStatus) {
        analysisSummary.resultsStatus = resultsStatus;
      }
    }
  }

  return analysisSummary;
}

export async function updateExperimentAnalysisSummary({
  context,
  experiment,
  experimentSnapshot,
}: {
  context: ReqContext;
  experiment: ExperimentInterface;
  experimentSnapshot: ExperimentSnapshotInterface;
}): Promise<ExperimentInterface> {
  const analysisSummary = await getExperimentAnalysisSummary({
    context,
    experiment,
    experimentSnapshot,
  });

  return updateExperiment({
    context,
    experiment,
    changes: {
      analysisSummary,
    },
  });
}

function getLatestPhaseVariationId(
  experiment: ExperimentInterface | SafeRolloutInterface,
  i: number,
): string {
  if ("variations" in experiment) {
    return getLatestPhaseVariations(experiment)?.[i]?.id;
  }
  return i + "";
}

// The results the status was computed from, and their settings.
type ResultsStatusInputs = {
  variations: { metrics: Record<string, SnapshotMetric> }[];
  metricMap: Map<string, ExperimentMetricInterface>;
} & Pick<
  AdjustmentImpactArgs,
  | "metricDefaults"
  | "statsEngine"
  | "differenceType"
  | "ciUpper"
  | "ciLower"
  | "pValueThreshold"
>;

// One event per results update: how many metrics each adjustment (CUPED,
// post-stratification, capping, Bayesian prior) would alert on.
function trackAdjustmentImpact({
  context,
  experimentId,
  variations,
  metricMap,
  ...analysisSettings
}: ResultsStatusInputs & { context: ReqContext; experimentId: string }) {
  try {
    // The settings are under test, randomized by experiment. The id is hashed
    // like other entity ids in events, and sent with the event so that it
    // joins to the exposure.
    const experimentAttributes = {
      experiment_id_hashed: md5(
        entityTrackingKey(context.org.id, experimentId),
      ),
    };
    // The fallback is the new settings, so an install that cannot reach the
    // CDN still gets them.
    const settings = parseAdjustmentImpactSettings(
      getBackendFeatureValue(
        "experiment-impact-setting",
        DEFAULT_ADJUSTMENT_IMPACT_SETTINGS,
        { ...getTrustedOrgAttributes(context.org), ...experimentAttributes },
      ),
    );

    const summaries = getAdjustmentImpactSummaries({
      ...analysisSettings,
      metrics: toMetricResultsList(variations, metricMap),
      baselineIndex: 0,
      settings,
    });
    const numFlagged = (field: SupplementalField) =>
      summaries.filter((summary) =>
        summary.some(
          (impact) => impact.field === field && impact.effectSize === "large",
        ),
      ).length;

    trackEventForContext(
      context,
      "Experiment Adjustment Impact",
      {
        numMetrics: summaries.length,
        numPostStratificationFlagged: numFlagged("unstratified"),
        numCupedFlagged: numFlagged("cupedUnadjusted"),
        numPriorFlagged: numFlagged("flatPrior"),
        numCappingFlagged: numFlagged("uncapped"),
      },
      experimentAttributes,
    );
  } catch (e) {
    logger.warn(e, "Failed to track adjustment impact");
  }
}

export async function computeResultsStatus({
  context,
  analysis,
  experiment,
  onComputed,
}: {
  context: ReqContext;
  analysis: ExperimentSnapshotAnalysis | SafeRolloutSnapshotAnalysis;
  experiment: ExperimentInterface | SafeRolloutInterface;
  onComputed?: (inputs: ResultsStatusInputs) => void;
}): Promise<ExperimentAnalysisSummaryResultsStatus | undefined> {
  const projectId =
    "project" in experiment && typeof experiment.project === "string"
      ? experiment.project
      : undefined;
  const {
    statsEngine,
    differenceType,
    pValueThreshold,
    ciUpper,
    ciLower,
    metricDefaults,
  } = await getMetricResultStatusSettings(
    context,
    projectId,
    analysis.settings,
  );
  const metricMap = await getMetricMap(context);
  const metricGroups = await context.models.metricGroups.getAll();

  const expandedGoalMetrics =
    "goalMetrics" in experiment
      ? expandMetricGroups(experiment.goalMetrics, metricGroups)
      : [];
  const expandedGuardrailMetrics =
    "guardrailMetrics" in experiment
      ? expandMetricGroups(experiment.guardrailMetrics, metricGroups)
      : expandMetricGroups(experiment.guardrailMetricIds, metricGroups);

  const variations = analysis.results[0]?.variations;
  if (!variations || !variations.length) {
    return;
  }

  onComputed?.({
    variations,
    metricMap,
    metricDefaults,
    statsEngine,
    differenceType,
    ciUpper,
    ciLower,
    pValueThreshold,
  });

  const variationStatuses: ExperimentAnalysisSummaryVariationStatus[] = [];
  const baselineVariation = variations[0];

  for (let i = 1; i < variations.length; i++) {
    // try to get id from experiment object
    const variationId = getLatestPhaseVariationId(experiment, i);
    const currentVariation = variations[i];
    const variationStatus: ExperimentAnalysisSummaryVariationStatus = {
      variationId,
      goalMetrics: {},
      guardrailMetrics: {},
    };
    for (const m in currentVariation.metrics) {
      const goalMetric = expandedGoalMetrics.includes(m);
      const guardrailMetric = expandedGuardrailMetrics.includes(m);
      if (goalMetric || guardrailMetric) {
        const baselineMetric = baselineVariation.metrics?.[m];
        const currentMetric = currentVariation.metrics?.[m];
        if (!currentMetric || !baselineMetric) continue;
        const metric = metricMap.get(m);
        if (!metric) continue;
        const resultsStatus = getMetricResultStatus({
          metric,
          metricDefaults,
          baseline: baselineMetric,
          stats: currentMetric,
          ciLower,
          ciUpper,
          pValueThreshold,
          statsEngine: statsEngine,
          differenceType,
        });

        if (goalMetric) {
          const metricStatus: GoalMetricResult = {
            status: "neutral",
            superStatSigStatus: "neutral",
          };
          if (resultsStatus.resultsStatus === "won") {
            metricStatus.status = "won";
          } else if (resultsStatus.resultsStatus === "lost") {
            metricStatus.status = "lost";
          }

          if (resultsStatus.clearSignalResultsStatus === "won") {
            metricStatus.superStatSigStatus = "won";
          } else if (resultsStatus.clearSignalResultsStatus === "lost") {
            metricStatus.superStatSigStatus = "lost";
          }
          if (!variationStatus.goalMetrics) {
            variationStatus.goalMetrics = {};
          }
          variationStatus.goalMetrics[metric.id] = metricStatus;
        }

        if (guardrailMetric) {
          if (!variationStatus.guardrailMetrics) {
            variationStatus.guardrailMetrics = {};
          }
          if (resultsStatus.guardrailSafeStatus) {
            variationStatus.guardrailMetrics[metric.id] = {
              status: "safe",
            };
          } else {
            variationStatus.guardrailMetrics[metric.id] = {
              status:
                resultsStatus.resultsStatus === "lost" ? "lost" : "neutral",
            };
          }
        }
      }
    }
    variationStatuses.push(variationStatus);
  }

  return {
    variations: variationStatuses,
    settings: {
      sequentialTesting: analysis.settings.sequentialTesting ?? false,
    },
  };
}

export async function validateExperimentData(
  context: ReqContext,
  data: Partial<ExperimentInterfaceStringDates>,
): Promise<{
  metricIds: string[];
  datasource: DataSourceInterface | null;
  invalidMetricIds: string[];
}> {
  let datasource: DataSourceInterface | null = null;
  if (data.datasource) {
    datasource = await getDataSourceById(context, data.datasource);
    if (!datasource) {
      throw new Error("Invalid datasource: " + data.datasource);
    }
  }

  const invalidMetricIds: string[] = [];

  // Validate that specified metrics exist and belong to the organization
  const allMetricGroups = await context.models.metricGroups.getAll();
  const metricIds = getAllMetricIdsFromExperiment(data, true, allMetricGroups);
  if (metricIds.length) {
    const map = await getMetricMap(context);
    for (let i = 0; i < metricIds.length; i++) {
      const metric = map.get(metricIds[i]);
      if (metric) {
        // Make sure it is tied to the same datasource as the experiment
        if (data.datasource && metric.datasource !== data.datasource) {
          throw new Error(
            "Metrics must be tied to the same datasource as the experiment: " +
              metricIds[i],
          );
        }
      } else {
        // check to see if this metric is actually a metric group
        const metricGroup = await context.models.metricGroups.getById(
          metricIds[i],
        );
        if (metricGroup) {
          // Make sure it is tied to the same datasource as the experiment
          if (data.datasource && metricGroup.datasource !== data.datasource) {
            throw new Error(
              "Metric group must be tied to the same datasource as the experiment: " +
                metricIds[i],
            );
          }
        } else {
          // new metric that's not recognized...
          invalidMetricIds.push(metricIds[i]);
          // TODO: Commented out as a hotfix. Remove when issue #5316 is fixed.
          // throw new Error("Unknown metric: " + metricIds[i]);
        }
      }
    }
  }

  return { metricIds, datasource, invalidMetricIds };
}
