import { ExperimentInterfaceStringDates } from "shared/types/experiment";
import { canChangeHoldoutServing } from "shared/permissions";
import { HoldoutInterfaceStringDates } from "shared/validators";
import usePermissionsUtil from "@/hooks/usePermissionsUtils";
import { useEnvironments } from "@/services/features";

export const HOLDOUT_SERVING_BLOCKED_REASON =
  "You need permission to run experiments in this Holdout's environments to change it while it is running or scheduled.";

export default function useCanChangeHoldoutServing(
  experiment: Pick<ExperimentInterfaceStringDates, "status">,
  holdout?: HoldoutInterfaceStringDates,
) {
  const permissionsUtil = usePermissionsUtil();
  const environments = useEnvironments();

  return (updates?: {
    updatedProjects?: string[];
    updatedEnvironments?: string[];
  }): boolean =>
    !holdout ||
    canChangeHoldoutServing(permissionsUtil, {
      holdout,
      isRunning: experiment.status === "running",
      orgEnvironmentIds: environments.map((e) => e.id),
      ...updates,
    });
}
