import type { Response } from "express";
import { filterEnvironmentsByFeature, namespacesToMap } from "shared/util";
import { REMOTE_GROUP_IDS_ATTRIBUTE } from "shared/constants";
import {
  ArchetypeAttributeValues,
  ArchetypeInterface,
} from "shared/types/archetype";
import { FeatureTestResult } from "shared/types/feature";
import { orgHasPremiumFeature } from "back-end/src/enterprise";
import { AuthRequest } from "back-end/src/types/AuthRequest";
import { ApiErrorResponse, PrivateApiErrorResponse } from "back-end/types/api";
import {
  getEnvironments,
  getContextFromReq,
} from "back-end/src/services/organizations";
import {
  createArchetype,
  deleteArchetypeById,
  getAllArchetypes,
  getArchetypeById,
  updateArchetypeById,
} from "back-end/src/models/ArchetypeModel";
import {
  auditDetailsCreate,
  auditDetailsDelete,
  auditDetailsUpdate,
} from "back-end/src/services/audit";
import {
  evaluateFeature,
  getSavedGroupMapForFeatureRevision,
} from "back-end/src/services/features";
import { getResolvableValues } from "back-end/src/services/resolvableValues";
import { getFeature } from "back-end/src/models/FeatureModel";
import { getAllPayloadExperiments } from "back-end/src/models/ExperimentModel";
import { getRevision } from "back-end/src/models/FeatureRevisionModel";
import { NotFoundError } from "back-end/src/util/errors";

type GetArchetypeResponse = {
  status: 200;
  archetype: ArchetypeInterface[];
};

export const getArchetype = async (
  req: AuthRequest,
  res: Response<GetArchetypeResponse>,
) => {
  const context = getContextFromReq(req);
  const { org, userId } = context;

  const archetype = (await getAllArchetypes(org.id, userId)).filter((arch) =>
    context.permissions.canReadMultiProjectResource(arch.projects),
  );

  return res.status(200).json({
    status: 200,
    archetype,
  });
};

type GetArchetypeAndEvalResponse = {
  status: 200;
  archetype: ArchetypeInterface[];
  featureResults:
    | { [key: string]: FeatureTestResult[] }
    | Record<string, never>;
};

export const getArchetypeAndEval = async (
  req: AuthRequest<
    null,
    { id: string; version: string },
    {
      scrubPrerequisites?: string;
      skipRulesWithPrerequisites?: string;
      project?: string;
      remoteGroupIds?: string;
    }
  >,
  res: Response<GetArchetypeAndEvalResponse | PrivateApiErrorResponse>,
) => {
  const context = getContextFromReq(req);
  const { org, userId } = context;
  const { id, version } = req.params;
  const {
    scrubPrerequisites: scrubPrerequisitesStr,
    skipRulesWithPrerequisites: skipRulesWithPrerequisitesStr,
    project,
    remoteGroupIds: remoteGroupIdsStr,
  } = req.query;
  // The remote groups the archetypes are in, which can't be looked up here
  const remoteGroupIds =
    typeof remoteGroupIdsStr === "string"
      ? remoteGroupIdsStr.split(",").filter(Boolean)
      : null;
  const feature = await getFeature(context, id);

  const scrubPrerequisites =
    scrubPrerequisitesStr === undefined
      ? undefined
      : ["1", "true"].includes(scrubPrerequisitesStr ?? "");
  const skipRulesWithPrerequisites =
    skipRulesWithPrerequisitesStr === undefined
      ? undefined
      : ["1", "true"].includes(skipRulesWithPrerequisitesStr ?? "");

  if (!orgHasPremiumFeature(org, "archetypes")) {
    return res.status(403).json({
      status: 403,
      message: "Organization does not have premium feature: sample users",
    });
  }

  if (!feature) {
    throw new NotFoundError("Feature not found");
  }

  const revision = await getRevision({
    context: context,
    organization: org.id,
    featureId: feature.id,
    feature,
    version: parseInt(version),
  });
  if (!revision) {
    throw new NotFoundError("Could not find feature revision");
  }

  const archetype = (await getAllArchetypes(org.id, userId, project)).filter(
    (arch) => context.permissions.canReadMultiProjectResource(arch.projects),
  );
  const featureResults: { [key: string]: FeatureTestResult[] } = {};

  if (archetype.length) {
    const experimentMap = await getAllPayloadExperiments(context);
    const groupMap = await getSavedGroupMapForFeatureRevision(
      context,
      feature,
      revision,
      experimentMap,
    );
    const allEnvironments = getEnvironments(org);
    const environments = filterEnvironmentsByFeature(allEnvironments, feature);
    const safeRolloutMap =
      await context.models.safeRollout.getAllPayloadSafeRollouts();
    const constants = await getResolvableValues(context);

    archetype.forEach((arch) => {
      try {
        const attributes = arch.attributes
          ? (JSON.parse(arch.attributes) as ArchetypeAttributeValues)
          : ({} as ArchetypeAttributeValues);
        if (remoteGroupIds) {
          attributes[REMOTE_GROUP_IDS_ATTRIBUTE] = remoteGroupIds;
        }
        const archEnvironments =
          arch.environments && arch.environments.length
            ? environments.filter((e) => arch.environments?.includes(e.id))
            : environments;
        const result = evaluateFeature({
          feature,
          attributes,
          environments: archEnvironments,
          experimentMap,
          groupMap,
          revision,
          scrubPrerequisites,
          skipRulesWithPrerequisites,
          safeRolloutMap,
          namespaces: namespacesToMap(org.settings?.namespaces),
          organization: org,
          constants,
        });

        if (!result) return;
        featureResults[arch.id] = result;
      } catch (e) {
        // not sure what we should do with a json error - should be impossible to get here.
      }
    });
  }

  return res.status(200).json({
    status: 200,
    archetype,
    featureResults,
  });
};

