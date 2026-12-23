import omit from "lodash/omit";
import { putReportSettingsValidator } from "shared/validators";
import { ExperimentSnapshotReportInterface } from "shared/types/report";
import { getValidDate } from "shared/dates";
import { getReportById, updateReport } from "back-end/src/models/ReportModel";
import { findSnapshotById } from "back-end/src/models/ExperimentSnapshotModel";
import {
  getMetricMapForExperiment,
  toSnapshotApiInterface,
} from "back-end/src/services/experiments";
import { resolveOwnerEmail } from "back-end/src/services/owner";
import { createApiRequestHandler } from "back-end/src/util/handler";
import { getExposureQueriesForDatasource } from "back-end/src/services/assignmentQuerySelection";
import { NotFoundError } from "back-end/src/util/errors";
import { validateReportDimension } from "back-end/src/services/snapshotDimension";
import {
  assertCanUpdateReport,
  assertValidReportClusterConfig,
  getReportPhaseIndex,
} from "back-end/src/services/reports";
import { toReportApiInterface } from "./toReportApiInterface";

export const putReportSettings = createApiRequestHandler(
  putReportSettingsValidator,
)(async (req) => {
  const { org } = req.context;

  const report = await getReportById(req.context, req.params.id);
  if (!report) {
    throw new NotFoundError("Could not find report with that id");
  }

  if (report.type !== "experiment-snapshot") {
    throw new Error("Only experiment-snapshot reports can be updated");
  }

  const experiment = await assertCanUpdateReport(req.context, report);

  const {
    statsEngine,
    goalMetrics,
    secondaryMetrics,
    guardrailMetrics,
    activationMetric,
    metricOverrides,
    customMetricSlices,
    dimension,
    differenceType,
    dateStarted,
    dateEnded,
    regressionAdjustmentEnabled,
    sequentialTestingEnabled,
    sequentialTestingTuningParameter,
    attributionModel,
    lookbackOverride,
    segment,
    queryFilter,
    skipPartialData,
    variations,
    coverage,
  } = req.body;

  const updates: Partial<ExperimentSnapshotReportInterface> = {};

  // Merge analysis settings — only overwrite fields explicitly provided.
  const currentSettings = report.experimentAnalysisSettings;
  const newSettings = { ...currentSettings };

  if (statsEngine !== undefined) newSettings.statsEngine = statsEngine;
  if (goalMetrics !== undefined) newSettings.goalMetrics = goalMetrics;
  if (secondaryMetrics !== undefined)
    newSettings.secondaryMetrics = secondaryMetrics;
  if (guardrailMetrics !== undefined)
    newSettings.guardrailMetrics = guardrailMetrics;
  if (activationMetric !== undefined)
    newSettings.activationMetric = activationMetric;
  if (metricOverrides !== undefined)
    newSettings.metricOverrides = metricOverrides.map((o) =>
      omit(o, ["winRisk", "loseRisk"]),
    );
  if (customMetricSlices !== undefined)
    newSettings.customMetricSlices = customMetricSlices;
  if (dimension !== undefined) newSettings.dimension = dimension;
  if (differenceType !== undefined) newSettings.differenceType = differenceType;
  if (dateStarted !== undefined)
    newSettings.dateStarted = getValidDate(dateStarted);
  if (dateEnded !== undefined)
    newSettings.dateEnded = dateEnded ? getValidDate(dateEnded) : null;
  if (regressionAdjustmentEnabled !== undefined)
    newSettings.regressionAdjustmentEnabled = regressionAdjustmentEnabled;
  if (sequentialTestingEnabled !== undefined)
    newSettings.sequentialTestingEnabled = sequentialTestingEnabled;
  if (sequentialTestingTuningParameter !== undefined)
    newSettings.sequentialTestingTuningParameter =
      sequentialTestingTuningParameter;
  if (attributionModel !== undefined)
    newSettings.attributionModel = attributionModel;
  if (lookbackOverride !== undefined)
    newSettings.lookbackOverride = lookbackOverride;
  if (segment !== undefined) newSettings.segment = segment;
  if (queryFilter !== undefined) newSettings.queryFilter = queryFilter;
  if (skipPartialData !== undefined)
    newSettings.skipPartialData = skipPartialData;

  await assertValidReportClusterConfig(
    req.context,
    newSettings,
    currentSettings,
  );
  await validateReportDimension(req.context, newSettings, currentSettings);
  updates.experimentAnalysisSettings = newSettings;

  // The merge below needs this to resolve a report with no stored phase.
  const snapshot = report.snapshot
    ? await findSnapshotById(req.context, report.snapshot)
    : null;

  // Merge variation metadata — update only the variations provided by index match on id.
  if (variations !== undefined || coverage !== undefined) {
    const meta = { ...report.experimentMetadata };
    const phases = meta.phases ? [...meta.phases] : [];
    const targetIdx =
      getReportPhaseIndex(report, snapshot) ?? phases.length - 1;

    if (targetIdx >= 0 && phases[targetIdx]) {
      const targetPhase = { ...phases[targetIdx] };

      if (variations !== undefined) {
        // Update variation names/keys by matching on id.
        const variationOverrideMap = new Map(variations.map((v) => [v.id, v]));
        meta.variations = (meta.variations ?? []).map((v) => {
          const override = variationOverrideMap.get(v.id);
          if (!override) return v;
          return {
            ...v,
            ...(override.name !== undefined ? { name: override.name } : {}),
            ...(override.key !== undefined ? { key: override.key } : {}),
          };
        });

        // A weight's slot is the phase's own variation order, which drifts
        // from meta.variations once the experiment reorders its variations.
        const slots = targetPhase.variations?.length
          ? targetPhase.variations
          : (meta.variations ?? []);
        const weights = [...(targetPhase.variationWeights ?? [])];
        variations.forEach((override) => {
          if (override.weight === undefined) return;
          const idx = slots.findIndex((v) => v.id === override.id);
          if (idx !== -1) weights[idx] = override.weight;
        });
        targetPhase.variationWeights = weights;
      }

      if (coverage !== undefined) {
        targetPhase.coverage = coverage;
      }

      phases[targetIdx] = targetPhase;
      meta.phases = phases;
    }

    updates.experimentMetadata = meta;
  }

  await updateReport(org.id, report.id, updates);

  const refreshed = await getReportById(req.context, report.id);
  const updatedReport = (
    refreshed?.type === "experiment-snapshot"
      ? refreshed
      : { ...report, ...updates }
  ) as ExperimentSnapshotReportInterface;

  const apiReport = await resolveOwnerEmail(
    await toReportApiInterface(req.context, updatedReport, snapshot),
    req.context,
  );

  if (snapshot?.status === "success" && experiment) {
    const metricsById = await getMetricMapForExperiment(
      req.context,
      experiment,
    );
    const results = toSnapshotApiInterface(
      experiment,
      snapshot,
      metricsById,
      await getExposureQueriesForDatasource(req.context, experiment.datasource),
    );
    return { report: { ...apiReport, results } };
  }

  return { report: apiReport };
});
