import {
  experimentsReferencingSavedGroups,
  featuresReferencingSavedGroups,
  isRemoteGroupSupportedAttribute,
  targetingReferencesSavedGroup,
  contextualBanditTargetingServes,
  interleavingTargetingServes,
} from "shared/util";
import { forEachSavedGroupIdInCondition } from "shared/sdk-versioning";
import type { FeatureInterface } from "shared/types/feature";
import type { ExperimentInterface } from "shared/types/experiment";
import type { ExperimentQaOverrideInterface } from "shared/types/experiment-qa-override";
import type {
  GroupMap,
  SavedGroupWithoutValues,
} from "shared/types/saved-group";
import type {
  ContextualBanditInterface,
  InterleavingInterface,
} from "shared/validators";
import type { SDKPayloadKey } from "back-end/types/sdk-payload";
import { ReqContext } from "back-end/types/request";
import {
  getAllExperiments,
  getAllPayloadExperiments,
  getPayloadKeys,
  getPayloadKeysForAllEnvs,
} from "back-end/src/models/ExperimentModel";
import { ApiReqContext } from "back-end/types/api";
import { getAllFeaturesForGraph } from "back-end/src/models/FeatureModel";
import {
  BadRequestError,
  PlanDoesNotAllowError,
} from "back-end/src/util/errors";
import { IS_CLOUD, UPLOAD_METHOD } from "back-end/src/util/secrets";
import {
  getBackendFeatureValue,
  getTrustedOrgAttributes,
} from "back-end/src/services/growthbook";
import {
  getAffectedSDKPayloadKeys,
  getContextualBanditVisualPayloadKeys,
} from "back-end/src/util/features";
import {
  getSavedGroupIdsForFeatureDefinitions,
  getSavedGroupIdsInTargeting,
  loadSavedGroupsWithNested,
  TargetingSource,
} from "back-end/src/util/featureDefinitionReferences.util";
import { getEnvironmentIdsFromOrg } from "back-end/src/util/organization.util";
import { getInterleavingPayloadKeys } from "back-end/src/util/interleavings";
import {
  EventReach,
  getDependentEntities,
  dependentsReach,
  refreshThenReport,
} from "back-end/src/events/relatedEntities";
import { trackPendingEmit } from "back-end/src/events/bulkPublishCorrelation";
import { queueSDKPayloadRefresh } from "./features";
import { getContextForAgendaJobByOrgObject } from "./organizations";

/**
 * What a change to one saved group can alter in SDK payloads: the features and
 * experiments (and interleavings) whose targeting names it, directly or through
 * condition groups that name it. `holdoutAffected` is set when a holdout's
 * targeting names it.
 */
export function findSavedGroupDependents({
  groupId,
  savedGroups,
  features,
  experiments,
  holdoutExperiments,
  bandits,
  interleavings,
  qaOverrides = [],
}: {
  groupId: string;
  savedGroups: Pick<SavedGroupWithoutValues, "id" | "condition">[];
  features: FeatureInterface[];
  experiments: Iterable<ExperimentInterface>;
  holdoutExperiments: ExperimentInterface[];
  bandits: ContextualBanditInterface[];
  interleavings: InterleavingInterface[];
  qaOverrides?: Pick<ExperimentQaOverrideInterface, "filters">[];
}) {
  // The group plus every condition group that reaches it.
  const reaching = new Set([groupId]);
  const namedBy = new Map<string, string[]>();
  for (const group of savedGroups) {
    if (!group.condition) continue;
    try {
      forEachSavedGroupIdInCondition(JSON.parse(group.condition), (id) => {
        namedBy.set(id, [...(namedBy.get(id) ?? []), group.id]);
      });
    } catch {
      // Malformed conditions name nothing the payload can resolve.
    }
  }
  const queue = [groupId];
  while (queue.length) {
    for (const parent of namedBy.get(queue.shift() as string) ?? []) {
      if (reaching.has(parent)) continue;
      reaching.add(parent);
      queue.push(parent);
    }
  }
  const names = (
    sources: Parameters<typeof getSavedGroupIdsForFeatureDefinitions>[0],
  ) =>
    getSavedGroupIdsForFeatureDefinitions(sources).some((id) =>
      reaching.has(id),
    );

  const namedBandits = bandits.filter((bandit) =>
    names({ features: [], bandits: [bandit] }),
  );
  const banditIds = new Set(namedBandits.map((bandit) => bandit.id));
  const uses = (feature: FeatureInterface) =>
    names({ features: [feature] }) ||
    (feature.rules ?? []).some(
      (rule) =>
        rule?.type === "contextual-bandit-ref" &&
        banditIds.has(rule.contextualBanditId),
    );
  return {
    bandits: namedBandits,
    features: features.filter(uses),
    uses,
    experiments: [...experiments].filter((experiment) =>
      names({ features: [], experiments: [experiment] }),
    ),
    holdoutAffected: holdoutExperiments.some((experiment) =>
      names({ features: [], experiments: [experiment] }),
    ),
    interleavings: interleavings.filter((interleaving) =>
      names({ features: [], interleavings: [interleaving] }),
    ),
    qaAffected: qaOverrides.some((override) =>
      names({ features: [], qaOverrides: [override.filters] }),
    ),
  };
}