type CreateArchetypeRequest = AuthRequest<{
  name: string;
  description: string;
  owner: string;
  isPublic: boolean;
  attributes: string;
  projects?: string[];
  environments?: string[];
}>;

type CreateArchetypeResponse = {
  status: 200;
  archetype: ArchetypeInterface;
};

export const postArchetype = async (
  req: CreateArchetypeRequest,
  res: Response<CreateArchetypeResponse | PrivateApiErrorResponse>,
) => {
  const context = getContextFromReq(req);
  const { org, userId } = context;
  const { name, attributes, description, isPublic, projects, environments } =
    req.body;

  if (!orgHasPremiumFeature(org, "archetypes")) {
    return res.status(403).json({
      status: 403,
      message: "Organization does not have premium feature: sample users",
    });
  }

  if (!context.permissions.canCreateArchetype(req.body)) {
    context.permissions.throwPermissionError();
  }

  if (environments?.length) {
    const allEnvironments = org.settings?.environments || [];
    const invalid = environments.filter(
      (e) => !allEnvironments.some(({ id }) => e === id),
    );
    if (invalid.length) {
      throw new Error(
        `The following environments do not exist: ${invalid.join(", ")}`,
      );
    }
  }

  const archetype = await createArchetype({
    attributes,
    name,
    description,
    owner: userId,
    isPublic,
    organization: org.id,
    projects,
    environments,
  });

  await req.audit({
    event: "archetype.created",
    entity: {
      object: "archetype",
      id: archetype.id,
      name,
    },
    details: auditDetailsCreate(archetype),
  });

  return res.status(200).json({
    status: 200,
    archetype,
  });
};

type PutArchetypeRequest = AuthRequest<
  {
    name: string;
    description: string;
    owner: string;
    attributes: string;
    isPublic: boolean;
    projects?: string[];
    environments?: string[];
  },
  { id: string }
>;

type PutArchetypeResponse = {
  status: 200;
};

export const putArchetype = async (
  req: PutArchetypeRequest,
  res: Response<
    PutArchetypeResponse | ApiErrorResponse | PrivateApiErrorResponse
  >,
) => {
  const context = getContextFromReq(req);
  const { org } = context;
  const {
    name,
    description,
    isPublic,
    owner,
    attributes,
    projects,
    environments,
  } = req.body;
  const { id } = req.params;

  if (!id) {
    throw new Error("Must specify sample user id");
  }

  if (!orgHasPremiumFeature(org, "archetypes")) {
    return res.status(403).json({
      status: 403,
      message: "Organization does not have premium feature: sample users",
    });
  }

  if (environments?.length) {
    const allEnvironments = org.settings?.environments || [];
    const invalid = environments.filter(
      (e) => !allEnvironments.some(({ id }) => e === id),
    );
    if (invalid.length) {
      throw new Error(
        `The following environments do not exist: ${invalid.join(", ")}`,
      );
    }
  }

  const updates = {
    attributes,
    name,
    description,
    isPublic,
    owner,
    projects,
    environments,
  };

  const archetype = await getArchetypeById(id, org.id);

  if (!archetype) {
    throw new NotFoundError("Could not find archetype");
  }
  if (!context.permissions.canUpdateArchetype(archetype, updates)) {
    context.permissions.throwPermissionError();
  }

  const changes = await updateArchetypeById(id, org.id, updates);

  const updatedArchetype = { ...archetype, ...changes };

  await req.audit({
    event: "archetype.updated",
    entity: {
      object: "archetype",
      id: updatedArchetype.id,
      name: name,
    },
    details: auditDetailsUpdate(archetype, updatedArchetype),
  });

  return res.status(200).json({
    status: 200,
  });
};

type DeleteArchetypeRequest = AuthRequest<
  Record<string, never>,
  { id: string },
  Record<string, never>
>;

type DeleteArchetypeResponse =
  | {
      status: 200;
    }
  | {
      status: number;
      message: string;
    };

export const deleteArchetype = async (
  req: DeleteArchetypeRequest,
  res: Response<DeleteArchetypeResponse>,
) => {
  const { id } = req.params;
  const context = getContextFromReq(req);
  const { org } = context;

  const archetype = await getArchetypeById(id, org.id);

  if (
    !context.permissions.canDeleteArchetype({
      projects: archetype?.projects || [],
    })
  ) {
    context.permissions.throwPermissionError();
  }

  if (!archetype) {
    res.status(403).json({
      status: 404,
      message: "Sample user not found",
    });
    return;
  }

  if (archetype.organization !== org.id) {
    res.status(403).json({
      status: 403,
      message: "You do not have access to this sample user",
    });
    return;
  }

  await deleteArchetypeById(id, org.id);

  await req.audit({
    event: "archetype.deleted",
    entity: {
      object: "archetype",
      id: id,
      name: archetype.name,
    },
    details: auditDetailsDelete(archetype),
  });

  res.status(200).json({
    status: 200,
  });
};
