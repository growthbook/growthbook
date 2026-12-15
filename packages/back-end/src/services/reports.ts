import {
  DEFAULT_PROPER_PRIOR_STDDEV,
  DEFAULT_METRIC_WINDOW,
  DEFAULT_METRIC_WINDOW_DELAY_HOURS,
  DEFAULT_METRIC_WINDOW_HOURS,
  DEFAULT_REGRESSION_ADJUSTMENT_DAYS,
  DEFAULT_STATS_ENGINE,
  DEFAULT_TARGET_MDE,
  DEFAULT_LOOKBACK_OVERRIDE_VALUE_UNIT,
} from "shared/constants";
import {
  isFactMetric,
  isBinomialMetric,
  ExperimentMetricInterface,
  getAllExpandedMetricIdsFromExperiment,
  getAllMetricSettingsForSnapshot,
  getClusterSubUnit,
  getSwitchbackScheduleHours,
  isSwitchbackBreakdownDimensionId,
  expandMetricGroups,
  expandDerivedMetricsInMap,
  parseSliceMetricId,
  getEffectiveLookbackOverride,
  getFactMetricFactTableIds,
  parseDimensionId,
} from "shared/experiments";
import {
  assertExposureQueryDeclaresIdentifierType,
  getExperimentExposureQueryId,
  resolveAnalysisIdentifierType,
  validateClusterExperimentIdentifiers,
  isDefined,
} from "shared/util";
import { differenceInMinutes } from "date-fns";
import { getScopedSettings } from "shared/settings";
import uniq from "lodash/uniq";
import { pick } from "lodash";
import {
  LegacyExperimentReportArgs,
  ExperimentSnapshotReportInterface,
  MetricSnapshotSettings,
  ExperimentReportSSRData,
  ReportInterface,
} from "shared/types/report";
import {
  ExperimentDecisionFrameworkSettings,
  ExperimentInterface,
  MetricOverride,
} from "shared/types/experiment";
import {
  ExperimentSnapshotAnalysisSettings,
  ExperimentSnapshotInterface,
  ExperimentSnapshotSettings,
  MetricForSnapshot,
  SnapshotSwitchbackSettings,
} from "shared/types/experiment-snapshot";
import { OrganizationSettings } from "shared/types/organization";
import { MetricInterface } from "shared/types/metric";
import {
  ConversionWindowUnit,
  MetricPriorSettings,
  MetricWindowSettings,
} from "shared/types/fact-table";
import { MetricGroupInterface } from "shared/types/metric-groups";
import { DataSourceInterface } from "shared/types/datasource";
import {
  accountFeatures,
  CommercialFeature,
  getSnapshotRegressionAdjustmentEnabled,
} from "shared/enterprise";
import { buildAnalysisKey } from "shared/snapshot-analysis-chunks";
import {
  toPublicDimension,
  toPublicFactTable,
  toPublicMetric,
  toPublicMetricGroup,
  toPublicProject,
} from "back-end/src/util/publicShare";
import { generateId } from "back-end/src/util/uuid";
import { getMetricsByIds } from "back-end/src/models/MetricModel";
import { ReqContext } from "back-end/types/request";
import { ApiReqContext } from "back-end/types/api";
import {
  FactTableMap,
  getFactTablesByIds,
} from "back-end/src/models/FactTableModel";
import { ExperimentResultsQueryRunner } from "back-end/src/queryRunners/ExperimentResultsQueryRunner";
import { getDataSourceById } from "back-end/src/models/DataSourceModel";
import {
  getExperimentById,
  getExperimentsByTrackingKeys,
} from "back-end/src/models/ExperimentModel";
import {
  canReadReport,
  dangerouslyGetReportByIdBypassPermission,
  isReportSharedForEditing,
} from "back-end/src/models/ReportModel";
import {
  createExperimentSnapshotModel,
  getLatestSuccessfulSnapshot,
} from "back-end/src/models/ExperimentSnapshotModel";
import { getSourceIntegrationObject } from "back-end/src/services/datasource";
import {
  getExperimentQueryMetadata,
  getSnapshotQueryMetadata,
  getDefaultExperimentAnalysisSettings,
  createMetricEligibilityResolver,
  assertValidClusterExperimentConfig,
  ClusterExperimentConfigFields,
  SWITCHBACK_ACTIVATION_METRIC_UNSUPPORTED,
} from "back-end/src/services/experiments";
import { ReqContextClass } from "back-end/src/services/context";
import { findDimensionsByOrganization } from "back-end/src/models/DimensionModel";
import { getEffectiveAccountPlan } from "back-end/src/enterprise";