// The payloads a change to `groupId` can alter, or null when only an
// org-wide refresh is known to be safe.
export async function getSavedGroupPayloadKeys(
  context: ReqContext,
  groupId: string,
): Promise<SDKPayloadKey[] | null> {
  return (await getSavedGroupReach(context, groupId))?.payloadKeys ?? null;
}

async function getSavedGroupReach(
  context: ReqContext,
  groupId: string,
): Promise<{
  payloadKeys: SDKPayloadKey[];
  reach: EventReach;
} | null> {
  const [
    savedGroups,
    features,
    experimentMap,
    holdoutExperiments,
    bandits,
    interleavings,
    qaOverrides,
  ] = await Promise.all([
    context.models.savedGroups.getAllWithoutValues(),
    getAllFeaturesForGraph(context, {}),
    getAllPayloadExperiments(context),
    getAllExperiments(context, { type: "holdout" }),
    context.models.contextualBandits.getAll(),
    context.models.interleavings.getAllPayloadInterleavings(),
    context.models.experimentQaOverrides.getAllForPayload(),
  ]);
  const dependents = findSavedGroupDependents({
    groupId,
    savedGroups,
    features,
    experiments: experimentMap.values(),
    holdoutExperiments,
    bandits,
    interleavings,
    qaOverrides,
  });
  // A QA override can reach any connection in its environment.
  if (dependents.holdoutAffected || dependents.qaAffected) return null;

  const allProjectIds = await context.getAllProjectIds();
  const featuresById = new Map(features.map((f) => [f.id, f]));
  const environments = getEnvironmentIdsFromOrg(context.org);
  const otherPayloadKeys = [
    ...getInterleavingPayloadKeys(dependents.interleavings, environments),
    ...dependents.bandits
      .filter((bandit) => bandit.hasVisualChangesets)
      .flatMap((bandit) =>
        getContextualBanditVisualPayloadKeys(bandit, environments),
      ),
  ];
  const payloadKeys = [
    ...otherPayloadKeys,
    ...getAffectedSDKPayloadKeys(
      dependents.features,
      environments,
      undefined,
      allProjectIds,
    ),
    ...dependents.experiments.flatMap((experiment) =>
      getPayloadKeys(
        context,
        experiment,
        (experiment.linkedFeatures ?? [])
          .map((id) => featuresById.get(id))
          .filter((f): f is FeatureInterface => !!f),
        allProjectIds,
      ),
    ),
  ];
  const relatedEntities = getDependentEntities(
    dependents,
    { environments, projectIds: allProjectIds },
    featuresById,
  );
  return {
    payloadKeys,
    reach: dependentsReach(relatedEntities, otherPayloadKeys, environments),
  };
}

// Reference checks read ids and conditions, never the ID lists, and only for
// the groups the targeting names and the groups those reach.
export async function getSavedGroupsForValidation(
  context: ReqContext | ApiReqContext,
  targets: TargetingSource[],
): Promise<GroupMap> {
  const groups = await loadSavedGroupsWithNested(
    getSavedGroupIdsInTargeting(targets),
    (ids) => context.models.savedGroups.getAllWithoutValues(ids),
  );
  return new Map(groups.map((group) => [group.id, group]));
}

// `onReach` gets what the change reaches once the scan is done.
export async function savedGroupUpdated(
  baseContext: ReqContext | ApiReqContext,
  groupId?: string,
  {
    projectsChanged = false,
    onReach,
  }: {
    projectsChanged?: boolean;
    onReach?: (reach: EventReach) => Promise<unknown>;
  } = {},
) {
  const work = refreshThenReport(
    baseContext.org,
    () => refreshSavedGroupPayloads(baseContext, groupId, projectsChanged),
    onReach,
  );
  trackPendingEmit(baseContext, work);
  await work;
}

