import type { Response } from "express";
import type { AuthRequest } from "back-end/src/types/AuthRequest";
import { getContextFromReq } from "back-end/src/services/organizations";
import { getExperimentById } from "back-end/src/models/ExperimentModel";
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

  const found = await getDimensionFindingsForSnapshot({
    context,
    snapshotId: req.params.snapshotId,
  });
  const findings = found?.experiment === experiment.id ? found : null;

  const latest = await getLatestDimensionFindingsStatus({
    context,
    experimentId: experiment.id,
    phase: findings?.phase ?? Math.max(experiment.phases.length - 1, 0),
    resolved: findings,
  });

  res.status(200).json({ status: 200, findings, latest });
}
