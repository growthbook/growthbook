import { putReportMetadataValidator } from "shared/validators";
import { ExperimentSnapshotReportInterface } from "shared/types/report";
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
import { assertCanUpdateReport } from "back-end/src/services/reports";
import { toReportApiInterface } from "./toReportApiInterface";

export const putReportMetadata = createApiRequestHandler(
  putReportMetadataValidator,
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

  const { title, description, status, shareLevel, editLevel } = req.body;

  const updates: Partial<ExperimentSnapshotReportInterface> = {};
  if (title !== undefined) updates.title = title;
  if (description !== undefined) updates.description = description;
  if (status !== undefined) updates.status = status;
  if (shareLevel !== undefined) updates.shareLevel = shareLevel;
  if (editLevel !== undefined) updates.editLevel = editLevel;

  await updateReport(org.id, report.id, updates);

  const refreshed = await getReportById(req.context, report.id);
  const updatedReport = (
    refreshed?.type === "experiment-snapshot"
      ? refreshed
      : { ...report, ...updates }
  ) as ExperimentSnapshotReportInterface;

  const snapshot = updatedReport.snapshot
    ? await findSnapshotById(req.context, updatedReport.snapshot)
    : null;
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
