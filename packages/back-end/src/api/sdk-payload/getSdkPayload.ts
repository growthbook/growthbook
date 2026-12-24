import { z } from "zod";
import { filterProjectsByEnvironmentWithNull } from "shared/util";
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
    const { permissions, models, org } = req.context;
    // Scoped as the payload is built: null serves nothing, [] serves every project
    const served = filterProjectsByEnvironmentWithNull(
      params.projects,
      org.settings?.environments?.find((e) => e.id === params.environment),
      true,
    );
    if (served) {
      // Prerequisites can come from any project, and "every project" includes
      // ones a global reader is denied
      const projects =
        served.length && !params.includeReferencedPrerequisites
          ? served
          : ["", ...(await models.projects.getAllIdsForOrg())];
      if (!projects.every((p) => permissions.canReadSingleProjectResource(p))) {
        permissions.throwPermissionError();
      }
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
