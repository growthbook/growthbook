import { z } from "zod";
import { FeatureDefinitionSDKPayload } from "back-end/src/services/features";
import { createApiRequestHandler } from "back-end/src/util/handler";
import {
  getPayloadParamsFromApiKey,
  getFeatureDefinitionsWithCache,
} from "back-end/src/controllers/features";

export const getSdkPayload = createApiRequestHandler({
  paramsSchema: z.object({ key: z.string() }),
  // TODO: fix this
  responseSchema: z.any(),
  summary: "Get a SDK payload",
  method: "get" as const,
  path: "/sdk-payload/:key",
  operationId: "getSdkPayload",
})(async (req): Promise<FeatureDefinitionSDKPayload & { status: number }> => {
  const { key } = req.params;

  if (!key) {
    throw new Error("Missing API key in request");
  }

  const params = await getPayloadParamsFromApiKey(key, req, req.context.org.id);

  // Remote evaluation keeps rules server-side, so only serve them to callers
  // who can read every project the connection serves.
  if (params.remoteEvalEnabled) {
    const { permissions, models } = req.context;
    // An all-projects connection also serves projects a global reader is denied
    const projects = params.projects.length
      ? params.projects
      : ["", ...(await models.projects.getAllIdsForOrg())];
    if (!projects.every((p) => permissions.canReadSingleProjectResource(p))) {
      permissions.throwPermissionError();
    }
  }

  const defs = await getFeatureDefinitionsWithCache({
    context: req.context,
    params,
  });

  return {
    status: 200,
    ...defs,
  };
});
