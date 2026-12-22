import cloneDeep from "lodash/cloneDeep";
import { v4 as uuidv4 } from "uuid";
import {
  RevisionRampCreateAction,
  postFeatureRevisionRuleAddValidator,
  RuleCreateInput,
  SafeRolloutInterface,
} from "shared/validators";
import type {
  ExperimentRefRule,
  FeatureRule,
  ForceRule,
  RolloutRule,
  SafeRolloutRule,
} from "shared/validators";
import {
  getRuleAttributeScopeProjectIds,
  getEffectiveRevisionHoldout,
  flattenExposureQueryInput,
} from "shared/util";
import { RevisionChanges } from "shared/types/feature-revision";
import { CreateProps } from "shared/types/base-model";
import { getLatestPhaseVariations } from "shared/experiments";
import { ruleAttributeProjectMatch } from "back-end/src/services/attributes";
import {
  addIdsToFlatRules,
  assertFeatureValuesValid,
  toApiRevision,
} from "back-end/src/services/features";
import { recordRevisionUpdate } from "back-end/src/services/featureRevisionEvents";
import { createApiRequestHandler } from "back-end/src/util/handler";
import { getFeature } from "back-end/src/models/FeatureModel";
import { resolveHoldoutExperimentToLink } from "back-end/src/services/holdouts";
import { getExperimentById } from "back-end/src/models/ExperimentModel";
import {
  getRevision,
  prevalidateRevisionUpdate,
  updateRevision,
} from "back-end/src/models/FeatureRevisionModel";
import { generateId } from "back-end/src/util/uuid";
import { validateSafeRolloutFields } from "back-end/src/validators/safe-rollout";
import {
  BadRequestError,
  InternalServerError,
  NotFoundError,
} from "back-end/src/util/errors";
import {
  assertValidEnvironment,
  discardIfJustCreated,
  isDraftStatus,
  normalizeInlineRampSchedule,
  buildScheduleRampAction,
  resolveOrCreateRevision,
  validateRuleAttributes,
  assertValidRevisionRulePrerequisites,
  validatePrerequisiteConditions,
  validateRuleReferences,
  collectRampPlanPatches,
  rampPatchEntries,
  stagedFeature,
  validateRampPlanPatches,
  withTemplatePlan,
  withStagedSchema,
} from "./validations";
import {
  assertRuleVariationsMatchExperiment,
  assertCanUseRuleScheduling,
} from "./v2Shared";

const SAFE_ROLLOUT_TRACKING_KEY_PREFIX = "sr-";

export function buildRuleFromInput(
  input: RuleCreateInput,
  id: string,
): FeatureRule {
  const base = {
    id,
    allEnvironments: false,
    description: input.description ?? "",
    enabled: input.enabled ?? true,
    condition: input.condition,
    savedGroups: input.savedGroups,
    prerequisites: input.prerequisites,
    scheduleRules: input.scheduleRules,
    scheduleType: input.scheduleType,
  };

  if (input.type === "experiment-ref") {
    const rule: ExperimentRefRule = {
      ...base,
      type: "experiment-ref",
      experimentId: input.experimentId,
      variations: input.variations.map((v) => ({
        variationId: v.variationId ?? "",
        value: v.value,
      })),
      ...(input.sparse !== undefined && { sparse: input.sparse }),
    };
    return rule;
  }

  if (input.type === "safe-rollout") {
    const rule: SafeRolloutRule = {
      ...base,
      type: "safe-rollout",
      controlValue: input.controlValue,
      variationValue: input.variationValue,
      safeRolloutId: "", // filled after SafeRollout entity is created
      hashAttribute: input.hashAttribute,
      trackingKey:
        input.trackingKey ?? `${SAFE_ROLLOUT_TRACKING_KEY_PREFIX}${uuidv4()}`,
      seed: input.seed ?? uuidv4(),
      status: "running",
    };
    return rule;
  }

  // Force vs rollout: rollout when coverage < 1 or explicitly requested.
  const isRollout =
    input.type === "rollout" ||
    (input.type !== "force" &&
      input.coverage !== undefined &&
      input.coverage < 1);

  if (isRollout) {
    if (!input.hashAttribute) {
      throw new BadRequestError(
        "hashAttribute is required for rollout rules (coverage < 100%)",
      );
    }
    const rule: RolloutRule = {
      ...base,
      type: "rollout",
      value: input.value,
      coverage: input.coverage ?? 1,
      hashAttribute: input.hashAttribute,
      ...(input.fallbackAttribute && {
        fallbackAttribute: input.fallbackAttribute,
      }),
      ...(input.seed !== undefined && { seed: input.seed }),
      hashVersion: (input.hashVersion as 1 | 2 | undefined) ?? 2,
      ...(input.sparse !== undefined && { sparse: input.sparse }),
    };
    return rule;
  }

  const rule: ForceRule = {
    ...base,
    type: "force",
    value: input.value,
    ...(input.sparse !== undefined && { sparse: input.sparse }),
  };
  return rule;
}

