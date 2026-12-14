import { omit } from "lodash";
import {
  datasourceChangeDrops,
  getAllMetricIdsFromExperiment,
  overridesPrecomputedSqlDimensions,
} from "shared/experiments";
import { getScopedSettings } from "shared/settings";
import {
  parseAssignmentQueryInput,
  resolveAssignmentQuerySelectionChange,
} from "shared/util";
import {
  CLUSTER_BANDIT_NOT_SUPPORTED_MESSAGE,
  SWITCHBACK_COMBINATION_NOT_SUPPORTED_MESSAGE,
  ExperimentInterfaceExcludingHoldouts,
  isUnsupportedClusterBanditCombination,
  isUnsupportedSwitchbackCombination,
  updateExperimentValidator,
  postExperimentArchiveValidator,
} from "shared/validators";
import { getDataSourceById } from "back-end/src/models/DataSourceModel";
import {
  canBypassReviewChecks,
  canUseRestApiBypassSetting,
} from "back-end/src/api/features/reviewBypass";
import {
  updateExperiment as updateExperimentToDb,
  getExperimentByTrackingKey,
} from "back-end/src/models/ExperimentModel";
import {
  assertCanPublishPendingFeatureDrafts,
  assertCanRunExperimentChanges,
  assertValidClusterExperimentConfig,
  assertValidSwitchbackExperimentConfig,
  assertCanRunExperimentInAffectedEnvironments,
  assertExperimentKeyFormat,
  normalizeStatusUpdateScheduleChanges,
  syncVisualChangesetsAndUrlRedirectsForExperiment,
  toExperimentApiInterface,
  getExperimentAttributeScopeProjects,
  updateExperimentApiPayloadToInterface,
  UpdateExperimentApiPayload,
  validateVariationIds,
} from "back-end/src/services/experiments";
import {
  assertRegisteredAttributesScoped,
  lazyAttributeScope,
} from "back-end/src/services/attributes";
import { validateScheduleUpdate } from "back-end/src/services/experimentScheduling";
import { assertLivePayloadChangeAllowed } from "back-end/src/services/experimentLivePayload";
import {
  assertValidExperimentPrerequisites,
  phasePrerequisites,
} from "back-end/src/services/prerequisiteParents";
import { validateChangedPhaseReferences } from "back-end/src/api/features/validations";
import {
  assertStartNotBlocked,
  getStartAcknowledgment,
  planStartGates,
  startExperiment,
  startResult,
  statusChangeEffects,
  validateExperimentChange,
  type StartPlan,
} from "back-end/src/services/experimentChanges/changeExperimentStatus";
import { auditDetailsUpdate } from "back-end/src/services/audit";
import {
  archiveExperimentWithCleanup,
  assertCanArchive,
  unarchiveExperimentWithCleanup,
} from "back-end/src/services/experimentRemoval";
import {
  resolveOwnerEmail,
  resolveOwnerToUserId,
} from "back-end/src/services/owner";
import { createApiRequestHandler } from "back-end/src/util/handler";
import { BadRequestError } from "back-end/src/util/errors";
import { getHoldoutAvailableForProject } from "back-end/src/services/holdout-availability";
import { assertExperimentPrecomputedUnitDimensionIdsAreValid } from "back-end/src/services/dimensions";
import { shouldValidateCustomFieldsOnUpdate } from "back-end/src/util/custom-fields";
import { getMetricMap } from "back-end/src/models/MetricModel";
import {
  experimentChangeActions,
  pinnedFields,
  confirmationLink,
  gateNotices,
  queuedDraftsHold,
  requireConfirmation,
  unarchiveActions,
} from "back-end/src/services/confirmations";
import {
  assertExperimentPayloadCommercialFeatures,
  validateCustomFields,
} from "./validations";
import { requireExperiment } from "./requireExperiment";

