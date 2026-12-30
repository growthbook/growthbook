import {
  getRuleAttributeScopeProjectIds,
  getConfigBackingPatch,
  getConfigBackingKey,
  normalizeTargetingInUpdates,
  rulesEqualIgnoringScopeEncoding,
} from "shared/util";
import { isEqual } from "lodash";
import {
  assertTargetingDestination,
  withStagedTargeting,
} from "shared/permissions";
import { updateFeatureV2Validator } from "shared/validators";
import { FeatureInterface, FeatureRule } from "shared/types/feature";
import { FeatureRevisionInterface } from "shared/types/feature-revision";
import { assertStorableFeatureValue } from "back-end/src/util/storableFeatureValue";
import { assertFeatureMoveDependentsGuard } from "back-end/src/services/moveDependentsGuard";
import { createApiRequestHandler } from "back-end/src/util/handler";
import type { BypassedGate } from "back-end/src/revisions/publishGates";
import { BadRequestError } from "back-end/src/util/errors";
import {
  resolveOwnerEmail,
  resolveOwnerToUserId,
} from "back-end/src/services/owner";
import {
  getFeature,
  createAndPublishRevision,
} from "back-end/src/models/FeatureModel";
import {
  getExperimentMapForFeature,
  addLinkedFeatureToExperiment,
} from "back-end/src/models/ExperimentModel";
import {
  addIdsToFlatRules,
  assertFeatureValuesValid,
  assertHoldoutValueValid,
  getApiFeatureObjV2,
  getFeatureDefinitionLookups,
  inheritStoredRolloutSeeds,
} from "back-end/src/services/features";
import { assertConfigBackedFeatureValuesValid } from "back-end/src/services/configValidation";
import {
  getArchiveFootprint,
  getEnabledEnvironments,
} from "back-end/src/util/features";
import { isArchiveTransition } from "back-end/src/revisions/archiveTransition";
import { addTagsDiff } from "back-end/src/models/TagModel";
import { auditDetailsUpdate } from "back-end/src/services/audit";
import { getRevision } from "back-end/src/models/FeatureRevisionModel";
import { getEnvironmentIdsFromOrg } from "back-end/src/services/organizations";
import { shouldValidateCustomFieldsOnUpdate } from "back-end/src/util/custom-fields";
import { parseApiJsonSchema } from "back-end/src/util/feature-json-schema";
import { logger } from "back-end/src/util/logger";
import {
  dispatchFeatureRevisionEvent,
  getPublishedRevisionForEvents,
} from "back-end/src/services/featureRevisionEvents";
import { assertValidPrerequisiteParents } from "back-end/src/services/prerequisiteParents";
import { holdFeatureUpdate } from "back-end/src/services/confirmations";
import { validateEnvKeys } from "./postFeature";
import {
  assertValidFeatureRules,
  validateCustomFields,
  validateRuleAttributes,
} from "./validations";
import {
  canBypassReviewChecks,
  canUseRestApiBypassSetting,
} from "./reviewBypass";
import {
  assertConfigSchemaCompat,
  assertValidHoldout,
  assertValidProjectId,
  assertValidProjectIds,
  assertUniqueRuleIds,
  assertValidRuleConfigKeys,
  assertValidBaseConfig,
  assertValidDefaultValueConfig,
  assertNoRawConfigExtends,
  composeConfigBacking,
  extractRevisionMetadata,
  mapV2ApiRuleToFeatureRule,
} from "./v2Shared";