export function getAnalysisSettingsFromReportArgs(
  args: LegacyExperimentReportArgs,
): ExperimentSnapshotAnalysisSettings {
  return {
    dimensions: args.dimension ? [args.dimension] : [],
    statsEngine: args.statsEngine || DEFAULT_STATS_ENGINE,
    regressionAdjusted: args.regressionAdjustmentEnabled,
    // legacy report args do not support post stratification
    postStratificationEnabled: false,
    pValueCorrection: null,
    sequentialTesting: args.sequentialTestingEnabled,
    sequentialTestingTuningParameter: args.sequentialTestingTuningParameter,
    pValueThreshold: args.pValueThreshold,
    differenceType: args.differenceType ?? "relative",
    baselineVariationIndex: 0,
    numGoalMetrics: args.goalMetrics.length,
    numGuardrailMetrics: args.guardrailMetrics.length,
  };
}
export const SWITCHBACK_REPORTS_UNSUPPORTED =
  "Reports aren't supported for switchback experiments.";

export function assertReportsNotSwitchback(
  experiment?: Pick<ExperimentInterface, "isSwitchback"> | null,
): void {
  if (experiment?.isSwitchback) {
    throw new Error(SWITCHBACK_REPORTS_UNSUPPORTED);
  }
}

export function assertLegacyReportNotSwitchback(
  experiment?: Pick<ExperimentInterface, "isSwitchback"> | null,
): void {
  assertReportsNotSwitchback(experiment);
}

export async function assertLegacyReportExperimentNotSwitchback(
  context: ReqContext | ApiReqContext,
  report: {
    experimentId?: string;
    args: Pick<
      LegacyExperimentReportArgs,
      "trackingKey" | "datasource" | "exposureQueryId" | "userIdType"
    >;
  },
): Promise<void> {
  if (report.experimentId) {
    const experiment = await getExperimentById(context, report.experimentId);
    if (experiment) {
      assertLegacyReportNotSwitchback(experiment);
      return;
    }
  }

  const reportQueryId = getExperimentExposureQueryId(report.args);
  const experiments = await getExperimentsByTrackingKeys(context, [
    report.args.trackingKey,
  ]);
  const matched = experiments.find(
    (experiment) =>
      experiment.datasource === report.args.datasource &&
      getExperimentExposureQueryId(experiment) === reportQueryId,
  );
  assertLegacyReportNotSwitchback(matched);
}

export function getSnapshotSettingsFromReportArgs(
  args: LegacyExperimentReportArgs,
  metricMap: Map<string, ExperimentMetricInterface>,
  factTableMap?: FactTableMap,
  experiment?: ExperimentInterface,
  metricGroups: MetricGroupInterface[] = [],
): {
  snapshotSettings: ExperimentSnapshotSettings;
  analysisSettings: ExperimentSnapshotAnalysisSettings;
} {
  const defaultMetricPriorSettings = args.defaultMetricPriorSettings || {
    override: false,
    proper: false,
    mean: 0,
    stddev: DEFAULT_PROPER_PRIOR_STDDEV,
  };

  const expandedArgs: LegacyExperimentReportArgs = {
    ...args,
    goalMetrics: expandMetricGroups(args.goalMetrics, metricGroups),
    secondaryMetrics: expandMetricGroups(args.secondaryMetrics, metricGroups),
    guardrailMetrics: expandMetricGroups(args.guardrailMetrics, metricGroups),
  };

  // Expand derived metrics if factTableMap is provided
  if (factTableMap) {
    // Expand all derived metrics (slices and funnel steps) into the metricMap
    expandDerivedMetricsInMap({
      metricMap,
      factTableMap,
      experiment: experiment ?? args,
      metricGroups,
    });
  }

  assertLegacyReportNotSwitchback(experiment);

  const snapshotSettings: ExperimentSnapshotSettings = {
    metricSettings: getAllExpandedMetricIdsFromExperiment({
      exp: expandedArgs,
      expandedMetricMap: metricMap,
      includeActivationMetric: true,
    })
      .map((m) =>
        getMetricForSnapshot({
          id: m,
          metricMap,
          settingsForSnapshotMetrics: args.settingsForSnapshotMetrics,
          metricOverrides: args.metricOverrides,
          decisionFrameworkSettings: args.decisionFrameworkSettings,
          forcedWindowSettings: getForcedWindowSettings(experiment),
        }),
      )
      .filter(isDefined),
    activationMetric: args.activationMetric || null,
    attributionModel: args.attributionModel || "firstExposure",
    datasourceId: args.datasource,
    startDate: args.startDate,
    endDate: args.endDate || new Date(),
    experimentId: args.trackingKey,
    exposureQueryId: args.exposureQueryId,
    exposureQueryIdentifierType: args.exposureQueryIdentifierType,
    isClusterExperiment: false,
    segment: args.segment || "",
    queryFilter: args.queryFilter || "",
    skipPartialData: !!args.skipPartialData,
    defaultMetricPriorSettings: defaultMetricPriorSettings,
    regressionAdjustmentEnabled: !!args.regressionAdjustmentEnabled,
    goalMetrics: expandedArgs.goalMetrics,
    secondaryMetrics: expandedArgs.secondaryMetrics,
    guardrailMetrics: expandedArgs.guardrailMetrics,
    dimensions: args.dimension ? [{ id: args.dimension }] : [],
    variations: args.variations.map((v) => ({
      id: v.id,
      weight: v.weight,
    })),
    coverage: args.coverage,
  };
  const analysisSettings = getAnalysisSettingsFromReportArgs(expandedArgs);

  return { snapshotSettings, analysisSettings };
}

