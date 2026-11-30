import { getReportValidator } from "shared/validators";
import { getReportById } from "back-end/src/models/ReportModel";
import { getExperimentById } from "back-end/src/models/ExperimentModel";
import { findSnapshotById } from "back-end/src/models/ExperimentSnapshotModel";
import {
  getMetricMapForExperiment,
  toSnapshotApiInterface,
} from "back-end/src/services/experiments";
import { resolveOwnerEmail } from "back-end/src/services/owner";
import { createApiRequestHandler } from "back-end/src/util/handler";
import { getExposureQueriesForDatasource } from "back-end/src/services/assignmentQuerySelection";
import { NotFoundError } from "back-end/src/util/errors";
import { isReportSharedWithUser } from "back-end/src/services/reports";
import { toReportApiInterface } from "./toReportApiInterface";

export const getReport = createApiRequestHandler(getReportValidator)(async (
  req,
) => {
  const { org } = req.context;

  const report = await getReportById(org.id, req.params.id);
  if (!report || !isReportSharedWithUser(report, req.context.actingUserId)) {
    throw new NotFoundError("Could not find report with that id");
  }

  const experiment = report.experimentId
    ? await getExperimentById(req.context, report.experimentId)
    : null;

  // getExperimentById returns null if the caller can't read the project,
  // so reject here to avoid leaking report metadata across projects.
  if (report.experimentId && !experiment) {
    throw new NotFoundError("Could not find report with that id");
  }

  if (report.type === "experiment-snapshot") {
    const snapshot = await findSnapshotById(req.context, report.snapshot);
    const apiReport = await resolveOwnerEmail(
      await toReportApiInterface(req.context, report, snapshot),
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
        await getExposureQueriesForDatasource(
          req.context,
          experiment.datasource,
        ),
      );
      return { report: { ...apiReport, results } };
    }

    return { report: apiReport };
  }

  return {
    report: await resolveOwnerEmail(
      await toReportApiInterface(req.context, report),
      req.context,
    ),
  };
});
