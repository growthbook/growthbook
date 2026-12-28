import { ExperimentInterfaceStringDates } from "shared/types/experiment";
import { getEnabledHoldoutEnvironments, isHoldoutLive } from "shared/util";
import { HoldoutInterfaceStringDates } from "shared/validators";
import usePermissionsUtil from "@/hooks/usePermissionsUtils";
import { useEnvironments } from "@/services/features";

export default function useCanChangeHoldoutServing(
  experiment: Pick<ExperimentInterfaceStringDates, "status">,
  holdout?: HoldoutInterfaceStringDates,
): boolean {
  const permissionsUtil = usePermissionsUtil();
  const environments = useEnvironments();
  if (!holdout) return false;
  if (
    !permissionsUtil.canUpdateHoldout(holdout, { projects: holdout.projects })
  ) {
    return false;
  }
  if (!isHoldoutLive(holdout, experiment.status === "running")) return true;

  const servedEnvironments = getEnabledHoldoutEnvironments(
    holdout.environmentSettings,
    environments.map((e) => e.id),
  );
  return (
    servedEnvironments.length === 0 ||
    permissionsUtil.canRunHoldout(holdout, servedEnvironments)
  );
}
