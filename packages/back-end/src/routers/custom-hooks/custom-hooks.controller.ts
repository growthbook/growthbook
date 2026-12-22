import type { Response } from "express";
import { CreateProps, UpdateProps } from "shared/types/base-model";
import { CustomHookEntityType, CustomHookInterface } from "shared/validators";
import { AuthRequest } from "back-end/src/types/AuthRequest";
import { getContextFromReq } from "back-end/src/services/organizations";
import { IS_CLOUD } from "back-end/src/util/secrets";
import {
  featureHookTestContext,
  runCustomHookTest,
} from "back-end/src/enterprise/sandbox/sandbox-eval";
import type { FeatureHookContext } from "back-end/src/enterprise/sandbox/featureHookContext";
import { getFeature } from "back-end/src/models/FeatureModel";
import { getRevision } from "back-end/src/models/FeatureRevisionModel";
import { NotFoundError } from "back-end/src/util/errors";
import { revertCustomHookToVersion } from "back-end/src/services/customHookHistory";
import { getExperimentById } from "back-end/src/models/ExperimentModel";

export const getCustomHooks = async (
  req: AuthRequest,
  res: Response<{
    status: 200;
    customHooks: CustomHookInterface[];
    deletedProjects: string[];
  }>,
) => {
  const context = getContextFromReq(req);

  // Cloud or non-enterprise gets an empty list
  if (IS_CLOUD || !context.hasPremiumFeature("custom-hooks")) {
    res.status(200).json({
      status: 200,
      customHooks: [],
      deletedProjects: [],
    });
    return;
  }

  const customHooks = await context.models.customHooks.getAll();

  // Unfiltered, so the UI can tell deleted Projects from ones the viewer can't read
  const projectIds = new Set(await context.getAllProjectIds());
  const deletedProjects = [
    ...new Set(customHooks.flatMap((h) => h.projects)),
  ].filter((id) => !projectIds.has(id));

  res.status(200).json({
    status: 200,
    customHooks,
    deletedProjects,
  });
};

export const createCustomHook = async (
  req: AuthRequest<CreateProps<CustomHookInterface>>,
  res: Response<{
    status: 200;
    customHook: CustomHookInterface;
  }>,
) => {
  const context = getContextFromReq(req);

  // Cloud or non-enterprise gets an error
  if (IS_CLOUD || !context.hasPremiumFeature("custom-hooks")) {
    throw new Error("Not allowed");
  }

  const data = { ...req.body };
  // Entity-scoped hooks derive scope from the target resource; keep projects empty.
  if (data.entityType && data.entityId) {
    data.projects = [];
  }

  const customHook = await context.models.customHooks.create(data);

  res.status(200).json({
    status: 200,
    customHook,
  });
};

export const updateCustomHook = async (
  req: AuthRequest<UpdateProps<CustomHookInterface>, { id: string }>,
  res: Response<{
    status: 200;
    customHook: CustomHookInterface;
  }>,
) => {
  const context = getContextFromReq(req);

  // Cloud or non-enterprise gets an error
  if (IS_CLOUD || !context.hasPremiumFeature("custom-hooks")) {
    throw new Error("Not allowed");
  }

  const customHook = await context.models.customHooks.updateById(
    req.params.id,
    req.body,
  );

  res.status(200).json({
    status: 200,
    customHook,
  });
};

export const deleteCustomHook = async (
  req: AuthRequest<null, { id: string }>,
  res: Response<{
    status: 200;
  }>,
) => {
  const context = getContextFromReq(req);

  // Cloud or non-enterprise gets an error
  if (IS_CLOUD || !context.hasPremiumFeature("custom-hooks")) {
    throw new Error("Not allowed");
  }

  await context.models.customHooks.deleteById(req.params.id);

  res.status(200).json({
    status: 200,
  });
};

export const revertCustomHook = async (
  req: AuthRequest<{ auditId: string }, { id: string }>,
  res: Response<{
    status: 200;
    customHook: CustomHookInterface;
  }>,
) => {
  const context = getContextFromReq(req);

  if (IS_CLOUD || !context.hasPremiumFeature("custom-hooks")) {
    throw new Error("Not allowed");
  }

  const customHook = await revertCustomHookToVersion(
    context,
    req.params.id,
    req.body.auditId,
  );

  res.status(200).json({
    status: 200,
    customHook,
  });
};

export const testCustomHook = async (
  req: AuthRequest<
    {
      functionBody: string;
      functionArgs: Record<string, unknown>;
      originalFunctionArgs?: Record<string, unknown>;
      entityType?: CustomHookEntityType;
      entityId?: string;
    },
    null
  >,
  res: Response<{
    status: 200;
    success: boolean;
    returnVal?: string;
    error?: string;
    warnings?: string[];
    log?: string;
    suppressed?: { error?: string; warnings?: string[] };
  }>,
) => {
  const context = getContextFromReq(req);

  // Cloud or non-enterprise gets an error
  // They should never even see the front-end page, so this is just a sanity check
  if (IS_CLOUD || !context.hasPremiumFeature("custom-hooks")) {
    throw new Error("Not allowed");
  }

  const { entityType, entityId } = req.body;
  if (entityType === "feature" && entityId) {
    // Feature-scoped test: authorize against the target feature
    const feature = await getFeature(context, entityId);
    if (!feature || !context.permissions.canManageFeatureCustomHooks(feature)) {
      context.permissions.throwPermissionError();
    }
  } else if (entityType === "experiment" && entityId) {
    const experiment = await getExperimentById(context, entityId);
    if (
      !experiment ||
      !context.permissions.canManageExperimentCustomHooks(experiment)
    ) {
      context.permissions.throwPermissionError();
    }
  } else if (!context.permissions.canCreateCustomHook({ projects: [] })) {
    context.permissions.throwPermissionError();
  }

  const { functionBody, functionArgs, originalFunctionArgs } = req.body;
  const result = await runCustomHookTest(
    functionBody,
    functionArgs,
    originalFunctionArgs,
  );

  res.status(200).json({
    status: 200,
    ...result,
  });
};

export const getFeatureHookContext = async (
  req: AuthRequest<null, { featureId: string }, { version?: string }>,
  res: Response<{ status: 200; context: FeatureHookContext }>,
) => {
  const context = getContextFromReq(req);

  if (IS_CLOUD || !context.hasPremiumFeature("custom-hooks")) {
    throw new Error("Not allowed");
  }

  const feature = await getFeature(context, req.params.featureId);
  if (!feature) throw new NotFoundError("Feature Flag not found");
  if (
    !context.permissions.canManageFeatureCustomHooks(feature) &&
    !context.permissions.canCreateCustomHook({ projects: [] })
  ) {
    context.permissions.throwPermissionError();
  }

  const version = req.query.version ? parseInt(req.query.version) : null;
  const revision =
    version === null
      ? null
      : await getRevision({
          context,
          organization: context.org.id,
          featureId: feature.id,
          feature,
          version,
        });
  if (version !== null && !revision) {
    throw new NotFoundError("Revision not found");
  }

  res.status(200).json({
    status: 200,
    context: await featureHookTestContext(context, feature, revision),
  });
};
