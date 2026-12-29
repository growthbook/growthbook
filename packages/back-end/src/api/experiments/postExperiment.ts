import {
  getAllMetricIdsFromExperiment,
  stampEndConditionArmer,
} from "shared/experiments";
import {
  parseAssignmentQuerySelection,
  parseAssignmentQueryInput,
} from "shared/util";
import {
  CLUSTER_BANDIT_NOT_SUPPORTED_MESSAGE,
  ExperimentInterfaceExcludingHoldouts,
  ExperimentTemplateInterface,
  isUnsupportedClusterBanditCombination,
  postExperimentValidator,
} from "shared/validators";
import { omit } from "lodash";
import {
  createExperiment,
  getExperimentByTrackingKey,
} from "back-end/src/models/ExperimentModel";
import { getDataSourceById } from "back-end/src/models/DataSourceModel";
import {
  assertValidClusterExperimentConfig,
  assertExperimentKeyFormat,
  getExperimentAttributeScopeProjects,
  postExperimentApiPayloadToInterface,
  PostExperimentApiPayload,
  toExperimentApiInterface,
  validateVariationIds,
} from "back-end/src/services/experiments";
import {
  assertRegisteredAttributesScoped,
  lazyAttributeScope,
} from "back-end/src/services/attributes";
import {
  assertPoweredEndHasPowerAnalysis,
  validateScheduleUpdate,
} from "back-end/src/services/experimentScheduling";
import { createApiRequestHandler } from "back-end/src/util/handler";
import { assertExperimentPrecomputedUnitDimensionIdsAreValid } from "back-end/src/services/dimensions";
import {
  resolveOwnerToUserId,
  resolveOwnerEmail,
} from "back-end/src/services/owner";
import { getMetricMap } from "back-end/src/models/MetricModel";
import {
  experimentChangeActions,
  requireConfirmation,
} from "back-end/src/services/confirmations";
import {
  assertValidExperimentPrerequisites,
  phasePrerequisites,
} from "back-end/src/services/prerequisiteParents";
import { validateChangedPhaseReferences } from "back-end/src/api/features/validations";
import { validatePhaseCustomFields } from "back-end/src/util/custom-fields";
import {
  assertExperimentPayloadCommercialFeatures,
  validateCustomFields,
} from "./validations";

const TEMPLATE_FIELDS_TO_OMIT = [
  "id",
  "organization",
  "owner",
  "dateCreated",
  "dateUpdated",
  "templateMetadata",
];

const TEMPLATE_FIELDS_TO_TRANSLATE = [
  "targeting",
  "datasource",
  "exposureQueryId",
  "exposureQueryIdentifierType",
  "goalMetrics",
  "segment",
  "skipPartialData",
];

function templateToPostExperimentDefaults(
  template: ExperimentTemplateInterface,
) {
  const templateWithoutFieldsToTranslate = omit(template, [
    ...TEMPLATE_FIELDS_TO_OMIT,
    ...TEMPLATE_FIELDS_TO_TRANSLATE,
  ]);

  return {
    ...templateWithoutFieldsToTranslate,
    datasourceId: template.datasource || undefined,
    metrics: template.goalMetrics,
    segmentId: template.segment,
    inProgressConversions:
      template.skipPartialData === undefined
        ? undefined
        : template.skipPartialData
          ? ("strict" as const)
          : ("loose" as const),
    phases: [
      {
        name: "Main",
        dateStarted: new Date().toISOString(),
        coverage: template.targeting.coverage,
        condition: template.targeting.condition,
        prerequisites: template.targeting.prerequisites,
        savedGroupTargeting: template.targeting.savedGroups?.map((s) => ({
          matchType: s.match,
          savedGroups: s.ids,
        })),
      },
    ],
  };
}

