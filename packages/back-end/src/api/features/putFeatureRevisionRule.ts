import isEqual from "lodash/isEqual";
import {
  getRuleAttributeScopeProjectIds,
  ruleAppliesToEnv,
  isScheduledRule,
} from "shared/util";
import {
  RevisionRampCreateAction,
  RevisionRampUpdateAction,
  ExperimentRefRule,
  RolloutRule,
  ForceRule,
  SafeRolloutRule,
  FeatureRule,
  RulePatchInput,
  putFeatureRevisionRuleValidator,
} from "shared/validators";
import { RevisionChanges } from "shared/types/feature-revision";
import { ruleAttributeProjectMatch } from "back-end/src/services/attributes";
import { updateRuleAtEnvIndex } from "back-end/src/util/revisionRuleOps";
import {
  addIdsToFlatRules,
  assertFeatureValuesValid,
  toApiRevision,
} from "back-end/src/services/features";
import { recordRevisionUpdate } from "back-end/src/services/featureRevisionEvents";
import { BadRequestError, NotFoundError } from "back-end/src/util/errors";
import { createApiRequestHandler } from "back-end/src/util/handler";
import { getFeature } from "back-end/src/models/FeatureModel";
import {
  getRevision,
  updateRevision,
} from "back-end/src/models/FeatureRevisionModel";
import {
  assertValidEnvironment,
  discardIfJustCreated,
  isDraftStatus,
  normalizeInlineRampSchedule,
  buildScheduleRampAction,
  validateRuleAttributes,
  assertValidRevisionRulePrerequisites,
  validatePrerequisiteConditions,
  validateRuleReferences,
  resolveOrCreateRevision,
  collectRampPlanPatches,
  rampPatchEntries,
  stagedFeature,
  validateRampPlanPatches,
  withTemplatePlan,
  withStagedSchema,
} from "./validations";
import {
  assertCanUseRuleScheduling,
  assertValidExperimentRefRule,
  experimentRefChanged,
} from "./v2Shared";

