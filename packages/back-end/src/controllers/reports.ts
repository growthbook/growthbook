import { Request, Response } from "express";
import { DEFAULT_STATS_ENGINE } from "shared/constants";
import { getValidDate } from "shared/dates";
import { getExperimentExposureQueryId, getSnapshotAnalysis } from "shared/util";
import { pick, omit } from "lodash";
import { experimentAnalysisSettings } from "shared/validators";
import {
  ExperimentReportAnalysisSettings,
  ExperimentReportInterface,
  ExperimentSnapshotReportArgs,
  ExperimentSnapshotReportInterface,
  ReportInterface,
} from "shared/types/report";
import {
  expandMetricGroups,
  getAllVariations,
  setCorrectedPValues,
} from "shared/experiments";
import { ExperimentInterface } from "shared/types/experiment";
import {
  toPublicReport,
  toPublicSnapshot,
} from "back-end/src/util/publicShare";
import { ReqContext } from "back-end/types/request";
import { assumeUtc } from "back-end/src/util/dates";
import {
  getExperimentById,
  getExperimentsByIds,
} from "back-end/src/models/ExperimentModel";
import {
  createExperimentSnapshotModel,
  findLatestSuccessfulReportSnapshotId,
  findSnapshotById,
} from "back-end/src/models/ExperimentSnapshotModel";
import { getMetricMap } from "back-end/src/models/MetricModel";
import {
  createReport,
  deleteReportById,
  getReportById,
  getReportByUid,
  getReportsByExperimentId,
  getReportsByOrg,
  updateReport,
} from "back-end/src/models/ReportModel";
import { ExperimentReportQueryRunner } from "back-end/src/queryRunners/ExperimentReportQueryRunner";
import { getIntegrationFromDatasourceId } from "back-end/src/services/datasource";
import {
  getExperimentAssignmentQueryScope,
  resolveAssignmentQueryIdentifier,
} from "back-end/src/services/assignmentQuerySelection";
import { generateReportNotebook } from "back-end/src/services/notebook";
import {
  getContextForAgendaJobByOrgId,
  getContextFromReq,
  getSignificanceSettingsForProject,
} from "back-end/src/services/organizations";
import { AuthRequest } from "back-end/src/types/AuthRequest";
import { getFactTableMap } from "back-end/src/models/FactTableModel";
import {
  assertCanUpdateReport,
  assertValidReportClusterConfig,
  canReadSnapshot,
  copySnapshotForReport,
  createReportSnapshot,
  generateExperimentReportSSRData,
} from "back-end/src/services/reports";
import {
  assertCanEnableClusterExperiment,
  getExperimentQueryMetadata,
} from "back-end/src/services/experiments";
import { BadRequestError, NotFoundError } from "back-end/src/util/errors";
import { validateReportDimension } from "back-end/src/services/snapshotDimension";