export const postExperiment = createApiRequestHandler(postExperimentValidator)(
  async (req) => {
    const { owner: ownerEmail, templateId } = req.body;

    const assignmentQueryInput = parseAssignmentQueryInput(
      req.body.assignmentQuery,
      req.body.assignmentQueryId,
      "assignmentQuery",
    );

    const template = templateId
      ? await req.context.models.experimentTemplates.getById(templateId)
      : null;
    if (templateId) {
      if (!template) {
        throw new Error(`Invalid template: ${templateId}`);
      }

      if (req.body.datasourceId !== undefined) {
        throw new Error(
          "datasourceId cannot be set when templateId is provided",
        );
      }

      if (req.body.assignmentQuery !== undefined) {
        throw new Error(
          "assignmentQuery cannot be set when templateId is provided",
        );
      }
      if (req.body.assignmentQueryId !== undefined) {
        throw new Error(
          "assignmentQueryId cannot be set when templateId is provided",
        );
      }
    }

    /**
     * req.body without the grouped assignmentQuery, which assignmentQueryInput
     * already folded into the flat fields. Read these, not req.body.
     */
    const body = omit(req.body, "assignmentQuery");
    const fields = {
      ...(template ? templateToPostExperimentDefaults(template) : {}),
      ...body,
    };

    const assignmentQueryId =
      assignmentQueryInput.id ?? (template?.exposureQueryId || undefined);
    if (assignmentQueryId === undefined) {
      throw new Error(
        "assignmentQueryId is required unless provided by the template",
      );
    }

    // Validate projects - We can remove this validation when ExperimentModel is migrated to BaseModel
    if (fields.project) {
      await req.context.models.projects.ensureProjectsExist([fields.project]);
    }

    if (!req.context.permissions.canCreateExperiment(fields)) {
      req.context.permissions.throwPermissionError();
    }

    assertExperimentPayloadCommercialFeatures(req.context, {
      postStratificationEnabled: fields.postStratificationEnabled,
      decisionFrameworkSettings: fields.decisionFrameworkSettings,
      metricOverrides: fields.metricOverrides,
      defaultDashboardId: fields.defaultDashboardId,
      isClusterExperiment: fields.isClusterExperiment,
    });

    const datasource = fields.datasourceId
      ? await getDataSourceById(req.context, fields.datasourceId)
      : null;
    if (fields.datasourceId && !datasource) {
      throw new Error(`Invalid data source: ${fields.datasourceId}`);
    }

    const requestedIdentifierType =
      assignmentQueryInput.identifierType ??
      (template?.exposureQueryIdentifierType || undefined);
    const parsed = datasource
      ? parseAssignmentQuerySelection(
          datasource.settings.queries?.exposure ?? [],
          {
            exposureQueryId: assignmentQueryId,
            identifierType: requestedIdentifierType,
            onOmitted: template ? "defaultToFirst" : "requireUnambiguous",
            /**
             * Errors name the template's field: a template's selection is set
             * on the template, not in this body.
             */
            field: template ? "exposureQuery" : "assignmentQuery",
            scope: {
              project: fields.project ?? "",
              datasourceProjects: datasource.projects,
            },
          },
        )
      : null;
    if (parsed && !parsed.ok) {
      throw new Error(
        templateId
          ? `Template "${templateId}": ${parsed.error.replace(/\.$/, "")}. Update the template's assignment settings.`
          : parsed.error,
      );
    }
    const payload: PostExperimentApiPayload = {
      ...fields,
      assignmentQueryId,
      assignmentQueryIdentifierType: parsed
        ? parsed.identifierType
        : requestedIdentifierType,
    };

    if (
      isUnsupportedClusterBanditCombination({
        type: payload.type,
        isClusterExperiment: payload.isClusterExperiment,
      })
    ) {
      throw new Error(CLUSTER_BANDIT_NOT_SUPPORTED_MESSAGE);
    }

    await assertExperimentKeyFormat(
      req.context,
      payload.trackingKey,
      payload.datasourceId,
    );

    // check if tracking key is unique (skip the lookup entirely if the caller
    // is bypassing the duplicate check and the org doesn't require uniqueness)
    const requireUniqueTrackingKeys =
      !!req.organization.settings?.requireUniqueExperimentTrackingKeys;
    if (requireUniqueTrackingKeys || !payload.bypassDuplicateKeyCheck) {
      const existingByTrackingKey = await getExperimentByTrackingKey(
        req.context,
        payload.trackingKey,
      );
      if (existingByTrackingKey) {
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

    await validateCustomFields(
      payload.customFields,
      req.context,
      payload.project,
    );

    if (payload.defaultDashboardId) {
      const dashboard = await req.context.models.dashboards.getById(
        payload.defaultDashboardId,
      );
      if (!dashboard) {
        throw new Error(`Invalid dashboard: ${payload.defaultDashboardId}`);
      }
    }
    const ownerId =
      (await resolveOwnerToUserId(ownerEmail, req.context, { strict: true })) ??
      req.context.actingUserId;

    // Validate that specified metrics exist and belong to the organization
    const metricGroups = await req.context.models.metricGroups.getAll();
    const metricIds = getAllMetricIdsFromExperiment(
      {
        goalMetrics: payload.metrics,
        secondaryMetrics: payload.secondaryMetrics,
        guardrailMetrics: payload.guardrailMetrics,
        activationMetric: payload.activationMetric,
      },
      true,
      metricGroups,
    );
    const map = await getMetricMap(req.context);
    if (metricIds.length) {
      if (!datasource) {
        throw new Error("Must provide a datasource when including metrics");
      }
      for (let i = 0; i < metricIds.length; i++) {
        const metric = map.get(metricIds[i]);
        if (metric) {
          // Make sure it is tied to the same datasource as the experiment
          if (datasource.id && metric.datasource !== datasource.id) {
            throw new Error(
              "Metrics must be tied to the same datasource as the experiment: " +
                metricIds[i],
            );
          }
        } else {
          // check to see if this metric is actually a metric group
          const metricGroup = await req.context.models.metricGroups.getById(
            metricIds[i],
          );
          if (metricGroup) {
            // Make sure it is tied to the same datasource as the experiment
            if (datasource.id && metricGroup.datasource !== datasource.id) {
              throw new Error(
                "Metrics must be tied to the same datasource as the experiment: " +
                  metricIds[i],
              );
            }
          } else {
            // new metric that's not recognized...
            throw new Error("Unknown metric: " + metricIds[i]);
          }
        }
      }
    }

    await assertValidClusterExperimentConfig({
      context: req.context,
      datasource,
      current: {
        isClusterExperiment: payload.isClusterExperiment,
        exposureQueryId: payload.assignmentQueryId,
        exposureQueryIdentifierType: payload.assignmentQueryIdentifierType,
        clusterSubUnitIdentifier: payload.clusterSubUnitIdentifier,
        goalMetrics: payload.metrics,
        secondaryMetrics: payload.secondaryMetrics,
        guardrailMetrics: payload.guardrailMetrics,
        activationMetric: payload.activationMetric,
      },
      metricMap: map,
      metricGroups,
      wrapIdentifierError: templateId
        ? (message) => `Template "${templateId}": ${message}`
        : undefined,
    });

    if (payload.variations) {
      validateVariationIds(payload.variations);
    }

    if (payload.precomputedUnitDimensionIds !== undefined) {
      await assertExperimentPrecomputedUnitDimensionIdsAreValid({
        context: req.context,
        datasource,
        exposureQueryId: payload.assignmentQueryId,
        exposureQueryIdentifierType: payload.assignmentQueryIdentifierType,
        dimensionIds: payload.precomputedUnitDimensionIds,
      });
    }

    // Validate attributionModel + lookbackOverride consistency
    if (
      payload.attributionModel === "lookbackOverride" &&
      !payload.lookbackOverride
    ) {
      throw new Error(
        "lookbackOverride is required when attributionModel is 'lookbackOverride'",
      );
    }

    // If lookbackOverride is provided in the payload, it must have the right
    // attribution model
    if (
      (payload.attributionModel ?? "firstExposure") !== "lookbackOverride" &&
      payload.lookbackOverride !== undefined
    ) {
      throw new Error(
        "lookbackOverride is only allowed when attributionModel is 'lookbackOverride'",
      );
    }

    // Opt-in attribute registration check (org-level setting). Applies to the
    // experiment's hashAttribute/fallbackAttribute and every phase's condition.
    const attributeScope = lazyAttributeScope(() =>
      getExperimentAttributeScopeProjects(req.context, {
        project: payload.project,
      }),
    );
    await assertRegisteredAttributesScoped(
      req.context,
      {
        hashAttribute: payload.hashAttribute,
        fallbackAttribute: payload.fallbackAttribute,
      },
      "experiment",
      undefined,
      attributeScope,
    );
    for (const phase of payload.phases ?? []) {
      await assertRegisteredAttributesScoped(
        req.context,
        { condition: phase.condition },
        "experiment phase",
        undefined,
        attributeScope,
      );
    }

    // transform into exp interface; set sane defaults
    const newExperiment = postExperimentApiPayloadToInterface(
      {
        ...payload,
        ...(ownerId ? { owner: ownerId } : {}),
      },
      req.organization,
      datasource,
    );

    // Same validation as PUT /schedule; existingSchedule is null on create.
    if (payload.statusUpdateSchedule) {
      validateScheduleUpdate({
        context: req.context,
        experimentType: payload.type ?? "standard",
        status: newExperiment.status,
        archived: !!newExperiment.archived,
        phaseStart:
          newExperiment.phases[newExperiment.phases.length - 1]?.dateStarted,
        existingSchedule: null,
        variations: newExperiment.variations,
        goalMetrics: newExperiment.goalMetrics,
        incoming: payload.statusUpdateSchedule,
      });
      // A new experiment has no power analysis yet.
      await assertPoweredEndHasPowerAnalysis(
        req.context,
        undefined,
        payload.statusUpdateSchedule,
      );
    }

    // Updates stamp who armed a data-driven end as they normalize the
    // schedule; a create has no such step.
    if (newExperiment.statusUpdateSchedule?.endCondition) {
      newExperiment.statusUpdateSchedule = {
        ...newExperiment.statusUpdateSchedule,
        endCondition: stampEndConditionArmer(
          newExperiment.statusUpdateSchedule.endCondition,
          req.context.armer,
        ),
      };
    }

    await validateChangedPhaseReferences(newExperiment.phases, [], req.context);
    await validatePhaseCustomFields({
      phases: newExperiment.phases,
      existingPhases: [],
      project: payload.project,
      customFieldsModel: req.context.models.customFields,
    });
    await assertValidExperimentPrerequisites(
      req.context,
      phasePrerequisites(newExperiment.phases),
    );

    // Created running, stopped or with a scheduled start: judged as a change
    // from a draft of itself.
    await requireConfirmation(req.context, {
      actions: [
        "experiment.create",
        ...experimentChangeActions(
          {
            ...newExperiment,
            status: "draft",
            statusUpdateSchedule: undefined,
          },
          newExperiment,
        ),
      ],
      project: newExperiment.project,
      summary: `Create ${newExperiment.name}`,
      links: [],
      pin: null,
    });

    const experiment = await createExperiment({
      data: newExperiment,
      context: req.context,
    });

    if (ownerId) {
      // add owner as watcher
      await req.context.models.watch.upsertWatch({
        userId: ownerId,
        item: experiment.id,
        type: "experiments",
      });
    }

    const apiExperiment = await resolveOwnerEmail(
      await toExperimentApiInterface(
        req.context,
        experiment as ExperimentInterfaceExcludingHoldouts,
      ),
      req.context,
    );
    return {
      experiment: apiExperiment,
    };
  },
);
