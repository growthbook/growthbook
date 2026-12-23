import type { Response } from "express";
import { MAX_DIMENSION_FINDING_ROWS } from "shared/enterprise";
import type { AuthRequest } from "back-end/src/types/AuthRequest";
import { getContextFromReq } from "back-end/src/services/organizations";
import { getExperimentById } from "back-end/src/models/ExperimentModel";
import { getSnapshotSummaryById } from "back-end/src/models/ExperimentSnapshotModel";
import {
  DimensionFindingsStatus,
  getDimensionFindingsForSnapshot,
  getLatestDimensionFindingsStatus,
  ResolvedDimensionFindings,
} from "back-end/src/enterprise/services/dimensionFindingsRead";

type DimensionFindingsResponse = {
  status: 200;
  findings: ResolvedDimensionFindings | null;
  latest: DimensionFindingsStatus | null;
};

export async function getDimensionFindings(
  req: AuthRequest<null, { id: string; snapshotId: string }>,
  res: Response<DimensionFindingsResponse>,
) {
  const context = getContextFromReq(req);

  const experiment = await getExperimentById(context, req.params.id);
  if (!experiment) {
    context.throwNotFoundError("Experiment not found");
    return;
  }

  if (!context.hasPremiumFeature("dimension-findings")) {
    res.status(200).json({ status: 200, findings: null, latest: null });
    return;
  }

  // The snapshot's own lists, which are expanded: the experiment's may name a
  // metric group, and every metric reached through one would rank as "other"
  // and be cut by the row limit.
  const snapshot = await getSnapshotSummaryById(context, req.params.snapshotId);
  const forThisExperiment = snapshot?.experiment === experiment.id;

  const found = await getDimensionFindingsForSnapshot({
    context,
    snapshotId: req.params.snapshotId,
    metricRoles: forThisExperiment ? snapshot.settings : undefined,
    limit: MAX_DIMENSION_FINDING_ROWS,
  });
  const findings = found?.experiment === experiment.id ? found : null;

  const phase = findings?.phase ?? (forThisExperiment ? snapshot.phase : null);

  const latest =
    phase === null
      ? null
      : await getLatestDimensionFindingsStatus({
          context,
          experimentId: experiment.id,
          phase,
          resolved: findings,
        });

  res.status(200).json({ status: 200, findings, latest });
}