function convertWindowValueToHours(
  windowValue: number,
  windowUnit: ConversionWindowUnit,
) {
  switch (windowUnit) {
    case "hours":
      return windowValue;
    case "days":
      return windowValue * 24;
    case "weeks":
      return windowValue * 24 * 7;
    case "minutes":
      return windowValue / 60;
  }
}

function generateWindowSettings(
  metric: ExperimentMetricInterface,
  overrides?: MetricOverride,
  phaseLookbackWindow?: { value: number; unit: ConversionWindowUnit },
  forcedWindowSettings?: MetricWindowSettings,
): MetricWindowSettings {
  if (forcedWindowSettings) {
    return forcedWindowSettings;
  }
  if (phaseLookbackWindow) {
    // Convert metric window value to hours if it's a lookback window. Ignore if it's a conversion window.
    const metricWindowValueInHours =
      metric.windowSettings.type === "lookback"
        ? convertWindowValueToHours(
            metric.windowSettings.windowValue,
            metric.windowSettings.windowUnit,
          )
        : 0;

    // Find the minimum window value from the metric settings and the phase lookback window
    const minWindowValueInHours =
      metricWindowValueInHours > 0
        ? Math.min(
            metricWindowValueInHours,
            convertWindowValueToHours(
              phaseLookbackWindow.value,
              phaseLookbackWindow.unit,
            ),
          )
        : convertWindowValueToHours(
            phaseLookbackWindow.value,
            phaseLookbackWindow.unit,
          );

    return {
      delayValue:
        metric.windowSettings.delayValue ?? DEFAULT_METRIC_WINDOW_DELAY_HOURS,
      delayUnit: metric.windowSettings.delayUnit ?? "hours",
      type: "lookback",
      windowUnit: "hours",
      windowValue: minWindowValueInHours,
    };
  }

  // Overrides store each length in hours; metrics store a value and a unit.
  // Take both halves of a length from the same source.
  const delayHours = overrides?.delayHours ?? null;
  const windowHours = overrides?.windowHours ?? null;
  const { delayValue, delayUnit } =
    delayHours !== null
      ? { delayValue: delayHours, delayUnit: "hours" as const }
      : {
          delayValue:
            metric.windowSettings.delayValue ??
            DEFAULT_METRIC_WINDOW_DELAY_HOURS,
          delayUnit: metric.windowSettings.delayUnit ?? "hours",
        };
  const { windowValue, windowUnit } =
    windowHours !== null
      ? { windowValue: windowHours, windowUnit: "hours" as const }
      : {
          // Some legacy metrics without a window store no windowValue.
          windowValue:
            metric.windowSettings.windowValue ?? DEFAULT_METRIC_WINDOW_HOURS,
          windowUnit: metric.windowSettings.windowUnit,
        };

  return {
    delayValue,
    delayUnit,
    type:
      overrides?.windowType ??
      metric.windowSettings.type ??
      DEFAULT_METRIC_WINDOW,
    windowUnit,
    windowValue,
  };
}

export function getForcedWindowSettings(
  experiment?: Pick<
    ExperimentInterface,
    | "type"
    | "banditConversionWindowValue"
    | "banditConversionWindowUnit"
    | "isSwitchback"
  > | null,
): MetricWindowSettings | undefined {
  if (!experiment) return undefined;

  if (experiment.isSwitchback) {
    return {
      type: "",
      delayValue: 0,
      delayUnit: "hours",
      windowValue: 0,
      windowUnit: "hours",
    };
  }

  if (
    experiment.type === "multi-armed-bandit" &&
    experiment.banditConversionWindowValue &&
    experiment.banditConversionWindowUnit
  ) {
    return {
      type: "conversion",
      delayValue: 0,
      delayUnit: "hours",
      windowValue: experiment.banditConversionWindowValue,
      windowUnit: experiment.banditConversionWindowUnit,
    };
  }

  return undefined;
}