export function applyPatch(
  existing: FeatureRule,
  patch: RulePatchInput,
): FeatureRule {
  const type = existing.type;

  if (patch.type !== undefined && patch.type !== type) {
    throw new BadRequestError(
      `Rule type cannot be changed (existing: "${type}", provided: "${patch.type}"). ` +
        "Delete this rule and add a new one to change its type.",
    );
  }

  // `null` explicitly clears scheduleRules/scheduleType; `undefined` leaves
  // them unchanged.
  const commonUpdates = {
    ...(patch.description !== undefined && { description: patch.description }),
    ...(patch.enabled !== undefined && { enabled: patch.enabled }),
    ...(patch.condition !== undefined && { condition: patch.condition }),
    ...(patch.savedGroups !== undefined && { savedGroups: patch.savedGroups }),
    ...(patch.prerequisites !== undefined && {
      prerequisites: patch.prerequisites,
    }),
    ...(patch.scheduleRules !== undefined && {
      scheduleRules: patch.scheduleRules ?? undefined,
    }),
    ...(patch.scheduleType !== undefined && {
      scheduleType: patch.scheduleType ?? undefined,
    }),
  };

  if (type === "experiment-ref") {
    if (
      patch.value !== undefined ||
      patch.coverage !== undefined ||
      patch.controlValue !== undefined
    ) {
      throw new BadRequestError(
        "value, coverage, and controlValue cannot be set on an experiment-ref rule",
      );
    }
    const updated: ExperimentRefRule = {
      ...(existing as ExperimentRefRule),
      ...commonUpdates,
      ...(patch.experimentId !== undefined && {
        experimentId: patch.experimentId,
      }),
      ...(patch.variations !== undefined && { variations: patch.variations }),
      ...(patch.sparse !== undefined && { sparse: patch.sparse }),
    };
    return updated;
  }

  if (type === "safe-rollout") {
    if (patch.value !== undefined || patch.coverage !== undefined) {
      throw new BadRequestError(
        "value and coverage cannot be set on a safe-rollout rule",
      );
    }
    if (patch.experimentId !== undefined || patch.variations !== undefined) {
      throw new BadRequestError(
        "experimentId and variations cannot be set on a safe-rollout rule",
      );
    }
    const updated: SafeRolloutRule = {
      ...(existing as SafeRolloutRule),
      ...commonUpdates,
      ...(patch.controlValue !== undefined && {
        controlValue: patch.controlValue,
      }),
      ...(patch.variationValue !== undefined && {
        variationValue: patch.variationValue,
      }),
      ...(patch.hashAttribute !== undefined && {
        hashAttribute: patch.hashAttribute,
      }),
    };
    return updated;
  }

  // Force / rollout: apply patch then re-infer type from effective coverage.
  if (type === "force" || type === "rollout") {
    if (patch.experimentId !== undefined || patch.variations !== undefined) {
      throw new BadRequestError(
        "experimentId and variations cannot be set on a force/rollout rule",
      );
    }
    if (
      patch.controlValue !== undefined ||
      patch.variationValue !== undefined
    ) {
      throw new BadRequestError(
        "controlValue and variationValue cannot be set on a force/rollout rule",
      );
    }

    // A force rule has no coverage, so only the patch can make it a rollout;
    // anything stored on one is ignored. Unset coverage means 100%.
    const effectiveCoverage =
      patch.coverage ??
      (type === "rollout" ? (existing as RolloutRule).coverage : null) ??
      1;
    const effectiveHashAttr =
      patch.hashAttribute ?? (existing as RolloutRule).hashAttribute;
    const effectiveValue =
      patch.value ?? (existing as ForceRule | RolloutRule).value;

    // coverage < 1 → rollout (requires hashAttribute); else → force.
    const isRollout = effectiveCoverage < 1;

    if (isRollout) {
      if (!effectiveHashAttr) {
        throw new BadRequestError(
          "hashAttribute is required for rollout rules (coverage < 100%)",
        );
      }
      const updated: RolloutRule = {
        ...(existing as RolloutRule),
        ...commonUpdates,
        type: "rollout",
        value: effectiveValue ?? "",
        coverage: effectiveCoverage,
        hashAttribute: effectiveHashAttr,
        ...(patch.fallbackAttribute !== undefined && {
          fallbackAttribute: patch.fallbackAttribute,
        }),
        ...(patch.seed !== undefined && { seed: patch.seed }),
        ...(patch.hashVersion !== undefined && {
          hashVersion: patch.hashVersion,
        }),
        ...(patch.sparse !== undefined && { sparse: patch.sparse }),
      };
      return updated;
    } else {
      const updated: ForceRule = {
        ...(existing as ForceRule),
        ...commonUpdates,
        type: "force",
        value: effectiveValue ?? "",
        ...(effectiveHashAttr !== undefined && {
          hashAttribute: effectiveHashAttr,
        }),
        ...(patch.seed !== undefined && { seed: patch.seed }),
        ...(patch.sparse !== undefined && { sparse: patch.sparse }),
      };
      delete (updated as { coverage?: number }).coverage;
      return updated;
    }
  }

  throw new BadRequestError(`Unknown rule type: ${type}`);
}