export async function postReportFromSnapshot(
  req: AuthRequest<ExperimentSnapshotReportArgs, { snapshot: string }>,
  res: Response,
) {
  const context = getContextFromReq(req);
  const { org } = context;

  const reportArgs = req.body || {};

  const experimentSnapshot = await findSnapshotById(
    context,
    req.params.snapshot,
  );
  if (
    !experimentSnapshot ||
    !(await canReadSnapshot(context, experimentSnapshot))
  ) {
    throw new Error("Invalid snapshot id");
  }
  const snapshot = copySnapshotForReport(experimentSnapshot);

  const experiment = await getExperimentById(context, snapshot.experiment);

  if (!experiment) {
    throw new Error("Could not find experiment");
  }

  if (!context.permissions.canCreateReport(experiment)) {
    context.permissions.throwPermissionError();
  }

  const phase = experiment.phases?.[snapshot.phase];
  if (!phase) {
    throw new Error("Unknown experiment phase");
  }

  await validateReportDimension(
    context,
    { dimension: reportArgs.dimension, datasource: experiment.datasource },
    { dimension: snapshot.dimension, datasource: experiment.datasource },
  );

  const analysis = getSnapshotAnalysis(
    snapshot,
    snapshot.analyses.find(
      (a) => a.settings.differenceType === reportArgs.differenceType,
    )?.settings,
  );
  if (!analysis) {
    throw new Error("Missing analysis settings");
  }

  // Enforce a single analysis per snapshot for reports
  snapshot.analyses = [analysis];

  const phaseIndex = snapshot.phase ?? (experiment.phases?.length || 1) - 1;
  const _experimentAnalysisSettings: ExperimentReportAnalysisSettings = {
    ...pick(experiment, Object.keys(experimentAnalysisSettings.shape)),
    statsEngine: analysis.settings.statsEngine,
    trackingKey: experiment.trackingKey || experiment.id,
    ...pick(reportArgs, [
      "userIdType",
      "differenceType",
      "dateStarted",
      "dateEnded",
      "customMetricSlices",
    ]),
    // Not every caller sends a dimension
    dimension: reportArgs.dimension ?? snapshot.dimension ?? undefined,
  } as ExperimentReportAnalysisSettings;
  // Legacy experiments store no identifier; keep the one the snapshot ran on.
  if (
    !_experimentAnalysisSettings.exposureQueryIdentifierType &&
    getExperimentExposureQueryId({
      exposureQueryId: snapshot.settings.exposureQueryId,
      userIdType: experiment.userIdType,
    }) === getExperimentExposureQueryId(experiment)
  ) {
    _experimentAnalysisSettings.exposureQueryIdentifierType =
      snapshot.settings.exposureQueryIdentifierType;
  }
  if (!_experimentAnalysisSettings.dateStarted) {
    _experimentAnalysisSettings.dateStarted =
      experiment.phases?.[phaseIndex]?.dateStarted ?? new Date();
  }
  if (
    !_experimentAnalysisSettings.dateEnded &&
    experiment?.status === "stopped" &&
    experiment.phases?.[phaseIndex]?.dateEnded
  ) {
    _experimentAnalysisSettings.dateEnded =
      experiment.phases?.[phaseIndex]?.dateEnded;
  }

  const doc = await createReport(org.id, {
    experimentId: experiment.id,
    userId: req.userId,
    title: `New Report - ${experiment.name}`,
    description: ``,
    type: "experiment-snapshot",
    snapshot: snapshot.id,
    experimentMetadata: {
      type: experiment.type || "standard",
      phases: experiment.phases.map((phase) =>
        pick(phase, [
          "dateStarted",
          "dateEnded",
          "name",
          "variationWeights",
          "variations",
          "banditEvents",
          "coverage",
          "customFields",
        ]),
      ),
      variations: getAllVariations(experiment).map((variation) =>
        omit(variation, ["description", "screenshots"]),
      ),
    },
    experimentAnalysisSettings: _experimentAnalysisSettings,
  });

  // Save the snapshot
  snapshot.report = doc.id;
  await createExperimentSnapshotModel({ context, data: snapshot });

  await req.audit({
    event: "experiment.analysis",
    entity: {
      object: "experiment",
      id: snapshot.experiment,
    },
    details: JSON.stringify({
      report: doc.id,
    }),
  });

  res.status(200).json({
    status: 200,
    report: doc,
  });
}

export async function getReports(
  req: AuthRequest<
    unknown,
    unknown,
    {
      project?: string;
    }
  >,
  res: Response,
) {
  const context = getContextFromReq(req);
  let project = "";
  if (typeof req.query?.project === "string") {
    project = req.query.project;
  }

  const reports = await getReportsByOrg(context, project);

  // get the experiments for these reports, mostly needed for names.
  const experimentsIds: string[] = [];
  if (reports.length) {
    reports.forEach((r) => {
      if (r.experimentId) {
        experimentsIds.push(r.experimentId);
      }
    });
  }

  const experiments = experimentsIds.length
    ? await getExperimentsByIds(context, experimentsIds)
    : [];

  res.status(200).json({
    status: 200,
    reports,
    experiments,
  });
}

export async function getReportsOnExperiment(
  req: AuthRequest<unknown, { id: string }>,
  res: Response,
) {
  const context = getContextFromReq(req);
  const { id } = req.params;

  if (!(await getExperimentById(context, id))) {
    throw new NotFoundError("Could not find experiment");
  }

  const reports = await getReportsByExperimentId(context, id);

  res.status(200).json({
    status: 200,
    reports,
  });
}