export function getReportSwitchbackSettings({
  experiment,
  clusterSubUnitIdentifier,
  dimensions,
  periodAnchorDate,
  activationMetric,
}: {
  experiment?: ExperimentInterface | null;
  clusterSubUnitIdentifier?: string;
  dimensions: string[];
  // The phase start the switch schedule is anchored to. Period bucketing keys
  // on this, not the snapshot's startDate, which a report can override to an
  // off-boundary instant.
  periodAnchorDate?: Date;
  activationMetric?: string | null;
}): SnapshotSwitchbackSettings | undefined {
  if (!experiment?.isSwitchback) return undefined;

  if (activationMetric) {
    throw new Error(SWITCHBACK_ACTIVATION_METRIC_UNSUPPORTED);
  }

  for (const dimension of dimensions) {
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

  const switchbackSchedule = getSwitchbackScheduleHours(experiment);
  if (!switchbackSchedule) return undefined;

  return {
    periodHours: switchbackSchedule.periodHours,
    burnInHours: switchbackSchedule.burnInHours,
    burnOutHours: switchbackSchedule.burnOutHours,
    randomizationUnit: clusterSubUnitIdentifier ? "cluster" : "user",
    periodAnchorDate,
  };
}

export function getMetricForSnapshot({
  id,
  metricMap,
  settingsForSnapshotMetrics,
  metricOverrides,
  decisionFrameworkSettings,
  phaseLookbackWindow,
  forcedWindowSettings,
}: {
  id: string | null | undefined;
  metricMap: Map<string, ExperimentMetricInterface>;
  settingsForSnapshotMetrics?: MetricSnapshotSettings[];
  metricOverrides?: MetricOverride[];
  decisionFrameworkSettings: ExperimentDecisionFrameworkSettings;
  phaseLookbackWindow?: { value: number; unit: ConversionWindowUnit };
  forcedWindowSettings?: MetricWindowSettings;
}): MetricForSnapshot | null {
  if (!id) return null;
  const metric = metricMap.get(id);
  if (!metric) return null;

  // For slice metrics, use the base metric ID for lookups
  const { baseMetricId } = parseSliceMetricId(id);
  const overrides = metricOverrides?.find((o) => o.id === baseMetricId);

  const decisionFrameworkMetricOverride =
    decisionFrameworkSettings?.decisionFrameworkMetricOverrides?.find(
      (o) => o.id === baseMetricId,
    );
  const metricSnapshotSettings = settingsForSnapshotMetrics?.find(
    (s) => s.metric === baseMetricId,
  );

  return {
    id,
    settings: {
      datasource: metric.datasource,
      type: isBinomialMetric(metric) ? "binomial" : "count",
      aggregation: ("aggregation" in metric && metric.aggregation) || undefined,
      cappingSettings: metric.cappingSettings,
      denominator: (!isFactMetric(metric) && metric.denominator) || undefined,
      sql: (!isFactMetric(metric) && metric.sql) || undefined,
      userIdTypes: (!isFactMetric(metric) && metric.userIdTypes) || undefined,
    },
    computedSettings: {
      windowSettings: generateWindowSettings(
        metric,
        overrides,
        phaseLookbackWindow,
        forcedWindowSettings,
      ),
      properPrior: metricSnapshotSettings?.properPrior ?? false,
      properPriorMean: metricSnapshotSettings?.properPriorMean ?? 0,
      properPriorStdDev:
        metricSnapshotSettings?.properPriorStdDev ??
        DEFAULT_PROPER_PRIOR_STDDEV,
      regressionAdjustmentDays:
        metricSnapshotSettings?.regressionAdjustmentDays ??
        DEFAULT_REGRESSION_ADJUSTMENT_DAYS,
      regressionAdjustmentEnabled:
        metricSnapshotSettings?.regressionAdjustmentEnabled ?? false,
      regressionAdjustmentAvailable:
        metricSnapshotSettings?.regressionAdjustmentAvailable ?? true,
      regressionAdjustmentReason:
        metricSnapshotSettings?.regressionAdjustmentReason ?? "",
      targetMDE:
        decisionFrameworkMetricOverride?.targetMDE ??
        metric.targetMDE ??
        DEFAULT_TARGET_MDE,
    },
  };
}

export async function assertValidReportClusterConfig(
  context: ReqContext | ApiReqContext,
  current: ClusterExperimentConfigFields,
  previous: ClusterExperimentConfigFields,
) {
  if (!current.isClusterExperiment) return;
  const datasource = current.datasource
    ? await getDataSourceById(context, current.datasource)
    : null;
  await assertValidClusterExperimentConfig({
    context,
    datasource,
    current,
    previous,
  });
}

export async function createReportSnapshot({
  report,
  previousSnapshot: snapshotData,
  context,
  useCache = false,
  metricMap,
  factTableMap,
}: {
  report: ExperimentSnapshotReportInterface;
  previousSnapshot?: ExperimentSnapshotInterface; // todo: sensible defaults if not provided
  context: ReqContext | ApiReqContext;
  useCache?: boolean;
  metricMap: Map<string, ExperimentMetricInterface>;
  factTableMap: FactTableMap;
}): Promise<ExperimentSnapshotInterface> {
  // todo: new query runner
  const { org: organization } = context;
  const experiment = report.experimentId
    ? await getExperimentById(context, report.experimentId)
    : null;

  assertReportsNotSwitchback(experiment);
  if (report.experimentAnalysisSettings?.isSwitchback) {
    throw new Error(SWITCHBACK_REPORTS_UNSUPPORTED);
  }

  // Prepare the new snapshot model...
  if (!snapshotData) {
    // This should "never" happen, but just in case the report's initial snapshot is missing...
    if (!experiment)
      throw new Error(
        "Unable to create snapshot for report: invalid experiment",
      );
    snapshotData =
      (await getLatestSuccessfulSnapshot({
        context,
        experiment: experiment.id,
        phase: Math.max(experiment.phases.length - 1, 0),
        type: "standard",
      })) || undefined;
    if (!snapshotData)
      throw new Error("Unable to create snapshot for report: no data");
  }

  const phaseIndex = snapshotData.phase;

  const project = experiment?.project
    ? await context.models.projects.getById(experiment.project)
    : null;
  const datasource = await getDataSourceById(
    context,
    experiment?.datasource || snapshotData?.settings?.datasourceId || "",
  );
  if (!datasource) throw new Error("Could not load data source");

  const orgSettings = organization.settings || {};
  const { settings } = getScopedSettings({
    organization,
    project: project ?? undefined,
    experiment: experiment ?? undefined,
  });
  const statsEngine =
    report.experimentAnalysisSettings.statsEngine || settings.statsEngine.value;
  const postStratificationEnabled =
    report.experimentAnalysisSettings.postStratificationEnabled ??
    settings.postStratificationEnabled.value;

  const metricGroups = await context.models.metricGroups.getAll();

  // Expand all derived metrics (slices and funnel steps) into the metricMap
  expandDerivedMetricsInMap({
    metricMap,
    factTableMap,
    experiment: report.experimentAnalysisSettings,
    metricGroups,
  });

  const metricIds = getAllExpandedMetricIdsFromExperiment({
    exp: report.experimentAnalysisSettings,
    expandedMetricMap: metricMap,
    includeActivationMetric: false,
    metricGroups,
  });
  const allReportMetrics = metricIds.map((m) => metricMap.get(m) || null);
  const denominatorMetricIds = uniq<string>(
    allReportMetrics
      .map((m) => m?.denominator)
      .filter((d) => d && typeof d === "string") as string[],
  );
  const denominatorMetrics = denominatorMetricIds
    .map((m) => metricMap.get(m) || null)
    .filter(isDefined) as MetricInterface[];
  const { settingsForSnapshotMetrics, regressionAdjustmentEnabled } =
    getAllMetricSettingsForSnapshot({
      allExperimentMetrics: allReportMetrics,
      denominatorMetrics,
      orgSettings,
      experimentRegressionAdjustmentEnabled:
        report.experimentAnalysisSettings.regressionAdjustmentEnabled,
      experimentMetricOverrides:
        report.experimentAnalysisSettings.metricOverrides,
      datasourceType: datasource?.type,
      hasRegressionAdjustmentFeature: true,
    });

  const defaultAnalysisSettings = getDefaultExperimentAnalysisSettings({
    statsEngine,
    experiment: report.experimentAnalysisSettings,
    organization,
    regressionAdjustmentEnabled,
    postStratificationEnabled,
    dimension: report.experimentAnalysisSettings.dimension,
    pValueThreshold: settings.pValueThreshold.value,
    pValueCorrection: settings.pValueCorrection.value,
    metricGroups,
  });

  const analysisSettings: ExperimentSnapshotAnalysisSettings = {
    ...defaultAnalysisSettings,
    differenceType:
      report.experimentAnalysisSettings.differenceType ?? "relative",
  };

  const snapshotSettings = getReportSnapshotSettings({
    report,
    analysisSettings,
    phaseIndex,
    orgPriorSettings: organization.settings?.metricDefaults?.priorSettings,
    settingsForSnapshotMetrics,
    metricMap,
    factTableMap,
    metricGroups,
    datasource,
    experiment,
  });

  const snapshotType = "report";
  // Fill in and sanitize the model
  snapshotData = {
    ...snapshotData,
    id: generateId("snp_"),
    type: snapshotType,
    report: report.id,
    triggeredBy: "manual",
    runnerKind: "results",
    error: "",
    runStarted: new Date(),
    dateCreated: new Date(),
    status: "running",
    dimension: report.experimentAnalysisSettings.dimension || null,
    settings: snapshotSettings,
    queries: [],
    unknownVariations: [],
    multipleExposures: 0,
    // Report snapshots don't run health queries, so drop the health carried
    // over from the experiment; warnings then use the report's own results.
    health: undefined,
    // A report refresh queries every metric itself.
    updateScope: undefined,
    hasChunkedAnalyses: false,
    chunkedAnalysesMeta: {},
    analyses: [
      {
        analysisKey: buildAnalysisKey(),
        dateCreated: new Date(),
        results: [],
        status: "running",
        settings: analysisSettings,
      },
    ],
  };

  const snapshot = await createExperimentSnapshotModel({
    context,
    data: snapshotData,
  });

  const integration = getSourceIntegrationObject(context, datasource, true);

  const queryRunner = new ExperimentResultsQueryRunner(
    context,
    snapshot,
    integration,
    useCache,
  );
  await queryRunner.startAnalysis({
    snapshotType,
    snapshotSettings: snapshot.settings,
    variationNames: report.experimentMetadata.variations.map((v) => v.name),
    metricMap,
    queryParentId: snapshot.id,
    factTableMap,
    experimentQueryMetadata: experiment
      ? {
          ...getExperimentQueryMetadata(experiment),
          ...getSnapshotQueryMetadata(snapshot),
        }
      : null,
  });

  return snapshot;
}

export function getReportSnapshotSettings({
  report,
  analysisSettings,
  phaseIndex,
  orgPriorSettings,
  settingsForSnapshotMetrics,
  metricMap,
  factTableMap,
  metricGroups,
  datasource,
  experiment,
}: {
  report: ExperimentSnapshotReportInterface;
  analysisSettings: ExperimentSnapshotAnalysisSettings;
  phaseIndex: number;
  orgPriorSettings: MetricPriorSettings | undefined;
  settingsForSnapshotMetrics: MetricSnapshotSettings[];
  metricMap: Map<string, ExperimentMetricInterface>;
  factTableMap: FactTableMap;
  metricGroups: MetricGroupInterface[];
  datasource?: DataSourceInterface;
  experiment?: ExperimentInterface | null;
}): ExperimentSnapshotSettings {
  const defaultPriorSettings = orgPriorSettings ?? {
    override: false,
    proper: false,
    mean: 0,
    stddev: DEFAULT_PROPER_PRIOR_STDDEV,
  };

  const queries = datasource?.settings?.queries?.exposure || [];
  const exposureQuery = queries.find(
    (q) => q.id === report.experimentAnalysisSettings.exposureQueryId,
  );
  // Refused before the snapshot is inserted so a failed refresh leaves none
  // behind. A missing query is left to the query builder to surface.
  if (exposureQuery) {
    assertExposureQueryDeclaresIdentifierType(
      exposureQuery,
      report.experimentAnalysisSettings.exposureQueryIdentifierType,
    );
  }
  const exposureQueryIdentifierType = resolveAnalysisIdentifierType(
    exposureQuery,
    report.experimentAnalysisSettings.exposureQueryIdentifierType,
  );

  const clusterSubUnitIdentifier =
    getClusterSubUnit(report.experimentAnalysisSettings) ?? undefined;
  const isClusterExperiment = clusterSubUnitIdentifier !== undefined;

  if (isClusterExperiment && exposureQuery) {
    const clusterValidation = validateClusterExperimentIdentifiers(
      exposureQuery,
      datasource,
      exposureQueryIdentifierType,
      clusterSubUnitIdentifier,
    );
    if (!clusterValidation.ok) {
      throw new Error(clusterValidation.error);
    }
  }

  const phase = report.experimentMetadata.phases?.[phaseIndex];

  const switchbackSettings = getReportSwitchbackSettings({
    experiment,
    clusterSubUnitIdentifier,
    dimensions: analysisSettings.dimensions,
    // Anchor period bucketing to the phase start, never the report's custom
    // startDate, so a report whose start date falls off a period boundary still
    // lines its periods up with the real arm switches.
    periodAnchorDate: phase?.dateStarted,
    activationMetric: report.experimentAnalysisSettings.activationMetric,
  });

  // Re-check metric eligibility as the snapshot is built (not just at save
  // time). Memoized so filtering and clusterLevelMetricIds share a single pass.
  const { getMetricEligibility, isEligible } = createMetricEligibilityResolver({
    metricMap,
    factTableMap,
    datasource,
    exposureQueryIdentifierType,
    clusterSubUnitIdentifier,
    isSwitchback: !!switchbackSettings,
  });

  // expand metric groups and scrub metrics that can't be analyzed
  const goalMetrics = expandMetricGroups(
    report.experimentAnalysisSettings.goalMetrics,
    metricGroups,
  ).filter(isEligible);
  const secondaryMetrics = expandMetricGroups(
    report.experimentAnalysisSettings.secondaryMetrics,
    metricGroups,
  ).filter(isEligible);
  const guardrailMetrics = expandMetricGroups(
    report.experimentAnalysisSettings.guardrailMetrics,
    metricGroups,
  ).filter(isEligible);

  const endDate = report.experimentAnalysisSettings.dateEnded || new Date();
  const lookbackOverride = getEffectiveLookbackOverride(
    report.experimentAnalysisSettings.attributionModel,
    report.experimentAnalysisSettings.lookbackOverride,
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
              differenceInMinutes(endDate, lookbackOverride.value, {
                roundingMethod: "ceil",
              }),
            ),
            unit: "minutes" as ConversionWindowUnit,
          }
        : undefined;

  // Use the scrubbed lists so metricSettings lines up with the goal/secondary/
  // guardrail lists returned below (a scrubbed metric must not be queried).
  const metricSettings = getAllExpandedMetricIdsFromExperiment({
    exp: {
      goalMetrics,
      secondaryMetrics,
      guardrailMetrics,
      activationMetric: report.experimentAnalysisSettings.activationMetric,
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
        metricOverrides: report.experimentAnalysisSettings.metricOverrides,
        decisionFrameworkSettings:
          report.experimentAnalysisSettings.decisionFrameworkSettings,
        forcedWindowSettings: getForcedWindowSettings(experiment),
        phaseLookbackWindow,
      }),
    )
    .filter(isDefined);

  const clusterLevelMetricIds = isClusterExperiment
    ? metricSettings
        .map((m) => m.id)
        .filter((id) => getMetricEligibility(id).clusterLevel === "cluster")
    : [];

  return {
    activationMetric:
      report.experimentAnalysisSettings.activationMetric || null,
    attributionModel:
      report.experimentAnalysisSettings.attributionModel || "firstExposure",
    lookbackOverride: lookbackOverride,
    skipPartialData: !!report.experimentAnalysisSettings.skipPartialData,
    segment: report.experimentAnalysisSettings.segment || "",
    queryFilter: report.experimentAnalysisSettings.queryFilter || "",
    datasourceId: report.experimentAnalysisSettings.datasource || "",
    dimensions: analysisSettings.dimensions.map((id) => ({ id })),
    startDate:
      report.experimentAnalysisSettings.dateStarted ||
      phase?.dateStarted ||
      report?.dateCreated,
    endDate: report.experimentAnalysisSettings.dateEnded || new Date(),
    experimentId: report.experimentAnalysisSettings.trackingKey,
    phase: {
      index: phaseIndex + "",
    },
    customFields: experiment?.customFields,
    goalMetrics,
    secondaryMetrics,
    guardrailMetrics,
    regressionAdjustmentEnabled: getSnapshotRegressionAdjustmentEnabled({
      isSwitchback: !!switchbackSettings,
      regressionAdjustmentEnabled: !!analysisSettings.regressionAdjusted,
    }),
    defaultMetricPriorSettings: defaultPriorSettings,
    exposureQueryId: report.experimentAnalysisSettings.exposureQueryId,
    exposureQueryIdentifierType,
    isClusterExperiment,
    clusterSubUnitIdentifier,
    ...(clusterLevelMetricIds.length ? { clusterLevelMetricIds } : {}),
    metricSettings,
    variations: report.experimentMetadata.variations.map((v, i) => ({
      id: v.key || i + "",
      weight: phase?.variationWeights?.[i] || 0,
    })),
    coverage: phase?.coverage ?? 1,
    switchbackSettings,
  };
}

