import { listReportsValidator } from "shared/validators";
import { ExperimentSnapshotReportInterface } from "shared/types/report";
import {
  getReportsByExperimentId,
  getReportsByOrg,
} from "back-end/src/models/ReportModel";
import { getExperimentById } from "back-end/src/models/ExperimentModel";
import { findSnapshotPhasesByIds } from "back-end/src/models/ExperimentSnapshotModel";
import { resolveOwnerEmails } from "back-end/src/services/owner";
import {
  createApiRequestHandler,
  applyPagination,
} from "back-end/src/util/handler";
import { toReportApiInterface } from "./toReportApiInterface";

export const listReports = createApiRequestHandler(listReportsValidator)(async (
  req,
) => {
  let reports;
  if (req.query.experimentId) {
    // Gate by experiment read permission so an org-scoped key can't enumerate
    // reports for experiments in projects the caller can't access.
    const experiment = await getExperimentById(
      req.context,
      req.query.experimentId,
    );
    if (!experiment) {
      throw new Error("Could not find experiment with that id");
    }
    reports = await getReportsByExperimentId(
      req.context,
      req.query.experimentId,
    );
  } else {
    reports = await getReportsByOrg(req.context, "");
  }

  const { filtered, returnFields } = applyPagination(reports, req.query);

  // One projected read, so a report saved without a stored phase still lists
  // the phase GET reports for it.
  const phases = await findSnapshotPhasesByIds(
    req.context,
    filtered
      .filter((r) => r.type === "experiment-snapshot" && r.snapshot)
      .map((r) => (r as ExperimentSnapshotReportInterface).snapshot),
  );

  return {
    reports: await resolveOwnerEmails(
      await Promise.all(
        filtered.map((r) =>
          toReportApiInterface(
            req.context,
            r,
            r.type === "experiment-snapshot" && phases.has(r.snapshot)
              ? { phase: phases.get(r.snapshot) }
              : undefined,
          ),
        ),
      ),
      req.context,
    ),
    ...returnFields,
  };
});