export const postFeatureRevisionRuleAdd = createApiRequestHandler(
  postFeatureRevisionRuleAddValidator,
)(async (req) => {
  const feature = await getFeature(req.context, req.params.id);
  if (!feature) throw new NotFoundError("Could not find feature");

  if (!req.context.permissions.canEditFeatureDrafts(feature)) {
    req.context.permissions.throwPermissionError();
  }

  const { environment, schedule } = req.body;
  assertValidEnvironment(req.context, environment);
  const inlineRampSchedule = req.body.rampSchedule;
  assertCanUseRuleScheduling(req.context, {
    schedule,
    scheduleRules: req.body.rule.scheduleRules,
    rampSchedule: inlineRampSchedule,
  });
  const ruleInput = req.body.rule;
  const ruleId = uuidv4();
  await validateRampPlanPatches(
    req.context,
    rampPatchEntries(
      collectRampPlanPatches(
        await withTemplatePlan(req.context, inlineRampSchedule),
      ),
      await stagedFeature(req.context, feature, req.params.version),
      {
        id: ruleId,
        type: ruleInput.type,
        hashAttribute:
          ruleInput.type === "rollout" ? ruleInput.hashAttribute : undefined,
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

  // Track side effects so we can compensate on downstream failure (discard
  // draft, delete orphan SafeRollout, revert experiment/holdout auto-link).
  let createdSafeRolloutId: string | undefined;
  try {
    if (!isDraftStatus(revision.status)) {
      throw new BadRequestError(
        `Cannot edit a revision with status "${revision.status}"`,
      );
    }

    // Fill missing variationIds from the linked experiment by index. For
    // holdout-bound features, also enforces experiment/holdout compatibility.
    if (ruleInput.type === "experiment-ref") {
      const anyMissing = ruleInput.variations.some((v) => !v.variationId);
      const allMissing = ruleInput.variations.every((v) => !v.variationId);
      if (anyMissing && !allMissing) {
        throw new BadRequestError(
          "Either provide variationId for all variations or none; mixed inputs are not allowed.",
        );
      }
      // Always resolve the experiment to check for missing variations
      // and to check for holdout compatibility
      const experiment = await getExperimentById(
        req.context,
        ruleInput.experimentId,
      );
      if (!experiment) {
        throw new NotFoundError(
          `Could not find experiment "${ruleInput.experimentId}"`,
        );
      }

      if (anyMissing) {
        const phaseVariations = getLatestPhaseVariations(experiment);
        if (phaseVariations.length < ruleInput.variations.length) {
          throw new BadRequestError(
            `Experiment has ${phaseVariations.length} variation(s) but ${ruleInput.variations.length} were specified`,
          );
        }
        ruleInput.variations = ruleInput.variations.map((v, i) => ({
          variationId: phaseVariations[i].id,
          value: v.value,
        }));
      }
      assertRuleVariationsMatchExperiment(ruleInput, experiment);

      // Use target revision holdout to check compatibility.
      // Linking writes are deferred until after custom-hook prevalidation below.
      const effectiveHoldout = getEffectiveRevisionHoldout(revision, feature);
      await resolveHoldoutExperimentToLink({
        context: req.context,
        feature,
        experiment,
        effectiveHoldout,
        makeError: (message) => new BadRequestError(message),
      });
    }

    const rule = buildRuleFromInput(ruleInput, ruleId);

    // Seed a new rollout off its own rule id so stacked rollouts hash
    // independently (same chokepoint the v2 add endpoint uses).
    addIdsToFlatRules([rule], feature.id);

    // Enforce the feature's JSON schema on the new rule's values (no-op for
    // config-backed values). Opt out with ?skipSchemaValidation=true.
    assertFeatureValuesValid(req.context, withStagedSchema(feature, revision), {
      rules: [rule],
    });

    // Validate condition JSON and references before any DB writes.
    validatePrerequisiteConditions(rule.prerequisites ?? []);
    validateRuleAttributes(
      rule,
      req.context,
      getRuleAttributeScopeProjectIds(
        feature,
        revision.metadata,
        rule,
        ruleAttributeProjectMatch(req.context),
      ) ?? undefined,
    );
    await validateRuleReferences(rule, req.context);

    // Pre-generate the safeRollout id so hooks see the rule's final shape; the doc is created after prevalidation
    let safeRolloutCreateProps: CreateProps<SafeRolloutInterface> | null = null;
    if (ruleInput.type === "safe-rollout" && rule.type === "safe-rollout") {
      if (!req.context.hasPremiumFeature("safe-rollout")) {
        req.context.throwPlanDoesNotAllowError(
          "Safe Rollout rules require a Pro plan or above.",
        );
      }

      // Strip inline `rampUpSchedule.enabled` shorthand before validation;
      // the stored ramp-up shape is larger.
      const { rampUpSchedule, ...validatableFields } =
        ruleInput.safeRolloutFields;
      const validatedFields = await validateSafeRolloutFields(
        flattenExposureQueryInput(validatableFields),
        req.context,
        {
          onOmitted: "requireUnambiguous",
          project: feature.project ?? "",
        },
      );

      const defaultRampSteps = [
        { percent: 0.1 },
        { percent: 0.25 },
        { percent: 0.5 },
        { percent: 0.75 },
        { percent: 1 },
      ];
      const safeRolloutId = generateId("sr_");
      safeRolloutCreateProps = {
        id: safeRolloutId,
        ...validatedFields,
        featureId: feature.id,
        status: "running",
        autoSnapshots: true,
        rampUpSchedule: {
          enabled: rampUpSchedule?.enabled ?? false,
          step: 0,
          steps: rampUpSchedule?.steps ?? defaultRampSteps,
          rampUpCompleted: false,
          nextUpdate: undefined,
        },
      };
      (rule as SafeRolloutRule).safeRolloutId = safeRolloutId;
    }

    // Priority: rampSchedule > schedule shorthand > inline scheduleRules (legacy).
    let resolvedRampAction = inlineRampSchedule
      ? await normalizeInlineRampSchedule(
          req.context,
          inlineRampSchedule,
          rule.id,
          feature,
          { rule },
        )
      : undefined;
    if (!resolvedRampAction && (schedule?.startDate || schedule?.endDate)) {
      // A startDate implies the rule should be disabled until the ramp fires.
      if (schedule.startDate) rule.enabled = false;
      resolvedRampAction = buildScheduleRampAction(
        rule.id,
        schedule.startDate,
        schedule.endDate,
      );
    }

    // v2: rules live on a flat top-level array. Stamp the new rule with
    // single-env scope and append to the existing array.
    const baseRules = cloneDeep(revision.rules ?? []);
    const stampedRule: FeatureRule = {
      ...rule,
      allEnvironments: false,
      environments: [environment],
    };
    const newRules: FeatureRule[] = [...baseRules, stampedRule];

    const changes: RevisionChanges = { rules: newRules };
    await assertValidRevisionRulePrerequisites(req.context, feature, revision, {
      before: baseRules,
      after: newRules,
    });

    if (resolvedRampAction) {
      const existing = revision.rampActions ?? [];
      const filtered = existing.filter(
        (a) =>
          !("ruleId" in a) ||
          a.ruleId !== (resolvedRampAction as RevisionRampCreateAction).ruleId,
      );
      changes.rampActions = [...filtered, resolvedRampAction];
    }

    // Run custom hooks before the side-effect writes below so a rejection doesn't orphan them
    await prevalidateRevisionUpdate(req.context, feature, revision, changes);

    if (safeRolloutCreateProps) {
      const safeRollout = await req.context.models.safeRollout.create(
        safeRolloutCreateProps,
      );
      if (!safeRollout)
        throw new InternalServerError("Failed to create safe rollout");
      createdSafeRolloutId = safeRollout.id;
    }

    // Link now only when the validated holdout is already live on the feature. A draft-only

    await updateRevision(req.context, feature, revision, changes, {
      user: req.context.auditUser,
      action: "add rule",
      subject: `to ${environment}`,
      value: JSON.stringify(rule),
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
      "rule.add",
      {
        environments: [environment],
        auditDetails: { ruleId: rule.id, ruleType: rule.type },
      },
    );

    return { revision: toApiRevision(finalRevision, req.context, feature) };
  } catch (err) {
    if (createdSafeRolloutId) {
      try {
        await req.context.models.safeRollout.deleteById(createdSafeRolloutId);
      } catch {
        // best effort
      }
    }
    await discardIfJustCreated(req.context, revision, created);
    throw err;
  }
});