// Feeds the public share pages only, so everything in it is a public projection.
export async function generateExperimentReportSSRData({
  context,
  organization,
  project,
  snapshot,
  listedMetricIds,
}: {
  context: ReqContextClass;
  organization: string;
  project?: string;
  snapshot?: ExperimentSnapshotInterface;
  // The experiment's or report's goal, secondary and guardrail lists as saved,
  // which may name metric groups.
  listedMetricIds: string[];
}): Promise<ExperimentReportSSRData> {
  const metricGroups = await context.models.metricGroups.getAll();

  const snapshotMetricIds = uniq([
    ...(snapshot?.settings?.goalMetrics ?? []),
    ...(snapshot?.settings?.secondaryMetrics ?? []),
    ...(snapshot?.settings?.guardrailMetrics ?? []),
  ]);
  const experimentMetricIds = expandMetricGroups(
    snapshotMetricIds,
    metricGroups,
  );

  const metricIds = uniq([
    ...experimentMetricIds,
    ...(snapshot?.settings?.activationMetric
      ? [snapshot?.settings?.activationMetric]
      : []),
  ]);

  const metrics = await getMetricsByIds(
    context,
    metricIds.filter((m) => m.startsWith("met_")),
  );

  const factMetrics = await context.models.factMetrics.getByIds(
    metricIds.filter((m) => m.startsWith("fact__")),
  );

  const denominatorMetricIds = uniq(
    metrics
      .filter((m) => !!m.denominator)
      .map((m) => m.denominator)
      .filter((id) => id && !metricIds.includes(id)) as string[],
  );

  const denominatorMetrics = await getMetricsByIds(
    context,
    denominatorMetricIds,
  );

  const metricMap = [...metrics, ...factMetrics, ...denominatorMetrics].reduce(
    (map, metric) =>
      Object.assign(map, { [metric.id]: toPublicMetric(metric) }),
    {},
  );

  const factTableIds = uniq(
    factMetrics.flatMap((m) => getFactMetricFactTableIds(m)),
  );

  const factTables = await getFactTablesByIds(context, factTableIds);
  const slicedColumns = uniq(
    factMetrics.flatMap((m) => m.metricAutoSlices ?? []),
  );
  const factTableMap = factTables.reduce(
    (map, factTable) =>
      Object.assign(map, {
        [factTable.id]: toPublicFactTable(factTable, slicedColumns),
      }),
    {},
  );

  const allDimensions = await findDimensionsByOrganization(organization);
  const parsedDimension = snapshot?.dimension
    ? parseDimensionId(snapshot.dimension)
    : null;
  // Combos reference unit dimensions by id inside the combo id
  const dimensionIds =
    parsedDimension?.kind === "combo"
      ? parsedDimension.constituentIds
      : parsedDimension?.kind === "user"
        ? [parsedDimension.id]
        : [];
  const dimensions = allDimensions
    .filter((d) => dimensionIds.includes(d.id))
    .map(toPublicDimension);

  const settingsKeys = [
    "confidenceLevel",
    "metricDefaults",
    "multipleExposureMinPercent",
    "statsEngine",
    "pValueThreshold",
    "pValueCorrection",
    "regressionAdjustmentEnabled",
    "regressionAdjustmentDays",
    "srmThreshold",
    "attributionModel",
    "sequentialTestingEnabled",
    "sequentialTestingTuningParameter",
    "displayCurrency",
  ];

  const orgSettings: OrganizationSettings = pick(
    context.org.settings,
    settingsKeys,
  );

  const projectObj = project
    ? (await context.models.projects.getById(project)) || undefined
    : undefined;
  const _project = projectObj ? toPublicProject(projectObj) : undefined;
  const projectMap = _project?.id ? { [_project.id]: _project } : {};

  // Ensure we show slices if the org has access
  // For public pages, we need to check against the org and not the user
  const publicRelevantFeatures: CommercialFeature[] = ["metric-slices"];
  const allFeatures = accountFeatures[getEffectiveAccountPlan(context.org)];
  const commercialFeatures = publicRelevantFeatures.filter((f) =>
    allFeatures.has(f),
  );

  // The page types expect whole documents; these are the public projections.
  const ssrData: unknown = {
    metrics: metricMap,
    // Only the groups the page's own metric lists name. The snapshot's lists
    // can't tell: groups are already expanded in them.
    metricGroups: metricGroups
      .filter((g) => listedMetricIds.includes(g.id))
      .map(toPublicMetricGroup),
    factTables: factTableMap,
    settings: orgSettings,
    projects: projectMap,
    dimensions,
    commercialFeatures,
  };
  return ssrData as ExperimentReportSSRData;
}