export async function getReport(
  req: AuthRequest<null, { id: string }>,
  res: Response,
) {
  const context = getContextFromReq(req);

  const report = await getReportById(context, req.params.id);

  if (!report) {
    throw new NotFoundError("Could not find report");
  }

  // Legacy reports store their results on the report, uncorrected.
  if (report.type === "experiment" && report.results) {
    const experiment = report.experimentId
      ? await getExperimentById(context, report.experimentId)
      : null;
    const { pValueCorrection, pValueThreshold } =
      await getSignificanceSettingsForProject(context, experiment?.project);
    setCorrectedPValues({
      results: report.results.dimensions,
      analysisSettings: {
        statsEngine: report.args.statsEngine || DEFAULT_STATS_ENGINE,
        dimensions: report.args.dimension ? [report.args.dimension] : [],
        pValueCorrection,
        pValueThreshold,
      },
      snapshotSettings: {
        goalMetrics: expandMetricGroups(
          report.args.goalMetrics,
          await context.models.metricGroups.getAll(),
        ),
      },
    });
  }

  res.status(200).json({
    status: 200,
    report,
  });
}

export async function getReportPublic(
  req: Request<{ uid: string }>,
  res: Response,
) {
  const { uid } = req.params;
  const report = await getReportByUid(uid);
  if (!report || report.type !== "experiment-snapshot") {
    return res.status(404).json({
      status: 404,
      message: "Report not found",
    });
  }
  if (report.shareLevel !== "public") {
    return res.status(401).json({
      message: "Unauthorized",
    });
  }
  const context = await getContextForAgendaJobByOrgId(report.organization);
  if (context.org.settings?.disablePublicSharing) {
    return res.status(401).json({
      message: "Unauthorized",
    });
  }

  let snapshot =
    (await findSnapshotById(context, report.snapshot)) || undefined;
  // The public page loads once and never polls, so a refresh in progress
  // shows the report's last successful results instead of a spinner.
  if (snapshot?.status === "running") {
    const latestSuccessId = await findLatestSuccessfulReportSnapshotId(
      context,
      report,
    );
    if (latestSuccessId) {
      snapshot = (await findSnapshotById(context, latestSuccessId)) || snapshot;
    }
  }

  const _experiment = report.experimentId
    ? (await getExperimentById(context, report.experimentId || "")) || undefined
    : undefined;
  const experiment = pick(_experiment, ["id", "name", "type", "project"]);

  const ssrData = await generateExperimentReportSSRData({
    context,
    organization: report.organization,
    project: _experiment?.project,
    snapshot,
    listedMetricIds: [
      ...report.experimentAnalysisSettings.goalMetrics,
      ...report.experimentAnalysisSettings.secondaryMetrics,
      ...report.experimentAnalysisSettings.guardrailMetrics,
    ],
  });

  res.status(200).json({
    status: 200,
    report: toPublicReport(report),
    snapshot: snapshot ? toPublicSnapshot(snapshot) : undefined,
    experiment,
    ssrData,
  });
}

export async function deleteReport(
  req: AuthRequest<null, { id: string }>,
  res: Response,
) {
  const context = getContextFromReq(req);
  const { org } = context;
  const report = await getReportById(context, req.params.id);

  if (!report) {
    throw new NotFoundError("Could not find report");
  }

  // Only allow admins to delete other people's reports
  if (report.userId !== req.userId) {
    if (!context.permissions.canSuperDeleteReport()) {
      context.permissions.throwPermissionError();
    }
  }

  const connectedExperiment = await getExperimentById(
    context,
    report.experimentId || "",
  );

  if (!context.permissions.canDeleteReport(connectedExperiment || {})) {
    context.permissions.throwPermissionError();
  }

  await deleteReportById(org.id, req.params.id);

  res.status(200).json({
    status: 200,
  });
}

