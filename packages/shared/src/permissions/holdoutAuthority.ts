// Specific files, not the package barrels: this module is imported by both apps
// and a barrel round-trip risks a runtime cycle.
import { getEnabledHoldoutEnvironments, isHoldoutLive } from "../util/holdouts";
import type { HoldoutInterface } from "../validators/holdout";
import type { Permissions } from "./permissionsClass";

type HoldoutChange = {
  holdout: Pick<HoldoutInterface, "projects" | "environmentSettings">;
  orgEnvironmentIds: string[];
  updatedProjects?: string[];
  updatedEnvironments?: string[];
};

/** Run permission everywhere the Holdout serves, before and after the change. */
export function canRunHoldoutChange(
  permissions: Pick<Permissions, "canRunHoldout">,
  {
    holdout,
    orgEnvironmentIds,
    updatedProjects,
    updatedEnvironments = [],
  }: HoldoutChange,
): boolean {
  const served = new Set([
    ...getEnabledHoldoutEnvironments(holdout.environmentSettings),
    ...updatedEnvironments,
  ]);
  // A deleted environment serves nothing, so it can't be a reason to refuse.
  const environments = orgEnvironmentIds.filter((id) => served.has(id));
  if (environments.length === 0) return true;

  return [holdout.projects, updatedProjects].every(
    (projects) =>
      projects === undefined ||
      permissions.canRunHoldout({ projects }, environments),
  );
}

export function canChangeHoldoutServing(
  permissions: Pick<Permissions, "canRunHoldout">,
  {
    isRunning,
    ...change
  }: HoldoutChange & {
    holdout: { nextScheduledStatusUpdate?: unknown };
    isRunning: boolean;
  },
): boolean {
  return (
    !isHoldoutLive(change.holdout, isRunning) ||
    canRunHoldoutChange(permissions, change)
  );
}
