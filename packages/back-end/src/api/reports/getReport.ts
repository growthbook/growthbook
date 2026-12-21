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
import { toReportApiInterface } from "./toReportApiInterface";

export const getReport = createApiRequestHandler(getReportValidator)(async (
  req,
) => {
  const report = await getReportById(req.context, req.params.id);
  if (!report) {
    throw new NotFoundError("Could not find report with that id");
  }

  const experiment = report.experimentId
    ? await getExperimentById(req.context, report.experimentId)
    : null;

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
