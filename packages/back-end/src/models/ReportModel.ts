import mongoose from "mongoose";
import uniqid from "uniqid";
import { v4 as uuidv4 } from "uuid";
import omit from "lodash/omit";
import {
  ExperimentReportAnalysisSettings,
  ExperimentReportInterface,
  ExperimentSnapshotReportInterface,
  ReportInterface,
} from "shared/types/report";
import { isDefined } from "shared/util";
import { migrateExperimentReport } from "back-end/src/util/migrations";
import { ReqContext } from "back-end/types/request";
import { ApiReqContext } from "back-end/types/api";
import { logger } from "back-end/src/util/logger";
import {
  healMetricOverrides,
  validateMetricOverrides,
} from "back-end/src/util/priors";
import {
  getAllExperiments,
  getExperimentById,
  getExperimentsByIds,
} from "./ExperimentModel";
import { queriesSchema } from "./QueryModel";

const reportSchema = new mongoose.Schema({
  id: String,
  uid: String,
  shareLevel: String,
  editLevel: String,
  dateCreated: Date,
  dateUpdated: Date,
  organization: String,
  experimentId: String,
  userId: String,
  title: String,
  description: String,
  runStarted: Date,
  error: String,
  queries: queriesSchema,
  status: String,
  type: String,
  args: {},
  results: {},
  snapshot: String,
  experimentMetadata: {},
  experimentAnalysisSettings: {},
});

// Public share links look a report up by uid, across organizations.
reportSchema.index({ uid: 1 });

type ReportDocument = mongoose.Document & ReportInterface;

type ExperimentSnapshotReportDocument = mongoose.Document &
  ExperimentSnapshotReportInterface;
type ExperimentReportDocument = mongoose.Document & ExperimentReportInterface;

const ReportModel = mongoose.model<ReportInterface>("Report", reportSchema);

const toInterface = (doc: ReportDocument): ReportInterface => {
  switch (doc.type) {
    case "experiment":
      return migrateExperimentReport(
        omit(doc.toJSON<ExperimentReportDocument>(), ["__v", "_id"]),
      );
    case "experiment-snapshot": {
      const snapshotReport = omit(
        doc.toJSON<ExperimentSnapshotReportDocument>(),
        ["__v", "_id"],
      );
      healMetricOverrides(
        snapshotReport.experimentAnalysisSettings?.metricOverrides,
      );
      return snapshotReport;
    }
    default:
      logger.error(
        `Invalid report type: [${
          (doc as ExperimentReportDocument)?.type ?? ""
        }] (id: ${(doc as ExperimentReportDocument)?.id ?? "unknown"})`,
      );
      return migrateExperimentReport(
        omit(
          (doc as ExperimentReportDocument).toJSON<ExperimentReportDocument>(),
          ["__v", "_id"],
        ),
      );
  }
};

function forceSwitchbackRegressionAdjustmentOff(
  settings: ExperimentReportAnalysisSettings | undefined,
): void {
  if (settings?.isSwitchback) {
    settings.regressionAdjustmentEnabled = false;
  }
}

function assertSwitchbackActivationMetricSupported(
  settings: ExperimentReportAnalysisSettings | undefined,
): void {
  if (settings?.isSwitchback && settings.activationMetric) {
    throw new Error(
      "Activation metrics aren't supported for switchback experiments.",
    );
  }
}

export async function createReport(
  organization: string,
  initialValue: Partial<ExperimentSnapshotReportInterface>,
): Promise<ExperimentSnapshotReportInterface> {
  validateMetricOverrides(
    initialValue.experimentAnalysisSettings?.metricOverrides,
  );
  forceSwitchbackRegressionAdjustmentOff(
    initialValue.experimentAnalysisSettings,
  );
  assertSwitchbackActivationMetricSupported(
    initialValue.experimentAnalysisSettings,
  );

  const report = await ReportModel.create({
    status: "private",
    ...initialValue,
    organization,
    id: uniqid("rep_"),
    uid: uuidv4().replace(/-/g, ""),
    dateCreated: new Date(),
    dateUpdated: new Date(),
  });

  return toInterface(report) as ExperimentSnapshotReportInterface;
}

export function isReportSharedWithUser(
  report: ReportInterface,
  userId: string | undefined,
): boolean {
  if (!report.userId || report.userId === userId) return true;
  // Reports saved before share controls existed have neither field and were
  // always visible to the organization.
  return report.type === "experiment"
    ? report.status !== "private"
    : report.shareLevel !== "private";
}

// Legacy reports have no edit level; ownerless ones come from API keys. A
// missing edit level is shown as "organization" in the app.
export function isReportSharedForEditing(report: ReportInterface): boolean {
  return (
    !report.userId ||
    report.type === "experiment" ||
    report.editLevel !== "private"
  );
}