async function refreshSavedGroupPayloads(
  baseContext: ReqContext | ApiReqContext,
  groupId: string | undefined,
  projectsChanged: boolean,
): Promise<EventReach | null> {
  // This is a background job, so create a new context with full read permissions
  const context = getContextForAgendaJobByOrgObject(baseContext.org);
  // Carry the bulk publisher's refresh buffer across the context boundary so a
  // buffered commit's saved-group side effects don't escape it.
  context.sdkPayloadRefreshBuffer = baseContext.sdkPayloadRefreshBuffer;
  const auditContext = { event: "updated", model: "savedgroup" } as const;

  // A project change, a holdout reference or a failed scan refreshes every
  // payload.
  if (groupId && !projectsChanged) {
    let scoped: Awaited<ReturnType<typeof getSavedGroupReach>> = null;
    try {
      scoped = await getSavedGroupReach(context, groupId);
    } catch (e) {
      context.logger.warn(e, "Scoping a saved group refresh failed");
    }
    if (scoped) {
      if (scoped.payloadKeys.length) {
        queueSDKPayloadRefresh({
          context,
          payloadKeys: scoped.payloadKeys,
          auditContext,
        });
      }
      return scoped.reach;
    }
  }

  queueSDKPayloadRefresh({
    context,
    payloadKeys: getPayloadKeysForAllEnvs(context, [""]),
    treatEmptyProjectAsGlobal: true,
    auditContext,
  });
  return null;
}

export type SavedGroupReferences = {
  features: { id: string; name: string; project?: string }[];
  experiments: {
    id: string;
    name: string;
    project?: string;
    projects?: string[];
  }[];
  contextualBandits: { id: string; name: string; project?: string }[];
  interleavings: { id: string; name: string; project?: string }[];
  savedGroups: { id: string; groupName: string; projects?: string[] }[];
};

/**
 * Returns features, experiments, and saved groups that reference the given
 * saved group. Includes one level of saved-group chaining (saved groups whose
 * condition string directly contains the target's ID, plus any
 * features/experiments that reference those).
 *
 * Returns null if the target saved group does not exist.
 */
export async function loadSavedGroupReferences(
  context: ReqContext | ApiReqContext,
  savedGroupId: string,
): Promise<SavedGroupReferences | null> {
  const allSavedGroups = await context.models.savedGroups.getAllWithoutValues();
  const targetGroup = allSavedGroups.find((sg) => sg.id === savedGroupId);
  if (!targetGroup) return null;

  const savedGroupsReferencingTarget = allSavedGroups.filter(
    (sg) => sg.id !== savedGroupId && sg.condition?.includes(savedGroupId),
  );

  const savedGroupsToCheck = [targetGroup, ...savedGroupsReferencingTarget];

  const environments = context.org.settings?.environments || [];

  // The lean loader: the reference scan reads only rules/env settings, and
  // this loader honors the bulk publisher's feature scan overlay so the scan
  // can evaluate a release's proposed end-state.
  const [
    allFeatures,
    allExperiments,
    holdoutExperiments,
    allBandits,
    allInterleavings,
    allQaOverrides,
  ] = await Promise.all([
    getAllFeaturesForGraph(context, {}),
    getAllExperiments(context, {}),
    // Left out of the default experiment query; a holdout's phase targeting
    // is served on every feature it holds out.
    getAllExperiments(context, { type: "holdout" }),
    context.models.contextualBandits.getAll(),
    context.models.interleavings.getAll(),
    context.models.experimentQaOverrides.getAllForPayload(),
  ]);

  const featureRefMap = featuresReferencingSavedGroups({
    savedGroups: savedGroupsToCheck,
    features: allFeatures,
    environments,
  });

  const experimentRefMap = experimentsReferencingSavedGroups({
    savedGroups: savedGroupsToCheck,
    experiments: [...allExperiments, ...holdoutExperiments],
  });

  const featuresSet = new Map<
    string,
    { id: string; name: string; project?: string }
  >();
  const experimentsSet = new Map<
    string,
    { id: string; name: string; project?: string; projects?: string[] }
  >();

  for (const sg of savedGroupsToCheck) {
    for (const f of featureRefMap[sg.id] ?? []) {
      featuresSet.set(f.id, { id: f.id, name: f.id, project: f.project });
    }
    for (const e of experimentRefMap[sg.id] ?? []) {
      experimentsSet.set(e.id, {
        id: e.id,
        name: e.name,
        project: (e as { project?: string }).project,
        projects: (e as { projects?: string[] }).projects,
      });
    }
  }

  const groupIds = savedGroupsToCheck.map((sg) => sg.id);
  for (const override of allQaOverrides) {
    if (
      !groupIds.some((id) =>
        targetingReferencesSavedGroup(override.filters, id),
      )
    ) {
      continue;
    }
    const e = allExperiments.find((exp) => exp.id === override.experiment);
    if (e) {
      experimentsSet.set(e.id, { id: e.id, name: e.name, project: e.project });
    }
  }
  const contextualBandits = allBandits
    .filter(
      (cb) =>
        contextualBanditTargetingServes(cb) &&
        groupIds.some((id) => targetingReferencesSavedGroup(cb, id)),
    )
    .map((cb) => ({ id: cb.id, name: cb.name, project: cb.project }));
  const interleavings = allInterleavings
    .filter(
      (il) =>
        interleavingTargetingServes(il) &&
        groupIds.some((id) => targetingReferencesSavedGroup(il, id)),
    )
    .map((il) => ({ id: il.id, name: il.name, project: il.project }));

  return {
    features: Array.from(featuresSet.values()),
    experiments: Array.from(experimentsSet.values()),
    contextualBandits,
    interleavings,
    savedGroups: savedGroupsReferencingTarget.map((sg) => ({
      id: sg.id,
      groupName: sg.groupName,
      projects: sg.projects,
    })),
  };
}