export const updateExperiment = createApiRequestHandler(
  updateExperimentValidator,
)(async (req) => {
  const experiment = await requireExperiment(req.context, req.params.id);

  const assignmentQueryInput = parseAssignmentQueryInput(
    req.body.assignmentQuery,
    req.body.assignmentQueryId,
    "assignmentQuery",
  );
  /**
   * req.body without the grouped assignmentQuery, which assignmentQueryInput
   * already folded into the flat fields. Read these, not req.body.
   */
  const payload: UpdateExperimentApiPayload = {
    ...omit(req.body, "assignmentQuery"),
    assignmentQueryId: assignmentQueryInput.id,
  };

  // Validate projects - We can remove this validation when ExperimentModel is migrated to BaseModel
  if (payload.project) {
    await req.context.models.projects.ensureProjectsExist([payload.project]);
  }
  // The experiment's holdout has to cover the Project it moves to.
  if (
    payload.project !== undefined &&
    payload.project !== experiment.project &&
    experiment.holdoutId
  ) {
    await getHoldoutAvailableForProject({
      context: req.context,
      holdoutId: experiment.holdoutId,
      project: payload.project,
    });
  }

  if (!req.context.permissions.canUpdateExperiment(experiment, payload)) {
    req.context.permissions.throwPermissionError();
  }

  assertExperimentPayloadCommercialFeatures(req.context, {
    postStratificationEnabled: payload.postStratificationEnabled,
    decisionFrameworkSettings: payload.decisionFrameworkSettings,
    metricOverrides: payload.metricOverrides,
    defaultDashboardId: payload.defaultDashboardId,
    isClusterExperiment:
      payload.isClusterExperiment && !experiment.isClusterExperiment,
    isSwitchback: payload.isSwitchback && !experiment.isSwitchback,
  });

  // validate datasource only if updating
  const datasourceId = payload.datasourceId ?? experiment.datasource;
  const datasource = datasourceId
    ? await getDataSourceById(req.context, datasourceId)
    : null;

  const datasourceChanged =
    payload.datasourceId !== undefined &&
    payload.datasourceId !== experiment.datasource;
  if (datasourceChanged) {
    if (!datasource) {
      throw new Error("Datasource not found.");
    }
    // The stored query belongs to the old data source.
    if (experiment.exposureQueryId && payload.assignmentQueryId === undefined) {
      throw new BadRequestError(
        "Changing the data source needs an `assignmentQueryId` from the new one.",
      );
    }
  }

  /** Stored after this write; undefined leaves the experiment implicit. */
  let exposureQueryIdentifierType = experiment.exposureQueryIdentifierType;
  if (
    payload.assignmentQueryId !== undefined ||
    assignmentQueryInput.identifierType !== undefined
  ) {
    if (!datasource) {
      throw new Error("Datasource not found.");
    }
    const resolved = resolveAssignmentQuerySelectionChange(
      datasource.settings.queries?.exposure ?? [],
      {
        previous: {
          datasource: experiment.datasource ?? "",
          exposureQueryId: experiment.exposureQueryId,
          identifierType: experiment.exposureQueryIdentifierType,
        },
        next: {
          datasource: datasource.id,
          exposureQueryId:
            payload.assignmentQueryId ?? experiment.exposureQueryId,
          identifierType: assignmentQueryInput.identifierType,
        },
        onOmitted: "requireUnambiguous",
        field: "assignmentQuery",
        // Only a newly chosen query is checked. Moving an experiment to another
        // project keeps its query, which then shows as out of scope.
        scope: {
          project: payload.project ?? experiment.project ?? "",
          datasourceProjects: datasource.projects,
        },
      },
    );
    if (!resolved.ok) throw new Error(resolved.error);
    exposureQueryIdentifierType = resolved.identifierType;
  }
  const identifierTypeChanged =
    exposureQueryIdentifierType !== experiment.exposureQueryIdentifierType;

  const effectiveIsClusterExperiment =
    payload.isClusterExperiment ?? experiment.isClusterExperiment;
  const effectiveType = payload.type ?? experiment.type ?? "standard";
  if (
    isUnsupportedClusterBanditCombination({
      type: effectiveType,
      isClusterExperiment: effectiveIsClusterExperiment,
    })
  ) {
    throw new Error(CLUSTER_BANDIT_NOT_SUPPORTED_MESSAGE);
  }
  const effectiveIsSwitchback = payload.isSwitchback ?? experiment.isSwitchback;
  if (
    isUnsupportedSwitchbackCombination({
      type: effectiveType,
      isSwitchback: effectiveIsSwitchback,
    })
  ) {
    throw new Error(SWITCHBACK_COMBINATION_NOT_SUPPORTED_MESSAGE);
  }
  if (
    req.body.trackingKey !== undefined &&
    req.body.trackingKey !== experiment.trackingKey
  ) {
    await assertExperimentKeyFormat(
      req.context,
      req.body.trackingKey,
      datasourceId,
    );
  }

  // check if tracking key is unique
  const requireUniqueTrackingKeys =
    !!req.organization.settings?.requireUniqueExperimentTrackingKeys;
  if (
    payload.trackingKey != null &&
    payload.trackingKey !== experiment.trackingKey &&
    (requireUniqueTrackingKeys || !payload.bypassDuplicateKeyCheck)
  ) {
    const existingByTrackingKey = await getExperimentByTrackingKey(
      req.context,
      payload.trackingKey,
    );
    if (existingByTrackingKey) {
      // If organization requires unique tracking keys, always reject duplicates
      if (requireUniqueTrackingKeys) {
        throw new Error(
          `Experiment with tracking key already exists: ${payload.trackingKey}. Your organization requires unique experiment tracking keys and bypassDuplicateKeyCheck is ignored.`,
        );
      }
      if (!payload.bypassDuplicateKeyCheck) {
        throw new Error(
          `Experiment with tracking key already exists: ${payload.trackingKey}.`,
        );
      }
    }
  }

  const projectChanged =
    payload.project !== undefined && payload.project !== experiment.project;
  const customFieldsChanged = shouldValidateCustomFieldsOnUpdate({
    existingCustomFieldValues: experiment.customFields,
    updatedCustomFieldValues: payload.customFields,
  });

  if (projectChanged || customFieldsChanged) {
    await validateCustomFields(
      payload.customFields ?? experiment.customFields,
      req.context,
      payload.project ?? experiment.project,
      // A project change must re-validate all values against the new
      // project's fields, so only grandfather unchanged values in place
      projectChanged ? undefined : experiment.customFields,
    );
  }

  if (payload.defaultDashboardId) {
    const dashboard = await req.context.models.dashboards.getById(
      payload.defaultDashboardId,
    );
    if (!dashboard) {
      throw new Error(`Invalid dashboard: ${payload.defaultDashboardId}`);
    }
  }

  // Validate that specified metrics exist and belong to the organization
  const metricGroups = await req.context.models.metricGroups.getAll();
  const oldMetricIds = getAllMetricIdsFromExperiment(
    experiment,
    true,
    metricGroups,
  );
  const payloadMetrics = {
    goalMetrics: payload.metrics,
    secondaryMetrics: payload.secondaryMetrics,
    guardrailMetrics: payload.guardrailMetrics,
    activationMetric: payload.activationMetric,
  };
  // Metrics sent with a new data source have to be from it.
  const newMetricIds = getAllMetricIdsFromExperiment(
    payloadMetrics,
    true,
    metricGroups,
  ).filter((m) => datasourceChanged || !oldMetricIds.includes(m));

  const map = await getMetricMap(req.context);

  if (newMetricIds.length) {
    if (!datasource) {
      throw new Error("Must provide a datasource when including metrics");
    }
    for (let i = 0; i < newMetricIds.length; i++) {
      const metric = map.get(newMetricIds[i]);
      if (metric) {
        // Make sure it is tied to the same datasource as the experiment
        if (datasource.id && metric.datasource !== datasource.id) {
          throw new Error(
            "Metrics must be tied to the same datasource as the experiment: " +
              newMetricIds[i],
          );
        }
      } else {
        // check to see if this metric is actually a metric group
        const metricGroup = await req.context.models.metricGroups.getById(
          newMetricIds[i],
        );
        if (metricGroup) {
          // Make sure it is tied to the same datasource as the experiment
          if (datasource.id && metricGroup.datasource !== datasource.id) {
            throw new Error(
              "Metrics must be tied to the same datasource as the experiment: " +
                newMetricIds[i],
            );
          }
        } else {
          // new metric that's not recognized...
          throw new Error("Unknown metric: " + newMetricIds[i]);
        }
      }
    }
  }

  // As in the app, what the experiment keeps from the old source goes with it.
  const segment =
    datasourceChanged && experiment.segment
      ? await req.context.models.segments.getById(experiment.segment)
      : null;
  const datasourceDrops =
    datasourceChanged && datasource
      ? datasourceChangeDrops(experiment, {
          metricFromSource: (id) =>
            (map.get(id)?.datasource ??
              metricGroups.find((g) => g.id === id)?.datasource) ===
            datasource.id,
          segmentFromSource: () => segment?.datasource === datasource.id,
        })
      : {};

  await assertValidClusterExperimentConfig({
    context: req.context,
    datasource,
    current: {
      isClusterExperiment: effectiveIsClusterExperiment,
      datasource: datasourceId,
      exposureQueryId: payload.assignmentQueryId ?? experiment.exposureQueryId,
      exposureQueryIdentifierType,
      clusterSubUnitIdentifier:
        payload.clusterSubUnitIdentifier ?? experiment.clusterSubUnitIdentifier,
      goalMetrics:
        payload.metrics ??
        datasourceDrops.goalMetrics ??
        experiment.goalMetrics,
      secondaryMetrics:
        payload.secondaryMetrics ??
        datasourceDrops.secondaryMetrics ??
        experiment.secondaryMetrics,
      guardrailMetrics:
        payload.guardrailMetrics ??
        datasourceDrops.guardrailMetrics ??
        experiment.guardrailMetrics,
      activationMetric:
        payload.activationMetric ??
        datasourceDrops.activationMetric ??
        experiment.activationMetric,
    },
    previous: {
      isClusterExperiment: experiment.isClusterExperiment,
      datasource: experiment.datasource,
      exposureQueryId: experiment.exposureQueryId,
      exposureQueryIdentifierType: experiment.exposureQueryIdentifierType,
      clusterSubUnitIdentifier: experiment.clusterSubUnitIdentifier,
      goalMetrics: experiment.goalMetrics,
      secondaryMetrics: experiment.secondaryMetrics,
      guardrailMetrics: experiment.guardrailMetrics,
      activationMetric: experiment.activationMetric,
    },
    metricMap: map,
    metricGroups,
  });

  await assertValidSwitchbackExperimentConfig({
    context: req.context,
    isSwitchback: effectiveIsSwitchback,
    variationCount: (payload.variations ?? experiment.variations).length,
    phases: payload.phases ?? experiment.phases,
    schedule: {
      switchbackScheduleValue:
        payload.switchbackScheduleValue ?? experiment.switchbackScheduleValue,
      switchbackScheduleUnit:
        payload.switchbackScheduleUnit ?? experiment.switchbackScheduleUnit,
      switchbackBurnInValue:
        payload.switchbackBurnInValue ?? experiment.switchbackBurnInValue,
      switchbackBurnInUnit:
        payload.switchbackBurnInUnit ?? experiment.switchbackBurnInUnit,
      switchbackBurnOutValue:
        payload.switchbackBurnOutValue ?? experiment.switchbackBurnOutValue,
      switchbackBurnOutUnit:
        payload.switchbackBurnOutUnit ?? experiment.switchbackBurnOutUnit,
    },
    goalMetrics:
      payload.metrics ?? datasourceDrops.goalMetrics ?? experiment.goalMetrics,
    secondaryMetrics:
      payload.secondaryMetrics ??
      datasourceDrops.secondaryMetrics ??
      experiment.secondaryMetrics,
    guardrailMetrics:
      payload.guardrailMetrics ??
      datasourceDrops.guardrailMetrics ??
      experiment.guardrailMetrics,
    activationMetric:
      payload.activationMetric ??
      datasourceDrops.activationMetric ??
      experiment.activationMetric,
    previous: {
      isSwitchback: experiment.isSwitchback,
      variationCount: experiment.variations.length,
      phases: experiment.phases,
      schedule: {
        switchbackScheduleValue: experiment.switchbackScheduleValue,
        switchbackScheduleUnit: experiment.switchbackScheduleUnit,
        switchbackBurnInValue: experiment.switchbackBurnInValue,
        switchbackBurnInUnit: experiment.switchbackBurnInUnit,
        switchbackBurnOutValue: experiment.switchbackBurnOutValue,
        switchbackBurnOutUnit: experiment.switchbackBurnOutUnit,
      },
      goalMetrics: experiment.goalMetrics,
      secondaryMetrics: experiment.secondaryMetrics,
      guardrailMetrics: experiment.guardrailMetrics,
      activationMetric: experiment.activationMetric,
    },
    metricMap: map,
    metricGroups,
  });

  if (payload.variations) {
    validateVariationIds(payload.variations, experiment.variations);
  }

  const effectivePrecomputedUnitDimensionType =
    payload.type ?? experiment.type ?? "standard";
  if (effectivePrecomputedUnitDimensionType === "multi-armed-bandit") {
    // If request includes precomputed unit dimensions for a bandit, error
    if (payload.precomputedUnitDimensionIds !== undefined) {
      throw new Error(
        "Precomputed unit dimensions are not supported for bandit experiments",
      );
    }
    // if experiment is just switching to a bandit, silently clear precomputed unit dimensions
    if (payload.type === "multi-armed-bandit") {
      payload.precomputedUnitDimensionIds = [];
    }
  }

  // Moving to another Data Source drops the saved SQL dimensions, unless the
  // request sends a list.
  const effectivePrecomputedUnitDimensionIds =
    payload.precomputedUnitDimensionIds ??
    (datasourceChanged ? [] : experiment.precomputedUnitDimensionIds) ??
    [];
  // While the override is off the saved list isn't used, so it isn't validated
  const overrides = overridesPrecomputedSqlDimensions({
    overridePrecomputedUnitDimensions:
      payload.overridePrecomputedUnitDimensions ??
      (payload.precomputedUnitDimensionIds?.length
        ? true
        : (datasourceDrops.overridePrecomputedUnitDimensions ??
          experiment.overridePrecomputedUnitDimensions)),
    precomputedUnitDimensionIds: effectivePrecomputedUnitDimensionIds,
  });
  // Re-sending the override value the experiment already has doesn't
  // re-validate its list
  const shouldValidatePrecomputedUnitDimensionIds =
    payload.precomputedUnitDimensionIds !== undefined ||
    overrides !== !!experiment.overridePrecomputedUnitDimensions ||
    datasourceChanged ||
    (payload.assignmentQueryId !== undefined &&
      payload.assignmentQueryId !== experiment.exposureQueryId) ||
    identifierTypeChanged;
  if (shouldValidatePrecomputedUnitDimensionIds) {
    if (overrides && effectivePrecomputedUnitDimensionIds.length > 0) {
      await assertExperimentPrecomputedUnitDimensionIdsAreValid({
        context: req.context,
        datasource,
        experimentId: experiment.id,
        exposureQueryId:
          payload.assignmentQueryId ?? experiment.exposureQueryId,
        exposureQueryIdentifierType,
        userIdType: experiment.userIdType,
        dimensionIds: effectivePrecomputedUnitDimensionIds,
        // Dimensions already on the experiment skip validation, but a list
        // saved while the override was off was never validated
        previousDimensionIds: experiment.overridePrecomputedUnitDimensions
          ? experiment.precomputedUnitDimensionIds
          : [],
      });
    }
  }

  if (
    payload.type &&
    payload.type !== (experiment.type || "standard") &&
    experiment.status !== "draft" &&
    payload.status !== "draft"
  ) {
    throw new Error("Can only convert experiment types while in draft mode.");
  }

  // Validate attributionModel + lookbackOverride consistency
  const effectiveAttrModel =
    payload.attributionModel ?? experiment.attributionModel;
  const effectiveLookback =
    payload.lookbackOverride !== undefined
      ? payload.lookbackOverride
      : experiment.lookbackOverride;
  if (effectiveAttrModel === "lookbackOverride" && !effectiveLookback) {
    throw new Error(
      "lookbackOverride is required when attributionModel is 'lookbackOverride'",
    );
  }
  // If lookbackOverride is provided in the payload, it must have the right
  // attribution model
  if (
    effectiveAttrModel !== "lookbackOverride" &&
    payload.lookbackOverride !== undefined
  ) {
    throw new Error(
      "lookbackOverride is only allowed when attributionModel is 'lookbackOverride'",
    );
  }

  const attributeScope = lazyAttributeScope(() =>
    getExperimentAttributeScopeProjects(req.context, {
      project:
        payload.project !== undefined ? payload.project : experiment.project,
      linkedFeatures: experiment.linkedFeatures,
    }),
  );
  await assertRegisteredAttributesScoped(
    req.context,
    {
      hashAttribute: payload.hashAttribute,
      fallbackAttribute: payload.fallbackAttribute,
    },
    "experiment",
    {
      hashAttribute: experiment.hashAttribute,
      fallbackAttribute: experiment.fallbackAttribute,
    },
    attributeScope,
  );
  // Match persisted phases by condition value, not index — clients that
  // insert or delete phases must not re-validate grandfathered conditions.
  const persistedConditions = new Set(
    (experiment.phases ?? []).map((p) => p.condition),
  );
  for (const phase of payload.phases ?? []) {
    await assertRegisteredAttributesScoped(
      req.context,
      { condition: phase.condition },
      "experiment phase",
      {
        condition:
          phase.condition !== undefined &&
          persistedConditions.has(phase.condition)
            ? phase.condition
            : undefined,
      },
      attributeScope,
    );
  }

  const resolvedOwner = await resolveOwnerToUserId(payload.owner, req.context);
  const changes = {
    ...datasourceDrops,
    ...updateExperimentApiPayloadToInterface(
      {
        ...payload,
        ...(payload.owner !== undefined && { owner: resolvedOwner ?? "" }),
      },
      experiment,
      map,
      req.organization,
    ),
    // Undefined when the new selection is implicit, which clears the old one.
    ...(identifierTypeChanged ? { exposureQueryIdentifierType } : {}),
  };

  normalizeStatusUpdateScheduleChanges(experiment, changes, req.context.armer);

  if (
    changes.phases?.length === 0 &&
    experiment.phases.length > 0 &&
    experiment.status !== "draft"
  ) {
    throw new BadRequestError(
      "An experiment that has started keeps at least one phase.",
    );
  }

  // One weight per variation in the latest phase.
  const latestPhase = (changes.phases ?? experiment.phases).at(-1);
  if (
    (changes.variations || changes.phases) &&
    latestPhase &&
    latestPhase.variationWeights.length !==
      (latestPhase.variations?.length ||
        (changes.variations ?? experiment.variations).length)
  ) {
    throw new BadRequestError(
      "Adding or removing a variation needs a traffic split with one weight per variation. Send `phases` with `variationWeights` for the latest phase.",
    );
  }

  // Archiving runs the archive endpoints' checks and cleanup, not a field write.
  const archive =
    changes.archived !== undefined && changes.archived !== !!experiment.archived
      ? changes.archived
      : null;
  delete changes.archived;
  if (archive !== null) {
    await assertCanRunExperimentInAffectedEnvironments(req.context, experiment);
  }
  if (archive) {
    await assertCanArchive({
      context: req.context,
      experiment,
      linkedChanges: payload.linkedChanges,
    });
  }

  // canUpdateExperiment (above) is the analysis-level check. Fields that reach
  // SDK payloads additionally need run-experiments permission in the
  // environments the experiment affects — the same rule, on the same fields,
  // as the dashboard's POST /experiment/:id.
  await assertCanRunExperimentChanges(req.context, experiment, changes);

  // Linked feature rules would keep the old variation ids; the dashboard
  // refuses this too. Coverage and weights stay editable, as in its targeting flow.
  await assertLivePayloadChangeAllowed(req.context, experiment, {
    variations: changes.variations,
  });
  // The served (latest) phase is checked against the latest stored phase;
  // earlier phases are history, so any parent the stored experiment already
  // references is not re-validated when they are echoed or reordered.
  if (changes.phases) {
    await validateChangedPhaseReferences(
      changes.phases,
      experiment.phases,
      req.context,
    );
    await assertValidExperimentPrerequisites(
      req.context,
      changes.phases[changes.phases.length - 1]?.prerequisites,
      experiment.phases[experiment.phases.length - 1]?.prerequisites,
    );
    await assertValidExperimentPrerequisites(
      req.context,
      phasePrerequisites(changes.phases.slice(0, -1)),
      phasePrerequisites(experiment.phases),
    );
  }

  // Same validation as PUT /schedule, against the stored schedule and the
  // post-update variations/metrics.
  if (payload.statusUpdateSchedule) {
    validateScheduleUpdate({
      context: req.context,
      experimentType: payload.type ?? experiment.type ?? "standard",
      status: experiment.status,
      archived: !!experiment.archived,
      phaseStart: experiment.phases[experiment.phases.length - 1]?.dateStarted,
      existingSchedule: experiment.statusUpdateSchedule,
      variations: changes.variations ?? experiment.variations,
      goalMetrics: changes.goalMetrics ?? experiment.goalMetrics,
      incoming: payload.statusUpdateSchedule,
    });
  }

  const isStartingFromDraft =
    experiment.status === "draft" && changes.status === "running";

  await validateExperimentChange({ context: req.context, experiment, changes });

  const skipChecklist = !!payload.skipChecklist;
  const bypassLockdown =
    isStartingFromDraft && canBypassReviewChecks(req, experiment);
  const restApiBypassesReviews = canUseRestApiBypassSetting(req);
  // A start meets what POST /start does, before the hold: judged on the draft
  // as this update leaves it, still a draft so its flags' drafts count.
  let startPlan: StartPlan | null = null;
  if (isStartingFromDraft) {
    await assertCanPublishPendingFeatureDrafts(req.context, experiment);
    startPlan = await planStartGates(
      req.context,
      { ...experiment, ...changes, status: experiment.status },
      {
        when: "now",
        skipChecklist,
        bypassApproval: bypassLockdown,
        restApiBypassesReviews,
      },
    );
    assertStartNotBlocked(startPlan);
  }

  const liveActions = [
    ...experimentChangeActions(experiment, changes),
    // Archiving and unarchiving hold as POST /archive and /unarchive do.
    ...(archive === true
      ? postExperimentArchiveValidator.confirmation
      : archive === false
        ? unarchiveActions(experiment)
        : []),
  ];
  // A stop ends the phase and a restart reopens it, applied after liveActions
  // as part of the status change. Phases sent with it are the caller's.
  if (
    changes.status &&
    changes.status !== experiment.status &&
    experiment.status !== "draft" &&
    !payload.phases
  ) {
    Object.assign(
      changes,
      statusChangeEffects({
        experiment: {
          ...experiment,
          phases: changes.phases ?? experiment.phases,
        },
        status: changes.status,
        settings: getScopedSettings({
          organization: req.organization,
          experiment,
        }).settings,
      }),
    );
  }
  const queued = await queuedDraftsHold(
    req.context,
    changes.status === "running" && experiment.status !== "running"
      ? experiment.pendingFeatureDrafts
      : undefined,
  );
  // Everything that can refuse has run, so a confirmed update only writes.
  await requireConfirmation(req.context, {
    actions: [
      ...(liveActions.length ? liveActions : ["experiment.draft" as const]),
      ...queued.actions,
    ],
    bypassing: startPlan?.bypassed ?? [],
    notices: startPlan ? gateNotices(startPlan.skipped) : [],
    project: experiment.project,
    summary: `Change ${experiment.name}`,
    links: [
      confirmationLink("experiment", experiment.id, experiment.name),
      ...queued.links,
    ],
    pin: [
      experiment.status,
      experiment.phases,
      pinnedFields(experiment, changes),
      queued.pin,
    ],
  });

  let experimentForUpdate = experiment;
  if (archive !== null) {
    experimentForUpdate = archive
      ? await archiveExperimentWithCleanup({
          context: req.context,
          experiment,
          linkedChanges: payload.linkedChanges,
          eventAudit: req.eventAudit,
          audit: req.audit,
          restApiBypassesReviews,
        })
      : await unarchiveExperimentWithCleanup({
          context: req.context,
          experiment,
        });
    await req.audit({
      event: archive ? "experiment.archive" : "experiment.unarchive",
      entity: { object: "experiment", id: experiment.id },
    });
  }
  let changesForUpdate = changes;
  let startAcknowledgment = {};
  let started: ReturnType<typeof startResult> = {};

  if (isStartingFromDraft) {
    // Persist the non-status changes (including any new statusUpdateSchedule)
    // BEFORE starting, so startExperiment -> executeExperimentStart resolves a
    // relative stopAfter off the real start time using the freshly-saved
    // schedule (rather than the stale pre-start draft).
    const remainingChanges = { ...changes };
    delete remainingChanges.status;
    if (Object.keys(remainingChanges).length > 0) {
      await updateExperimentToDb({
        context: req.context,
        experiment: experimentForUpdate,
        changes: remainingChanges,
      });
    }
    // Route draft->running transitions through the dedicated lifecycle method
    // so ramp lockdown, checklist, and pending-draft publish behavior stays
    // consistent across all entry points.
    const { updated, checklistItems, plan, publishedFeatureDrafts } =
      await startExperiment({
        context: req.context,
        experimentId: experiment.id,
        skipChecklist,
        bypassLockdown,
        restApiBypassesReviews,
        plan: startPlan ?? undefined,
      });
    startAcknowledgment = getStartAcknowledgment({
      checklistItems,
      skipChecklist,
      bypassLockdown,
    });
    started = startResult(plan, publishedFeatureDrafts);
    experimentForUpdate = updated;
    // All non-status changes were already persisted above; startExperiment
    // handled the transition (and resolved the schedule), so nothing remains.
    changesForUpdate = {};
  }

  const updatedExperiment =
    Object.keys(changesForUpdate).length > 0
      ? await updateExperimentToDb({
          context: req.context,
          experiment: experimentForUpdate,
          changes: changesForUpdate,
        })
      : experimentForUpdate;

  if (updatedExperiment === null) {
    throw new Error("Error happened during updating experiment.");
  }
  if (changes.variations) {
    await syncVisualChangesetsAndUrlRedirectsForExperiment({
      context: req.context,
      updated: updatedExperiment,
    });
  }

  await req.audit({
    event: "experiment.update",
    entity: {
      object: "experiment",
      id: experiment.id,
    },
    details: auditDetailsUpdate(
      experiment,
      updatedExperiment,
      startAcknowledgment,
    ),
  });

  const apiExperiment = await resolveOwnerEmail(
    await toExperimentApiInterface(
      req.context,
      updatedExperiment as ExperimentInterfaceExcludingHoldouts,
    ),
    req.context,
  );
  return {
    experiment: apiExperiment,
    ...started,
  };
});
