import { isEqual } from "lodash";
import type { ExperimentInterface } from "shared/types/experiment";
import type { ExperimentSnapshotInterface } from "shared/types/experiment-snapshot";
import type { ReqContext } from "back-end/types/request";
import { CasConflictError } from "back-end/src/models/BaseModel";
import {
  getExperimentById,
  updateExperiment,
} from "back-end/src/models/ExperimentModel";
import { validateExperimentChange } from "back-end/src/services/experimentChanges/changeExperimentStatus";
import { updateExperimentBanditSettings } from "back-end/src/services/experiments";

export async function applyBanditSnapshot({
  context,
  experiment,
  snapshot,
  reweight,
  isScheduled = false,
}: {
  context: ReqContext;
  experiment: ExperimentInterface;
  snapshot: ExperimentSnapshotInterface;
  reweight?: boolean;
  isScheduled?: boolean;
}) {
  // The refresh itself updates dateUpdated before the weights are ready.
  const current = await getExperimentById(context, experiment.id);
  const phase = current?.phases[snapshot.phase];
  if (
    !current ||
    !phase ||
    snapshot.phase !== current.phases.length - 1 ||
    current.type !== "multi-armed-bandit" ||
    current.banditStage !== experiment.banditStage ||
    current.status !== experiment.status ||
    current.archived !== experiment.archived ||
    current.project !== experiment.project ||
    current.datasource !== experiment.datasource ||
    current.goalMetrics?.[0] !== experiment.goalMetrics?.[0] ||
    !isEqual(current.variations, experiment.variations) ||
    !isEqual(phase, experiment.phases[snapshot.phase])
  ) {
    throw new CasConflictError();
  }

  const changes = updateExperimentBanditSettings({
    experiment: current,
    snapshot,
    reweight,
    isScheduled,
  });
  const update = { context, experiment: current, changes };
  if (!isScheduled) await validateExperimentChange(update);
  await updateExperiment(update);
}