export function totalSavedGroupReferences(refs: SavedGroupReferences): number {
  return (
    refs.features.length +
    refs.experiments.length +
    refs.contextualBandits.length +
    refs.interleavings.length +
    refs.savedGroups.length
  );
}

// Block deleting a still-referenced saved group. A dangling group id silently
// flips live targeting — `$inGroup` on a missing group never matches, and
// `$notInGroup` always matches — so this is a reference-integrity guard, not an
// approval gate: it applies regardless of archived state or REST bypass. Scans
// org-wide (a reference in an unreadable project still breaks). Matches the copy
// style of assertConstantArchivable.
export async function assertSavedGroupDeletable(
  context: ReqContext | ApiReqContext,
  savedGroupId: string,
): Promise<void> {
  const scanContext = getContextForAgendaJobByOrgObject(context.org);
  const refs = await loadSavedGroupReferences(scanContext, savedGroupId);
  if (!refs || totalSavedGroupReferences(refs) === 0) return;
  const parts: string[] = [];
  if (refs.features.length) parts.push(`${refs.features.length} feature(s)`);
  if (refs.experiments.length) {
    parts.push(`${refs.experiments.length} experiment(s)`);
  }
  if (refs.contextualBandits.length) {
    parts.push(`${refs.contextualBandits.length} contextual bandit(s)`);
  }
  if (refs.interleavings.length) {
    parts.push(`${refs.interleavings.length} interleaving experiment(s)`);
  }
  if (refs.savedGroups.length) {
    parts.push(`${refs.savedGroups.length} other Saved Group(s)`);
  }
  throw new BadRequestError(
    `Cannot delete Saved Group: it is still referenced by ${parts.join(
      ", ",
    )}. Remove these references first.`,
  );
}

/** The flag only applies on Cloud; self-hosted is gated by the license alone. */
export function isRemoteSavedGroupsEnabled(
  org: ReqContext["org"] | ApiReqContext["org"],
): boolean {
  if (!IS_CLOUD) return true;
  return getBackendFeatureValue(
    "remote-saved-groups",
    false,
    getTrustedOrgAttributes(org),
  );
}

export function assertRemoteSavedGroupsEnabled(
  org: ReqContext["org"] | ApiReqContext["org"],
): void {
  if (!isRemoteSavedGroupsEnabled(org)) {
    throw new BadRequestError(
      "Remote Saved Groups are not enabled for this organization",
    );
  }
}

/**
 * Creating and changing Remote Groups needs an Enterprise plan. Existing groups
 * keep working without it: loaders, downloads, deleting uploads and archiving.
 */
export function assertRemoteSavedGroupsLicensed(
  context: Pick<ReqContext | ApiReqContext, "hasPremiumFeature">,
): void {
  if (!context.hasPremiumFeature("large-saved-groups")) {
    throw new PlanDoesNotAllowError(
      "Remote Saved Groups require an Enterprise plan",
    );
  }
}

/** Remote groups' files go straight from the client to storage, by signed URL. */
export function assertRemoteSavedGroupStorage(): void {
  if (UPLOAD_METHOD === "local") {
    throw new BadRequestError(
      "Remote Saved Groups need S3 or Google Cloud Storage for uploads",
    );
  }
}

/**
 * A remote group needs one of the organization's string or number attributes.
 * Checked here, not in a request validator, because it depends on the
 * organization's attributes.
 */
export function assertRemoteSavedGroupAttribute(
  org: ReqContext["org"] | ApiReqContext["org"],
  attributeKey: string | undefined,
): void {
  if (!attributeKey) {
    throw new BadRequestError("Remote Saved Groups must have an attributeKey");
  }
  const attribute = org.settings?.attributeSchema?.find(
    (a) => a.property === attributeKey,
  );
  if (!attribute) {
    throw new BadRequestError("Unknown attributeKey");
  }
  if (!isRemoteGroupSupportedAttribute(attribute)) {
    throw new BadRequestError(
      "Remote Saved Groups can only use string or number attributes",
    );
  }
}
