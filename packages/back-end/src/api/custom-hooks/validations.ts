import { CustomHookEntityType } from "shared/validators";
import { ApiReqContext } from "back-end/types/api";
import { Context } from "back-end/src/models/BaseModel";
import { getExperimentById } from "back-end/src/models/ExperimentModel";
import { getFeature } from "back-end/src/models/FeatureModel";
import { IS_CLOUD } from "back-end/src/util/secrets";
import { BadRequestError } from "back-end/src/util/errors";

// Hook execution is disabled on Cloud (the isolated-vm sandbox is self-hosted
// only), so management routes are too — mirrors the internal controller.
export function assertCustomHooksAvailable(context: ApiReqContext): void {
  if (IS_CLOUD) {
    throw new BadRequestError(
      "Custom hooks are not available on GrowthBook Cloud",
    );
  }
  if (!context.hasPremiumFeature("custom-hooks")) {
    context.throwPlanDoesNotAllowError(
      "Custom hooks require an enterprise plan",
    );
  }
}

// A test takes the same authority as managing a hook of that scope.
export async function assertCanTestCustomHook(
  context: Context,
  entityType: CustomHookEntityType | undefined,
  entityId: string | undefined,
): Promise<void> {
  const { permissions } = context;
  let allowed: boolean;
  if (entityType === "feature" && entityId) {
    const feature = await getFeature(context, entityId);
    allowed = !!feature && permissions.canManageFeatureCustomHooks(feature);
  } else if (entityType === "experiment" && entityId) {
    const experiment = await getExperimentById(context, entityId);
    allowed =
      !!experiment && permissions.canManageExperimentCustomHooks(experiment);
  } else {
    allowed = permissions.canCreateCustomHook({ projects: [] });
  }
  if (!allowed) permissions.throwPermissionError();
}