// Reports have no project of their own; read access follows the experiment.
export async function canReadReport(
  context: ReqContext | ApiReqContext,
  report: ReportInterface,
): Promise<boolean> {
  if (!isReportSharedWithUser(report, context.actingUserId)) return false;
  if (!report.experimentId) return true;
  return !!(await getExperimentById(context, report.experimentId));
}

async function filterReadableReports(
  context: ReqContext | ApiReqContext,
  reports: ReportInterface[],
): Promise<ReportInterface[]> {
  const experimentIds = [
    ...new Set(reports.map((r) => r.experimentId).filter(isDefined)),
  ];
  const readable = new Set(
    (await getExperimentsByIds(context, experimentIds)).map((e) => e.id),
  );
  return reports.filter(
    (r) =>
      isReportSharedWithUser(r, context.actingUserId) &&
      (!r.experimentId || readable.has(r.experimentId)),
  );
}

// For system callers with no user to check, like query runners.
export async function dangerouslyGetReportByIdBypassPermission(
  organization: string,
  id: string,
): Promise<ReportInterface | null> {
  if (id && typeof id !== "string") return null;
  const report = await ReportModel.findOne({
    organization,
    id,
  });

  return report ? toInterface(report) : null;
}

export async function getReportById(
  context: ReqContext | ApiReqContext,
  id: string,
): Promise<ReportInterface | null> {
  const report = await dangerouslyGetReportByIdBypassPermission(
    context.org.id,
    id,
  );
  return report && (await canReadReport(context, report)) ? report : null;
}

export async function getReportByUid(
  uid: string,
): Promise<ReportInterface | null> {
  if (uid && typeof uid !== "string") return null;
  const report = await ReportModel.findOne({
    uid,
  });

  return report ? toInterface(report) : null;
}

export async function getReportsByOrg(
  context: ReqContext | ApiReqContext,
  project: string,
): Promise<ReportInterface[]> {
  let reports = (await ReportModel.find({ organization: context.org.id })).map(
    (r) => toInterface(r),
  );
  // filter by project assigned to the experiment:
  if (reports.length > 0 && project) {
    const allExperiments = await getAllExperiments(context, {
      project,
      includeArchived: true,
    });
    const expIds = new Set(allExperiments.map((e) => e.id));
    reports = reports.filter(
      (r) => r.experimentId && expIds.has(r.experimentId),
    );
  }
  return filterReadableReports(context, reports);
}

export async function getReportsByExperimentId(
  context: ReqContext | ApiReqContext,
  experimentId: string,
): Promise<ReportInterface[]> {
  const reports = await ReportModel.find({
    organization: context.org.id,
    experimentId,
  });
  return filterReadableReports(context, reports.map(toInterface));
}

// Public share links have no user, so only public reports are returned.
export async function getPublicReportsByExperimentId(
  organization: string,
  experimentId: string,
): Promise<ExperimentSnapshotReportInterface[]> {
  const reports = await ReportModel.find({
    organization,
    experimentId,
    type: "experiment-snapshot",
    shareLevel: "public",
  });
  return reports.map(toInterface) as ExperimentSnapshotReportInterface[];
}

export async function findReportsByQueryId(ids: string[]) {
  // Only look for matches in the past 24 hours to make the query more efficient
  // Older snapshots should not still be running anyway
  const earliestDate = new Date();
  earliestDate.setDate(earliestDate.getDate() - 1);

  const docs = await ReportModel.find({
    dateCreated: { $gt: earliestDate },
    queries: { $elemMatch: { query: { $in: ids }, status: "running" } },
  });

  return docs.map((doc) => toInterface(doc));
}

export async function updateReport(
  organization: string,
  id: string,
  updates: Partial<ReportInterface>,
) {
  if ("experimentAnalysisSettings" in updates) {
    validateMetricOverrides(
      updates.experimentAnalysisSettings?.metricOverrides,
    );
    forceSwitchbackRegressionAdjustmentOff(updates.experimentAnalysisSettings);
    assertSwitchbackActivationMetricSupported(
      updates.experimentAnalysisSettings,
    );
  }
  if ("args" in updates) {
    validateMetricOverrides(updates.args?.metricOverrides);
  }

  await ReportModel.updateOne(
    {
      organization,
      id,
    },
    {
      $set: {
        ...updates,
        dateUpdated: new Date(),
      },
    },
  );
}

/** Sets report.snapshot only while it still points at `expected`. */
export async function updateReportSnapshotIfUnchanged(
  organization: string,
  id: string,
  expected: string,
  snapshot: string,
): Promise<boolean> {
  const { modifiedCount } = await ReportModel.updateOne(
    { organization, id, snapshot: expected },
    { $set: { snapshot, dateUpdated: new Date() } },
  );
  return modifiedCount > 0;
}

export async function deleteReportById(organization: string, id: string) {
  await ReportModel.deleteOne({
    organization,
    id,
  });
}
