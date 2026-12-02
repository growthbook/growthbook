import {
  ApiAdvisory,
  ExperimentInterfaceExcludingHoldouts,
  getExperimentResultsValidator,
} from "shared/validators";
import { getSnapshotAnalysis } from "shared/util";
import { getPhaseVariations } from "shared/experiments";
import { NotFoundError } from "back-end/src/util/errors";
import { logger } from "back-end/src/util/logger";
import { getExperimentById } from "back-end/src/models/ExperimentModel";
import { getLatestSuccessfulSnapshot } from "back-end/src/models/ExperimentSnapshotModel";
import {
  getHealthSettingsForOrg,
  getMetricMapForExperiment,
  toExperimentApiInterface,
  toSnapshotApiInterface,
} from "back-end/src/services/experiments";
import { createApiRequestHandler } from "back-end/src/util/handler";
import { getExposureQueriesForDatasource } from "back-end/src/services/assignmentQuerySelection";
import { resolveOwnerEmail } from "back-end/src/services/owner";
import {
  getMetricDefaultsForOrg,
  getSignificanceSettingsForProject,
} from "back-end/src/services/organizations";
import { toEnhancedExperimentApiResponse } from "./enhancedExperimentResponse";
import { toApiResultHealth } from "./resultHealth";
import { getResultAdvisories } from "./resultAdvisories";

export const getExperimentResults = createApiRequestHandler(
  getExperimentResultsValidator,
)(async (req) => {
  const experiment = await getExperimentById(req.context, req.params.id);
  if (!experiment) {
    throw new NotFoundError("Could not find experiment with that id");
  }

  const latestPhase = experiment.phases.length - 1;
  const phase = parseInt(req.query.phase ?? latestPhase + "");

  const snapshot = await getLatestSuccessfulSnapshot({
    context: req.context,
    experiment: experiment.id,
    phase,
    dimension: req.query.dimension,
  });

  if (!snapshot) {
    throw new Error("No results found for that experiment");
  }

  const [apiExperiment, metricsById, exposureQueries, significance] =
    await Promise.all([
      // Holdouts have no enhanced status. Non-holdout requests do have enhanced status
      // but we should not return it if the user requested data from an older phase
      // where that enhanced status does not apply.
      experiment.type === "holdout" || phase !== latestPhase
        ? toExperimentApiInterface(req.context, experiment).then((apiDoc) =>
            resolveOwnerEmail(apiDoc, req.context),
          )
        : toEnhancedExperimentApiResponse(
            req.context,
            experiment as ExperimentInterfaceExcludingHoldouts,
          ),
      getMetricMapForExperiment(req.context, experiment),
      getExposureQueriesForDatasource(req.context, experiment.datasource),
      getSignificanceSettingsForProject(req.context, experiment.project),
    ]);
  const result = toSnapshotApiInterface(
    experiment,
    snapshot,
    metricsById,
    exposureQueries,
  );

  // Advisories are an addition to the results, so a failure to compute them
  // must not fail the request.
  let advisories: ApiAdvisory[] | undefined;
  try {
    const analysis = getSnapshotAnalysis(snapshot);
    advisories = analysis
      ? getResultAdvisories({
          results: analysis.results,
          isDimensionBreakdown: !!snapshot.dimension,
          metricMap: metricsById,
          variations: getPhaseVariations(experiment, snapshot.phase),
          statsEngine: analysis.settings.statsEngine,
          differenceType: analysis.settings.differenceType,
          metricDefaults: getMetricDefaultsForOrg(req.context),
          ciUpper: significance.ciUpper,
          ciLower: significance.ciLower,
          pValueThreshold:
            analysis.settings.pValueThreshold ?? significance.pValueThreshold,
        })
      : undefined;
  } catch (e) {
    logger.warn(e, "Failed to compute result advisories");
  }

  return {
    advisories,
    experiment: apiExperiment,
    result: {
      ...result,
      health: toApiResultHealth({
        experiment,
        snapshot,
        healthSettings: getHealthSettingsForOrg(req.context),
      }),
    },
  };
});