export const updateFeatureV2 = createApiRequestHandler(
  updateFeatureV2Validator,
)(async (req) => {
  const feature = await getFeature(req.context, req.params.id);
  if (!feature) {
    throw new Error(`Feature id '${req.params.id}' not found.`);
  }

  // Snapshot the audit pre-image NOW: the revision publish flow below
  // (createAndPublishRevision → publishRevision → applyRevisionChanges)
  // mutates feature rule objects in place — revisionChanges.rules shares
  // references with feature.rules — so the live object is post-state by
  // audit time and the diff would only show dateUpdated.
  // See https://github.com/growthbook/growthbook/issues/6421
  const featureBeforeUpdate = JSON.parse(
    JSON.stringify(feature),
  ) as FeatureInterface;

  const {
    owner: ownerInput,
    archived,
    description,
    project,
    targetingAllProjects,
    targetingProjects,
    tags,
    customFields,
  } = req.body;
  const owner = await resolveOwnerToUserId(ownerInput, req.context);

  const effectiveProject =
    typeof project === "undefined" ? feature.project : project;

  const orgEnvs = getEnvironmentIdsFromOrg(req.context.org);

  // Authoring gate. Landing authority is checked below, per part of the body
  // that reaches the payload — a publisher alone may land someone else's draft,
  // not write new content through this endpoint.
  if (!req.context.permissions.canEditFeatureDrafts(feature)) {
    req.context.permissions.throwPermissionError();
  }
  if (
    req.context.org.settings?.requireProjectForFeatures &&
    feature.project &&
    (effectiveProject ?? "") === ""
  ) {
    throw new Error("Must specify a project");
  }

  if (project != null) {
    if (
      !req.context.permissions.canEditFeatureDrafts({ project }) ||
      !req.context.permissions.canPublishFeature(
        feature,
        Array.from(getEnabledEnvironments(feature, orgEnvs)),
      ) ||
      !req.context.permissions.canPublishFeature(
        { project },
        Array.from(getEnabledEnvironments(feature, orgEnvs)),
      )
    ) {
      req.context.permissions.throwPermissionError();
    }
  }

  await assertValidProjectId(project, req.context);
  assertTargetingDestination({
    permissions: req.context.permissions,
    existing: feature,
    proposed: withStagedTargeting(feature, {
      project,
      targetingAllProjects,
      targetingProjects,
    }),
    optedOut: await req.context.getTargetingOptOutProjectIds(),
  });
  await assertValidProjectIds(targetingProjects, req.context);

  const projectChanged = project !== undefined && project !== feature.project;
  const customFieldsChanged = shouldValidateCustomFieldsOnUpdate({
    existingCustomFieldValues: feature.customFields,
    updatedCustomFieldValues: customFields,
  });

  if (projectChanged || customFieldsChanged) {
    await validateCustomFields(
      customFields ?? feature.customFields,
      req.context,
      effectiveProject,
      // A project change must re-validate all values against the new
      // project's fields, so only grandfather unchanged values in place
      projectChanged ? undefined : feature.customFields,
    );
  }

  if (req.body.environments != null) {
    validateEnvKeys(orgEnvs, Object.keys(req.body.environments ?? {}));
  }

  const jsonSchema =
    feature.valueType !== "boolean" && (req.body.jsonSchema ?? null) !== null
      ? parseApiJsonSchema(
          req.organization,
          req.body.jsonSchema,
          feature.valueType,
        )
      : null;

  // Validate values against the EFFECTIVE schema — the inbound `jsonSchema` when
  // one is sent, else the flag's current schema — so a request that relaxes or
  // tightens the schema is judged against the schema it's also setting.
  const effectiveFeature = {
    ...feature,
    ...(jsonSchema !== null ? { jsonSchema } : {}),
  };

  let defaultValue: string | undefined;
  if (req.body.defaultValue != null) {
    // Enforce the schema unless explicitly skipped.
    defaultValue = assertStorableFeatureValue(
      req.context.canSkipSchemaValidationFor("feature")
        ? { ...effectiveFeature, jsonSchema: undefined }
        : effectiveFeature,
      req.body.defaultValue,
      "Default value",
    );
  }

  // The backing config is fixed at creation — reject any attempt to change it
  // (a no-op resend of the same value is allowed). Matches the UI, which only
  // sets baseConfig when the feature is created.
  if (
    req.body.baseConfig !== undefined &&
    (req.body.baseConfig ?? null) !== (feature.baseConfig ?? null)
  ) {
    throw new BadRequestError(
      `The backing Config cannot be changed after creation (existing: ${
        feature.baseConfig ? `"${feature.baseConfig}"` : "none"
      }, provided: ${
        req.body.baseConfig ? `"${req.body.baseConfig}"` : "none"
      }).`,
    );
  }

  // Config backing via dedicated fields. `baseConfig` (Config mode) and
  // `defaultValueConfig` (the default's optional descendant extension) are set
  // through fields, never a raw `@config:` in the value.
  const effectiveBaseConfig =
    req.body.baseConfig !== undefined
      ? (req.body.baseConfig ?? null)
      : (feature.baseConfig ?? null);
  if (req.body.defaultValue != null) {
    assertNoRawConfigExtends(req.body.defaultValue, "defaultValue");
  }
  await assertValidBaseConfig(
    req.context,
    effectiveBaseConfig,
    feature.valueType,
    effectiveProject,
  );
  await assertValidDefaultValueConfig(
    req.context,
    effectiveBaseConfig,
    req.body.defaultValueConfig,
    effectiveProject,
  );

  // Recompose the stored default when its value or its extension changes: a
  // `defaultValueConfig` descendant becomes the value's own `$extends`; a bare
  // `baseConfig` leaves it a pure patch the compiler resolves. Editing only the
  // value keeps the existing extension; editing only the extension re-points the
  // existing patch.
  const dvcProvided = req.body.defaultValueConfig !== undefined;
  let storedDefault: string | undefined;
  if (defaultValue != null || dvcProvided) {
    const patch = getConfigBackingPatch(defaultValue ?? feature.defaultValue);
    const dvc = dvcProvided
      ? (req.body.defaultValueConfig ?? null)
      : getConfigBackingKey(feature.defaultValue);
    storedDefault =
      dvc !== null ? composeConfigBacking(dvc, patch, "Default value") : patch;
  }

  const prerequisites =
    req.body.prerequisites != null
      ? req.body.prerequisites?.map((p) => ({
          id: p,
          condition: `{"value": true}`,
        }))
      : null;

  if (req.body.holdout !== undefined || req.body.project !== undefined) {
    await assertValidHoldout(
      req.body.holdout !== undefined ? req.body.holdout : feature.holdout,
      req.context,
      req.body.project ?? feature.project,
    );
  }
  assertHoldoutValueValid(req.context, effectiveFeature, req.body.holdout);

  // Block a config-backed default value coexisting with an enabled JSON schema
  // (either inbound or already on the flag), using the effective post-update
  // values.
  assertConfigSchemaCompat({
    jsonSchemaEnabled: (jsonSchema ?? feature.jsonSchema)?.enabled,
    baseConfig: effectiveBaseConfig,
  });

  let inboundFlatRules: FeatureRule[] | null = null;
  if (req.body.rules != null) {
    // Opt-in registered-attribute check on each replacement rule before any
    // DB writes. `mapV2ApiRuleToFeatureRule` doesn't validate, so we cover
    // flat v2 rules explicitly here (env-rules go through `fromApiEnvSettings…`).
    for (const rule of req.body.rules) {
      const existingRule = rule.id
        ? feature.rules?.find((r) => r.id === rule.id)
        : undefined;
      validateRuleAttributes(
        rule as Parameters<typeof validateRuleAttributes>[0],
        req.context,
        // Validate against the post-update targeting state so a single PUT
        // can't narrow targeting while keeping out-of-scope rules, narrowed
        // further to the projects the rule itself targets.
        getRuleAttributeScopeProjectIds(
          {
            project: req.body.project ?? feature.project,
            targetingAllProjects:
              req.body.targetingAllProjects ?? feature.targetingAllProjects,
            targetingProjects:
              req.body.targetingProjects ?? feature.targetingProjects,
          },
          undefined,
          rule,
        ) ?? undefined,
        existingRule && {
          rule: existingRule,
          scopeProjects: getRuleAttributeScopeProjectIds(
            feature,
            undefined,
            existingRule,
          ),
        },
      );
    }
    inboundFlatRules = req.body.rules.map((rule) =>
      mapV2ApiRuleToFeatureRule(rule, feature),
    );
    assertUniqueRuleIds(inboundFlatRules);
    await assertValidFeatureRules(
      req.context,
      inboundFlatRules,
      feature.rules ?? [],
    );
    // Request-supplied config keys must exist, be live, and belong to the
    // default config's family — same gate as the revision rule endpoints.
    await assertValidRuleConfigKeys(
      req.context,
      req.body.rules.flatMap((rule) => [
        "config" in rule ? (rule as { config?: string | null }).config : null,
        ...(rule.type === "experiment-ref"
          ? rule.variations.map((v) => v.config)
          : []),
      ]),
      defaultValue ?? feature.defaultValue,
      effectiveBaseConfig,
      effectiveProject,
    );
    // Inherit stored seed/hashVersion first so the backfill can't re-bucket a legacy rollout.
    inheritStoredRolloutSeeds(inboundFlatRules, feature.rules ?? []);
    addIdsToFlatRules(inboundFlatRules, feature.id);
    // `mapV2ApiRuleToFeatureRule` doesn't validate values; enforce the schema
    // here (against the effective schema, opt-out via ?skipSchemaValidation).
    assertFeatureValuesValid(
      req.context,
      {
        ...effectiveFeature,
        defaultValue: storedDefault ?? feature.defaultValue,
      },
      { rules: inboundFlatRules },
      jsonSchema === null ? feature : undefined,
    );
  }

  // Config-backed values (default + rules) validate against the backing config's
  // schema + invariants, using the effective post-update baseConfig.
  await assertConfigBackedFeatureValuesValid(
    req.context,
    { valueType: feature.valueType, baseConfig: effectiveBaseConfig },
    {
      defaultValue: storedDefault ?? feature.defaultValue,
      rules: inboundFlatRules ?? feature.rules,
    },
  );

  const changedEnvEnabled: Record<string, boolean> = {};
  if (req.body.environments) {
    for (const [env, s] of Object.entries(req.body.environments)) {
      if (
        typeof s.enabled === "boolean" &&
        s.enabled !== feature.environmentSettings?.[env]?.enabled
      ) {
        changedEnvEnabled[env] = s.enabled;
      }
    }
  }

  let updates: Partial<FeatureInterface> = {
    ...(ownerInput !== undefined ? { owner: owner ?? "" } : {}),
    ...(archived != null ? { archived } : {}),
    ...(description != null ? { description } : {}),
    ...(project != null ? { project } : {}),
    ...(targetingAllProjects != null ? { targetingAllProjects } : {}),
    ...(targetingProjects != null ? { targetingProjects } : {}),
    ...(tags != null ? { tags } : {}),
    ...(storedDefault !== undefined ? { defaultValue: storedDefault } : {}),
    ...(req.body.baseConfig !== undefined
      ? { baseConfig: req.body.baseConfig ?? null }
      : {}),
    ...(prerequisites != null ? { prerequisites } : {}),
    ...(jsonSchema != null ? { jsonSchema } : {}),
    ...(customFields != null ? { customFields } : {}),
  };
  normalizeTargetingInUpdates(updates, feature);

  // Archiving takes the flag out of service, so it is delete-class wherever it
  // lands — the same rule the archive endpoints and the revision publish path
  // apply. Unarchiving returns it to service and stays an ordinary publish.
  const archiving = isArchiveTransition({
    proposed: updates.archived ?? undefined,
    current: feature.archived,
  });
  if (
    archiving &&
    !req.context.permissions.canDeleteFeature(
      { project: effectiveProject },
      getArchiveFootprint(feature, req.context.org),
    )
  ) {
    req.context.permissions.throwPermissionError();
  }

  if (
    updates.defaultValue != null ||
    updates.project != null ||
    // Archiving is delete-class INSTEAD of publish-class, not as well as — the gate
    // above is the whole check. A re-send of the state the flag already has isn't a
    // transition either way, so it must not fall through and 403 a no-op.
    (updates.archived != null &&
      !archiving &&
      (updates.archived ?? false) !== (feature.archived ?? false)) ||
    inboundFlatRules != null
  ) {
    if (
      !req.context.permissions.canPublishFeature(
        { project: effectiveProject },
        Array.from(getEnabledEnvironments({ ...feature, ...updates }, orgEnvs)),
      )
    ) {
      req.context.permissions.throwPermissionError();
    }
  }

  // JWT-backed REST calls should behave like dashboard actions: the org-level
  // REST bypass setting only applies to API keys/PATs.
  const canBypass = canBypassReviewChecks(req, feature);

  const newTagsForDiff = updates.tags;

  const { metadata: metadataChanges, remaining: updatesAfterMetadata } =
    extractRevisionMetadata(updates);
  updates = updatesAfterMetadata;

  await assertValidPrerequisiteParents(
    req.context,
    {
      ...feature,
      rules: inboundFlatRules ?? feature.rules,
      prerequisites: updates.prerequisites ?? feature.prerequisites,
    },
    feature,
  );

  const newPrerequisites = updates.prerequisites ?? null;
  if (newPrerequisites !== null) {
    delete updates.prerequisites;
  }

  const newArchived =
    updates.archived !== undefined && updates.archived !== feature.archived
      ? updates.archived
      : null;
  if (newArchived !== null) {
    delete updates.archived;
  }

  const holdoutFieldProvided = "holdout" in req.body;
  const newHoldout = holdoutFieldProvided
    ? (req.body.holdout ?? null)
    : undefined;
  const hasHoldoutChange =
    holdoutFieldProvided &&
    !isEqual(newHoldout ?? null, feature.holdout ?? null);

  const defaultValueChanged =
    updates.defaultValue !== undefined &&
    updates.defaultValue !== feature.defaultValue;
  const rulesChanged =
    inboundFlatRules !== null &&
    !rulesEqualIgnoringScopeEncoding(inboundFlatRules, feature.rules ?? []);
  const hasRuleChanges = defaultValueChanged || rulesChanged;
  const hasEnvEnabledChanges = Object.keys(changedEnvEnabled).length > 0;
  const hasMetadataChanges = Object.keys(metadataChanges).length > 0;
  const hasPrereqChanges = newPrerequisites !== null;
  const hasArchivedChange = newArchived !== null;
  // Set when this request lands a live revision; dispatched after the commit.
  // Gates this request stepped over, named in the response like every other publish
  // surface — without it a caller cannot tell a publish that needed no approval from
  // one that bypassed a live requirement.
  const bypassedGates: BypassedGate[] = [];

  const hasRevisionChanges =
    hasEnvEnabledChanges ||
    hasRuleChanges ||
    hasMetadataChanges ||
    hasPrereqChanges ||
    hasArchivedChange ||
    hasHoldoutChange;

  // The landing inside createAndPublishRevision is this handler's only write
  // to the feature document. A second write would not refuse to land over a
  // newer revision and could put this request's value back over a rival's.
  let updatedFeature: FeatureInterface = feature;

  if (hasRevisionChanges) {
    if (hasMetadataChanges) {
      await assertFeatureMoveDependentsGuard(
        req.context,
        feature,
        metadataChanges,
      );
    }
    // `canBypass` ORs the two sources, so it cannot name which one applied.
    // Ask the org setting directly; the permission is what remains.
    const approvalGate: BypassedGate = {
      type: "approval-required",
      outcome: "bypassed",
      via: canUseRestApiBypassSetting(req)
        ? "restApiBypassesReviews"
        : "bypassApprovalPermission",
    };
    const revisionChanges: Partial<FeatureRevisionInterface> = {
      ...(hasEnvEnabledChanges
        ? { environmentsEnabled: changedEnvEnabled }
        : {}),
      ...(hasRuleChanges || hasEnvEnabledChanges
        ? {
            rules: inboundFlatRules ?? feature.rules ?? [],
            ...(updates.defaultValue !== undefined
              ? { defaultValue: updates.defaultValue }
              : {}),
          }
        : {}),
      ...(hasMetadataChanges ? { metadata: metadataChanges } : {}),
      ...(hasPrereqChanges ? { prerequisites: newPrerequisites } : {}),
      ...(hasArchivedChange ? { archived: newArchived } : {}),
      ...(hasHoldoutChange ? { holdout: newHoldout ?? null } : {}),
    };

    const {
      revision,
      updatedFeature: updatedFeatureFromRevision,
      bypassedApproval,
    } = await createAndPublishRevision({
      context: req.context,
      feature,
      user: req.eventAudit,
      org: req.organization,
      changes: revisionChanges,
      comment: req.body.comment ?? "Created via REST API",
      canBypassApprovalChecks: canBypass,
      beforeLanding: ({ bypassesApproval }) =>
        holdFeatureUpdate(
          req.context,
          feature,
          {
            archived: newArchived,
            envEnabled: changedEnvEnabled,
            defaultValue: defaultValueChanged,
            rules: rulesChanged,
            metadata: Object.keys(metadataChanges),
            prerequisites: hasPrereqChanges,
            holdout: hasHoldoutChange,
          },
          bypassesApproval ? [approvalGate] : [],
        ),
    });

    updatedFeature = updatedFeatureFromRevision;

    // See updateFeature: this path lands a live revision, so it owes the same
    // `revision.published` webhook the dedicated publish endpoints emit.

    // Immediately after the revision commits, not at the end of the handler — see
    // updateFeature. Best-effort: a failed notification must not fail a committed write.
    try {
      await dispatchFeatureRevisionEvent(
        req.context,
        updatedFeature,
        await getPublishedRevisionForEvents(
          req.context,
          updatedFeature,
          revision,
        ),
        "revision.published",
        {},
      );
    } catch (e) {
      logger.error(
        e,
        `Failed to dispatch revision.published for feature ${feature.id}`,
      );
    }
    if (bypassedApproval) bypassedGates.push(approvalGate);

    // Ensure linkedFeatures is set on any experiments referenced by the
    // newly-live rules. Fire-and-forget; clearPendingFeatureDraftsForRevision
    // (inside publishRevision) already handles pendingFeatureDrafts cleanup.
    if (inboundFlatRules) {
      for (const rule of inboundFlatRules) {
        if (rule.type === "experiment-ref" || rule.type === "experiment") {
          addLinkedFeatureToExperiment(
            req.context,
            (rule as { experimentId: string }).experimentId,
            feature.id,
          ).catch(() => {
            // best-effort
          });
        }
      }
    }
  }

  await addTagsDiff(
    req.context.org.id,
    feature.tags || [],
    newTagsForDiff || [],
  );

  await req.audit({
    event: "feature.update",
    entity: {
      object: "feature",
      id: feature.id,
    },
    details: auditDetailsUpdate(featureBeforeUpdate, updatedFeature),
  });

  const experimentMap = await getExperimentMapForFeature(
    req.context,
    feature.id,
  );
  const revision = await getRevision({
    context: req.context,
    organization: updatedFeature.organization,
    featureId: updatedFeature.id,
    feature: updatedFeature,
    version: updatedFeature.version,
  });
  const { groupMap, safeRolloutMap } = await getFeatureDefinitionLookups(
    req.context,
    { features: [updatedFeature], experiments: experimentMap.values() },
  );
  return {
    feature: await resolveOwnerEmail(
      getApiFeatureObjV2({
        feature: updatedFeature,
        organization: req.organization,
        groupMap,
        experimentMap,
        revision,
        safeRolloutMap,
      }),
      req.context,
    ),
    ...(bypassedGates.length ? { bypassedGates } : {}),
  };
});
