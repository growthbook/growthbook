import { getExperimentBulkResultsValidator } from "shared/validators";
import { getExperimentById } from "back-end/src/models/ExperimentModel";
import { findSnapshotsByExperiment } from "back-end/src/models/ExperimentSnapshotModel";
import {
  getHealthSettingsForOrg,
  getMetricMapForExperimentSnapshots,
} from "back-end/src/services/experiments";
import { toExperimentSnapshotBulkResultsApiInterface } from "back-end/src/api/experiments/bulkResultSerialization";
import { BadRequestError, NotFoundError } from "back-end/src/util/errors";
import {
  createApiRequestHandler,
  getPaginationReturnFields,
  validatePagination,
} from "back-end/src/util/handler";
import {
  EXPERIMENT_BULK_RESULTS_ENABLED,
  EXPERIMENT_BULK_RESULTS_RATE_LIMIT_MAX,
} from "back-end/src/util/secrets";
import { getExposureQueriesForDatasource } from "back-end/src/services/assignmentQuerySelection";

export const getExperimentBulkResults = createApiRequestHandler({
  ...getExperimentBulkResultsValidator,
  // Off by default; while off it is indistinguishable from an unknown endpoint.
  enabled: EXPERIMENT_BULK_RESULTS_ENABLED,
  // Stricter than the router-wide per-key cap: one page of this export hydrates
  // every analysis on every snapshot it returns.
  rateLimitPerMinute: EXPERIMENT_BULK_RESULTS_RATE_LIMIT_MAX,
  // Undocumented while the endpoint is gated.
  excludeFromSpec: true,
})(async (req) => {
  const experiment = await getExperimentById(req.context, req.params.id);
  if (!experiment) {
    throw new NotFoundError("Could not find experiment with that id");
  }

  const dateStart = new Date(req.query.dateStart);
  const dateEnd = new Date(req.query.dateEnd);

  const phase =
    req.query.phase !== undefined ? parseInt(req.query.phase, 10) : undefined;
  if (
    (phase !== undefined && (isNaN(phase) || phase < 0)) ||
    req.query.phase === ""
  ) {
    throw new BadRequestError("Invalid phase");
  }

  const { limit, offset } = validatePagination(req.query);

  const { snapshots, total } = await findSnapshotsByExperiment(req.context, {
    experiment: experiment.id,
    dateStart,
    dateEnd,
    phase,
    type: req.query.snapshotType,
    limit,
    offset,
  });

  // Resolve display names from metrics referenced by the returned snapshots,
  // including any since removed from the experiment but still in the org.
  const metricsById = await getMetricMapForExperimentSnapshots(
    req.context,
    experiment,
    snapshots,
  );

  // A single snapshot expands into one result item per dimension; pagination
  // stays over snapshots, so `count` reflects snapshots on this page.
  const datasourceIds = [
    ...new Set(
      snapshots.map((s) => s.settings.datasourceId || experiment.datasource),
    ),
  ];
  const exposureQueriesByDatasource = new Map(
    await Promise.all(
      datasourceIds.map(
        async (id) =>
          [id, await getExposureQueriesForDatasource(req.context, id)] as const,
      ),
    ),
  );
  const healthSettings = getHealthSettingsForOrg(req.context);
  const results = snapshots.flatMap((snapshot) =>
    toExperimentSnapshotBulkResultsApiInterface(
      experiment,
      snapshot,
      metricsById,
      exposureQueriesByDatasource.get(
        snapshot.settings.datasourceId || experiment.datasource,
      ) ?? [],
      healthSettings,
    ),
  );

  return {
    results,
    ...getPaginationReturnFields(snapshots, total, { limit, offset }),
  };
});