export async function postDuplicateReport(
  req: AuthRequest<null, { id: string }>,
  res: Response,
) {
  const context = getContextFromReq(req);
  const { org } = context;

  // Returns null for a report this user can't read, private ones included.
  const report = await getReportById(context, req.params.id);
  if (!report || report.type !== "experiment-snapshot") {
    throw new NotFoundError("Could not find report");
  }

  const experiment = await getExperimentById(
    context,
    report.experimentId || "",
  );
  if (!experiment) {
    throw new NotFoundError("Could not find experiment");
  }
  if (!context.permissions.canCreateReport(experiment)) {
    context.permissions.throwPermissionError();
  }

  const reportSnapshot = await findSnapshotById(context, report.snapshot);
  if (!reportSnapshot) {
    throw new NotFoundError("Could not find the report's results");
  }
  if (reportSnapshot.status === "running") {
    throw new BadRequestError(
      "This report is still updating. Try again when it finishes.",
    );
  }
  // Copy the results too, so the duplicate opens without running queries.
  const snapshot = copySnapshotForReport(reportSnapshot);

  const doc = await createReport(org.id, {
    experimentId: report.experimentId,
    userId: req.userId,
    title: `Copy of ${report.title}`,
    description: report.description,
    type: "experiment-snapshot",
    snapshot: snapshot.id,
    experimentMetadata: report.experimentMetadata,
    experimentAnalysisSettings: report.experimentAnalysisSettings,
  });

  snapshot.report = doc.id;
  await createExperimentSnapshotModel({ context, data: snapshot });

  await req.audit({
    event: "experiment.analysis",
    entity: {
      object: "experiment",
      id: experiment.id,
    },
    details: JSON.stringify({
      report: doc.id,
      duplicatedFrom: report.id,
    }),
  });

  res.status(200).json({
    status: 200,
    report: doc,
  });
}

export async function refreshReport(
  req: AuthRequest<null, { id: string }, { force?: string }>,
  res: Response,
) {
  const context = getContextFromReq(req);
  const { org } = context;
  const report = await getReportById(context, req.params.id);
  if (!report) throw new Error("Unknown report id");
  await assertCanUpdateReport(context, report);

  const metricMap = await getMetricMap(context);
  const factTableMap = await getFactTableMap(context);
  const metricGroups = await context.models.metricGroups.getAll();
  const useCache = !req.query["force"];

  if (report.type === "experiment-snapshot") {
    const snapshot =
      (await findSnapshotById(context, report.snapshot)) || undefined;

    try {
      const newSnapshot = await createReportSnapshot({
        report,
        previousSnapshot: snapshot,
        context,
        metricMap,
        factTableMap,
      });

      // Point the report at the run so a page load, poll or cancel sees it.
      await updateReport(org.id, report.id, { snapshot: newSnapshot.id });

      return res.status(200).json({
        status: 200,
        snapshot: newSnapshot,
      });
    } catch (e) {
      req.log.error(e, "Failed to create report snapshot");
      return res.status(400).json({
        status: 400,
        message: e.message,
      });
    }
  } else if (report.type === "experiment") {
    report.args.statsEngine = report.args?.statsEngine || DEFAULT_STATS_ENGINE;
    report.args.regressionAdjustmentEnabled =
      !!report.args?.regressionAdjustmentEnabled;

    const integration = await getIntegrationFromDatasourceId(
      context,
      report.args.datasource,
      true,
    );
    const queryRunner = new ExperimentReportQueryRunner(
      context,
      report,
      integration,
      useCache,
    );

    const updatedReport = await queryRunner.startAnalysis({
      metricMap,
      factTableMap,
      metricGroups,
      experimentQueryMetadata: null,
    });

    return res.status(200).json({
      status: 200,
      updatedReport,
    });
  }

  throw new Error("Invalid report type");
}

type ReportAssignmentQuerySelection = {
  datasource: string;
  exposureQueryId: string;
  exposureQueryIdentifierType?: string;
};

/**
 * `next` is merged over the stored settings, so the body's own identifier is
 * passed separately: the merged one would carry the old identifier to a new
 * query.
 */
