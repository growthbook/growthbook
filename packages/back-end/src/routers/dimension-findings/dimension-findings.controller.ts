import type { Response } from "express";
import { MAX_DIMENSION_FINDING_ROWS } from "shared/enterprise";
import type { AuthRequest } from "back-end/src/types/AuthRequest";
import { getContextFromReq } from "back-end/src/services/organizations";
import { getExperimentById } from "back-end/src/models/ExperimentModel";
import { getSnapshotExperimentAndPhaseById } from "back-end/src/models/ExperimentSnapshotModel";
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

  const found = await getDimensionFindingsForSnapshot({
    context,
    snapshotId: req.params.snapshotId,
    metricRoles: {
      goalMetrics: experiment.goalMetrics,
      guardrailMetrics: experiment.guardrailMetrics,
    },
    limit: MAX_DIMENSION_FINDING_ROWS,
  });
  const findings = found?.experiment === experiment.id ? found : null;

  const snapshot = findings
    ? null
    : await getSnapshotExperimentAndPhaseById(context, req.params.snapshotId);
  const phase =
    findings?.phase ??
    (snapshot?.experiment === experiment.id ? snapshot.phase : null);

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