// Owners can edit their reports; others need edit sharing and update rights.
export async function assertCanUpdateReport(
  context: ReqContext | ApiReqContext,
  report: ReportInterface,
): Promise<ExperimentInterface | null> {
  const experiment = report.experimentId
    ? await getExperimentById(context, report.experimentId)
    : null;
  const canUpdate = (c: ReqContext | ApiReqContext) =>
    c.permissions.canUpdateReport(experiment || {});
  // A token or org key acting as the owner needs its own role to allow it too.
  const allowed =
    !!report.userId && report.userId === context.actingUserId
      ? context.authorRightsAllow(canUpdate)
      : isReportSharedForEditing(report) && canUpdate(context);
  if ((report.experimentId && !experiment) || !allowed) {
    context.permissions.throwPermissionError();
  }
  return experiment;
}

// A report's snapshot is only as readable as its report.
export async function canReadSnapshot(
  context: ReqContext | ApiReqContext,
  snapshot: Pick<ExperimentSnapshotInterface, "experiment" | "report">,
): Promise<boolean> {
  if (!(await getExperimentById(context, snapshot.experiment))) return false;
  const report = snapshot.report
    ? await dangerouslyGetReportByIdBypassPermission(
        context.org.id,
        snapshot.report,
      )
    : null;
  return !report || (await canReadReport(context, report));
}