export const putFeatureRevisionRule = createApiRequestHandler(
  putFeatureRevisionRuleValidator,
)(async (req) => {
  const feature = await getFeature(req.context, req.params.id);
  if (!feature) throw new NotFoundError("Could not find feature");

  if (!req.context.permissions.canEditFeatureDrafts(feature)) {
    req.context.permissions.throwPermissionError();
  }

  const { environment, schedule } = req.body;
  assertValidEnvironment(req.context, environment);
  const inlineRampSchedule = req.body.rampSchedule;
  const patch = req.body.rule;
  const staged = await stagedFeature(req.context, feature, req.params.version);
  await validateRampPlanPatches(
    req.context,
    rampPatchEntries(
      collectRampPlanPatches(
        await withTemplatePlan(req.context, inlineRampSchedule),
      ),
      staged,
      {
        ...(staged.rules ?? []).find((r) => r.id === req.params.ruleId),
        ...patch,
        id: req.params.ruleId,
        environments: [environment],
      },
    ),
  );

  const { revision, created } = await resolveOrCreateRevision(
    req.context,
    req.organization.id,
    feature,
    req.params.version,
    { title: req.body.revisionTitle, comment: req.body.revisionComment },
  );

  try {
    if (!isDraftStatus(revision.status)) {
      throw new BadRequestError(
        `Cannot edit a revision with status "${revision.status}"`,
      );
    }

    // Locate the target rule by (env, id) against the flat v2 array. We use
    // the env-projected slice so that the mental model "rule X in env Y"
    // still applies even though storage is flat.
    const flatRules: FeatureRule[] = revision.rules ?? [];
    const envProjected = flatRules.filter((r) =>
      ruleAppliesToEnv(r, environment),
    );
    const idx = envProjected.findIndex((r) => r.id === req.params.ruleId);
    if (idx === -1) {
      throw new NotFoundError(
        `Rule "${req.params.ruleId}" not found in environment "${environment}"`,
      );
    }

    const oldRule = envProjected[idx];

    // Once a safe rollout is running, block edits to fields that would
    // corrupt the running experiment.
    if (oldRule.type === "safe-rollout") {
      const safeRollout = await req.context.models.safeRollout.getById(
        oldRule.safeRolloutId,
      );
      if (safeRollout?.startedAt !== undefined) {
        const immutableFieldChanges: string[] = [];
        if (
          patch.controlValue !== undefined &&
          !isEqual(patch.controlValue, oldRule.controlValue)
        ) {
          immutableFieldChanges.push("controlValue");
        }
        if (
          patch.variationValue !== undefined &&
          !isEqual(patch.variationValue, oldRule.variationValue)
        ) {
          immutableFieldChanges.push("variationValue");
        }
        if (
          patch.hashAttribute !== undefined &&
          !isEqual(patch.hashAttribute, oldRule.hashAttribute)
        ) {
          immutableFieldChanges.push("hashAttribute");
        }
        if (patch.seed !== undefined && !isEqual(patch.seed, oldRule.seed)) {
          immutableFieldChanges.push("seed");
        }
        if (immutableFieldChanges.length > 0) {
          throw new BadRequestError(
            `Cannot update the following fields after a Safe Rollout has started: ${immutableFieldChanges.join(", ")}`,
          );
        }
      }
    }

    // Block creating a new schedule if the rule already has a live one.
    // A pending create on this revision will be replaced further below.
    const wantsNewSchedule =
      Boolean(inlineRampSchedule) ||
      (!inlineRampSchedule &&
        (Boolean(schedule?.startDate) || Boolean(schedule?.endDate)));
    let liveSchedulesForRule: Awaited<
      ReturnType<typeof req.context.models.rampSchedules.findByTargetRule>
    > = [];
    if (wantsNewSchedule) {
      liveSchedulesForRule =
        await req.context.models.rampSchedules.findByTargetRule(
          req.params.ruleId,
          environment,
        );
    }
    // Only newly introduced scheduling is plan-gated; an already-scheduled
    // rule can be edited or cleared on any plan.
    if (!isScheduledRule(oldRule) && liveSchedulesForRule.length === 0) {
      assertCanUseRuleScheduling(req.context, {
        schedule,
        scheduleRules: patch.scheduleRules,
        rampSchedule: inlineRampSchedule,
      });
    }
    const updatedRule = applyPatch(oldRule, patch);
    if (
      updatedRule.type === "experiment-ref" &&
      experimentRefChanged(updatedRule, oldRule)
    ) {
      await assertValidExperimentRefRule(req.context, updatedRule);
    }

    // A coverage patch can convert a force rule to a rollout, which arrives
    // seedless. Existing rollouts already carry a seed and are left untouched.
    addIdsToFlatRules([updatedRule as FeatureRule], feature.id);

    // Enforce the feature's JSON schema on the patched rule values (no-op for
    // config-backed values). Opt out with ?skipSchemaValidation=true.
    assertFeatureValuesValid(
      req.context,
      withStagedSchema(feature, revision),
      { rules: [updatedRule as FeatureRule] },
      { rules: [oldRule] },
    );

    // Only validate fields in the patch, so edits don't break on stale refs
    // elsewhere in the rule (e.g. since-deleted saved groups).
    if (patch.prerequisites !== undefined) {
      validatePrerequisiteConditions(updatedRule.prerequisites ?? []);
    }
    // Attribute registration check: only validate the fields the caller
    // actually patched.
    const changedAttributes: Parameters<typeof validateRuleAttributes>[0] = {};
    if (patch.condition !== undefined) {
      changedAttributes.condition = patch.condition;
    }
    if (patch.hashAttribute !== undefined) {
      changedAttributes.hashAttribute = patch.hashAttribute;
    }
    if (patch.fallbackAttribute !== undefined) {
      changedAttributes.fallbackAttribute = patch.fallbackAttribute;
    }
    if (Object.keys(changedAttributes).length > 0) {
      validateRuleAttributes(
        changedAttributes,
        req.context,
        getRuleAttributeScopeProjectIds(
          feature,
          revision.metadata,
          updatedRule,
          ruleAttributeProjectMatch(req.context),
        ) ?? undefined,
      );
    }
    if (patch.condition !== undefined || patch.savedGroups !== undefined) {
      await validateRuleReferences(
        {
          condition:
            patch.condition !== undefined ? updatedRule.condition : undefined,
          savedGroups:
            patch.savedGroups !== undefined ? updatedRule.savedGroups : [],
        },
        req.context,
      );
    }

    // Fold the updated rule back into the flat array, preserving scope.
    const { rules: newRules } = updateRuleAtEnvIndex(
      flatRules,
      environment,
      idx,
      () => updatedRule,
    );

    const changes: RevisionChanges = { rules: newRules };
    await assertValidRevisionRulePrerequisites(req.context, feature, revision, {
      before: flatRules,
      after: newRules,
    });

    // Priority: rampSchedule > schedule shorthand (legacy: scheduleRules).
    let resolvedRampAction = inlineRampSchedule
      ? await normalizeInlineRampSchedule(
          req.context,
          inlineRampSchedule,
          updatedRule.id,
          feature,
          {
            previousMonitoringConfig: liveSchedulesForRule[0]?.monitoringConfig,
            rule: updatedRule,
            updatesLiveSchedule: liveSchedulesForRule.length > 0,
          },
        )
      : undefined;
    if (!resolvedRampAction && (schedule?.startDate || schedule?.endDate)) {
      const hasLegacySchedule =
        oldRule.scheduleType === "schedule" ||
        (oldRule.scheduleRules?.some((r) => r.timestamp) &&
          oldRule.scheduleType !== "ramp");

      if (hasLegacySchedule) {
        updatedRule.scheduleRules = [
          { enabled: true, timestamp: schedule.startDate ?? null },
          { enabled: false, timestamp: schedule.endDate ?? null },
        ];
        updatedRule.scheduleType = "schedule";
      } else {
        if (schedule.startDate) updatedRule.enabled = false;
        resolvedRampAction = buildScheduleRampAction(
          updatedRule.id,
          schedule.startDate,
          schedule.endDate,
        );
      }
    }

    if (resolvedRampAction) {
      const existing = revision.rampActions ?? [];
      const filtered = existing.filter(
        (a) =>
          !("ruleId" in a) ||
          a.ruleId !== (resolvedRampAction as RevisionRampCreateAction).ruleId,
      );
      const nextRampActions = [...filtered];
      const existingLiveSchedule = liveSchedulesForRule[0];
      if (existingLiveSchedule) {
        nextRampActions.push({
          ...(resolvedRampAction as RevisionRampCreateAction),
          mode: "update",
          rampScheduleId: existingLiveSchedule.id,
        } as RevisionRampUpdateAction);
      } else {
        nextRampActions.push(resolvedRampAction);
      }
      changes.rampActions = nextRampActions;
    }

    await updateRevision(req.context, feature, revision, changes, {
      user: req.context.auditUser,
      action: "edit rule",
      subject: req.params.ruleId,
      value: JSON.stringify(updatedRule),
    });

    const updated = await getRevision({
      context: req.context,
      organization: req.organization.id,
      featureId: feature.id,
      feature,
      version: revision.version,
    });
    const finalRevision = updated ?? revision;

    await recordRevisionUpdate(
      req.context,
      feature,
      finalRevision,
      "rule.update",
      {
        environments: [environment],
        auditDetails: { ruleId: req.params.ruleId },
      },
    );

    return { revision: toApiRevision(finalRevision, req.context, feature) };
  } catch (err) {
    await discardIfJustCreated(req.context, revision, created);
    throw err;
  }
});