async function applyReportAssignmentQuery(
  context: ReqContext,
  {
    previous,
    next,
    experiment,
    requestedIdentifierType,
  }: {
    previous: ReportAssignmentQuerySelection;
    next: ReportAssignmentQuerySelection;
    /** The report's experiment, whose project the query must fit. */
    experiment: ExperimentInterface | null;
    requestedIdentifierType: string | undefined;
  },
) {
  const toSelection = (s: ReportAssignmentQuerySelection) => ({
    datasource: s.datasource,
    exposureQueryId: s.exposureQueryId,
    identifierType: s.exposureQueryIdentifierType,
  });
  const { identifierType } = await resolveAssignmentQueryIdentifier(context, {
    previous: toSelection(previous),
    next: { ...toSelection(next), identifierType: requestedIdentifierType },
    onOmitted: "defaultToFirst",
    scope: experiment
      ? () =>
          getExperimentAssignmentQueryScope(
            context,
            experiment,
            experiment.project ?? "",
          )
      : { project: "" },
  });
  // `next` is saved whole: an absent key clears the stored identifier, where an
  // undefined one would persist as null.
  if (identifierType === undefined) delete next.exposureQueryIdentifierType;
  else next.exposureQueryIdentifierType = identifierType;
}

export async function putReport(
  req: AuthRequest<Partial<ReportInterface>, { id: string }>,
  res: Response,
) {
  const context = getContextFromReq(req);
  const { org } = context;

  const report = await getReportById(context, req.params.id);
  if (!report) {
    throw new Error("Unknown report id");
  }
  const experiment = await assertCanUpdateReport(context, report);
  if (report.type === "experiment-snapshot") {
    const data = req.body as ExperimentSnapshotReportInterface;
    if (!data) {
      throw new Error("Malformed data");
    }
    const updates: Partial<ExperimentSnapshotReportInterface> = {
      ...pick(data, [
        "title",
        "description",
        "shareLevel",
        "editLevel",
        "status",
        "snapshot",
      ]),
    };
    if (data?.experimentMetadata?.phases) {
      updates.experimentMetadata = {
        ...report.experimentMetadata,
        phases: report.experimentMetadata.phases.map((phase, i) => {
          if (i === report.experimentMetadata.phases.length - 1) {
            return {
              ...phase,
              ...pick(data.experimentMetadata.phases?.[i] || {}, [
                "variationWeights",
                "coverage",
              ]),
            };
          }
          return phase;
        }),
      };
    }
    if (data?.experimentMetadata?.variations) {
      updates.experimentMetadata = updates.experimentMetadata ?? {
        ...report.experimentMetadata,
      };
      updates.experimentMetadata = {
        ...updates.experimentMetadata,
        variations: data?.experimentMetadata?.variations,
      };
    }
    if (data?.experimentAnalysisSettings) {
      updates.experimentAnalysisSettings = {
        ...report.experimentAnalysisSettings,
        ...pick(data.experimentAnalysisSettings, [
          ...Object.keys(experimentAnalysisSettings.shape),
          "userIdType",
          "differenceType",
          "dimension",
          "dateStarted",
          "dateEnded",
          "customMetricSlices",
        ]),
      };
      updates.experimentAnalysisSettings.dateStarted = getValidDate(
        updates.experimentAnalysisSettings.dateStarted,
      );
      if (updates.experimentAnalysisSettings.dateEnded) {
        updates.experimentAnalysisSettings.dateEnded = getValidDate(
          updates.experimentAnalysisSettings.dateEnded,
        );
      }
      if (
        updates.experimentAnalysisSettings.lookbackOverride?.type === "date"
      ) {
        updates.experimentAnalysisSettings.lookbackOverride = {
          type: "date",
          value: getValidDate(
            updates.experimentAnalysisSettings.lookbackOverride.value,
          ),
        };
      }
    }

    if (
      updates.experimentAnalysisSettings?.isClusterExperiment &&
      !report.experimentAnalysisSettings.isClusterExperiment
    ) {
      assertCanEnableClusterExperiment(context);
    }

    if (updates.experimentAnalysisSettings) {
      await validateReportDimension(
        context,
        updates.experimentAnalysisSettings,
        report.experimentAnalysisSettings,
      );
    }

    if (updates.experimentAnalysisSettings) {
      await applyReportAssignmentQuery(context, {
        previous: report.experimentAnalysisSettings,
        next: updates.experimentAnalysisSettings,
        experiment,
        requestedIdentifierType:
          data.experimentAnalysisSettings?.exposureQueryIdentifierType,
      });
      await assertValidReportClusterConfig(
        context,
        updates.experimentAnalysisSettings,
        report.experimentAnalysisSettings,
      );
    }

    updates.dateUpdated = new Date();

    await updateReport(org.id, req.params.id, updates);
    const updatedReport: ExperimentSnapshotReportInterface = {
      ...report,
      ...updates,
    };

    return res.status(200).json({
      status: 200,
      updatedReport,
    });
  } else if (report.type === "experiment") {
    const updates: Partial<ExperimentReportInterface> = {};
    let needsRun = false;
    if ("args" in req.body) {
      updates.args = {
        ...report.args,
        ...req.body.args,
      };

      const statsEngine = updates.args?.statsEngine || DEFAULT_STATS_ENGINE;

      updates.args.startDate = getValidDate(assumeUtc(updates.args.startDate));
      if (!updates.args.endDate) {
        delete updates.args.endDate;
      } else {
        updates.args.endDate = getValidDate(assumeUtc(updates.args.endDate));
      }
      updates.args.statsEngine = statsEngine;
      updates.args.regressionAdjustmentEnabled =
        !!updates.args?.regressionAdjustmentEnabled;
      updates.args.settingsForSnapshotMetrics =
        updates.args?.settingsForSnapshotMetrics || [];

      await applyReportAssignmentQuery(context, {
        previous: report.args,
        next: updates.args,
        experiment,
        requestedIdentifierType: req.body.args?.exposureQueryIdentifierType,
      });
      await validateReportDimension(context, updates.args, report.args);

      needsRun = true;
    }
    if ("title" in req.body) updates.title = req.body.title;
    if ("description" in req.body) updates.description = req.body.description;
    if ("status" in req.body) updates.status = req.body.status;

    await updateReport(org.id, req.params.id, updates);

    const updatedReport: ExperimentReportInterface = {
      ...report,
      ...updates,
    };
    if (needsRun) {
      const metricMap = await getMetricMap(context);
      const factTableMap = await getFactTableMap(context);
      const metricGroups = await context.models.metricGroups.getAll();

      const integration = await getIntegrationFromDatasourceId(
        context,
        updatedReport.args.datasource,
        true,
      );

      const queryRunner = new ExperimentReportQueryRunner(
        context,
        updatedReport,
        integration,
      );

      await queryRunner.startAnalysis({
        metricMap,
        factTableMap,
        metricGroups,
        experimentQueryMetadata: experiment
          ? {
              ...getExperimentQueryMetadata(experiment),
              snapshotType: "report" as const,
              snapshotTriggeredBy: "manual" as const,
            }
          : null,
      });
    }

    return res.status(200).json({
      status: 200,
      updatedReport,
    });
  }

  throw new Error("Invalid report type");
}

export async function cancelReport(
  req: AuthRequest<null, { id: string }>,
  res: Response,
) {
  const context = getContextFromReq(req);
  const { id } = req.params;
  const report = await getReportById(context, id);
  if (!report) {
    throw new Error("Could not cancel query");
  }

  if (report.type === "experiment-snapshot") {
    throw new BadRequestError(
      "Experiment-snapshot report updates are cancelled via POST /snapshot/:id/cancel.",
    );
  } else if (report.type === "experiment") {
    await assertCanUpdateReport(context, report);

    const integration = await getIntegrationFromDatasourceId(
      context,
      report.args.datasource,
    );

    const queryRunner = new ExperimentReportQueryRunner(
      context,
      report,
      integration,
    );
    await queryRunner.cancelQueries();

    return res.status(200).json({ status: 200 });
  }

  throw new Error("Invalid report type");
}

export async function postNotebook(
  req: AuthRequest<null, { id: string }>,
  res: Response,
) {
  const context = getContextFromReq(req);
  const { id } = req.params;

  const notebook = await generateReportNotebook(context, id);

  res.status(200).json({
    status: 200,
    notebook,
  });
}
