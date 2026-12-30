import { webcrypto as crypto } from "node:crypto";
import { createHash } from "crypto";
import { z } from "zod";
import uniqid from "uniqid";
import groupBy from "lodash/groupBy";
import isEqual from "lodash/isEqual";
import omit from "lodash/omit";
import uniqBy from "lodash/uniqBy";
import uniqWith from "lodash/uniqWith";
import type { Request } from "express";
import {
  Attributes,
  AutoExperiment,
  FeatureRule as FeatureDefinitionRule,
  GrowthBook,
} from "@growthbook/growthbook";
import {
  MergeResultChanges,
  NodeHandler,
  PrerequisiteStateResult,
  buildReverseDependencyIndex,
  checkIfRevisionNeedsReview,
  entityTargetsProject,
  evalDeterministicPrereqValue,
  evaluatePrerequisiteState,
  fillRevisionFromFeature,
  filterEnvironmentsByFeature,
  filterProjectsByEnvironmentWithNull,
  getApplicableEnvIds,
  getRuleAttributeScopeProjectIds,
  getConfigBackingKey,
  getConfigBackingPatch,
  getDependentFeatures,
  getSavedGroupsValuesFromGroupMap,
  isProductionEnvironment,
  getTargetingProjectIds,
  isDefined,
  namespacesToMap,
  qaOverrideAppliesToConnection,
  sortQaOverrides,
  recursiveWalk,
  ruleAppliesToEnv,
  TargetingScopedEntity,
  stemRuleId,
  stripConfigExtends,
  toApiNamespace,
  getValidation,
  validateFeatureValue,
  contextualBanditTargetingServes,
  monitoringConfigToApi,
  getInterleavingFeatureDefId,
  interleavingInPayloadScope,
  interleavingPrerequisiteIds,
  interleavingTargetingServes,
  interleavingVariationsList,
  parseInterleavingRankerConfig,
  hasCustomJs,
  hasNonHttpRedirect,
  isCrossOriginRedirect,
} from "shared/util";
import {
  getConnectionSDKCapabilities,
  getPayloadAllowedKeys,
  getSavedGroupPayloadStrategy,
  withoutUnsupportedSavedGroupCapabilities,
  findAllReferencedSavedGroupIds,
  forEachRemoteGroupIdInCondition,
  getDerivedRemoteGroups,
  parseDerivedGroupId,
  readSavedGroupReferenceId,
  savedGroupFormatFromConnection,
  SavedGroupPayloadStrategy,
  SDKCapability,
  buildConstantValueMap,
  ConstantValueMap,
} from "shared/sdk-versioning";
import { ConstantInterface } from "shared/types/constant";
import {
  rampActionFootprint,
  featurePublishFootprint,
  holdoutEnvsForChange,
} from "shared/permissions";
import {
  getActiveVariations,
  getLatestPhaseVariations,
} from "shared/experiments";
import cloneDeep from "lodash/cloneDeep";
import {
  GroupMap,
  SavedGroupPayloadMap,
  SavedGroupsValues,
  SavedGroupInterface,
} from "shared/types/saved-group";
import { clone } from "lodash";
import { VisualChangesetInterface } from "shared/types/visual-changeset";
import { ArchetypeAttributeValues } from "shared/types/archetype";
import {
  AutoExperimentWithMetadata,
  ContextualBanditDefinitions,
  ExperimentMetadata,
  FeatureDefinition,
  FeatureMetadata,
  InterleavingDefinitions,
  QaOverrideMetadata,
} from "shared/types/sdk";
import { ProjectInterface } from "shared/types/project";
import {
  ApiFeatureEnvironment,
  ApiFeatureEnvironmentV2,
  apiFeatureRevisionV2Validator,
  apiFeatureRevisionValidator,
  ApiFeatureRule,
  ApiFeatureRuleV2,
  ApiFeatureWithRevisions,
  ApiFeatureWithRevisionsV2,
  ContextualBanditInterface,
  EventUser,
  eventUserLegacyLabel,
  eventUserToApiEventUser,
  HoldoutInterface,
  InterleavingInterface,
  resolveSavedGroupsInput,
  eventUserIdentity,
  RevisionRampAction,
  SdkConnectionCacheAuditContext,
  RampScheduleInterface,
} from "shared/validators";
import {
  AttributeMap,
  ExperimentRefRule,
  ExperimentRule,
  FeatureDraftChanges,
  FeatureEnvironment,
  FeatureInterface,
  FeaturePrerequisite,
  FeatureRule,
  FeatureTestResult,
  ForceRule,
  RolloutRule,
} from "shared/types/feature";
import {
  Environment,
  OrganizationInterface,
  SDKAttribute,
  SDKAttributeSchema,
} from "shared/types/organization";
import { ExperimentInterface, ExperimentPhase } from "shared/types/experiment";
import { ExperimentQaOverrideInterface } from "shared/types/experiment-qa-override";
import { FeatureRevisionInterface } from "shared/types/feature-revision";
import { URLRedirectInterface } from "shared/types/url-redirect";
import { SafeRolloutInterface } from "shared/types/safe-rollout";
import {
  SavedGroupFormat,
  SDKConnectionInterface,
} from "shared/types/sdk-connection";
import {
  getReviewAuthorityFootprint,
  governingReviewProjectsForFeature,
  getRevisionReviewRequirement,
  liveRevisionFromFeature,
  mergeRevision,
  type ReviewAuthorityFootprint,
  getEnvsForRampTarget,
  HOLDOUT_HASH_VERSION,
} from "shared/util";
import { measureSdkPayloadSize } from "shared/health";
import { getAutoExperimentAccess } from "back-end/src/services/autoExperiments";
import { assertStorableFeatureValue } from "back-end/src/util/storableFeatureValue";
import { armerActor } from "back-end/src/util/armingApiKeyId";
import {
  FeatureValues,
  mapChangedFeatureValues,
} from "back-end/src/util/featureValues";
import {
  FeatureDefinitionSources,
  getSafeRolloutIdsForFeatureDefinitions,
  getSavedGroupIdsForFeatureDefinitions,
  loadSavedGroupsWithNested,
} from "back-end/src/util/featureDefinitionReferences.util";
import { ApiReqContext } from "back-end/types/api";
import {
  assertRegisteredAttributes,
  ruleAttributeProjectMatch,
} from "back-end/src/services/attributes";
import {
  buildCbVisualAutoExperiment,
  CB_PAYLOAD_WARN_BYTES,
  CB_PAYLOAD_WARN_FRACTION,
  CbVisualExperiment,
  filterCbVisualExperimentsByProject,
  getContextualBanditPrerequisiteDependents,
  filterServedCbVisualExperiments,
  getCbVisualPrerequisiteIds,
  measureContextualBanditPayload,
  recordContextualBanditPayloadMetrics,
} from "back-end/src/services/contextualBanditPayload";
import { getResolvableValues } from "back-end/src/services/resolvableValues";
import {
  getAllFeatures,
  getAllFeaturesWithoutEditorFields,
  getFeatureProjectsByIds,
  loadLiveRevision,
} from "back-end/src/models/FeatureModel";
import {
  getAllExperimentsForStaleGraph,
  getAllPayloadExperiments,
  getAllURLRedirectExperiments,
  getAllVisualExperiments,
} from "back-end/src/models/ExperimentModel";
import {
  getAllCbVisualExperiments,
  getContextualBanditsWithVisualChangesets,
} from "back-end/src/models/VisualChangesetModel";
import {
  applyNamespaceToPayload,
  buildPayloadMetadata,
  getFeatureDefinition,
  getHoldoutFeatureDefId,
  mergeConditionAndSavedGroups,
  pairedWeightsToPositional,
  prerequisiteParentConditions,
  buildPrerequisiteProjectReach,
  expandPayloadKeysForPrerequisites,
  experimentMapForFeatures,
  featuresWithPrerequisiteClosure,
  getPrerequisiteIdsInFeatures,
  getVisualExperimentPrerequisiteDependents,
  getVisualExperimentPrerequisiteIds,
  getReferenceIdsInFeatures,
  filterRefreshableSDKConnections,
} from "back-end/src/util/features";
import { bucketRulesByEnv } from "back-end/src/util/toLegacy";
import {
  QaPlans,
  QaServing,
  applyQaServing,
  planQaOverridesByExperiment,
  qaOverrideMetadata,
  targetingOf,
} from "back-end/src/util/qaOverrides";
import { ReqContext } from "back-end/types/request";
import { BadRequestError, SoftWarningError } from "back-end/src/util/errors";
import { getSDKPayloadCacheLocation } from "back-end/src/models/SdkConnectionCacheModel";
import { logger } from "back-end/src/util/logger";
import { resolveRampTargets } from "back-end/src/util/flattenRules";
import { Counter, Histogram, metrics } from "back-end/src/util/metrics";
import { getEnvironments } from "back-end/src/util/organization.util";
import { promiseAllChunks } from "back-end/src/util/promise";
import { SDKPayloadKey } from "back-end/types/sdk-payload";
import {
  ApiFeatureEnvSettings,
  ApiFeatureEnvSettingsRules,
} from "back-end/src/api/features/postFeature";
import { triggerWebhookJobs } from "back-end/src/jobs/updateAllJobs";
import {
  createRevision,
  featureRevisionId,
  getRevision,
  normalizeRulesInputToV2,
} from "back-end/src/models/FeatureRevisionModel";
import { findSDKConnectionsByOrganization } from "back-end/src/models/SdkConnectionModel";
import {
  estimateCacheDocumentBytes,
  getSdkPayloadSizeLimitBytes,
  recordSdkPayloadSize,
} from "back-end/src/services/sdkPayloadSize";
import { RampMonitoredRuleInfo } from "back-end/src/models/RampScheduleModel";
import {
  getContextForAgendaJobByOrgObject,
  getEnvironmentIdsFromOrg,
} from "./organizations";

export function generateFeaturesPayload({
  features,
  experimentMap,
  environment,
  groupMap,
  constants,
  constantMap: providedConstantMap,
  prereqStateCache = {},
  safeRolloutMap,
  holdoutsMap,
  includeProjectIdInMetadata,
  includeCustomFieldsInMetadata,
  allowedCustomFieldsInMetadata,
  includeTagsInMetadata,
  includeExperimentScheduleInMetadata,
  projectsMap,
  capabilities,
  savedGroupFormat,
  organization,
  savedGroupStrategy,
  includeRuleIds,
  includeExperimentNames,
  cbMap,
  includeDraftExperimentRefs,
  qaPlans,
  rampMonitoredRuleMap,
  payloadProjects,
  carriedPrerequisiteIds,
}: {
  features: FeatureInterface[];
  experimentMap: Map<string, ExperimentInterface>;
  environment: string;
  groupMap: GroupMap;
  constants?: ConstantInterface[];
  // Optional pre-built per-environment constant map (see SDKPayloadRawData).
  // When omitted, it's built here from `constants` + `environment`.
  constantMap?: ConstantValueMap | null;
  prereqStateCache?: Record<string, PrerequisiteStateResult>;
  safeRolloutMap: Map<string, SafeRolloutInterface>;
  holdoutsMap: Map<
    string,
    { holdout: HoldoutInterface; holdoutExperiment: ExperimentInterface }
  >;
  includeProjectIdInMetadata?: boolean;
  includeCustomFieldsInMetadata?: boolean;
  allowedCustomFieldsInMetadata?: string[];
  includeTagsInMetadata?: boolean;
  includeExperimentScheduleInMetadata?: boolean;
  projectsMap?: Map<string, ProjectInterface>;
  capabilities?: SDKCapability[];
  savedGroupFormat?: SavedGroupFormat;
  organization?: OrganizationInterface;
  savedGroupStrategy?: SavedGroupPayloadStrategy;
  includeRuleIds?: boolean;
  includeExperimentNames?: boolean;
  cbMap?: Map<string, ContextualBanditInterface>;
  includeDraftExperimentRefs?: boolean;
  qaPlans?: QaPlans;
  rampMonitoredRuleMap?: Map<string, RampMonitoredRuleInfo>;
  payloadProjects?: string[];
  // Carried by prerequisite closure: built against their own delivery scope,
  // since the connection's projects would filter away every rule they have.
  carriedPrerequisiteIds?: Set<string>;
}): Record<string, FeatureDefinition> {
  const defs: Record<string, FeatureDefinition> = {};
  const newFeatures = reduceFeaturesWithPrerequisites(
    features,
    environment,
    prereqStateCache,
  );

  // Resolve `@const:` references at payload-build time (per environment). Use a
  // caller-provided map when present (the bulk refresh builds it once per env);
  // otherwise build it here. Skip entirely when the org has no constants — zero
  // overhead for the common case.
  const constantMap =
    providedConstantMap !== undefined
      ? providedConstantMap
      : constants?.length
        ? buildConstantValueMap(constants, environment)
        : null;

  newFeatures.forEach((feature) => {
    const reportedCycles = new Set<string>();
    const def = getFeatureDefinition({
      feature,
      environment,
      groupMap,
      experimentMap,
      safeRolloutMap,
      holdoutsMap,
      capabilities,
      savedGroupFormat,
      organization,
      savedGroupStrategy,
      includeRuleIds,
      includeExperimentNames,
      includeDraftExperimentRefs,
      qaPlans,
      rampMonitoredRuleMap,
      metadataOptions: {
        includeProjectIdInMetadata,
        includeCustomFieldsInMetadata,
        allowedCustomFieldsInMetadata,
        includeTagsInMetadata,
        includeExperimentScheduleInMetadata,
      },
      projectsMap,
      payloadProjects: carriedPrerequisiteIds?.has(feature.id)
        ? (getTargetingProjectIds(feature) ?? [])
        : payloadProjects,
      cbMap,
      constantMap: constantMap ?? undefined,
      onConstantCycle: (key) => {
        if (reportedCycles.has(key)) return;
        reportedCycles.add(key);
        logger.warn(
          {
            organization: organization?.id,
            feature: feature.id,
            environment,
            constant: key,
          },
          "Cyclic constant reference detected during SDK payload generation; left unresolved",
        );
      },
    });
    if (def) {
      defs[feature.id] = def;
    }
  });

  return defs;
}

function buildHoldoutsMapForProjects(
  holdoutsMap: Map<
    string,
    { holdout: HoldoutInterface; holdoutExperiment: ExperimentInterface }
  >,
  projects: string[],
): Map<
  string,
  { holdout: HoldoutInterface; holdoutExperiment: ExperimentInterface }
> {
  const result = new Map<
    string,
    { holdout: HoldoutInterface; holdoutExperiment: ExperimentInterface }
  >();
  holdoutsMap.forEach((value, id) => {
    const { holdout } = value;
    const allowed =
      projects.length === 0 ||
      holdout.projects.length === 0 ||
      holdout.projects.some((p) => projects.includes(p));
    if (allowed) result.set(id, value);
  });
  return result;
}

// Caller must pass holdouts map already filtered by project (e.g. buildHoldoutsMapForProjects).
export function generateHoldoutsPayload({
  holdoutsMap,
  groupMap,
  capabilities,
  savedGroupFormat,
  savedGroupStrategy: providedSavedGroupStrategy,
}: {
  holdoutsMap: Map<
    string,
    { holdout: HoldoutInterface; holdoutExperiment: ExperimentInterface }
  >;
  groupMap: GroupMap;
  capabilities?: SDKCapability[];
  savedGroupFormat?: SavedGroupFormat;
  savedGroupStrategy?: SavedGroupPayloadStrategy;
}): Record<string, FeatureDefinition> {
  // Holdouts share the payload's savedGroups map, so they need the same format
  // as every other feature. No organization is passed here, so inlining is not
  // available; getFeatureDefinitionsResponse handles that later.
  const savedGroupStrategy =
    providedSavedGroupStrategy ??
    getSavedGroupPayloadStrategy({
      capabilities,
      savedGroupFormat,
      groupMap,
    });
  const holdoutDefs: Record<string, FeatureDefinition> = {};
  holdoutsMap.forEach((holdoutWithExperiment) => {
    const exp = holdoutWithExperiment.holdoutExperiment;
    const holdout = holdoutWithExperiment.holdout;
    if (!exp) return;

    const mainPhase = exp.phases[0];
    if (!mainPhase) return;

    const rule: FeatureDefinitionRule = {
      id: getHoldoutFeatureDefId(holdout.id),
      coverage: mainPhase.coverage,
      hashAttribute: exp.hashAttribute,
      seed: mainPhase.seed,
      hashVersion: HOLDOUT_HASH_VERSION,
      variations: ["holdoutcontrol", "holdouttreatment"],
      weights: mainPhase.variationWeights,
      key: exp.trackingKey,
      phase: `${exp.phases.length - 1}`,
      meta: [{ key: "0" }, { key: "1" }],
    };

    const condition = mergeConditionAndSavedGroups({
      savedGroupStrategy,
      condition: mainPhase.condition,
      savedGroups: mainPhase.savedGroups,
    });
    if (condition) {
      // Same last step every other rule producer takes. Without it a holdout
      // authored with the condition builder's "is in saved group" operator
      // keeps `$inGroup` in a format that does not use it.
      savedGroupStrategy.finalizeCondition(condition);
      rule.condition = condition;
    }

    holdoutDefs[getHoldoutFeatureDefId(holdout.id)] = {
      defaultValue: "genpop",
      rules: [rule],
    };
  });
  return holdoutDefs;
}

export function generateInterleavingsPayload({
  interleavings,
  environment,
  projects,
  savedGroupStrategy,
  metadataOptions,
  projectsMap,
}: {
  interleavings: InterleavingInterface[];
  environment: string;
  projects: string[];
  savedGroupStrategy: SavedGroupPayloadStrategy;
  metadataOptions?: Parameters<typeof buildPayloadMetadata>[1];
  projectsMap?: Map<string, ProjectInterface>;
}): {
  features: Record<string, FeatureDefinition>;
  interleavings?: InterleavingDefinitions;
} {
  const features: Record<string, FeatureDefinition> = {};
  // Null-prototype: an interleaving key may be `__proto__`, which on a plain
  // object would set the prototype instead of adding an entry.
  const defs: InterleavingDefinitions = Object.create(null);
  interleavings.forEach((il) => {
    if (!interleavingInPayloadScope(il, environment, projects)) return;

    let variations: InterleavingDefinitions[string]["variations"];
    try {
      variations = interleavingVariationsList(il.variations).map((v) => ({
        key: v.key,
        config: parseInterleavingRankerConfig(v.config),
      }));
    } catch (e) {
      logger.error(
        { err: e, interleavingId: il.id },
        "Skipping interleaving with an invalid ranker config",
      );
      return;
    }
    defs[il.key] = {
      trackingKey: il.trackingKey,
      hashAttribute: il.hashAttribute,
      seed: il.seed,
      variations,
    };

    const id = getInterleavingFeatureDefId(il.key);
    const rule: FeatureDefinitionRule = {
      id,
      force: { interleave: true },
      coverage: il.coverage,
      hashAttribute: il.hashAttribute,
      seed: il.seed,
      hashVersion: 2,
    };

    const condition = mergeConditionAndSavedGroups({
      savedGroupStrategy,
      condition: il.condition,
      savedGroups: il.savedGroups,
    });
    if (condition) {
      savedGroupStrategy.finalizeCondition(condition);
      rule.condition = condition;
    }
    if (il.prerequisites?.length) {
      rule.parentConditions = prerequisiteParentConditions(
        il.prerequisites,
        savedGroupStrategy,
      );
      savedGroupStrategy.finalizeCondition(rule.parentConditions);
    }

    features[id] = {
      defaultValue: il.variations.control.key,
      rules: [rule],
    };

    // Without it reducePayload's project and tag filters drop the flag, which
    // takes the interleaving's definition down with it
    if (metadataOptions) {
      const metadata = buildPayloadMetadata<FeatureMetadata>(
        { project: il.project, tags: il.tags },
        metadataOptions,
        projectsMap,
      );
      if (metadata) features[id].metadata = metadata;
    }
  });

  return {
    features,
    interleavings: Object.keys(defs).length > 0 ? defs : undefined,
  };
}

export type VisualExperiment = {
  type: "visual";
  experiment: ExperimentInterface;
  visualChangeset: VisualChangesetInterface;
};
export type URLRedirectExperiment = {
  type: "redirect";
  experiment: ExperimentInterface;
  urlRedirect: URLRedirectInterface;
};

// An auto experiment split into one entry per QA override. `experiment` carries
// the phase that override serves, `configuredPhase` the experiment's own.
type QaExpanded<T> = T & {
  qa?: { serving: QaServing; configuredPhase: ExperimentPhase };
};

export function generateAutoExperimentsPayload({
  visualExperiments,
  urlRedirectExperiments,
  cbVisualExperiments,
  groupMap,
  features,
  environment,
  prereqStateCache = {},
  includeProjectIdInMetadata,
  includeCustomFieldsInMetadata,
  allowedCustomFieldsInMetadata,
  includeTagsInMetadata,
  includeExperimentScheduleInMetadata,
  projectsMap,
  capabilities,
  savedGroupFormat,
  organization,
  savedGroupStrategy: providedSavedGroupStrategy,
  includeExperimentNames,
  qaPlans,
}: {
  visualExperiments: VisualExperiment[];
  urlRedirectExperiments: URLRedirectExperiment[];
  cbVisualExperiments: CbVisualExperiment[];
  groupMap: GroupMap;
  features: FeatureInterface[];
  environment: string;
  prereqStateCache?: Record<string, PrerequisiteStateResult>;
  includeProjectIdInMetadata?: boolean;
  includeCustomFieldsInMetadata?: boolean;
  allowedCustomFieldsInMetadata?: string[];
  includeTagsInMetadata?: boolean;
  includeExperimentScheduleInMetadata?: boolean;
  projectsMap?: Map<string, ProjectInterface>;
  capabilities?: SDKCapability[];
  savedGroupFormat?: SavedGroupFormat;
  organization?: OrganizationInterface;
  savedGroupStrategy?: SavedGroupPayloadStrategy;
  includeExperimentNames?: boolean;
  qaPlans?: QaPlans;
}): AutoExperimentWithMetadata[] {
  const savedGroupStrategy =
    providedSavedGroupStrategy ??
    getSavedGroupPayloadStrategy({
      capabilities,
      savedGroupFormat,
      groupMap,
      organization,
    });
  const savedGroups = getSavedGroupsValuesFromGroupMap(groupMap);
  const isValidSDKExperiment = (
    e: AutoExperimentWithMetadata | null,
  ): e is AutoExperimentWithMetadata => !!e;

  // A draft with QA overrides is served as one auto experiment per override,
  // each on the phase that override serves. Split here so the prerequisite
  // reduction below sees the phase that is actually served.
  const withQaServings = <T extends VisualExperiment | URLRedirectExperiment>(
    experiments: T[],
  ): QaExpanded<T>[] =>
    experiments.flatMap((data) => {
      const { experiment: e } = data;
      const servings = e.status === "draft" ? qaPlans?.get(e.id) : undefined;
      const configuredPhase = e.phases[e.phases.length - 1];
      if (!servings?.length || !configuredPhase) return [data];
      return servings.map((serving) => ({
        ...data,
        experiment: {
          ...e,
          // A copy: the prerequisite reduction below rewrites this phase, and
          // for an override that serves the experiment as configured it is
          // the same object as configuredPhase.
          phases: [...e.phases.slice(0, -1), { ...serving.phase }],
        },
        qa: { serving, configuredPhase },
      }));
    });

  const newVisualExperiments = reduceExperimentsWithPrerequisites(
    withQaServings(visualExperiments),
    features,
    environment,
    savedGroups,
    prereqStateCache,
  );

  const newURLRedirectExperiments = reduceExperimentsWithPrerequisites(
    withQaServings(urlRedirectExperiments),
    features,
    environment,
    savedGroups,
    prereqStateCache,
  );

  const sortedAutoExperiments = [
    ...newURLRedirectExperiments,
    ...newVisualExperiments,
  ];

  // Everything the auto experiment takes from a phase.
  const autoExperimentForPhase = (
    data: VisualExperiment | URLRedirectExperiment,
    phase: ExperimentPhase,
  ): AutoExperimentWithMetadata => {
    const { experiment: e } = data;

    const variations = getLatestPhaseVariations(e);

    const hasForcedVariation = e.status === "stopped" && e.releasedVariationId;

    const forcedVariation = hasForcedVariation
      ? variations.find((v) => v.id === e.releasedVariationId)
      : null;

    const condition = mergeConditionAndSavedGroups({
      savedGroupStrategy,
      condition: phase.condition,
      savedGroups: phase.savedGroups,
    });

    const prerequisites = (phase.prerequisites ?? [])
      .map((p) => {
        const condition = mergeConditionAndSavedGroups({
          savedGroupStrategy,
          condition: p.condition,
        });
        if (!condition) return null;
        return {
          id: p.id,
          condition,
        };
      })
      .filter(isDefined);

    const implementationId =
      data.type === "redirect" ? data.urlRedirect.id : data.visualChangeset.id;

    const exp: AutoExperimentWithMetadata = {
      key: e.trackingKey,
      changeId: sha256(`${e.trackingKey}_${data.type}_${implementationId}`, ""),
      status: e.status,
      variations: variations.map((v) => {
        if (data.type === "redirect") {
          const match = data.urlRedirect.destinationURLs.find(
            (d) => d.variation === v.id,
          );
          return {
            urlRedirect: match?.url || "",
          };
        }

        const match = data.visualChangeset.visualChanges.find(
          (vc) => vc.variation === v.id,
        );
        return {
          css: match?.css || "",
          js: match?.js || "",
          domMutations: match?.domMutations || [],
        };
      }) as AutoExperiment["variations"],
      hashVersion: e.hashVersion,
      hashAttribute: e.hashAttribute,
      fallbackAttribute: e.fallbackAttribute,
      disableStickyBucketing: e.disableStickyBucketing,
      bucketVersion: e.bucketVersion,
      minBucketVersion: e.minBucketVersion,
      urlPatterns:
        data.type === "redirect"
          ? [
              {
                include: true,
                pattern: data.urlRedirect.urlPattern,
                type: "simple",
              },
            ]
          : data.visualChangeset.urlPatterns,
      weights: phase.variationWeights,
      meta: variations.map((v) =>
        includeExperimentNames === true
          ? { key: v.key, name: v.name }
          : { key: v.key },
      ),
      seed: phase.seed,
      ...(includeExperimentNames === true ? { name: e.name } : {}),
      phase: `${e.phases.length - 1}`,
      force: forcedVariation ? variations.indexOf(forcedVariation) : undefined,
      condition,
      coverage: phase.coverage,
    };

    // Handle namespace
    if (phase.namespace?.enabled && phase.namespace.name) {
      applyNamespaceToPayload(
        exp,
        phase.namespace,
        namespacesToMap(organization?.settings?.namespaces),
      );
    }

    if (prerequisites.length) {
      exp.parentConditions = prerequisites;
    }

    if (data.type === "redirect" && data.urlRedirect.persistQueryString) {
      exp.persistQueryString = true;
    }

    return exp;
  };

  const buildAutoExperiment = (
    data: QaExpanded<VisualExperiment | URLRedirectExperiment>,
  ): AutoExperimentWithMetadata | null => {
    const { experiment: e, qa } = data;
    if (e.status === "stopped" && e.excludeFromPayload) return null;

    const phase = e.phases?.slice(-1)?.[0];
    if (!phase) return null;

    const exp = autoExperimentForPhase(data, phase);

    if (capabilities !== undefined) {
      if (!capabilities.includes("redirects") && data.type === "redirect")
        return null;
      if (
        !capabilities.includes("prerequisites") &&
        exp.parentConditions?.length
      )
        return null;
    }

    let qaOverride: QaOverrideMetadata | undefined;
    if (qa) {
      const configured = autoExperimentForPhase(data, qa.configuredPhase);
      qaOverride = qaOverrideMetadata(configured, e, qa.serving);
      applyQaServing(exp, e, qa.serving);
      // Each override is its own auto experiment, and the SDK skips drafts.
      exp.changeId = sha256(
        `${configured.changeId}_${qa.serving.override.id}`,
        "",
      );
      exp.status = "running";
    }

    return finalizeAutoExperiment(exp, {
      metadataSource: {
        project: e.project,
        customFields: e.customFields,
        tags: e.tags,
        statusUpdateSchedule: e.statusUpdateSchedule,
      },
      metadataOptions: {
        includeProjectIdInMetadata,
        includeCustomFieldsInMetadata,
        allowedCustomFieldsInMetadata,
        includeTagsInMetadata,
        includeExperimentScheduleInMetadata,
      },
      projectsMap,
      savedGroupStrategy,
      capabilities,
      qaOverride,
    });
  };

  const sdkExperiments: Array<AutoExperimentWithMetadata | null> =
    sortedAutoExperiments.map(buildAutoExperiment);

  const cbSdkExperiments = generateCbVisualExperimentsPayload({
    cbVisualExperiments,
    features,
    environment,
    prereqStateCache,
    capabilities,
    includeProjectIdInMetadata,
    includeTagsInMetadata,
    projectsMap,
    savedGroupStrategy,
    includeExperimentNames,
  });

  return [...sdkExperiments, ...cbSdkExperiments].filter(isValidSDKExperiment);
}

function generateCbVisualExperimentsPayload({
  cbVisualExperiments,
  features,
  environment,
  prereqStateCache,
  capabilities,
  includeProjectIdInMetadata,
  includeTagsInMetadata,
  projectsMap,
  savedGroupStrategy,
  includeExperimentNames,
}: {
  cbVisualExperiments: CbVisualExperiment[];
  features: FeatureInterface[];
  environment: string;
  prereqStateCache: Record<string, PrerequisiteStateResult>;
  capabilities?: SDKCapability[];
  includeProjectIdInMetadata?: boolean;
  includeTagsInMetadata?: boolean;
  projectsMap?: Map<string, ProjectInterface>;
  savedGroupStrategy: SavedGroupPayloadStrategy;
  includeExperimentNames?: boolean;
}): Array<AutoExperimentWithMetadata | null> {
  const served = filterServedCbVisualExperiments(
    cbVisualExperiments,
    capabilities,
  );
  if (!served.length) return [];

  const featuresMap = new Map(features.map((f) => [f.id, f]));

  return served.map((data) => {
    const { contextualBandit: cb, visualChangeset } = data;

    const { removeRule, newPrerequisites } =
      getInlinePrerequisitesReductionInfo(
        cb.prerequisites || [],
        featuresMap,
        environment,
        { organization: cb.organization, gatedBy: cb.id },
        prereqStateCache,
      );
    if (removeRule) return null;

    const parsedPrerequisites = prerequisiteParentConditions(
      newPrerequisites,
      savedGroupStrategy,
    );

    if (
      capabilities &&
      !capabilities.includes("prerequisites") &&
      parsedPrerequisites.length
    ) {
      return null;
    }

    const condition = mergeConditionAndSavedGroups({
      savedGroupStrategy,
      condition: cb.condition,
      savedGroups: cb.savedGroups,
    });

    const exp = buildCbVisualAutoExperiment({
      cbVisualExperiment: data,
      changeId: sha256(`${cb.trackingKey}_cb-visual_${visualChangeset.id}`, ""),
      condition,
      includeExperimentNames,
    });
    if (!exp) return null;

    if (parsedPrerequisites.length) {
      exp.parentConditions = parsedPrerequisites;
    }

    return finalizeAutoExperiment(exp, {
      metadataSource: {
        project: cb.project,
        tags: cb.tags,
      },
      metadataOptions: { includeProjectIdInMetadata, includeTagsInMetadata },
      projectsMap,
      savedGroupStrategy,
      capabilities,
    });
  });
}

function finalizeAutoExperiment(
  exp: AutoExperimentWithMetadata,
  {
    metadataSource,
    metadataOptions,
    projectsMap,
    savedGroupStrategy,
    capabilities,
    qaOverride,
  }: {
    metadataSource: Parameters<typeof buildPayloadMetadata>[0];
    metadataOptions: Parameters<typeof buildPayloadMetadata>[1];
    projectsMap?: Map<string, ProjectInterface>;
    savedGroupStrategy: SavedGroupPayloadStrategy;
    capabilities?: SDKCapability[];
    qaOverride?: QaOverrideMetadata;
  },
): AutoExperimentWithMetadata {
  const metadata = buildPayloadMetadata<ExperimentMetadata>(
    metadataSource,
    metadataOptions,
    projectsMap,
  );
  if (metadata) exp.metadata = metadata;
  // Sent whatever the connection's metadata options are.
  if (qaOverride) exp.metadata = { ...exp.metadata, qaOverride };

  targetingOf(exp).forEach((targeting) => {
    savedGroupStrategy.finalizeCondition(targeting.condition);
    savedGroupStrategy.finalizeCondition(targeting.parentConditions);
  });

  if (capabilities !== undefined) {
    const { removedExperimentKeys } = getPayloadAllowedKeys(capabilities);
    if (removedExperimentKeys.length) {
      return omit(exp, removedExperimentKeys) as AutoExperimentWithMetadata;
    }
  }

  return exp;
}

// The saved groups these definitions can read, with values, plus any group
// those reach through condition groups.
export async function loadSavedGroupsForDefinitions(
  context: ReqContext | ApiReqContext,
  sources: FeatureDefinitionSources,
): Promise<SavedGroupInterface[]> {
  return loadSavedGroupsWithNested(
    getSavedGroupIdsForFeatureDefinitions(sources),
    (ids) => context.models.savedGroups.getByIdsWithValues(ids),
  );
}

export async function getSavedGroupMap(
  context: ReqContext | ApiReqContext,
  savedGroups?: SavedGroupInterface[],
): Promise<GroupMap> {
  const organization = context.org;
  const attributes = organization.settings?.attributeSchema;

  const attributeMap: AttributeMap = new Map();
  attributes?.forEach((attribute) => {
    attributeMap.set(attribute.property, attribute.datatype);
  });

  // Get "SavedGroups" for an organization and build a map of the SavedGroup's Id to the actual array of IDs, respecting the type.
  const allGroups =
    typeof savedGroups === "undefined"
      ? await context.models.savedGroups.getAll()
      : savedGroups;

  function getGroupValues(
    values: string[],
    type?: string,
  ): string[] | number[] {
    if (type === "number") {
      return values.map((v) => parseFloat(v));
    }
    return values;
  }

  const groupMap: GroupMap = new Map(
    allGroups.map((group) => {
      let values: (string | number)[] = [];
      if (group.type === "list" && group.attributeKey && group.values) {
        const attributeType = attributeMap?.get(group.attributeKey);
        values = getGroupValues(group.values, attributeType);
      }
      return [
        group.id,
        {
          ...group,
          values,
        },
      ];
    }),
  );

  return groupMap;
}

// The Saved Groups and Safe Rollouts that building these features' API
// definitions can look up, instead of every one in the organization. Groups
// come without their ID lists, which definitions outside of SDK payloads never
// read.
export async function getFeatureDefinitionLookups(
  context: ReqContext | ApiReqContext,
  sources: FeatureDefinitionSources,
): Promise<{
  groupMap: GroupMap;
  safeRolloutMap: Map<string, SafeRolloutInterface>;
}> {
  const [savedGroups, safeRollouts] = await Promise.all([
    loadSavedGroupsWithNested(
      getSavedGroupIdsForFeatureDefinitions(sources),
      (ids) => context.models.savedGroups.getMetadata(ids),
    ),
    context.models.safeRollout.getByIds(
      getSafeRolloutIdsForFeatureDefinitions(sources),
    ),
  ]);
  return {
    groupMap: new Map(savedGroups.map((group) => [group.id, group])),
    safeRolloutMap: new Map(safeRollouts.map((r) => [r.id, r])),
  };
}

/**
 * Returns the ids of every saved group used by a feature or experiment, plus
 * every group those groups reference.
 */
export function getUsedSavedGroupIds(
  features: Record<string, FeatureDefinition>,
  experimentsDefinitions: AutoExperiment[],
  groupMap: GroupMap,
): Set<string> {
  const seedIds = new Set<string>();
  const addToUsedGroupIds: NodeHandler = ([key, value]) => {
    if (key === "$savedGroup") {
      const id = readSavedGroupReferenceId(value);
      if (id) seedIds.add(id);
    } else if (
      key === "$inGroup" ||
      key === "$notInGroup" ||
      key === "$savedGroups"
    ) {
      // `$savedGroups` should already have been rewritten by now. Accept it
      // anyway so a group is never dropped by mistake.
      (Array.isArray(value) ? value : [value]).forEach((v) => {
        if (typeof v === "string") seedIds.add(v);
      });
    }
  };
  // Remote groups can also appear as `__gb_remoteGroupIds` checks, for SDKs that
  // can't read their references, e.g. {"__gb_remoteGroupIds": {"$in": ["grp_1"]}}.
  // Their entries still tell the SDK which attribute to look up.
  const addConditionToUsedGroupIds = (condition: unknown) => {
    recursiveWalk(condition, addToUsedGroupIds);
    forEachRemoteGroupIdInCondition(condition, groupMap, (id) =>
      seedIds.add(id),
    );
  };
  const addTargetingToUsedGroupIds = ({
    condition,
    parentConditions,
  }: ReturnType<typeof targetingOf>[number]) => {
    addConditionToUsedGroupIds(condition);
    addConditionToUsedGroupIds(parentConditions);
  };
  Object.values(features).forEach((feature) => {
    if (!feature.rules) {
      return;
    }
    feature.rules.flatMap(targetingOf).forEach(addTargetingToUsedGroupIds);
  });
  experimentsDefinitions
    .flatMap(targetingOf)
    .forEach(addTargetingToUsedGroupIds);

  const used = findAllReferencedSavedGroupIds(seedIds, groupMap);
  // A derived group, e.g. "grp_vip:parent_id", needs its source group's entry
  // too: its lookups use the source's attribute. Checked after following
  // condition groups, which can name derived groups too. Sources are remote
  // groups, so they reference nothing further.
  [...used].forEach((id) => {
    const derived = parseDerivedGroupId(id, groupMap);
    if (derived) used.add(derived.sourceId);
  });
  return used;
}

export function filterUsedContextualBandits(
  cbMap: Map<string, ContextualBanditInterface> | undefined,
  features: Record<string, FeatureDefinition>,
  experimentsDefinitions?: AutoExperiment[],
): ContextualBanditDefinitions | undefined {
  if (!cbMap || cbMap.size === 0) return undefined;

  const usedIds = new Set<string>();
  Object.values(features).forEach((feature) => {
    feature.rules?.forEach((rule) => {
      if (rule.contextualBanditRef) {
        usedIds.add(rule.contextualBanditRef);
      }
    });
  });
  experimentsDefinitions?.forEach((exp) => {
    if (exp.contextualBanditRef) {
      usedIds.add(exp.contextualBanditRef);
    }
  });

  const map: ContextualBanditDefinitions = {};
  usedIds.forEach((id) => {
    const cb = cbMap.get(id);
    if (!cb) return;
    const activeVariations = getActiveVariations(cb.variations);
    map[id] = {
      banditVersion: cb.banditVersion,
      contexts: (cb.currentLeafWeights ?? []).map((lw) => ({
        leafId: lw.leafId,
        condition: lw.condition,
        weights: pairedWeightsToPositional(lw.weights, activeVariations),
      })),
    };
  });

  return Object.keys(map).length > 0 ? map : undefined;
}

export function isSDKConnectionAffectedByPayloadKey(
  connection: SDKConnectionInterface,
  payloadKey: SDKPayloadKey,
  treatEmptyProjectAsGlobal = false,
): boolean {
  // Environment must match
  if (connection.environment !== payloadKey.environment) {
    return false;
  }

  // Global payload keys affect all projects
  if (treatEmptyProjectAsGlobal && !payloadKey.project) {
    return true;
  }

  // If connection is global (not project scoped), it matches
  if (!connection.projects?.length) {
    return true;
  }

  // Otherwise, the connection must include the project explicitly
  return connection.projects.includes(payloadKey.project);
}

let sdkPayloadRefreshesCounter: Counter | null = null;
let sdkPayloadRefreshDurationHistogram: Histogram | null = null;

function getSdkPayloadRefreshesCounter() {
  if (!sdkPayloadRefreshesCounter) {
    sdkPayloadRefreshesCounter = metrics.getCounter("sdk_payload.refreshes");
  }
  return sdkPayloadRefreshesCounter;
}

function getSdkPayloadRefreshDurationHistogram() {
  if (!sdkPayloadRefreshDurationHistogram) {
    sdkPayloadRefreshDurationHistogram = metrics.getHistogram(
      "sdk_payload.refresh_duration_ms",
    );
  }
  return sdkPayloadRefreshDurationHistogram;
}

function recordSdkPayloadRefreshMetrics(durationMs: number) {
  try {
    getSdkPayloadRefreshesCounter().increment();
    getSdkPayloadRefreshDurationHistogram().record(durationMs);
  } catch (e) {
    logger.error({ err: e }, "Error recording sdk_payload refresh metrics");
  }
}

type QueueSDKPayloadRefreshData = {
  context: ReqContext | ApiReqContext;
  payloadKeys: SDKPayloadKey[];
  sdkConnections?: SDKConnectionInterface[];
  skipRefreshForProject?: string;
  treatEmptyProjectAsGlobal?: boolean;
  auditContext?: { event: string; model: string; id?: string };
};

// Keyed by request, not context: getContextFromReq builds a new context per call.
const pendingRefreshByRequest = new WeakMap<
  Request,
  QueueSDKPayloadRefreshData & { stackTrace: string }
>();

// This is a synchronous wrapper around refreshSDKPayloadCache
// We shouldn't need to await the refresh in most cases
export function queueSDKPayloadRefresh(data: QueueSDKPayloadRefreshData) {
  // Bulk-publish side-effect buffer: while a multi-entity commit is applying,
  // collect the affected keys instead of refreshing per write — the publisher
  // flushes one deduped refresh (at most one rebuild per SDK connection) after
  // the whole commit lands, or none if it compensated. Buffered calls drop the
  // narrowing skipRefreshForProject but keep explicit sdkConnections (a
  // connection's own settings change has no keys) and carry
  // treatEmptyProjectAsGlobal so global-entity keys keep their reach.
  const buffer = data.context.sdkPayloadRefreshBuffer;
  if (buffer && !buffer.closed) {
    buffer.keys.push(...data.payloadKeys);
    if (data.sdkConnections?.length) {
      buffer.sdkConnections = [
        ...(buffer.sdkConnections ?? []),
        ...data.sdkConnections,
      ];
    }
    buffer.treatEmptyProjectAsGlobal ||= !!data.treatEmptyProjectAsGlobal;
    return;
  }
  // Capture stack trace at the entry point to include the original caller
  const rawStack = new Error().stack || "";
  const stackTrace = rawStack.replace(/^Error.*?\n/, "");

  // Merge every refresh queued during one request into one rebuild when it ends.
  const req = data.context.req;
  const res = req?.res;
  if (
    req &&
    res &&
    !res.headersSent &&
    !res.destroyed &&
    !data.skipRefreshForProject
  ) {
    const pending = pendingRefreshByRequest.get(req);
    if (pending) {
      pending.context = data.context;
      pending.payloadKeys = uniqWith(
        [...pending.payloadKeys, ...data.payloadKeys],
        isEqual,
      );
      pending.sdkConnections = uniqBy(
        [...(pending.sdkConnections ?? []), ...(data.sdkConnections ?? [])],
        "key",
      );
      pending.treatEmptyProjectAsGlobal ||= !!data.treatEmptyProjectAsGlobal;
      return;
    }
    pendingRefreshByRequest.set(req, { ...data, stackTrace });
    res.once("close", () => {
      const merged = pendingRefreshByRequest.get(req);
      pendingRefreshByRequest.delete(req);
      if (!merged) return;
      refreshSDKPayloadCache(merged).catch((e) => {
        logger.error(e, "Error refreshing SDK Payload Cache");
      });
    });
    return;
  }

  refreshSDKPayloadCache({ ...data, stackTrace }).catch((e) => {
    logger.error(e, "Error refreshing SDK Payload Cache");
  });
}

// Live features that list `featureId` as a prerequisite — top-level or on an
// enabled rule (`getDependentFeatures` covers both). Deleting a feature that
// something still gates on dangles the reference: a top-level prerequisite is
// emitted as a `gate: true` parentCondition (see getFeatureDefinition in
// util/features.ts), and a gate whose parent feature is absent from the payload
// can never pass, so the dependent is silently dropped from every SDK payload
// (fail-closed). We scan org-wide (a dependent in an unreadable project still
// breaks) and skip archived features, which aren't served anyway. Deletes are
// infrequent, so a single lightweight whole-collection scan is acceptable.
export async function getFeaturesDependingOnAsPrerequisite(
  context: ReqContext | ApiReqContext,
  featureId: string,
): Promise<string[]> {
  const scanContext =
    context.scanContextOverride ??
    getContextForAgendaJobByOrgObject(context.org);
  // Candidates are live features only — an archived dependent isn't served, so
  // it can't be outaged. The target being deleted is usually archived (delete
  // requires it), so it needn't be in this list: getDependentFeatures matches
  // on `feature.id` alone, so a stub target suffices.
  const features = await getAllFeaturesWithoutEditorFields(scanContext, {});
  const envIds = getEnvironments(scanContext.org).map((e) => e.id);
  const reverseDependencyIndex = buildReverseDependencyIndex(features);
  const featuresMap = new Map(features.map((f) => [f.id, f]));
  const dependents = getDependentFeatures(
    { id: featureId } as FeatureInterface,
    features,
    envIds,
    reverseDependencyIndex,
    featuresMap,
  );
  return dependents.filter((id) => id !== featureId);
}

// Block deleting a feature that live features still list as a prerequisite —
// deletion would dangle their gate and drop them from the SDK payload. Matches
// the copy style of assertConstantArchivable / assertSavedGroupDeletable.
// Unarchived experiments whose latest phase gates on `featureId`. Projected
// loader — reads only id/status/phases.prerequisites.
export async function getExperimentsDependingOnAsPrerequisite(
  context: ReqContext | ApiReqContext,
  featureId: string,
): Promise<string[]> {
  const scanContext =
    context.scanContextOverride ??
    getContextForAgendaJobByOrgObject(context.org);
  const experiments = await getAllExperimentsForStaleGraph(scanContext);
  return experiments
    .filter((e) =>
      e.phases.slice(-1)[0]?.prerequisites?.some((p) => p.id === featureId),
    )
    .map((e) => e.id);
}

// Contextual bandits whose served targeting gates on `featureId`.
export async function getContextualBanditsDependingOnAsPrerequisite(
  context: ReqContext | ApiReqContext,
  featureId: string,
): Promise<string[]> {
  const scanContext =
    context.scanContextOverride ??
    getContextForAgendaJobByOrgObject(context.org);
  const bandits = await scanContext.models.contextualBandits.getAll();
  return bandits
    .filter(
      (cb) =>
        contextualBanditTargetingServes(cb) &&
        cb.prerequisites?.some((p) => p.id === featureId),
    )
    .map((cb) => cb.id);
}

export async function getInterleavingsDependingOnAsPrerequisite(
  context: ReqContext | ApiReqContext,
  featureId: string,
): Promise<string[]> {
  const scanContext =
    context.scanContextOverride ??
    getContextForAgendaJobByOrgObject(context.org);
  const interleavings = await scanContext.models.interleavings.getAll();
  return interleavings
    .filter(
      (il) =>
        interleavingTargetingServes(il) &&
        il.prerequisites?.some((p) => p.id === featureId),
    )
    .map((il) => il.id);
}

export async function assertFeatureDeletable(
  context: ReqContext | ApiReqContext,
  featureId: string,
): Promise<void> {
  const [features, experiments, bandits, interleavings] = await Promise.all([
    getFeaturesDependingOnAsPrerequisite(context, featureId),
    getExperimentsDependingOnAsPrerequisite(context, featureId),
    getContextualBanditsDependingOnAsPrerequisite(context, featureId),
    getInterleavingsDependingOnAsPrerequisite(context, featureId),
  ]);
  if (
    !features.length &&
    !experiments.length &&
    !bandits.length &&
    !interleavings.length
  ) {
    return;
  }
  // Count only — the dependent scan is org-wide (so a dependent in a project
  // the caller can't read still blocks), so naming ids would disclose
  // cross-project resources. Mirrors assertSavedGroupDeletable / assertConstantArchivable.
  const parts = [
    [features.length, "live Feature Flag(s)"],
    [experiments.length, "Experiment(s)"],
    [bandits.length, "Contextual Bandit(s)"],
    [interleavings.length, "Interleaving Experiment(s)"],
  ]
    .filter(([n]) => n)
    .map(([n, label]) => `${n} ${label}`)
    .join(" and ");
  throw new BadRequestError(
    `Cannot delete Feature Flag: it is still used as a prerequisite by ${parts}. Remove these references first.`,
  );
}

function servedAutoExperiments(
  experiments: Iterable<ExperimentInterface>,
  {
    includeVisualExperiments,
    includeRedirectExperiments,
  }: {
    includeVisualExperiments?: boolean;
    includeRedirectExperiments?: boolean;
  },
): ExperimentInterface[] {
  return [...experiments].filter(
    (e) =>
      (includeVisualExperiments && e.hasVisualChangesets) ||
      (includeRedirectExperiments && e.hasURLRedirects),
  );
}

// Bandits behind contextual-bandit-ref rules and visual changesets. Their
// targeting is compiled into the payload, so the saved groups it names must
// load too.
async function getPayloadContextualBandits(
  context: ReqContext | ApiReqContext,
  features: FeatureInterface[],
  cbVisualExperiments: CbVisualExperiment[],
): Promise<Map<string, ContextualBanditInterface>> {
  const map = new Map(
    cbVisualExperiments.map((e) => [e.contextualBandit.id, e.contextualBandit]),
  );
  const ids = getReferenceIdsInFeatures(
    features,
    "contextual-bandit-ref",
  ).filter((id) => !map.has(id));
  if (!ids.length) return map;
  const bandits = await context.models.contextualBandits.getByIds(ids);
  for (const cb of bandits) map.set(cb.id, cb);
  return map;
}

// Holdout targeting lives on the holdout's experiment, which the payload
// experiments never include.
function getPayloadHoldoutExperiments(
  holdoutsMaps: Iterable<SDKPayloadRawData["holdoutsMap"]>,
): ExperimentInterface[] {
  const experiments: ExperimentInterface[] = [];
  for (const holdoutsMap of holdoutsMaps) {
    for (const { holdoutExperiment } of holdoutsMap.values()) {
      if (holdoutExperiment) experiments.push(holdoutExperiment);
    }
  }
  return experiments;
}

export async function refreshSDKPayloadCache({
  context: baseContext,
  payloadKeys,
  skipRefreshForProject,
  sdkConnections: sdkConnectionsToUpdate = [],
  treatEmptyProjectAsGlobal = false,
  auditContext: initialAuditContext,
  stackTrace,
}: {
  context: ReqContext | ApiReqContext;
  payloadKeys: SDKPayloadKey[];
  sdkConnections?: SDKConnectionInterface[];
  skipRefreshForProject?: string;
  treatEmptyProjectAsGlobal?: boolean;
  auditContext?: { event: string; model: string; id?: string };
  stackTrace?: string;
}) {
  // This is a background job, so switch to using a background context
  // This is required so that we have full read access to the entire org's data
  const context = getContextForAgendaJobByOrgObject(baseContext.org);

  logger.debug(
    `Refreshing SDK Payloads for ${context.org.id}: ${JSON.stringify(
      payloadKeys,
    )}`,
  );

  // Ignore any old environments which don't exist anymore
  const allowedEnvs = new Set(getEnvironmentIdsFromOrg(context.org));
  payloadKeys = payloadKeys.filter((k) => allowedEnvs.has(k.environment));

  // Remove any projects to skip
  if (skipRefreshForProject) {
    payloadKeys = payloadKeys.filter(
      (k) => k.project !== skipRefreshForProject,
    );
  }

  // If no environments are affected, we don't need to update anything
  if (!payloadKeys.length && !sdkConnectionsToUpdate.length) {
    logger.debug(
      { orgId: context.org.id, auditContext: initialAuditContext },
      "[sdk-payload] refresh skipped — no environments affected",
    );
    return;
  }

  const storageLocation = getSDKPayloadCacheLocation();
  const refreshStartedAt = performance.now();

  // Clear any cache entries for legacy API keys since they can't be tracked individually
  try {
    await context.models.sdkConnectionCache.deleteAllLegacyCacheEntries();
  } catch (e) {
    logger.warn(e, "Failed to delete legacy cache entries");
  }

  // With no payload cache configured there is nowhere to store a pre-built
  // payload: the cache upsert at the end of this function is the only consumer
  // of the built contents, and every reader (SDK endpoint, webhooks, proxy)
  // generates the payload itself on a cache miss. In that case this function
  // only has to work out WHICH connections are affected and notify them.
  const storesPayloads = storageLocation !== "none";

  // First load only what deciding the affected connections needs: the payload
  // experiments (phase prerequisites) and the features (prerequisite edges and
  // projects). Building payloads needs the full feature documents; the decision
  // alone can use the lean loader getFeaturesDependingOnAsPrerequisite also
  // uses (same JIT migration and permission filter, editor-only fields
  // projected out, no Mongoose hydration).
  const experimentMap = await getAllPayloadExperiments(context);
  const allFeatures = storesPayloads
    ? await getAllFeatures(context)
    : await getAllFeaturesWithoutEditorFields(context);

  // Only an all-projects dependent needs the project list, and this context is
  // fresh, so its cache is cold — don't pay for the query otherwise.
  const hasAllProjectsFeature = allFeatures.some((f) => f.targetingAllProjects);

  // Widen before matching connections; a no-op when no prerequisite crosses a
  // project boundary.
  payloadKeys = expandPayloadKeysForPrerequisites(
    payloadKeys,
    buildPrerequisiteProjectReach(
      allFeatures,
      hasAllProjectsFeature ? await context.getAllProjectIds() : [],
      experimentMap,
      [
        ...getVisualExperimentPrerequisiteDependents(experimentMap.values()),
        ...getContextualBanditPrerequisiteDependents(
          await getContextualBanditsWithVisualChangesets(context),
        ),
      ],
    ),
  );

  // Widening can reintroduce a project the caller asked to skip.
  if (skipRefreshForProject) {
    payloadKeys = payloadKeys.filter(
      (k) => k.project !== skipRefreshForProject,
    );
  }

  // Everything that decides which connections are affected (the widening above
  // and this match) must stay above the early returns below.
  const sdkConnections = filterRefreshableSDKConnections(
    payloadKeys.length
      ? await findSDKConnectionsByOrganization(context)
      : sdkConnectionsToUpdate,
  );

  const connectionsUpdated = sdkConnections.filter(
    (connection) =>
      sdkConnectionsToUpdate.some((c) => c.key === connection.key) ||
      payloadKeys.some((k) =>
        isSDKConnectionAffectedByPayloadKey(
          connection,
          k,
          treatEmptyProjectAsGlobal,
        ),
      ),
  );

  // If there are no changes, we don't need to do anything
  if (!connectionsUpdated.length) {
    const durationMs = Math.round(performance.now() - refreshStartedAt);
    recordSdkPayloadRefreshMetrics(durationMs);
    logger.info(
      {
        orgId: context.org.id,
        payloadKeys,
        auditContext: initialAuditContext,
        durationMs,
      },
      "[sdk-payload] refresh skipped — no matching SDK connections",
    );
    return;
  }

  // Shared epilogue: record metrics and notify webhooks/proxies/CDN for the
  // affected connections. These consumers take connection identities (and the
  // widened payload keys) and fetch payloads themselves, so on the cached path
  // this must run after the upserts below.
  const finish = () => {
    const durationMs = Math.round(performance.now() - refreshStartedAt);
    recordSdkPayloadRefreshMetrics(durationMs);
    logger.info(
      {
        orgId: context.org.id,
        connectionKeys: connectionsUpdated.map((c) => c.key),
        connectionCount: connectionsUpdated.length,
        payloadKeys,
        cacheLocation: storageLocation,
        auditContext: initialAuditContext,
        durationMs,
      },
      "[sdk-payload] refresh completed",
    );

    triggerWebhookJobs(context, payloadKeys, connectionsUpdated, true).catch(
      (e) => {
        logger.error(e, "Error triggering webhook jobs");
      },
    );
  };

  if (!storesPayloads) {
    finish();
    return;
  }

  const safeRolloutMap =
    await context.models.safeRollout.getAllPayloadSafeRollouts();
  const allEnvironmentsToUpdate = Array.from(
    new Set(connectionsUpdated.map((c) => c.environment)),
  );
  const holdoutsMapByEnv: Record<string, SDKPayloadRawData["holdoutsMap"]> = {};
  for (const environment of allEnvironmentsToUpdate) {
    holdoutsMapByEnv[environment] =
      await context.models.holdout.getAllPayloadHoldouts(environment);
  }
  const [
    allVisualExperiments,
    allURLRedirectExperiments,
    allCbVisualExperiments,
  ] = await Promise.all([
    getAllVisualExperiments(context, experimentMap),
    getAllURLRedirectExperiments(context, experimentMap),
    getAllCbVisualExperiments(context),
  ]);
  const cbMap = await getPayloadContextualBandits(
    context,
    allFeatures,
    allCbVisualExperiments,
  );
  const interleavings =
    await context.models.interleavings.getAllPayloadInterleavings();
  const orgEnvironments = getEnvironments(context.org);
  const allQaOverrides = orgEnvironments.some(
    (e) => !isProductionEnvironment(e),
  )
    ? await context.models.experimentQaOverrides.getAllForPayload()
    : [];
  // Holdouts, contextual bandits, interleavings and QA overrides carry
  // targeting the features and experiments do not.
  const savedGroups = await loadSavedGroupsForDefinitions(context, {
    features: allFeatures,
    experiments: [
      ...experimentMap.values(),
      ...getPayloadHoldoutExperiments(Object.values(holdoutsMapByEnv)),
    ],
    bandits: cbMap.values(),
    interleavings,
    qaOverrides: allQaOverrides.map((o) => o.filters),
  });
  const groupMap = await getSavedGroupMap(context, savedGroups);
  const constants = await getResolvableValues(context);
  const rampMonitoredRuleMap =
    await context.models.rampSchedules.getPayloadRampMonitoredRuleMap();

  // Only reached when payloads are built, i.e. allFeatures holds full documents.
  const rawData: Omit<SDKPayloadRawData, "holdoutsMap"> = {
    features: allFeatures,
    featuresMap: new Map(allFeatures.map((f) => [f.id, f])),
    experimentMap,
    groupMap,
    safeRolloutMap,
    savedGroups,
    visualExperiments: allVisualExperiments,
    urlRedirectExperiments: allURLRedirectExperiments,
    cbVisualExperiments: allCbVisualExperiments,
    rampMonitoredRuleMap,
    constants,
    cbMap,
    interleavings,
  };

  // Build the constant value map once per environment (parsing each JSON
  // constant once), shared across every connection in that env — rather than
  // rebuilding it inside generateFeaturesPayload per connection.
  const constantMapByEnv: Record<string, ConstantValueMap | null> = {};
  for (const environment of allEnvironmentsToUpdate) {
    constantMapByEnv[environment] = constants.length
      ? buildConstantValueMap(constants, environment)
      : null;
  }

  if (sdkConnections.some((c) => c.includeProjectIdInMetadata)) {
    const allProjects = await context.models.projects.getAll();
    rawData.projectsMap = new Map(allProjects.map((p) => [p.id, p]));
  }

  if (allQaOverrides.length) {
    rawData.qaOverridesByEnvironment = new Map(
      Object.entries(groupBy(allQaOverrides, "environment")),
    );
  }

  const payloadSizeLimitBytes = await getSdkPayloadSizeLimitBytes();

  const promises = connectionsUpdated.map((connection) => {
    const env = connection.environment;
    const holdoutsMap = holdoutsMapByEnv[env];

    return async () => {
      try {
        const capabilities = withoutUnsupportedSavedGroupCapabilities(
          getConnectionSDKCapabilities(connection),
          connection,
        );
        const environmentDoc = context.org?.settings?.environments?.find(
          (e) => e.id === env,
        );
        const filteredProjects = filterProjectsByEnvironmentWithNull(
          connection.projects || [],
          environmentDoc,
          true,
        );

        const contents = await buildSDKPayloadForConnection({
          context,
          connection: {
            capabilities,
            environment: env,
            projects: filteredProjects,
            includeReferencedPrerequisites:
              connection.includeReferencedPrerequisites,
            encryptPayload: connection.encryptPayload,
            encryptionKey: connection.encryptionKey,
            includeVisualExperiments: connection.includeVisualExperiments,
            includeDraftExperiments: connection.includeDraftExperiments,
            includeDraftExperimentRefs: connection.includeDraftExperimentRefs,
            includeExperimentNames: connection.includeExperimentNames,
            includeRedirectExperiments: connection.includeRedirectExperiments,
            allowCustomJs: connection.allowCustomJs,
            allowCrossOriginRedirects: connection.allowCrossOriginRedirects,
            includeRuleIds: connection.includeRuleIds,
            hashSecureAttributes: connection.hashSecureAttributes,
            savedGroupFormat: savedGroupFormatFromConnection(connection),
            includeProjectIdInMetadata: connection.includeProjectIdInMetadata,
            includeCustomFieldsInMetadata:
              connection.includeCustomFieldsInMetadata,
            allowedCustomFieldsInMetadata:
              connection.allowedCustomFieldsInMetadata,
            includeTagsInMetadata: connection.includeTagsInMetadata,
            includeExperimentScheduleInMetadata:
              connection.includeExperimentScheduleInMetadata,
            qaOverrides: qaOverridesForConnection({
              overrides: rawData.qaOverridesByEnvironment?.get(env),
              connection: {
                id: connection.id,
                environment: env,
                projects: filteredProjects,
              },
              environments: orgEnvironments,
            }),
          },
          data: {
            ...rawData,
            holdoutsMap,
            constantMap: constantMapByEnv[env],
          },
        });

        const auditContext: SdkConnectionCacheAuditContext | undefined =
          initialAuditContext
            ? {
                dateUpdated: new Date(),
                event: initialAuditContext.event,
                model: initialAuditContext.model,
                id: initialAuditContext.id,
                stack: stackTrace || "",
                connection: connection as unknown as Record<string, unknown>,
              }
            : undefined;

        const json = JSON.stringify(contents);
        if (payloadSizeLimitBytes !== null) {
          await recordSdkPayloadSize(
            context,
            connection,
            measureSdkPayloadSize(
              contents,
              estimateCacheDocumentBytes(json, auditContext),
              payloadSizeLimitBytes,
              connection.payloadSize ?? null,
            ),
          );
        }
        await context.models.sdkConnectionCache.upsert(
          connection.key,
          json,
          auditContext,
        );
      } catch (e) {
        logger.error(e, "Error updating SDK connection cache");
      }
    };
  });

  // There may be many SDK connection caches to update
  // Batch the promises in chunks of 4 at a time to avoid overloading Mongo
  await promiseAllChunks(promises, 4);

  finish();
}

export type FeatureDefinitionsResponseArgs = {
  features: Record<string, FeatureDefinition>;
  experiments?: AutoExperiment[];
  dateUpdated: Date | null;
  encryptPayload?: boolean;
  encryptionKey?: string;
  includeDraftExperiments?: boolean;
  attributes?: SDKAttributeSchema;
  secureAttributeSalt?: string;
  projects?: string[];
  capabilities: SDKCapability[];
  usedSavedGroups: SavedGroupInterface[];
  savedGroupFormat?: SavedGroupFormat;
  savedGroupStrategy?: SavedGroupPayloadStrategy;
  contextualBandits?: ContextualBanditDefinitions;
  interleavings?: InterleavingDefinitions;
  organization: OrganizationInterface;
};
export async function getFeatureDefinitionsResponse({
  features,
  experiments,
  dateUpdated,
  encryptPayload,
  encryptionKey,
  includeDraftExperiments,
  attributes,
  secureAttributeSalt,
  capabilities,
  usedSavedGroups,
  contextualBandits,
  interleavings,
  savedGroupFormat,
  savedGroupStrategy: providedSavedGroupStrategy,
  organization,
}: FeatureDefinitionsResponseArgs): Promise<{
  features: Record<string, FeatureDefinition>;
  experiments?: AutoExperiment[];
  dateUpdated: Date | null;
  encryptedFeatures?: string;
  encryptedExperiments?: string;
  savedGroups?: SavedGroupsValues | SavedGroupPayloadMap;
  encryptedSavedGroups?: string;
  contextualBandits?: ContextualBanditDefinitions;
  encryptedContextualBandits?: string;
  interleavings?: InterleavingDefinitions;
  encryptedInterleavings?: string;
}> {
  features = cloneDeep(features);
  let processedExperiments: AutoExperiment[] =
    experiments !== undefined ? cloneDeep(experiments) : [];
  usedSavedGroups = cloneDeep(usedSavedGroups);

  if (experiments !== undefined && !includeDraftExperiments) {
    processedExperiments = processedExperiments.filter(
      (e) => e.status !== "draft",
    );
  }

  // Worked out once and used for both parts below: whether the conditions
  // still need inlining, and what shape the `savedGroups` field takes. Working
  // them out separately is how they end up disagreeing, which would leave
  // operators with nothing to look up.
  const savedGroupStrategy =
    providedSavedGroupStrategy ??
    getSavedGroupPayloadStrategy({
      capabilities,
      savedGroupFormat,
      groupMap: new Map(usedSavedGroups.map((sg) => [sg.id, sg])),
      organization,
    });

  // When called from buildSDKPayloadForConnection, getFeatureDefinition already
  // inlined these; this pass is a no-op there. It exists for the other entry
  // points into this function, which build their features elsewhere.
  if (
    savedGroupStrategy.format === "inline" &&
    usedSavedGroups?.length > 0 &&
    organization
  ) {
    // Safety net for an SDK that cannot look up references. Expand any
    // `$savedGroups` that got this far, then inline the `$inGroup` operators it
    // produced. Does nothing on the normal path, where neither is left.
    const inlineSavedGroups = (condition: unknown) => {
      recursiveWalk(
        condition,
        savedGroupStrategy.createSavedGroupsOperatorHandler(),
      );
      savedGroupStrategy.finalizeCondition(condition);
    };
    for (const k in features) {
      if (features[k]?.rules) {
        for (const rule of features[k].rules ?? []) {
          for (const targeting of targetingOf(rule)) {
            if (targeting.condition) {
              inlineSavedGroups(targeting.condition);
            }
            if (targeting.parentConditions) {
              inlineSavedGroups(targeting.parentConditions);
            }
          }
        }
      }
    }
  }

  const hasSecureAttributes = attributes?.some((a) =>
    ["secureString", "secureString[]"].includes(a.datatype),
  );
  if (attributes && hasSecureAttributes && secureAttributeSalt !== undefined) {
    features = applyFeatureHashing(features, attributes, secureAttributeSalt);

    if (experiments !== undefined) {
      processedExperiments = applyExperimentHashing(
        processedExperiments,
        attributes,
        secureAttributeSalt,
      );
    }

    usedSavedGroups = applySavedGroupHashing(
      usedSavedGroups,
      attributes,
      secureAttributeSalt,
    );
  }

  const savedGroupsForPayload =
    savedGroupStrategy.buildSavedGroupsPayload(usedSavedGroups);

  const contextualBanditsForPayload = capabilities.includes("contextualBandits")
    ? contextualBandits
    : undefined;
  const interleavingsForPayload = capabilities.includes("interleaving")
    ? interleavings
    : undefined;

  if (
    contextualBanditsForPayload &&
    Object.keys(contextualBanditsForPayload).length > 0
  ) {
    const cbStats = measureContextualBanditPayload(
      contextualBanditsForPayload,
      features,
    );
    const totalBytes = Buffer.byteLength(
      JSON.stringify({
        features,
        experiments: processedExperiments,
        savedGroups: savedGroupsForPayload,
        contextualBandits: contextualBanditsForPayload,
      }),
    );
    recordContextualBanditPayloadMetrics(cbStats, totalBytes);
    const logData = {
      orgId: organization?.id,
      ...cbStats,
      totalBytes,
    };
    if (
      cbStats.cbBytes > CB_PAYLOAD_WARN_BYTES ||
      (totalBytes > 0 &&
        cbStats.cbBytes / totalBytes > CB_PAYLOAD_WARN_FRACTION)
    ) {
      logger.warn(
        logData,
        "[sdk-payload] contextual bandit payload size above threshold",
      );
    } else {
      logger.debug(logData, "[sdk-payload] contextual bandit payload size");
    }
  }

  if (!encryptPayload || !encryptionKey) {
    return {
      features,
      ...(experiments !== undefined && { experiments: processedExperiments }),
      dateUpdated,
      savedGroups: savedGroupsForPayload,
      ...(contextualBanditsForPayload !== undefined && {
        contextualBandits: contextualBanditsForPayload,
      }),
      ...(interleavingsForPayload !== undefined && {
        interleavings: interleavingsForPayload,
      }),
    };
  }

  const encryptedFeatures = await encrypt(
    JSON.stringify(features),
    encryptionKey,
  );
  const encryptedExperiments =
    experiments !== undefined
      ? await encrypt(JSON.stringify(processedExperiments), encryptionKey)
      : undefined;

  const encryptedSavedGroups = savedGroupsForPayload
    ? await encrypt(JSON.stringify(savedGroupsForPayload), encryptionKey)
    : undefined;

  const encryptedContextualBandits = contextualBanditsForPayload
    ? await encrypt(JSON.stringify(contextualBanditsForPayload), encryptionKey)
    : undefined;

  const encryptedInterleavings = interleavingsForPayload
    ? await encrypt(JSON.stringify(interleavingsForPayload), encryptionKey)
    : undefined;

  return {
    features: {},
    ...(experiments !== undefined && { experiments: [] }),
    dateUpdated,
    encryptedFeatures,
    ...(encryptedExperiments !== undefined && { encryptedExperiments }),
    encryptedSavedGroups: encryptedSavedGroups,
    ...(encryptedContextualBandits !== undefined && {
      encryptedContextualBandits,
    }),
    ...(encryptedInterleavings !== undefined && {
      encryptedInterleavings,
    }),
  };
}

export type FeatureDefinitionArgs = {
  context: ReqContext | ApiReqContext;
  capabilities: SDKCapability[];
  environment?: string;
  projects?: string[] | null;
  encryptPayload?: boolean;
  encryptionKey?: string;
  includeVisualExperiments?: boolean;
  includeDraftExperiments?: boolean;
  includeDraftExperimentRefs?: boolean;
  includeExperimentNames?: boolean;
  includeRedirectExperiments?: boolean;
  allowCustomJs?: boolean;
  allowCrossOriginRedirects?: boolean;
  includeRuleIds?: boolean;
  includeProjectIdInMetadata?: boolean;
  includeCustomFieldsInMetadata?: boolean;
  allowedCustomFieldsInMetadata?: string[];
  includeTagsInMetadata?: boolean;
  includeExperimentScheduleInMetadata?: boolean;
  hashSecureAttributes?: boolean;
  savedGroupFormat?: SavedGroupFormat;
  includeReferencedPrerequisites?: boolean;
  sdkConnectionId?: string;
};

// Pre-fetched data to build one connection's payload. Bulk refresh shares this and adds holdoutsMap per env; may include visualExperiments/urlRedirectExperiments to avoid repeated DB queries.
export type SDKPayloadRawData = {
  features: FeatureInterface[];
  experimentMap: Map<string, ExperimentInterface>;
  groupMap: GroupMap;
  safeRolloutMap: Map<string, SafeRolloutInterface>;
  savedGroups: SavedGroupInterface[];
  holdoutsMap: Map<
    string,
    { holdout: HoldoutInterface; holdoutExperiment: ExperimentInterface }
  >;
  visualExperiments?: VisualExperiment[];
  urlRedirectExperiments?: URLRedirectExperiment[];
  cbVisualExperiments?: CbVisualExperiment[];
  projectsMap?: Map<string, ProjectInterface>;
  rampMonitoredRuleMap?: Map<string, RampMonitoredRuleInfo>;
  // Bandits behind contextual-bandit-ref rules and visual changesets, loaded
  // once for every connection a refresh builds.
  cbMap?: Map<string, ContextualBanditInterface>;
  interleavings?: InterleavingInterface[];
  constants?: ConstantInterface[];
  // Pre-built per-environment constant value map. Hoisted out of
  // generateFeaturesPayload so the bulk refresh builds it once per env (next to
  // holdoutsMapByEnv) instead of re-parsing every JSON constant for every
  // connection. When omitted, generateFeaturesPayload builds it from `constants`.
  constantMap?: ConstantValueMap | null;
  // Hoisted for the same reason as `constantMap`: prerequisite closure needs it
  // per connection. Built in buildSDKPayloadForConnection when omitted.
  featuresMap?: Map<string, FeatureInterface>;
  qaOverridesByEnvironment?: Map<string, ExperimentQaOverrideInterface[]>;
};

// Payload-relevant subset of SDK connection (plus derived capabilities). Pass through encryptPayload + encryptionKey; effective key is derived inside buildSDKPayloadForConnection.
export type ConnectionPayloadOptions = {
  capabilities: SDKCapability[];
  environment: string;
  projects: string[] | null;
  includeReferencedPrerequisites?: boolean;
  encryptPayload?: boolean;
  encryptionKey?: string;
  includeVisualExperiments?: boolean;
  includeDraftExperiments?: boolean;
  includeDraftExperimentRefs?: boolean;
  includeExperimentNames?: boolean;
  includeRedirectExperiments?: boolean;
  allowCustomJs?: boolean;
  allowCrossOriginRedirects?: boolean;
  includeRuleIds?: boolean;
  hashSecureAttributes?: boolean;
  savedGroupFormat?: SavedGroupFormat;
  includeProjectIdInMetadata?: boolean;
  includeCustomFieldsInMetadata?: boolean;
  allowedCustomFieldsInMetadata?: string[];
  includeTagsInMetadata?: boolean;
  includeExperimentScheduleInMetadata?: boolean;
  qaOverrides?: Map<string, ExperimentQaOverrideInterface[]>;
};

// The production check is a second safeguard for overrides saved before
// their environment became production.
export function qaOverridesForConnection({
  overrides,
  connection,
  environments,
}: {
  overrides: ExperimentQaOverrideInterface[] | undefined;
  // [] serves every project, null serves none.
  connection: {
    id: string;
    environment: string;
    projects: string[] | null | undefined;
  };
  environments: Environment[];
}): Map<string, ExperimentQaOverrideInterface[]> | undefined {
  if (!overrides?.length) return undefined;
  if (connection.projects === null) return undefined;
  const env = environments.find((e) => e.id === connection.environment);
  if (!env || isProductionEnvironment(env)) return undefined;
  const scope = { ...connection, projects: connection.projects ?? [] };
  const byExperiment = new Map(
    Object.entries(
      groupBy(
        sortQaOverrides(overrides).filter((o) =>
          qaOverrideAppliesToConnection(o, scope),
        ),
        "experiment",
      ),
    ),
  );
  return byExperiment.size ? byExperiment : undefined;
}

// Full input for building one connection's SDK payload
export type SDKPayloadBuildInput = {
  context: ReqContext | ApiReqContext;
  connection: ConnectionPayloadOptions;
  data: SDKPayloadRawData;
};

// Keep only holdout defs that are referenced by at least one feature rule.
function pruneUnreferencedHoldouts(
  holdouts: Record<string, FeatureDefinition>,
  features: Record<string, FeatureDefinition>,
): Record<string, FeatureDefinition> {
  const referenced = new Set<string>();
  for (const k in features) {
    for (const rule of features[k]?.rules ?? []) {
      const pcId = rule.parentConditions?.[0]?.id;
      if (pcId?.startsWith("$holdout:")) referenced.add(pcId);
    }
  }
  return Object.fromEntries(
    Object.entries(holdouts).filter(([key]) => referenced.has(key)),
  );
}

export async function buildSDKPayloadForConnection(
  input: SDKPayloadBuildInput,
): Promise<FeatureDefinitionSDKPayload> {
  const { context, connection, data } = input;
  const {
    capabilities,
    environment = "production",
    projects,
    includeReferencedPrerequisites,
    encryptPayload,
    encryptionKey,
    includeDraftExperiments,
    includeExperimentNames,
    includeRuleIds,
    hashSecureAttributes,
    savedGroupFormat,
    includeProjectIdInMetadata,
    includeCustomFieldsInMetadata,
    allowedCustomFieldsInMetadata,
    includeTagsInMetadata,
    includeExperimentScheduleInMetadata,
    qaOverrides,
  } = connection;
  const autoExperimentAccess = getAutoExperimentAccess(context.org, connection);
  const includeVisualExperiments = autoExperimentAccess.visualEditor;
  const includeRedirectExperiments = autoExperimentAccess.urlRedirects;
  // A changeset or redirect that needs what isn't allowed is left out whole,
  // as the SDK does, rather than served with part of a variation missing.
  const servesVisualChangeset = (changeset: VisualChangesetInterface) =>
    autoExperimentAccess.customJs || !hasCustomJs(changeset.visualChanges);
  const servesRedirect = (redirect: URLRedirectInterface) =>
    !hasNonHttpRedirect(redirect) &&
    (autoExperimentAccess.crossOriginRedirects ||
      !isCrossOriginRedirect(redirect));

  if (projects === null) {
    return {
      features: {},
      experiments: [],
      dateUpdated: new Date(),
      savedGroups: {},
    };
  }

  const projectList = projects && projects.length > 0 ? projects : [];
  const scopedFeatures =
    projectList.length > 0
      ? data.features.filter((f) =>
          projectList.some((p) => entityTargetsProject(f, p)),
        )
      : data.features;

  const allCbVisualExperiments = includeVisualExperiments
    ? filterCbVisualExperimentsByProject(
        data.cbVisualExperiments ?? (await getAllCbVisualExperiments(context)),
        projectList,
      ).filter((e) => servesVisualChangeset(e.visualChangeset))
    : [];

  const filteredExperimentMap =
    projectList.length > 0
      ? new Map(
          [...data.experimentMap.entries()].filter(([, exp]) =>
            projectList.includes(exp.project || ""),
          ),
        )
      : data.experimentMap;

  // Skipped when the connection can't evaluate prerequisites at all — those
  // features are folded or excluded downstream, so carrying parents is waste.
  const canEvaluatePrerequisites =
    capabilities === undefined || capabilities.includes("prerequisites");
  const { features: filteredFeatures, carried: carriedPrerequisiteIds } =
    includeReferencedPrerequisites &&
    canEvaluatePrerequisites &&
    projectList.length > 0
      ? featuresWithPrerequisiteClosure({
          features: scopedFeatures,
          featuresMap:
            data.featuresMap ?? new Map(data.features.map((f) => [f.id, f])),
          experimentMap: data.experimentMap,
          seedIds: [
            ...getVisualExperimentPrerequisiteIds(
              servedAutoExperiments(filteredExperimentMap.values(), {
                includeVisualExperiments,
                includeRedirectExperiments,
              }),
            ),
            ...getCbVisualPrerequisiteIds(allCbVisualExperiments, capabilities),
            ...(capabilities.includes("interleaving")
              ? interleavingPrerequisiteIds(
                  data.interleavings ?? [],
                  environment,
                  projectList,
                )
              : []),
          ],
          environment,
        })
      : { features: scopedFeatures, carried: new Set<string>() };

  const featureExperimentMap = experimentMapForFeatures(
    data.experimentMap,
    filteredFeatures,
    projectList,
  );

  // Fresh cache per connection (one env per connection); keyed by prereq id only
  const prereqStateCache: Record<string, PrerequisiteStateResult> = {};

  const allVisualExperiments = (
    data.visualExperiments != null
      ? data.visualExperiments.filter((e) =>
          filteredExperimentMap.has(e.experiment.id),
        )
      : await getAllVisualExperiments(context, filteredExperimentMap)
  ).filter((e) => servesVisualChangeset(e.visualChangeset));
  const allURLRedirectExperiments = (
    data.urlRedirectExperiments != null
      ? data.urlRedirectExperiments.filter((e) =>
          filteredExperimentMap.has(e.experiment.id),
        )
      : await getAllURLRedirectExperiments(context, filteredExperimentMap)
  ).filter((e) => servesRedirect(e.urlRedirect));

  const holdoutsMapForConnection = buildHoldoutsMapForProjects(
    data.holdoutsMap,
    projectList,
  );

  // Load projects map if metadata is requested and not already provided in bulk data
  let projectsMap: Map<string, ProjectInterface> | undefined = data.projectsMap;
  if (includeProjectIdInMetadata && !projectsMap) {
    const allProjects = await context.models.projects.getAll();
    projectsMap = new Map(allProjects.map((p) => [p.id, p]));
  }

  const cbMap =
    data.cbMap ??
    (await getPayloadContextualBandits(
      context,
      filteredFeatures,
      allCbVisualExperiments,
    ));

  // One strategy for the whole payload, so every part uses the same format.
  const savedGroupStrategy = getSavedGroupPayloadStrategy({
    capabilities,
    savedGroupFormat,
    groupMap: data.groupMap,
    organization: context.org,
  });

  // Planned once, so flag rules and auto experiments serve each override to
  // the same testers.
  const qaPlans = planQaOverridesByExperiment({
    experiments: data.experimentMap,
    overrides: qaOverrides,
    compileTargeting: (targeting) =>
      mergeConditionAndSavedGroups({ savedGroupStrategy, ...targeting }),
  });

  const featureDefinitions = generateFeaturesPayload({
    features: filteredFeatures,
    environment,
    groupMap: data.groupMap,
    constants: data.constants,
    constantMap: data.constantMap,
    experimentMap: featureExperimentMap,
    prereqStateCache,
    safeRolloutMap: data.safeRolloutMap,
    holdoutsMap: holdoutsMapForConnection,
    capabilities,
    savedGroupFormat,
    organization: context.org,
    savedGroupStrategy,
    includeRuleIds,
    includeExperimentNames: connection.includeExperimentNames,
    includeDraftExperimentRefs: connection.includeDraftExperimentRefs,
    qaPlans,
    includeProjectIdInMetadata,
    includeCustomFieldsInMetadata,
    allowedCustomFieldsInMetadata,
    includeTagsInMetadata,
    includeExperimentScheduleInMetadata,
    projectsMap,
    payloadProjects: projectList,
    carriedPrerequisiteIds,
    cbMap,
    rampMonitoredRuleMap: data.rampMonitoredRuleMap,
  });

  const holdoutFeatureDefinitions = generateHoldoutsPayload({
    holdoutsMap: holdoutsMapForConnection,
    groupMap: data.groupMap,
    savedGroupStrategy,
  });

  const experimentsDefinitions = generateAutoExperimentsPayload({
    visualExperiments: includeVisualExperiments ? allVisualExperiments : [],
    urlRedirectExperiments: includeRedirectExperiments
      ? allURLRedirectExperiments
      : [],
    cbVisualExperiments: allCbVisualExperiments,
    groupMap: data.groupMap,
    features: filteredFeatures,
    environment,
    prereqStateCache,
    capabilities,
    savedGroupFormat,
    organization: context.org,
    savedGroupStrategy,
    includeExperimentNames,
    qaPlans,
    includeProjectIdInMetadata,
    includeCustomFieldsInMetadata,
    allowedCustomFieldsInMetadata,
    includeTagsInMetadata,
    includeExperimentScheduleInMetadata,
    projectsMap,
  });

  const holdoutsInUse = pruneUnreferencedHoldouts(
    holdoutFeatureDefinitions,
    featureDefinitions,
  );

  const interleavingsPayload = capabilities.includes("interleaving")
    ? generateInterleavingsPayload({
        interleavings: data.interleavings ?? [],
        environment,
        projects: projectList,
        savedGroupStrategy,
        metadataOptions: {
          includeProjectIdInMetadata,
          includeTagsInMetadata,
        },
        projectsMap,
      })
    : undefined;

  const featuresWithHoldouts = {
    ...featureDefinitions,
    ...holdoutsInUse,
    ...interleavingsPayload?.features,
  };

  const usedSavedGroupIds = getUsedSavedGroupIds(
    featuresWithHoldouts,
    experimentsDefinitions,
    data.groupMap,
  );
  const usedSavedGroups = [
    ...data.savedGroups.filter((sg) => usedSavedGroupIds.has(sg.id)),
    // Remote groups checked against another attribute
    ...getDerivedRemoteGroups(usedSavedGroupIds, data.savedGroups),
  ];

  const contextualBanditsInUse = filterUsedContextualBandits(
    cbMap,
    featuresWithHoldouts,
    experimentsDefinitions,
  );

  let attributes: SDKAttributeSchema | undefined = undefined;
  let secureAttributeSalt: string | undefined = undefined;
  if (hashSecureAttributes) {
    secureAttributeSalt = context.org.settings?.secureAttributeSalt;
    attributes = context.org.settings?.attributeSchema;
  }

  return getFeatureDefinitionsResponse({
    features: featuresWithHoldouts,
    experiments:
      includeVisualExperiments || includeRedirectExperiments
        ? experimentsDefinitions
        : undefined,
    dateUpdated: new Date(),
    encryptPayload,
    encryptionKey,
    includeDraftExperiments,
    attributes,
    secureAttributeSalt,
    capabilities,
    usedSavedGroups,
    savedGroupStrategy,
    contextualBandits: contextualBanditsInUse,
    interleavings: interleavingsPayload?.interleavings,
    organization: context.org,
  });
}

export type FeatureDefinitionSDKPayload = {
  features: Record<string, FeatureDefinition>;
  experiments?: AutoExperiment[];
  dateUpdated: Date | null;
  encryptedFeatures?: string;
  encryptedExperiments?: string;
  savedGroups?: SavedGroupsValues | SavedGroupPayloadMap;
  encryptedSavedGroups?: string;
  contextualBandits?: ContextualBanditDefinitions;
  encryptedContextualBandits?: string;
  interleavings?: InterleavingDefinitions;
  encryptedInterleavings?: string;
};

// Bounds a pathological chain issuing a query per hop.
const MAX_PREREQUISITE_LOAD_ROUNDS = 10;

// A project-filtered load can't see a prerequisite targeting other projects, so
// closure would find nothing to carry. Costs no extra query when nothing crosses
// a project boundary.
async function loadMissingPrerequisites({
  context,
  features,
  seedIds = [],
  environment,
  experimentMap,
}: {
  context: ReqContext | ApiReqContext;
  features: FeatureInterface[];
  seedIds?: string[];
  // null follows prerequisites in every environment
  environment: string | null;
  experimentMap?: Map<string, ExperimentInterface>;
}): Promise<FeatureInterface[]> {
  const present = new Set(features.map((f) => f.id));
  const out = [...features];

  let wanted = [
    ...new Set([
      ...getPrerequisiteIdsInFeatures({ features, environment, experimentMap }),
      ...seedIds,
    ]),
  ].filter((id) => !present.has(id));

  for (
    let round = 0;
    wanted.length && round < MAX_PREREQUISITE_LOAD_ROUNDS;
    round++
  ) {
    const loaded = await getAllFeatures(context, { ids: wanted });
    if (!loaded.length) break;
    loaded.forEach((f) => {
      present.add(f.id);
      out.push(f);
    });
    wanted = getPrerequisiteIdsInFeatures({
      features: loaded,
      environment,
      experimentMap,
    }).filter((id) => !present.has(id));
  }

  return out;
}

export async function getFeatureDefinitions(
  args: FeatureDefinitionArgs,
): Promise<FeatureDefinitionSDKPayload> {
  const { context, environment = "production", projects } = args;
  const projectFilter = projects && projects.length > 0 ? projects : undefined;
  let allFeatures = await getAllFeatures(context, {
    projects: projectFilter,
  });
  const interleavings =
    await context.models.interleavings.getAllPayloadInterleavings();
  const cbVisualExperiments = args.includeVisualExperiments
    ? await getAllCbVisualExperiments(context)
    : [];
  if (projectFilter && args.includeReferencedPrerequisites) {
    allFeatures = await loadMissingPrerequisites({
      context,
      features: allFeatures,
      seedIds: interleavingPrerequisiteIds(
        interleavings,
        environment,
        projectFilter,
      ),
      environment,
    });
  }
  let experimentMap = await getAllPayloadExperiments(
    context,
    projectFilter,
    getReferenceIdsInFeatures(allFeatures, "experiment-ref"),
  );
  // Phase gates are only visible once the experiments are loaded, and a
  // carried parent can reference experiments with gates of their own.
  if (projectFilter && args.includeReferencedPrerequisites) {
    const cbSeeds = getCbVisualPrerequisiteIds(
      filterCbVisualExperimentsByProject(cbVisualExperiments, projectFilter),
      args.capabilities,
    );
    for (let round = 0; round < MAX_PREREQUISITE_LOAD_ROUNDS; round++) {
      const expanded = await loadMissingPrerequisites({
        context,
        features: allFeatures,
        seedIds: [
          ...getPrerequisiteIdsInFeatures({
            features: allFeatures,
            experimentMap,
            environment,
          }),
          ...getVisualExperimentPrerequisiteIds(
            servedAutoExperiments(experimentMap.values(), args),
          ),
          ...cbSeeds,
        ],
        environment,
      });
      if (expanded.length === allFeatures.length) break;
      allFeatures = expanded;
      const referenced = getReferenceIdsInFeatures(
        allFeatures,
        "experiment-ref",
      );
      if (!referenced.some((id) => !experimentMap.has(id))) break;
      experimentMap = await getAllPayloadExperiments(
        context,
        projectFilter,
        referenced,
      );
    }
  }
  const safeRolloutMap =
    await context.models.safeRollout.getAllPayloadSafeRollouts();
  const holdoutsMap =
    await context.models.holdout.getAllPayloadHoldouts(environment);
  const rampMonitoredRuleMap =
    await context.models.rampSchedules.getPayloadRampMonitoredRuleMap();
  const cbMap = await getPayloadContextualBandits(
    context,
    allFeatures,
    cbVisualExperiments,
  );

  const qaOverrides = args.sdkConnectionId
    ? qaOverridesForConnection({
        overrides:
          await context.models.experimentQaOverrides.findByEnvironment(
            environment,
          ),
        connection: { id: args.sdkConnectionId, environment, projects },
        environments: getEnvironments(context.org),
      })
    : undefined;
  const allSavedGroups = await loadSavedGroupsForDefinitions(context, {
    features: allFeatures,
    experiments: [
      ...experimentMap.values(),
      ...getPayloadHoldoutExperiments([holdoutsMap]),
    ],
    bandits: cbMap.values(),
    interleavings,
    qaOverrides: [...(qaOverrides?.values() ?? [])]
      .flat()
      .map((o) => o.filters),
  });
  const groupMap = await getSavedGroupMap(context, allSavedGroups);
  return buildSDKPayloadForConnection({
    context,
    connection: {
      capabilities: args.capabilities,
      environment,
      projects: projects ?? null,
      qaOverrides,
      includeReferencedPrerequisites: args.includeReferencedPrerequisites,
      encryptPayload: args.encryptPayload,
      encryptionKey: args.encryptionKey,
      includeVisualExperiments: args.includeVisualExperiments,
      includeDraftExperiments: args.includeDraftExperiments,
      includeDraftExperimentRefs: args.includeDraftExperimentRefs,
      includeExperimentNames: args.includeExperimentNames,
      includeRedirectExperiments: args.includeRedirectExperiments,
      allowCustomJs: args.allowCustomJs,
      allowCrossOriginRedirects: args.allowCrossOriginRedirects,
      includeRuleIds: args.includeRuleIds,
      hashSecureAttributes: args.hashSecureAttributes,
      savedGroupFormat: args.savedGroupFormat,
      includeProjectIdInMetadata: args.includeProjectIdInMetadata,
      includeCustomFieldsInMetadata: args.includeCustomFieldsInMetadata,
      allowedCustomFieldsInMetadata: args.allowedCustomFieldsInMetadata,
      includeTagsInMetadata: args.includeTagsInMetadata,
      includeExperimentScheduleInMetadata:
        args.includeExperimentScheduleInMetadata,
    },
    data: {
      features: allFeatures,
      experimentMap,
      groupMap,
      safeRolloutMap,
      savedGroups: allSavedGroups,
      holdoutsMap,
      rampMonitoredRuleMap,
      cbVisualExperiments,
      constants: await getResolvableValues(context),
      cbMap,
      interleavings,
    },
  });
}

type HoldoutsMap = SDKPayloadRawData["holdoutsMap"];

type SimulatedPrerequisite = NonNullable<
  FeatureTestResult["prerequisites"]
>[number];
type UnavailablePrerequisites = Map<
  string,
  SimulatedPrerequisite["unavailable"]
>;

async function getUnavailablePrerequisites(
  context: ReqContext | ApiReqContext,
  features: FeatureInterface[],
  experimentMap: Map<string, ExperimentInterface>,
): Promise<UnavailablePrerequisites> {
  const loaded = new Set(features.map((f) => f.id));
  const ids = getPrerequisiteIdsInFeatures({
    features,
    experimentMap,
    environment: null,
  }).filter((id) => !loaded.has(id));
  if (!ids.length) return new Map();
  const existing = await getFeatureProjectsByIds(context, ids);
  const readable = new Set(
    (await getAllFeatures(context, { ids, includeArchived: true })).map(
      (f) => f.id,
    ),
  );
  return new Map(
    ids.map((id) => [
      id,
      readable.has(id) ? "archived" : existing.has(id) ? "noAccess" : "missing",
    ]),
  );
}

export async function getFeatureSimulationData(
  context: ReqContext | ApiReqContext,
  liveFeature: FeatureInterface,
  revision: FeatureRevisionInterface,
) {
  const { org } = context;
  const allEnvironments = getEnvironments(org);
  const feature =
    revision.version === liveFeature.version
      ? liveFeature
      : mergeRevision(
          liveFeature,
          revision,
          allEnvironments.map((e) => e.id),
        );
  const environments = filterEnvironmentsByFeature(allEnvironments, feature);
  const experimentMap = await getAllPayloadExperiments(context);
  const features = await loadMissingPrerequisites({
    context,
    features: [feature],
    environment: null,
    experimentMap,
  });

  const holdoutsMapByEnv: Record<string, HoldoutsMap> = {};
  if (features.some((f) => f.holdout)) {
    for (const env of environments) {
      holdoutsMapByEnv[env.id] =
        await context.models.holdout.getAllPayloadHoldouts(
          env.id,
          feature.holdout?.id,
        );
    }
  }

  const experiments = getReferenceIdsInFeatures(features, "experiment-ref")
    .map((id) => experimentMap.get(id))
    .filter(isDefined);
  const savedGroups = await loadSavedGroupsForDefinitions(context, {
    features,
    revisions: [revision],
    experiments: [
      ...experiments,
      ...getPayloadHoldoutExperiments(Object.values(holdoutsMapByEnv)),
    ],
  });

  return {
    feature,
    revision,
    prerequisiteFeatures: features.filter((f) => f.id !== feature.id),
    unavailablePrerequisites: await getUnavailablePrerequisites(
      context,
      features,
      experimentMap,
    ),
    environments,
    experimentMap,
    holdoutsMapByEnv,
    groupMap: await getSavedGroupMap(context, savedGroups),
    remoteGroups: savedGroups
      .filter((g) => g.type === "remote")
      .map((g) => ({ id: g.id, name: g.groupName })),
    safeRolloutMap:
      await context.models.safeRollout.getAllPayloadSafeRollouts(),
    constants: await getResolvableValues(context),
    organization: org,
  };
}

// Keeps what always-failing prerequisites block, so simulations can say why
function getSimulationDefinitions({
  features,
  revision,
  environment,
  constants,
  holdoutsMap = new Map(),
  ...lookups
}: {
  features: FeatureInterface[];
  revision?: FeatureRevisionInterface;
  environment: string;
  constants?: ConstantInterface[];
  holdoutsMap?: HoldoutsMap;
  groupMap: GroupMap;
  experimentMap: Map<string, ExperimentInterface>;
  safeRolloutMap: Map<string, SafeRolloutInterface>;
  organization: OrganizationInterface;
  date?: Date;
}): Record<string, FeatureDefinition> {
  const constantMap = constants?.length
    ? buildConstantValueMap(constants, environment)
    : undefined;
  const definitions = generateHoldoutsPayload({
    holdoutsMap,
    groupMap: lookups.groupMap,
  });
  for (const feature of features) {
    const definition = getFeatureDefinition({
      ...lookups,
      feature,
      revision: revision?.featureId === feature.id ? revision : undefined,
      environment,
      holdoutsMap,
      constantMap,
    });
    if (definition) definitions[feature.id] = definition;
  }
  return definitions;
}

function simulateFeature(
  gb: GrowthBook<Record<string, unknown>, Attributes>,
  featureId: string,
  definition: FeatureDefinition,
  unavailablePrerequisites: UnavailablePrerequisites,
): Pick<FeatureTestResult, "result" | "log" | "prerequisites" | "inHoldout"> {
  const rules = definition.rules ?? [];

  gb.log = () => {};
  const prerequisites: SimulatedPrerequisite[] = [];
  let inHoldout: boolean | undefined;
  const parentIds = new Set(
    rules.flatMap((r) => (r.parentConditions ?? []).map((p) => p.id)),
  );
  for (const id of parentIds) {
    const { value, source } = gb.evalFeature(id);
    if (id.startsWith(getHoldoutFeatureDefId(""))) {
      inHoldout = value === "holdoutcontrol";
    } else {
      prerequisites.push({
        id,
        value,
        ...(source === "unknownFeature" && {
          unavailable: unavailablePrerequisites.get(id) ?? "disabled",
        }),
      });
    }
  }

  // The SDK logs prerequisites' evaluation too; experiments log their key as id
  const ownIds = new Set([featureId, ...rules.map((r) => r.key)]);
  const log: NonNullable<FeatureTestResult["log"]> = [];
  gb.log = (msg, ctx) => {
    const id = ctx?.id;
    const isOwn = typeof id === "string" ? ownIds.has(id) : !parentIds.size;
    if (isOwn) log.push([msg, ctx]);
  };
  return { result: gb.evalFeature(featureId), log, prerequisites, inHoldout };
}

export function evaluateFeature({
  feature,
  prerequisiteFeatures,
  unavailablePrerequisites,
  attributes,
  environments,
  holdoutsMapByEnv,
  revision,
  date = new Date(),
  ...lookups
}: Awaited<ReturnType<typeof getFeatureSimulationData>> & {
  attributes: ArchetypeAttributeValues;
  date?: Date;
}) {
  const results: FeatureTestResult[] = [];
  const savedGroups = getSavedGroupsValuesFromGroupMap(lookups.groupMap);

  // change the NODE ENV so that we can get the debug log information:
  let switchEnv = false;
  if (process.env.NODE_ENV === "production") {
    process.env = {
      ...process.env,
      NODE_ENV: "development",
    };
    switchEnv = true;
  }
  // I could loop through the feature's defined environments, but if environments change in the org,
  // the values in the feature will be wrong.
  environments.forEach((env) => {
    const thisEnvResult: FeatureTestResult = {
      env: env.id,
      result: null,
      enabled: feature.environmentSettings[env.id]?.enabled ?? false,
      defaultValue: revision.defaultValue,
    };
    const definitions = getSimulationDefinitions({
      ...lookups,
      features: [feature, ...prerequisiteFeatures],
      revision,
      environment: env.id,
      holdoutsMap: holdoutsMapByEnv[env.id],
      date,
    });
    const definition = definitions[feature.id];
    if (definition) {
      thisEnvResult.featureDefinition = definition;
      // Evaluates a customer's feature, so opt out of our own registered types
      const gb = new GrowthBook<Record<string, unknown>, Attributes>({
        features: definitions,
        savedGroups,
        attributes: attributes ?? {},
      });
      gb.debug = true;
      Object.assign(
        thisEnvResult,
        simulateFeature(gb, feature.id, definition, unavailablePrerequisites),
      );
      gb.destroy();
    }
    results.push(thisEnvResult);
  });
  if (switchEnv) {
    // change the NODE ENV back
    process.env = {
      ...process.env,
      NODE_ENV: "production",
    };
  }
  return results;
}

export async function evaluateAllFeatures({
  features,
  context,
  attributeValues,
  environments,
  groupMap,
  safeRolloutMap,
}: {
  features: FeatureInterface[];
  context: ReqContext | ApiReqContext;
  attributeValues: ArchetypeAttributeValues;
  groupMap: GroupMap;
  environments?: (Environment | undefined)[];
  safeRolloutMap: Map<string, SafeRolloutInterface>;
}) {
  const results: { [key: string]: FeatureTestResult }[] = [];
  const savedGroups = getSavedGroupsValuesFromGroupMap(groupMap);

  const allFeaturesRaw = await getAllFeatures(context);
  const constants = await getResolvableValues(context);
  // get all features definitions
  const experimentMap = await getAllPayloadExperiments(context);
  const unavailablePrerequisites = await getUnavailablePrerequisites(
    context,
    allFeaturesRaw,
    experimentMap,
  );
  // I could loop through the feature's defined environments, but if environments change in the org,
  // the values in the feature will be wrong.
  if (!environments || environments.length === 0) {
    return;
  }

  // change the NODE ENV so that we can get the debug log information:
  let switchEnv = false;
  if (process.env.NODE_ENV === "production") {
    process.env = {
      ...process.env,
      NODE_ENV: "development",
    };
    switchEnv = true;
  }

  for (const env of environments) {
    if (!env) {
      continue;
    }
    const holdoutsMap = await context.models.holdout.getAllPayloadHoldouts(
      env.id,
    );

    const featureDefinitions = getSimulationDefinitions({
      features: allFeaturesRaw,
      environment: env.id,
      experimentMap,
      groupMap,
      constants,
      safeRolloutMap,
      holdoutsMap,
      organization: context.org,
    });

    // now we have all the definitions, lets evaluate them. These are a
    // customer's features, so opt out of our own registered types
    const gb = new GrowthBook<Record<string, unknown>, Attributes>({
      features: featureDefinitions,
      savedGroups: savedGroups,
      attributes: attributeValues,
    });
    gb.debug = true;

    // now loop through all features to eval them:
    for (const feature of features) {
      const revision = await getRevision({
        context,
        organization: context.org.id,
        featureId: feature.id,
        feature,
        version: parseInt(feature.version.toString()),
      });
      if (!revision) {
        if (switchEnv) {
          // change the NODE ENV back
          process.env = {
            ...process.env,
            NODE_ENV: "production",
          };
        }
        throw new Error("Could not find feature revision");
      }
      const thisFeatureEnvResult: FeatureTestResult = {
        env: env.id,
        result: null,
        enabled: false,
        defaultValue: revision.defaultValue,
      };
      if (featureDefinitions[feature.id]) {
        const settings = feature.environmentSettings[env.id] ?? null;
        if (settings) {
          thisFeatureEnvResult.enabled = settings.enabled;
        }
        Object.assign(
          thisFeatureEnvResult,
          simulateFeature(
            gb,
            feature.id,
            featureDefinitions[feature.id],
            unavailablePrerequisites,
          ),
        );
      }
      results.push({ [feature.id]: thisFeatureEnvResult });
    }
    gb.destroy();
  }
  if (switchEnv) {
    // change the NODE ENV back
    process.env = {
      ...process.env,
      NODE_ENV: "production",
    };
  }
  return results;
}

export function generateRuleId() {
  return uniqid("fr_");
}

// Sorted-key JSON; mirrors `JSON.stringify`'s undefined-dropping. Used for
// content hashing — insertion order must not change the digest.
function stableStringify(value: unknown): string {
  if (value === undefined) return "";
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return "[" + value.map((v) => stableStringify(v) || "null").join(",") + "]";
  }
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj)
    .filter((k) => obj[k] !== undefined)
    .sort();
  const parts = keys.map(
    (k) => JSON.stringify(k) + ":" + (stableStringify(obj[k]) || "null"),
  );
  return "{" + parts.join(",") + "}";
}

// Deterministic id for legacy rules with no `id`. Hashes the rule sans id so
// the same content always yields the same id — replayable across reads and
// re-runs. Identical content across envs hashes identically, which is the
// merge-eligible case `flattenV1ToV2Rules` collapses; within-env duplicates
// fall through to its `dupInEnvIds` suffix path.
export function synthesizeRuleId(rule: object): string {
  const { id: _id, ...rest } = rule as { id?: unknown } & Record<
    string,
    unknown
  >;
  const json = stableStringify(rest);
  const hash = createHash("sha1").update(json).digest("hex").slice(0, 16);
  return `fr_h_${hash}`;
}

export function addIdsToRules(
  environmentSettings: Record<string, FeatureEnvironment> = {},
  featureId: string,
) {
  // Defensive: rules don't live under environmentSettings in v2, but stamp any
  // stray env.rules from legacy callers. `addIdsToFlatRules` is authoritative.
  Object.values(environmentSettings).forEach((env) => {
    const rules = (env as unknown as { rules?: FeatureRule[] }).rules;
    if (rules && rules.length) {
      addIdsToFlatRules(rules, featureId);
    }
  });
}

// Single write-time chokepoint for rule ids, experiment tracking keys,
// rollout seeds, and schedule timestamps — consolidated so the invariants
// can't drift across call sites.
export function addIdsToFlatRules(
  rules: FeatureRule[] = [],
  featureId: string,
): void {
  rules.forEach((r) => {
    if (r.type === "experiment" && !r?.trackingKey) {
      r.trackingKey = featureId;
    }
    if (!r.id) {
      r.id = generateRuleId();
    }
    // The API accepts any RFC 3339 date-time (offsets, optional fractions);
    // store the one canonical spelling so round-trips compare equal.
    r.scheduleRules?.forEach((s) => {
      if (s.timestamp === null) return;
      const t = new Date(s.timestamp).getTime();
      if (!isNaN(t)) s.timestamp = new Date(t).toISOString();
    });
    // Seed new rollout rules off their own id so stacked rollouts hash
    // independently. Legacy seedless rules are pinned to the feature id on read
    // (`pinLegacyRolloutSeeds`), so this only ever applies to new rules.
    if (r.type === "rollout" && !r.seed) {
      r.seed = r.id;
    }
  });
}

// A bulk update replaces the whole rules array, so an inbound rollout rule that
// echoes an existing rule by id but omits seed/hashVersion would be re-stamped
// (seed → rule.id) by addIdsToFlatRules, re-drawing the cohort. Inherit those from
// the stored (read-time-pinned) rule so only rules with no history get stamped.
export function inheritStoredRolloutSeeds(
  inbound: FeatureRule[] = [],
  storedRules: FeatureRule[] = [],
): void {
  const priorById = new Map(
    storedRules.filter((r) => r?.id).map((r) => [r.id, r]),
  );
  inbound.forEach((r) => {
    if (r?.type !== "rollout" || !r.id) return;
    const prior = priorById.get(r.id);
    if (prior?.type !== "rollout") return;
    // Seed uses `!r.seed` to match addIdsToFlatRules and the read pin, so an
    // empty string counts as unset; hashVersion is numeric, so only `undefined`
    // does.
    if (!r.seed && prior.seed) {
      r.seed = prior.seed;
    }
    if (r.hashVersion === undefined && prior.hashVersion !== undefined) {
      r.hashVersion = prior.hashVersion;
    }
  });
}

export function arrayMove<T>(
  array: Array<T>,
  from: number,
  to: number,
): Array<T> {
  const newArray = array.slice();
  newArray.splice(
    to < 0 ? newArray.length + to : to,
    0,
    newArray.splice(from, 1)[0],
  );
  return newArray;
}

export function verifyDraftsAreEqual(
  actual?: FeatureDraftChanges,
  expected?: FeatureDraftChanges,
) {
  if (
    !isEqual(
      {
        defaultValue: actual?.defaultValue,
        rules: actual?.rules,
      },
      {
        defaultValue: expected?.defaultValue,
        rules: expected?.rules,
      },
    )
  ) {
    throw new Error(
      "New changes have been made to this feature. Please review and try again.",
    );
  }
}

export async function encrypt(
  plainText: string,
  keyString: string | undefined,
): Promise<string> {
  if (!keyString) {
    throw new Error("Unable to encrypt the feature list.");
  }
  const bufToBase64 = (x: ArrayBuffer) => Buffer.from(x).toString("base64");

  const key = await crypto.subtle.importKey(
    "raw",
    Buffer.from(keyString, "base64"),
    {
      name: "AES-CBC",
      length: 128,
    },
    true,
    ["encrypt", "decrypt"],
  );
  const iv = crypto.getRandomValues(new Uint8Array(16));
  const encryptedBuffer = await crypto.subtle.encrypt(
    {
      name: "AES-CBC",
      iv,
    },
    key,
    new TextEncoder().encode(plainText),
  );
  return (
    // FIXME: This cast was added when we upgraded to TS 5.7, and we wanted to avoid changing runtime behavior.
    // We might want to investigate a more robust solution in the future.
    bufToBase64(iv as unknown as ArrayBuffer) +
    "." +
    bufToBase64(encryptedBuffer)
  );
}

// v1's frozen string actor; v2 returns the structured actor instead.
export function normalizeRuleForApi(rule: FeatureRule): ApiFeatureRule {
  const base = {
    description: rule.description,
    // REST emits the fully qualified id (with any `__<env>` suffix).
    // Mutation endpoints enforce exact id matching, so stem-stripping here
    // would break PUT/DELETE round-trips. SDK payloads stem-strip instead;
    // see `getFeatureDefinition`.
    id: rule.id,
    condition: rule.condition || "",
    enabled: !!rule.enabled,
    scheduleRules: rule.scheduleRules,
    scheduleType: rule.scheduleType,
    savedGroupTargeting: (rule.savedGroups || []).map((s) => ({
      matchType: s.match,
      savedGroups: s.ids,
    })),
    prerequisites: rule.prerequisites || [],
  };
  switch (rule.type) {
    case "force":
      return { ...base, type: "force", value: rule.value, sparse: rule.sparse };
    case "rollout":
      return {
        ...base,
        type: "rollout",
        value: rule.value,
        sparse: rule.sparse,
        coverage: rule.coverage ?? 1,
        hashAttribute: rule.hashAttribute,
        fallbackAttribute: rule.fallbackAttribute,
        seed: rule.seed,
        // Emit so a GET→edit→PUT round-trip preserves it (else the rollout re-buckets).
        hashVersion: rule.hashVersion,
      };
    case "experiment":
      return {
        ...base,
        type: "experiment",
        coverage: rule.coverage ?? 1,
        trackingKey: rule.trackingKey,
        hashAttribute: rule.hashAttribute,
        fallbackAttribute: rule.fallbackAttribute,
        disableStickyBucketing: rule.disableStickyBucketing,
        bucketVersion: rule.bucketVersion,
        minBucketVersion: rule.minBucketVersion,
        namespace: toApiNamespace(rule.namespace),
        value: rule.values,
      };
    case "experiment-ref":
      return {
        ...base,
        type: "experiment-ref",
        variations: rule.variations,
        experimentId: rule.experimentId,
        sparse: rule.sparse,
      };
    case "contextual-bandit-ref":
      return {
        ...base,
        type: "contextual-bandit-ref",
        variations: rule.variations,
        contextualBanditId: rule.contextualBanditId,
      };
    case "safe-rollout":
      return {
        ...base,
        type: "safe-rollout",
        controlValue: rule.controlValue,
        variationValue: rule.variationValue,
        seed: rule.seed,
        hashAttribute: rule.hashAttribute,
        trackingKey: rule.trackingKey,
        safeRolloutId: rule.safeRolloutId,
        status: rule.status,
      };
  }
}

/**
 * Pending ramp actions store the monitoring config flat; the API groups it. No
 * queries are loaded here, so an action saved without an identifier reports
 * null until it publishes.
 */
function rampActionToApi(action: RevisionRampAction) {
  if (action.mode === "detach") return action;
  const { monitoringConfig, ...rest } = action;
  return monitoringConfig
    ? { ...rest, monitoringConfig: monitoringConfigToApi(monitoringConfig, []) }
    : rest;
}

// Convenience wrapper that pulls the env list off the request context and
// the project off the (optional) parent feature.
export function toApiRevision(
  rev: FeatureRevisionInterface,
  ctx: ReqContext | ApiReqContext,
  feature?: FeatureInterface | null,
): z.infer<typeof apiFeatureRevisionValidator> {
  return revisionToApiInterface(
    rev,
    getEnvironments(ctx.org),
    feature ?? undefined,
  );
}

// v1 REST response shape: per-env `rules: Record<env, ApiFeatureRule[]>`.
// Bucketing flows through `bucketRulesByEnv` (util/toLegacy); only the
// per-rule transform differs from the internal v1 projections.
export function revisionToApiInterface(
  rev: FeatureRevisionInterface,
  orgEnvs: Environment[],
  feature?: {
    project?: string;
    targetingProjects?: string[];
    targetingAllProjects?: boolean;
  },
): z.infer<typeof apiFeatureRevisionValidator> {
  const applicableEnvs = getApplicableEnvIds(orgEnvs, feature);
  const rules = bucketRulesByEnv(
    Array.isArray(rev.rules) ? rev.rules : undefined,
    applicableEnvs,
    normalizeRuleForApi,
  );

  return {
    id: rev.id ?? featureRevisionId(rev.featureId, rev.version),
    featureId: rev.featureId,
    baseVersion: rev.baseVersion,
    version: rev.version,
    comment: rev.comment || "",
    date:
      rev.dateCreated?.toISOString?.() ||
      new Date(rev.dateCreated).toISOString(),
    status: rev.status,
    createdBy: eventUserLegacyLabel(rev.createdBy),
    publishedBy: eventUserLegacyLabel(rev.publishedBy),
    defaultValue: rev.defaultValue,
    rules,
    ...(rev.environmentsEnabled !== undefined && {
      environmentsEnabled: rev.environmentsEnabled,
    }),
    ...(rev.prerequisites !== undefined && {
      prerequisites: rev.prerequisites,
    }),
    ...(rev.metadata !== undefined && {
      metadata: {
        ...rev.metadata,
        jsonSchema: rev.metadata.jsonSchema
          ? {
              ...rev.metadata.jsonSchema,
              date:
                rev.metadata.jsonSchema.date?.toISOString?.() ||
                (rev.metadata.jsonSchema.date
                  ? new Date(rev.metadata.jsonSchema.date).toISOString()
                  : undefined),
            }
          : undefined,
      },
    }),
    ...(rev.rampActions !== undefined && {
      rampActions: rev.rampActions.map(rampActionToApi),
    }),
  };
}

// ---- V2 serializers ----

// v2 API rule shape: v1 fields + `allEnvironments` / `environments` scope.
// v2 read transform: split a stored (possibly config-backed) value into the
// API's `{ value, config }` pair. `@config:` is an internal detail — the API
// exposes the config key + override patch, never the raw `$extends` directive.
// The config a value directly extends is the value's own `@config:` ref (a
// pure-patch value that relies on the feature's `baseConfig` reports null here —
// `baseConfig` is a separate field). A descendant layered on the value reports
// that descendant.
function decomposeConfigValue(stored: string | undefined): {
  value: string | undefined;
  config: string | null;
} {
  const config = getConfigBackingKey(stored);
  if (config === null) return { value: stored, config: null };
  return { value: getConfigBackingPatch(stored), config };
}

// Recursively drop the internal `@config:` `$extends` directive from a compiled
// SDK `definition` so the REST representation never exposes it — config backing
// is conveyed via the standalone `baseConfig`/`config` fields instead. `@const:`
// refs are left intact so the values stay round-trippable/upsertable (the REST
// list mirrors what you'd send back, not the fully-resolved SDK payload).
export function scrubConfigExtends<T>(node: T): T {
  if (Array.isArray(node)) {
    return node.map((n) => scrubConfigExtends(n)) as unknown as T;
  }
  if (node !== null && typeof node === "object") {
    const out: Record<string, unknown> = {};
    for (const [key, val] of Object.entries(node as Record<string, unknown>)) {
      if (key === "$extends" && Array.isArray(val)) {
        const kept = val.filter(
          (r) => !(typeof r === "string" && r.startsWith("@config:")),
        );
        // Drop an emptied `$extends` entirely; keep any surviving `@const:` refs.
        if (kept.length) out[key] = kept;
      } else {
        out[key] = scrubConfigExtends(val);
      }
    }
    return out as unknown as T;
  }
  return node;
}

export function normalizeRuleForApiV2(rule: FeatureRule): ApiFeatureRuleV2 {
  const base = normalizeRuleForApi(rule);
  const scoped = {
    ...base,
    allEnvironments: rule.allEnvironments ?? true,
    ...(rule.environments !== undefined && { environments: rule.environments }),
    allProjects: rule.allProjects ?? true,
    ...(rule.projects !== undefined && { projects: rule.projects }),
  };

  // Split config-backing out of the raw value into a discrete `config` field so
  // callers never see the internal `$extends: ["@config:…"]` directive.
  // `@const:`-extended (non-config) values pass through untouched.
  if (scoped.type === "force" || scoped.type === "rollout") {
    const { value, config } = decomposeConfigValue(scoped.value);
    return {
      ...scoped,
      value: value ?? "",
      ...(config !== null && { config }),
    };
  }
  if (
    scoped.type === "experiment-ref" ||
    scoped.type === "contextual-bandit-ref"
  ) {
    return {
      ...scoped,
      variations: scoped.variations.map((v) => {
        const { value, config } = decomposeConfigValue(v.value);
        return {
          ...v,
          value: value ?? "",
          ...(config !== null && { config }),
        };
      }),
    };
  }
  return scoped;
}

// v2 exposes a flat `rules: FeatureRuleV2[]` array; each rule carries its
// own scope via `allEnvironments` / `environments`.
export function revisionToApiInterfaceV2(
  rev: FeatureRevisionInterface,
): z.infer<typeof apiFeatureRevisionV2Validator> {
  const rampActionsByRuleId = new Map<string, "create" | "detach">();
  for (const a of rev.rampActions ?? []) {
    if (a.mode === "create" || a.mode === "detach") {
      rampActionsByRuleId.set(a.ruleId, a.mode);
    }
  }

  const rules: ApiFeatureRuleV2[] = Array.isArray(rev.rules)
    ? rev.rules.map((rule) => {
        const base = normalizeRuleForApiV2(rule);
        const pendingRamp = rampActionsByRuleId.get(rule.id);
        return pendingRamp ? { ...base, pendingRamp } : base;
      })
    : [];

  const revDefault = decomposeConfigValue(rev.defaultValue);

  return {
    id: rev.id ?? featureRevisionId(rev.featureId, rev.version),
    featureId: rev.featureId,
    baseVersion: rev.baseVersion,
    version: rev.version,
    comment: rev.comment || "",
    date:
      rev.dateCreated?.toISOString?.() ||
      new Date(rev.dateCreated).toISOString(),
    status: rev.status,
    createdBy: eventUserToApiEventUser(rev.createdBy),
    publishedBy: eventUserToApiEventUser(rev.publishedBy),
    defaultValue: revDefault.value,
    ...(revDefault.config !== null && {
      defaultValueConfig: revDefault.config,
    }),
    rules,
    ...(rev.environmentsEnabled !== undefined && {
      environmentsEnabled: rev.environmentsEnabled,
    }),
    ...(rev.prerequisites !== undefined && {
      // Strip internal condition field — v2 only exposes the flag ID.
      prerequisites: rev.prerequisites.map(({ id }) => ({ id })),
    }),
    ...(rev.metadata !== undefined && {
      metadata: {
        ...rev.metadata,
        jsonSchema: rev.metadata.jsonSchema
          ? {
              ...rev.metadata.jsonSchema,
              date:
                rev.metadata.jsonSchema.date?.toISOString?.() ||
                (rev.metadata.jsonSchema.date
                  ? new Date(rev.metadata.jsonSchema.date).toISOString()
                  : undefined),
            }
          : undefined,
      },
    }),
    ...(rev.rampActions !== undefined && {
      rampActions: rev.rampActions.map(rampActionToApi),
    }),
    ...(rev.autoPublishOnApproval !== undefined && {
      autoPublishOnApproval: rev.autoPublishOnApproval,
    }),
    ...((rev.scheduledPublishAt ?? null) !== null && {
      scheduledPublishAt: new Date(
        rev.scheduledPublishAt as Date,
      ).toISOString(),
    }),
    ...(rev.scheduledPublishLockEdits !== undefined && {
      scheduledPublishLockEdits: rev.scheduledPublishLockEdits,
    }),
    ...(rev.scheduledPublishLockOthers !== undefined && {
      scheduledPublishLockOthers: rev.scheduledPublishLockOthers,
    }),
    ...(rev.scheduledPublishBypassApproval !== undefined && {
      scheduledPublishBypassApproval: rev.scheduledPublishBypassApproval,
    }),
    ...(rev.scheduledPublishLastError !== undefined && {
      scheduledPublishLastError: rev.scheduledPublishLastError,
    }),
    // The three that were missing. Without `attempts` and `gaveUpAt` a REST
    // watcher can't tell a schedule that is still retrying from one the poller has
    // parked — the difference between "wait" and "re-arm it yourself" — and without
    // `autoPublishEnabledBy` it can't tell whose authority the publish will use.
    ...(rev.autoPublishEnabledBy !== undefined && {
      autoPublishEnabledBy: rev.autoPublishEnabledBy,
    }),
    ...(rev.autoPublishEnabledBy && {
      autoPublishEnabledByUser: eventUserToApiEventUser(
        armerActor(rev, rev.autoPublishEnabledBy),
      ),
    }),
    ...(rev.scheduledPublishAttempts !== undefined && {
      scheduledPublishAttempts: rev.scheduledPublishAttempts,
    }),
    ...((rev.scheduledPublishGaveUpAt ?? null) !== null && {
      scheduledPublishGaveUpAt: new Date(
        rev.scheduledPublishGaveUpAt as Date,
      ).toISOString(),
    }),
    ...(rev.reviews !== undefined && {
      reviews: rev.reviews.map((r) => {
        const user = eventUserToApiEventUser(r.user);
        return {
          userId: r.userId,
          ...(user !== undefined ? { user } : {}),
          status: r.status,
          timestamp:
            r.timestamp?.toISOString?.() || new Date(r.timestamp).toISOString(),
        };
      }),
    }),
  };
}

// Diffable subset of a revision: the content fields, stripped of
// lifecycle/identity metadata that always differs across revisions (version,
// baseVersion, status, comment, date, createdBy, publishedBy, featureId).
// What's left is exactly what the diff endpoint compares.
export function revisionToDiffableV2(
  rev: FeatureRevisionInterface,
): Record<string, unknown> {
  const api = revisionToApiInterfaceV2(rev) as Record<string, unknown>;
  const excluded = new Set([
    "featureId",
    "baseVersion",
    "version",
    "comment",
    "date",
    "status",
    "createdBy",
    "publishedBy",
    "definitions",
    "reviews",
    // Scheduling/auto-publish state isn't feature content — excluded so arming,
    // canceling, or a poller failure doesn't surface as a false diff.
    "autoPublishOnApproval",
    "scheduledPublishAt",
    "scheduledPublishLockEdits",
    "scheduledPublishLockOthers",
    "scheduledPublishBypassApproval",
    "scheduledPublishLastError",
  ]);
  const content: Record<string, unknown> = {};
  for (const [key, val] of Object.entries(api)) {
    if (excluded.has(key)) continue;
    content[key] = val;
  }
  return content;
}

// Mirrors `toApiRevision` at call sites; v2 serialization is context-free.
export function toApiRevisionV2(
  rev: FeatureRevisionInterface,
): z.infer<typeof apiFeatureRevisionV2Validator> {
  return revisionToApiInterfaceV2(rev);
}

/**
 * v2 feature API shape: top-level flat `rules` array + `environments[env]`
 * containing only `enabled` / `defaultValue` / `definition` (no rules).
 */
export function getApiFeatureObjV2({
  feature,
  organization,
  groupMap,
  experimentMap,
  revision,
  revisions,
  safeRolloutMap,
  rampScheduleMap,
}: {
  feature: FeatureInterface;
  organization: OrganizationInterface;
  groupMap: GroupMap;
  experimentMap: Map<string, ExperimentInterface>;
  revision: FeatureRevisionInterface | null;
  revisions?: FeatureRevisionInterface[];
  safeRolloutMap: Map<string, SafeRolloutInterface>;
  rampScheduleMap?: Map<string, string>;
}): ApiFeatureWithRevisionsV2 {
  // `baseConfig` (Config mode) is a discrete field; `defaultValueConfig` is the
  // default's own extension (a descendant it patches, else null) — the exposed
  // `defaultValue` is the override patch, never the raw `@config:` directive.
  const { value: decomposedDefault, config: defaultValueConfig } =
    decomposeConfigValue(feature.defaultValue);
  const defaultValue = decomposedDefault ?? feature.defaultValue;
  const featureEnvironments: Record<string, ApiFeatureEnvironmentV2> = {};
  const environments = getEnvironmentIdsFromOrg(organization);

  environments.forEach((env) => {
    const envSettings = feature.environmentSettings?.[env];
    const enabled = !!envSettings?.enabled;
    const definition = getFeatureDefinition({
      feature,
      groupMap,
      experimentMap,
      environment: env,
      safeRolloutMap,
      organization,
    });
    featureEnvironments[env] = { enabled, defaultValue };
    if (definition) {
      // Scrub `@config:` so the `definition` matches the upsertable top-level fields.
      featureEnvironments[env].definition = JSON.stringify(
        scrubConfigExtends(definition),
      );
    }
  });

  // Like the revision read model: drop environment ids that no longer exist
  // (or don't apply to this feature), so a GET can be posted back unchanged.
  const applicableEnvs = new Set(
    getApplicableEnvIds(getEnvironments(organization), feature),
  );
  const apiRules: ApiFeatureRuleV2[] = (feature.rules ?? []).map((rule) => {
    const base = normalizeRuleForApiV2(rule);
    const normalized = base.environments
      ? {
          ...base,
          environments: base.environments.filter((e) => applicableEnvs.has(e)),
        }
      : base;
    const rampScheduleId =
      rampScheduleMap?.get(stemRuleId(rule.id ?? "")) ?? undefined;
    return rampScheduleId ? { ...normalized, rampScheduleId } : normalized;
  });

  const revisionDefs = revisions?.map(revisionToApiInterfaceV2);
  const baseConfig = feature.baseConfig ?? null;

  return {
    id: feature.id,
    description: feature.description || "",
    archived: !!feature.archived,
    dateCreated: feature.dateCreated.toISOString(),
    dateUpdated: feature.dateUpdated.toISOString(),
    defaultValue,
    ...(baseConfig !== null && { baseConfig }),
    ...(defaultValueConfig !== null && { defaultValueConfig }),
    rules: apiRules,
    environments: featureEnvironments,
    prerequisites: (feature?.prerequisites || []).map((p) => p.id),
    owner: feature.owner || "",
    project: feature.project || "",
    targetingAllProjects: feature.targetingAllProjects ?? false,
    targetingProjects: feature.targetingProjects ?? [],
    tags: feature.tags || [],
    valueType: feature.valueType,
    revision: {
      // Conditional: event snapshots and legacy docs may lack a version.
      ...(typeof feature.version === "number"
        ? { id: revision?.id ?? featureRevisionId(feature.id, feature.version) }
        : {}),
      comment: revision?.comment || "",
      date: revision?.dateCreated.toISOString() || "",
      createdBy: eventUserToApiEventUser(revision?.createdBy),
      publishedBy: eventUserToApiEventUser(revision?.publishedBy),
      version: feature.version,
    },
    revisions: revisionDefs,
    customFields: feature.customFields ?? {},
    ...(feature.holdout != null ? { holdout: feature.holdout } : {}),
  };
}

// Strip `@config:` from a rule value string; `@const:` refs pass through.
const scrubRuleValue = (v: string | undefined): string | undefined =>
  v === undefined ? v : (stripConfigExtends(v) ?? v);

// v1 (env-bucketed) REST shape of a stored rule. Everything it emits must be
// accepted by the v1 write schema so a GET → POST round-trip survives. Sparse
// fields (`savedGroups`, `scheduleRules`, `variations`) are deliberately not
// defaulted to `[]`; consumers null-check them.
export function normalizeRuleForFeatureEnv(rule: FeatureRule): ApiFeatureRule {
  return {
    // v2 scope is implied by the environment bucket the rule is emitted in.
    ...omit(rule, ["allEnvironments", "environments"]),
    ...(rule.type === "rollout" || rule.type === "experiment"
      ? { coverage: rule.coverage ?? 1 }
      : {}),
    condition: rule.condition || "",
    savedGroupTargeting: (rule.savedGroups || []).map((s) => ({
      matchType: s.match,
      savedGroups: s.ids,
    })),
    prerequisites: rule.prerequisites || [],
    enabled: !!rule.enabled,
    // Scrub `@config:` from every value-bearing field of this rule type.
    ...("value" in rule && typeof rule.value === "string"
      ? { value: scrubRuleValue(rule.value) }
      : {}),
    ...(rule.type === "experiment" && Array.isArray(rule.values)
      ? {
          values: rule.values.map((v) => ({
            ...v,
            value: scrubRuleValue(v.value),
          })),
        }
      : {}),
    ...((rule.type === "experiment-ref" ||
      rule.type === "contextual-bandit-ref") &&
    Array.isArray(rule.variations)
      ? {
          variations: rule.variations.map((v) => ({
            ...v,
            value: scrubRuleValue(v.value),
          })),
        }
      : {}),
    ...(rule.type === "safe-rollout"
      ? {
          controlValue: scrubRuleValue(rule.controlValue),
          variationValue: scrubRuleValue(rule.variationValue),
        }
      : {}),
  } as unknown as ApiFeatureRule;
}

export function getApiFeatureObj({
  feature,
  organization,
  groupMap,
  experimentMap,
  revision,
  revisions,
  safeRolloutMap,
}: {
  feature: FeatureInterface;
  organization: OrganizationInterface;
  groupMap: GroupMap;
  experimentMap: Map<string, ExperimentInterface>;
  revision: FeatureRevisionInterface | null;
  revisions?: FeatureRevisionInterface[];
  safeRolloutMap: Map<string, SafeRolloutInterface>;
}): ApiFeatureWithRevisions {
  // Scrub the internal `@config:` directive out of the exposed values and
  // surface config backing via `baseConfig`/`defaultValueConfig` instead
  // (mirrors the v2 REST shape; `@const:` refs are left intact). Shared by the
  // v1 REST endpoint and the feature webhook payload.
  const baseConfig = feature.baseConfig ?? null;
  const { value: decomposedDefault, config: defaultValueConfig } =
    decomposeConfigValue(feature.defaultValue);
  const defaultValue = decomposedDefault ?? feature.defaultValue;
  const featureEnvironments: Record<string, ApiFeatureEnvironment> = {};
  const environments = getEnvironmentIdsFromOrg(organization);
  // Raw spread + standard overrides. Preserves internal FeatureRule field
  // names (`values`, raw `namespace`, …) for `/api/v1/feature/:id`.
  // `revisionToApiInterface` uses `normalizeRuleForApi` instead, which renames
  // and reshapes; the two surfaces have always diverged.
  //
  // Defaults below mirror origin/main's long-standing explicit normalization.
  // `applicableEnvs` scopes `allEnvironments: true` rules; seeding with
  // `environments` keeps every org env present in the response.
  const orgEnvs = getEnvironments(organization);
  const applicableEnvs = getApplicableEnvIds(orgEnvs, feature);
  const featureRulesByEnv = bucketRulesByEnv(
    feature.rules,
    applicableEnvs,
    normalizeRuleForFeatureEnv,
    environments,
  );
  environments.forEach((env) => {
    const envSettings = feature.environmentSettings?.[env];
    const enabled = !!envSettings?.enabled;
    const rules = featureRulesByEnv[env] ?? [];
    const definition = getFeatureDefinition({
      feature,
      groupMap,
      experimentMap,
      environment: env,
      safeRolloutMap,
      namespaces: namespacesToMap(organization.settings?.namespaces),
      organization,
    });

    featureEnvironments[env] = {
      enabled,
      defaultValue,
      rules: rules as ApiFeatureRule[],
    };
    if (definition) {
      featureEnvironments[env].definition = JSON.stringify(
        scrubConfigExtends(definition),
      );
    }
  });
  const createdBy = eventUserLegacyLabel(revision?.createdBy);
  const publishedBy = eventUserLegacyLabel(revision?.publishedBy);

  const revisionDefs = revisions?.map((rev) => {
    // Bucket twice: REST response shape (matches the feature env loop above)
    // and raw FeatureRule[] for SDK payload compilation below.
    const revRules = Array.isArray(rev?.rules) ? rev.rules : undefined;
    const revRulesByEnv = bucketRulesByEnv(
      revRules,
      applicableEnvs,
      normalizeRuleForFeatureEnv,
      environments,
    );
    const revRawRulesByEnv = bucketRulesByEnv(
      revRules,
      applicableEnvs,
      (r) => r,
      environments,
    );

    const environmentRules: Record<string, ApiFeatureRule[]> = {};
    const environmentDefinitions: Record<string, string> = {};
    environments.forEach((env) => {
      // Synthesize a v2 feature from the per-env slice — rules in the slice
      // already apply to `env`, so tag them `allEnvironments: true` to skip
      // re-projection inside `getFeatureDefinition`.
      const slicedRules: FeatureRule[] = (revRawRulesByEnv[env] ?? []).map(
        (r) => ({ ...r, allEnvironments: true, environments: undefined }),
      );
      const definition = getFeatureDefinition({
        feature: { ...feature, rules: slicedRules },
        groupMap,
        experimentMap,
        environment: env,
        safeRolloutMap,
        namespaces: namespacesToMap(organization.settings?.namespaces),
        organization,
      });

      environmentRules[env] = revRulesByEnv[env] ?? [];
      environmentDefinitions[env] = JSON.stringify(
        scrubConfigExtends(definition),
      );
    });
    const createdBy = eventUserLegacyLabel(rev?.createdBy);
    const publishedBy = eventUserLegacyLabel(rev?.publishedBy);
    return {
      id: rev.id ?? featureRevisionId(rev.featureId, rev.version),
      featureId: rev.featureId,
      baseVersion: rev.baseVersion,
      version: rev.version,
      comment: rev?.comment || "",
      date: rev?.dateCreated.toISOString() || "",
      status: rev?.status,
      createdBy,
      publishedBy,
      rules: environmentRules,
      definitions: environmentDefinitions,
      defaultValue: stripConfigExtends(rev.defaultValue) ?? rev.defaultValue,
      ...(rev.environmentsEnabled !== undefined && {
        environmentsEnabled: rev.environmentsEnabled,
      }),
      ...(rev.prerequisites !== undefined && {
        prerequisites: rev.prerequisites,
      }),
      ...(rev.metadata !== undefined && {
        metadata: {
          ...rev.metadata,
          jsonSchema: rev.metadata.jsonSchema
            ? {
                ...rev.metadata.jsonSchema,
                date: rev.metadata.jsonSchema.date.toISOString(),
              }
            : undefined,
        },
      }),
    };
  });

  const featureRecord: ApiFeatureWithRevisions = {
    id: feature.id,
    description: feature.description || "",
    archived: !!feature.archived,
    dateCreated: feature.dateCreated.toISOString(),
    dateUpdated: feature.dateUpdated.toISOString(),
    defaultValue,
    ...(baseConfig !== null && { baseConfig }),
    ...(defaultValueConfig !== null && { defaultValueConfig }),
    environments: featureEnvironments,
    prerequisites: (feature?.prerequisites || []).map((p) => p.id),
    owner: feature.owner || "",
    project: feature.project || "",
    targetingAllProjects: feature.targetingAllProjects ?? false,
    targetingProjects: feature.targetingProjects ?? [],
    tags: feature.tags || [],
    valueType: feature.valueType,
    revision: {
      // Conditional: event snapshots and legacy docs may lack a version.
      ...(typeof feature.version === "number"
        ? { id: revision?.id ?? featureRevisionId(feature.id, feature.version) }
        : {}),
      comment: revision?.comment || "",
      date: revision?.dateCreated.toISOString() || "",
      createdBy: createdBy || "",
      publishedBy: publishedBy || "",
      version: feature.version,
    },
    revisions: revisionDefs,
    customFields: feature.customFields ?? {},
    ...(feature.holdout != null ? { holdout: feature.holdout } : {}),
  };

  return featureRecord;
}

// Earliest future schedule-rule timestamp across `rules`, or null if none.
// Schedule rules live on the rule itself and aren't env-scoped.
export function getNextScheduledUpdate(
  rules: FeatureRule[] | undefined,
): Date | null {
  if (!rules || rules.length === 0) {
    return null;
  }

  const dates: string[] = [];
  rules.forEach((rule) => {
    if (rule?.scheduleRules) {
      rule.scheduleRules.forEach((scheduleRule) => {
        if (scheduleRule.timestamp !== null) {
          dates.push(scheduleRule.timestamp);
        }
      });
    }
  });

  const sortedFutureDates = dates
    .filter((date) => new Date(date) > new Date())
    .sort();

  if (sortedFutureDates.length === 0) {
    return null;
  }

  return new Date(sortedFutureDates[0]);
}

// Attribute conditions only. A prerequisite's `id` is a Feature Flag key, and
// hashing by attribute name would rewrite it when `id` is a secure attribute.
function hashTargetingConditions(
  rule: Parameters<typeof targetingOf>[0],
  attributes: SDKAttributeSchema,
  salt: string,
) {
  targetingOf(rule).forEach((targeting) => {
    if (targeting.condition) {
      targeting.condition = hashStrings({
        obj: targeting.condition,
        salt,
        attributes,
      });
    }
  });
}

// Specific hashing entrypoint for Feature rules
export function applyFeatureHashing(
  features: Record<string, FeatureDefinition>,
  attributes: SDKAttributeSchema,
  salt: string,
): Record<string, FeatureDefinition> {
  return Object.keys(features).reduce<Record<string, FeatureDefinition>>(
    (acc, key) => {
      const feature = features[key];
      if (feature?.rules) {
        feature.rules = feature.rules.map<FeatureDefinitionRule>((rule) => {
          if (rule) hashTargetingConditions(rule, attributes, salt);
          return rule;
        });
      }
      acc[key] = feature;
      return acc;
    },
    {},
  );
}

// Specific hashing entrypoint for Experiment conditions
export function applyExperimentHashing(
  experiments: AutoExperiment[],
  attributes: SDKAttributeSchema,
  salt: string,
): AutoExperiment[] {
  return experiments.map((experiment) => {
    if (experiment) hashTargetingConditions(experiment, attributes, salt);
    return experiment;
  });
}

// Specific hashing entrypoint for SavedGroup objects
export function applySavedGroupHashing(
  savedGroups: SavedGroupInterface[],
  attributes: SDKAttributeSchema,
  salt: string,
): SavedGroupInterface[] {
  const clonedGroups = clone(savedGroups);
  clonedGroups.forEach((group) => {
    // Remote IDs are not in the payload; resolvers look them up unhashed.
    if (group.type === "remote") return;
    const attribute = attributes.find(
      (attr) => attr.property === group.attributeKey,
    );
    if (attribute) {
      group.values = hashStrings({
        obj: group.values,
        salt,
        attributes,
        attribute,
        doHash: shouldHash(attribute),
      });
    }

    // Condition groups are hashed here too. Previously their content was only
    // hashed incidentally, by applyFeatureHashing walking the inlined tree —
    // once they ship as their own payload entries that no longer happens.
    if (group.type === "condition" && group.condition) {
      try {
        const condition = JSON.parse(group.condition);
        group.condition = JSON.stringify(
          hashStrings({ obj: condition, salt, attributes }),
        );
      } catch (e) {
        // Leave an unparseable condition untouched. Throwing here would
        // propagate out of payload generation and 500 the whole org's SDK
        // endpoint; the group is dropped downstream instead.
      }
    }
  });
  return clonedGroups;
}

interface hashStringsArgs {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  obj: any;
  salt: string;
  attributes: SDKAttributeSchema;
  attribute?: SDKAttribute;
  doHash?: boolean;
}
// General recursive entrypoint for hashing secure attributes within a set of targeting conditions:
export function hashStrings({
  obj,
  salt,
  attributes,
  attribute,
  doHash = false,
}: hashStringsArgs): // eslint-disable-next-line @typescript-eslint/no-explicit-any
any {
  // Given an object of unknown type, determine whether to recurse into it or return it
  if (Array.isArray(obj)) {
    // loop over array elements, process them
    const newObj: {
      // eslint-disable-next-line
      obj: any;
      attribute?: SDKAttribute;
      doHash?: boolean;
    }[] = [];
    for (let i = 0; i < obj.length; i++) {
      newObj[i] = processVal({
        obj: obj[i],
        attribute,
        doHash,
      });
    }
    return newObj;
  } else if (typeof obj === "object" && obj !== null) {
    // loop over object entries, process them
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const newObj: any = {};
    for (const key in obj) {
      // A saved group id, or an object holding one. Nothing under here is an
      // attribute value, and `$savedGroup`'s own key is `id`, which is a
      // common secure attribute — so copy the whole value through untouched
      // rather than walking into it.
      if (SAVED_GROUP_ID_OPERATORS.includes(key)) {
        newObj[key] = obj[key];
        continue;
      }

      // check if a new attribute is referenced, and whether we need to hash it
      // otherwise, inherit the previous attribute and hashing status
      attribute = attributes.find((a) => a.property === key) ?? attribute;
      doHash = attribute ? shouldHash(attribute, key) : doHash;

      newObj[key] = processVal({
        obj: obj[key],
        attribute,
        doHash,
      });
    }
    return newObj;
  } else {
    return obj;
  }

  // Helper function for processing a value. Will either hash it, recurse into it, or skip (return) it.
  function processVal({
    obj,
    attribute,
    doHash = false,
  }: {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    obj: any;
    attribute?: SDKAttribute;
    doHash?: boolean;
  }): // eslint-disable-next-line @typescript-eslint/no-explicit-any
  any {
    if (Array.isArray(obj)) {
      // recurse array
      return hashStrings({ obj, salt, attributes, attribute, doHash });
    } else if (typeof obj === "object" && obj !== null) {
      // recurse object
      return hashStrings({ obj, salt, attributes, attribute, doHash });
    } else if (typeof obj === "string") {
      // hash string value
      return doHash ? sha256(obj, salt) : obj;
    } else {
      return obj;
    }
  }
}

/** Operators whose value holds saved group ids, not attribute values. */
const SAVED_GROUP_ID_OPERATORS = [
  "$inGroup",
  "$notInGroup",
  "$savedGroup",
  // Authoring form. Never on the wire, but a Condition Group's stored
  // condition still holds it when that condition is hashed.
  "$savedGroups",
];

function shouldHash(attribute: SDKAttribute, operator?: string) {
  return !!(
    attribute?.datatype &&
    ["secureString", "secureString[]"].includes(attribute?.datatype ?? "") &&
    (!operator || !SAVED_GROUP_ID_OPERATORS.includes(operator))
  );
}

export function sha256(str: string, salt: string): string {
  return createHash("sha256")
    .update(salt + str)
    .digest("hex");
}

// Validate every value a single rule carries against the feature's JSON schema
// (no-op when schema validation is disabled on the feature). Mirrors the
// per-type value fields the front-end `validateFeatureRule` covers.
export function validateFeatureRuleValues(
  feature: Pick<FeatureInterface, "valueType" | "jsonSchema">,
  rule: FeatureRule,
): void {
  switch (rule.type) {
    case "force":
    case "rollout":
      assertStorableFeatureValue(feature, rule.value, "Value");
      break;
    case "experiment":
      (rule.values ?? []).forEach((v, i) =>
        assertStorableFeatureValue(feature, v.value, `Variation ${i + 1}`),
      );
      break;
    case "experiment-ref":
    case "contextual-bandit-ref":
      (rule.variations ?? []).forEach((v, i) =>
        assertStorableFeatureValue(feature, v.value, `Variation ${i + 1}`),
      );
      break;
    case "safe-rollout":
      assertStorableFeatureValue(feature, rule.controlValue, "Control value");
      assertStorableFeatureValue(
        feature,
        rule.variationValue,
        "Variation value",
      );
      break;
  }
}

// A sparse rule's value is checked as what it serves, merged onto the default
// value. Without one it's checked as the whole value.
type SchemaCheckedFeature = Pick<FeatureInterface, "valueType" | "jsonSchema"> &
  Partial<Pick<FeatureInterface, "defaultValue">>;

// Only a schema judges a sparse value by what it's merged onto. A type check
// reads the value alone, so a new default value doesn't reopen it.
function sparseBaseFor(
  feature: SchemaCheckedFeature,
  values: FeatureValues,
): string | undefined {
  return getValidation(feature).validationEnabled
    ? (values.defaultValue ?? feature.defaultValue)
    : undefined;
}

// Enforce value types even when schema validation is skipped. Pass the EFFECTIVE feature —
// i.e. one already carrying the inbound/draft `jsonSchema`, `valueType`, so a
// request that changes the schema validates against the new schema.
export function assertFeatureValuesValid(
  context: ReqContext | ApiReqContext,
  feature: SchemaCheckedFeature,
  values: FeatureValues,
  previous?: FeatureValues,
): void {
  const valueFeature = context.canSkipSchemaValidationFor("feature")
    ? { valueType: feature.valueType }
    : feature;
  mapChangedFeatureValues(
    values,
    (value, label, sparseBase) =>
      assertStorableFeatureValue(valueFeature, value, label, sparseBase),
    previous,
    sparseBaseFor(valueFeature, values),
  );
}

// A holdout's value as written, checked as other values are; one it keeps
// unchanged isn't re-checked.
export function assertHoldoutValueValid(
  context: ReqContext | ApiReqContext,
  feature: Pick<FeatureInterface, "valueType" | "jsonSchema" | "holdout">,
  holdout: FeatureInterface["holdout"] | null | undefined,
): void {
  if (!holdout) return;
  assertFeatureValuesValid(
    context,
    feature,
    { holdout },
    { holdout: feature.holdout },
  );
}

// Publish-time safety net: re-validate the values a revision is about to make
// live. Per-write validation already covers normal edits; this catches values
// that became invalid after the fact (staged with ?skipSchemaValidation, or
// before a schema change). When the org's `blockPublishOnSchemaError` is true
// (default) a mismatch blocks the publish; when false it's a bypassable soft
// warning.
// Collect the feature's own JSON-schema value errors WITHOUT throwing and
// WITHOUT the skipSchemaValidation early return — the caller decides how to
// weigh them (throw, or emit a publish gate). Shared by the throwing assert and
// the REST publish handler's gate collector.
export function collectFeatureValueErrorsForPublish(
  feature: SchemaCheckedFeature,
  values: FeatureValues,
  previous?: FeatureValues,
): string[] {
  const errors: string[] = [];
  mapChangedFeatureValues(
    values,
    (value, label, sparseBase) => {
      try {
        validateFeatureValue(feature, value, label, sparseBase);
      } catch (e) {
        errors.push(e instanceof Error ? e.message : String(e));
      }
      return value;
    },
    previous,
    sparseBaseFor(feature, values),
  );
  return errors;
}

export function assertFeatureValuesValidForPublish(
  context: ReqContext | ApiReqContext,
  feature: SchemaCheckedFeature,
  values: FeatureValues,
  previous?: FeatureValues,
): void {
  const typeErrors = collectFeatureValueErrorsForPublish(
    { valueType: feature.valueType },
    values,
    previous,
  );
  if (typeErrors.length) throw new BadRequestError(typeErrors.join(", "));
  if (context.canSkipSchemaValidationFor("feature")) return;

  const errors = collectFeatureValueErrorsForPublish(feature, values, previous);
  if (!errors.length) return;

  // Default to blocking when the setting is absent.
  if (context.org.settings?.blockPublishOnSchemaError === false) {
    // Warn mode: a bypassable soft warning (?ignoreWarnings=true), consistent
    // with the rest of the publish flow.
    if (context.ignoreWarnings) return;
    throw new SoftWarningError(
      "Publishing values that don't match the feature's JSON schema:\n" +
        errors.join("\n"),
      errors,
    );
  }
  throw new BadRequestError(errors.join(", "));
}

export const fromApiEnvSettingsRulesToFeatureEnvSettingsRules = (
  context: ReqContext,
  feature: FeatureInterface,
  rules: ApiFeatureEnvSettingsRules,
  existingRules?: FeatureRule[],
  // Resolved post-update targeting state; defaults to the feature itself.
  attributeScopeEntity?: TargetingScopedEntity,
): FeatureRule[] => {
  // Honor the opt-in `?skipSchemaValidation=true` escape hatch: drop the schema
  // so values are still normalized (parse / dirty-json) but not schema-checked.
  const valFeature = context.canSkipSchemaValidationFor("feature")
    ? { ...feature, jsonSchema: undefined }
    : feature;
  return rules.map((r, ruleIndex) => {
    const ruleLabel = `Rule ${ruleIndex + 1}`;
    const attributeScope =
      getRuleAttributeScopeProjectIds(
        attributeScopeEntity ?? feature,
        undefined,
        r,
      ) ?? undefined;
    // Opt-in attribute registration check (org-level setting). Only validate
    // fields that changed so pre-existing violations don't block unrelated edits.
    const ruleWithAttrs = r as {
      hashAttribute?: string;
      fallbackAttribute?: string;
      condition?: string;
    };
    const existingRule = r.id
      ? existingRules?.find((er) => er.id === r.id)
      : undefined;
    assertRegisteredAttributes(
      context,
      {
        hashAttribute: ruleWithAttrs.hashAttribute,
        fallbackAttribute: ruleWithAttrs.fallbackAttribute,
        condition: ruleWithAttrs.condition,
      },
      "rule",
      existingRule
        ? {
            hashAttribute: (existingRule as { hashAttribute?: string })
              .hashAttribute,
            fallbackAttribute: (existingRule as { fallbackAttribute?: string })
              .fallbackAttribute,
            condition: existingRule.condition,
            scopeProjects: getRuleAttributeScopeProjectIds(
              feature,
              undefined,
              existingRule,
            ),
          }
        : undefined,
      attributeScope,
      ruleAttributeProjectMatch(context),
    );

    // Preserve rule-level project scope on the round-trip (mirrors
    // resolveProjectScopeFromInput). Absent scope stays unscoped (all).
    const scoped = r as { allProjects?: boolean; projects?: string[] };
    const projectScope: { allProjects?: boolean; projects?: string[] } =
      scoped.allProjects === true
        ? { allProjects: true }
        : scoped.allProjects === false
          ? { allProjects: false, projects: scoped.projects ?? [] }
          : Array.isArray(scoped.projects)
            ? { allProjects: false, projects: scoped.projects }
            : {};

    switch (r.type) {
      case "experiment-ref": {
        const experimentRefRule: ExperimentRefRule = {
          // missing id will be filled in by addIdsToRules
          ...projectScope,
          id: r.id ?? "",
          allEnvironments: false,
          type: r.type,
          enabled: r.enabled != null ? r.enabled : true,
          description: r.description ?? "",
          experimentId: r.experimentId,
          variations: r.variations.map((v, i) => ({
            variationId: v.variationId,
            value: validateFeatureValue(
              valFeature,
              v.value,
              `${ruleLabel} variation ${i + 1}`,
              r.sparse ? feature.defaultValue : null,
            ),
          })),
          ...(r.sparse !== undefined && { sparse: r.sparse }),
          ...(r.prerequisites && { prerequisites: r.prerequisites }),
          ...(r.scheduleRules && { scheduleRules: r.scheduleRules }),
        };
        return experimentRefRule;
      }
      case "experiment": {
        const values = r.values || r.value;
        if (!values) {
          throw new Error("Missing values");
        }
        // Validate each variation value against the schema (previously skipped).
        if (Array.isArray(values)) {
          values.forEach((v: { value: string }, i) =>
            validateFeatureValue(
              valFeature,
              v.value,
              `${ruleLabel} variation ${i + 1}`,
            ),
          );
        }
        const experimentRule: ExperimentRule = {
          // missing id will be filled in by addIdsToRules
          ...projectScope,
          id: r.id ?? "",
          allEnvironments: false,
          type: r.type,
          hashAttribute: r.hashAttribute ?? "",
          coverage: r.coverage,
          // missing tracking key will be filled in by addIdsToRules
          trackingKey: r.trackingKey ?? "",
          enabled: r.enabled != null ? r.enabled : true,
          description: r.description ?? "",
          condition: r.condition,
          savedGroups: resolveSavedGroupsInput(r) ?? [],
          values: values,
          ...(r.prerequisites && { prerequisites: r.prerequisites }),
          ...(r.scheduleRules && { scheduleRules: r.scheduleRules }),
        };
        return experimentRule;
      }
      case "force": {
        const forceRule: ForceRule = {
          // missing id will be filled in by addIdsToRules
          ...projectScope,
          id: r.id ?? "",
          allEnvironments: false,
          type: r.type,
          description: r.description ?? "",
          value: validateFeatureValue(
            valFeature,
            r.value,
            `${ruleLabel} value`,
            r.sparse ? feature.defaultValue : null,
          ),
          condition: r.condition,
          savedGroups: resolveSavedGroupsInput(r) ?? [],
          enabled: r.enabled != null ? r.enabled : true,
          ...(r.sparse !== undefined && { sparse: r.sparse }),
          ...(r.prerequisites && { prerequisites: r.prerequisites }),
          ...(r.scheduleRules && { scheduleRules: r.scheduleRules }),
        };
        return forceRule;
      }
      case "rollout": {
        const rolloutRule: RolloutRule = {
          // missing id will be filled in by addIdsToRules
          ...projectScope,
          id: r.id ?? "",
          allEnvironments: false,
          type: r.type,
          coverage: r.coverage,
          description: r.description ?? "",
          hashAttribute: r.hashAttribute,
          value: validateFeatureValue(
            valFeature,
            r.value,
            `${ruleLabel} value`,
            r.sparse ? feature.defaultValue : null,
          ),
          condition: r.condition,
          savedGroups: resolveSavedGroupsInput(r) ?? [],
          enabled: r.enabled != null ? r.enabled : true,
          ...(r.fallbackAttribute && {
            fallbackAttribute: r.fallbackAttribute,
          }),
          // Preserve on round-trips — dropping seed/hashVersion re-buckets the rollout.
          ...(r.seed !== undefined && { seed: r.seed }),
          ...(r.hashVersion !== undefined && { hashVersion: r.hashVersion }),
          ...(r.sparse !== undefined && { sparse: r.sparse }),
          ...(r.prerequisites && { prerequisites: r.prerequisites }),
          ...(r.scheduleRules && { scheduleRules: r.scheduleRules }),
        };
        return rolloutRule;
      }
      default: {
        const _exhaustive: never = r;
        throw new Error(
          `Unrecognized feature rule type: "${(_exhaustive as { type?: string }).type ?? "unknown"}"`,
        );
      }
    }
  });
};

// In v2, rules live exclusively on `feature.rules` (flat). The env-settings
// reducer only emits `{ enabled }`; rule construction (and the registered-
// attribute check) happens in `buildFeatureRulesFromApiEnvSettings` /
// `mapV2ApiRuleToFeatureRule` callers.
export const createInterfaceEnvSettingsFromApiEnvSettings = (
  feature: FeatureInterface,
  baseEnvs: Environment[],
  incomingEnvs: ApiFeatureEnvSettings,
): FeatureInterface["environmentSettings"] =>
  baseEnvs.reduce(
    (acc, e) => ({
      ...acc,
      [e.id]: {
        enabled: incomingEnvs?.[e.id]?.enabled ?? !!e.defaultState,
      },
    }),
    {} as Record<string, FeatureEnvironment>,
  );

export const updateInterfaceEnvSettingsFromApiEnvSettings = (
  feature: FeatureInterface,
  incomingEnvs: ApiFeatureEnvSettings,
): FeatureInterface["environmentSettings"] => {
  const existing = feature.environmentSettings;
  return Object.keys(incomingEnvs).reduce((acc, k) => {
    return {
      ...acc,
      [k]: {
        enabled: incomingEnvs[k].enabled ?? existing[k]?.enabled ?? false,
      },
    };
  }, existing);
};

// Build the v2 flat `feature.rules` from the API's per-env payload. Routes the
// per-env record through `normalizeRulesInputToV2` so content-identical rules
// (matched by id) across envs collapse into a single v2 rule with
// `environments: [...envs]` (or `allEnvironments: true` when applicable). The
// naive "stamp each as `environments: [env]`" path forced `ensureUniqueRuleIds`
// to suffix shared ids, breaking v1 round-trip semantics for clients that
// legitimately use the same rule id across envs.
//
// Rules without an id are stamped here (per env) before flattening, since
// `flattenV1ToV2Rules` skips id-less rules (they have no group key).
export const buildFeatureRulesFromApiEnvSettings = (
  context: ReqContext,
  feature: FeatureInterface,
  baseEnvs: Environment[],
  incomingEnvs: ApiFeatureEnvSettings,
): FeatureRule[] => {
  const rulesByEnv: Record<string, FeatureRule[]> = {};
  baseEnvs.forEach((e) => {
    const apiRules = incomingEnvs?.[e.id]?.rules;
    if (!apiRules) return;
    const converted = fromApiEnvSettingsRulesToFeatureEnvSettingsRules(
      context,
      feature,
      apiRules,
    );
    addIdsToFlatRules(converted, feature.id);
    rulesByEnv[e.id] = converted;
  });
  if (Object.keys(rulesByEnv).length === 0) return [];
  return normalizeRulesInputToV2(rulesByEnv, {
    orgEnvs: baseEnvs,
    featureProject: feature.project,
  });
};

function prerequisiteListsDiffer(
  next: FeaturePrerequisite[],
  original: FeaturePrerequisite[] | undefined,
): boolean {
  const orig = original ?? [];
  if (next.length !== orig.length) return true;
  for (let i = 0; i < next.length; i++) {
    if (
      next[i]?.id !== orig[i]?.id ||
      next[i]?.condition !== orig[i]?.condition
    )
      return true;
  }
  return false;
}

type PrerequisiteGatedItem = { organization: string; gatedBy: string };

const logMalformedPrerequisiteCondition =
  (
    prereq: FeaturePrerequisite,
    { organization, gatedBy }: PrerequisiteGatedItem,
    environment: string,
  ) =>
  (err: unknown) => {
    logger.warn(
      {
        err,
        organization,
        gatedBy,
        prerequisite: prereq.id,
        condition: prereq.condition,
        environment,
      },
      "Malformed prerequisite condition during SDK payload generation; the gated feature or rule is omitted",
    );
  };

const logCyclicPrerequisite = (
  prereqFeature: FeatureInterface,
  environment: string,
) => {
  logger.warn(
    {
      organization: prereqFeature.organization,
      feature: prereqFeature.id,
      environment,
    },
    "Cyclic prerequisite detected during SDK payload generation; features and rules gated on it are omitted",
  );
};

// Only keep features that are "on" or "conditional". For "on" features, remove any top level prerequisites
export const reduceFeaturesWithPrerequisites = (
  features: FeatureInterface[],
  environment: string,
  prereqStateCache: Record<string, PrerequisiteStateResult> = {},
): FeatureInterface[] => {
  const newFeatures: FeatureInterface[] = [];

  const featuresMap = new Map(features.map((f) => [f.id, f]));

  // block "always off" features, or remove "always on" prereqs
  for (const feature of features) {
    let removeFeature = false;

    const newPrerequisites: FeaturePrerequisite[] = [];
    for (const prereq of feature.prerequisites || []) {
      let state: PrerequisiteStateResult = {
        state: "deterministic",
        value: null,
      };
      if (prereqStateCache[prereq.id]) {
        state = prereqStateCache[prereq.id];
      } else {
        const prereqFeature = featuresMap.get(prereq.id);
        if (prereqFeature) {
          state = evaluatePrerequisiteState(
            prereqFeature,
            featuresMap,
            environment,
            undefined,
            true,
          );
          if (state.state === "cyclic") {
            logCyclicPrerequisite(prereqFeature, environment);
          }
        }
        prereqStateCache[prereq.id] = state;
      }

      switch (state.state) {
        case "conditional":
          // keep the feature and the prerequisite
          newPrerequisites.push(prereq);
          break;
        case "cyclic":
          removeFeature = true;
          break;
        case "deterministic": {
          const evaled = evalDeterministicPrereqValue(
            state.value ?? null,
            prereq.condition,
            logMalformedPrerequisiteCondition(
              prereq,
              { organization: feature.organization, gatedBy: feature.id },
              environment,
            ),
          );
          if (evaled === "fail") {
            removeFeature = true;
          }
          break;
        }
      }
    }
    if (removeFeature) continue;

    const prerequisitesChanged = prerequisiteListsDiffer(
      newPrerequisites,
      feature.prerequisites,
    );

    // Block "always off" rules and reduce "always on" rules for this env.
    // Rules scoped to other envs are carried through verbatim.
    const existingRules = feature.rules ?? [];
    const newFeatureRules: FeatureRule[] = [];

    for (const rule of existingRules) {
      if (!ruleAppliesToEnv(rule, environment)) {
        newFeatureRules.push(rule);
        continue;
      }
      const { removeRule, newPrerequisites: rulePrereqs } =
        getInlinePrerequisitesReductionInfo(
          rule.prerequisites || [],
          featuresMap,
          environment,
          { organization: feature.organization, gatedBy: feature.id },
          prereqStateCache,
        );
      if (removeRule) {
        continue;
      }
      const rulePrereqsChanged = prerequisiteListsDiffer(
        rulePrereqs,
        rule.prerequisites,
      );
      if (rulePrereqsChanged) {
        newFeatureRules.push({ ...rule, prerequisites: rulePrereqs });
      } else {
        newFeatureRules.push(rule);
      }
    }

    const rulesChanged =
      newFeatureRules.length !== existingRules.length ||
      newFeatureRules.some((r, i) => r !== existingRules[i]);

    if (!prerequisitesChanged && !rulesChanged) {
      newFeatures.push(feature);
      continue;
    }

    newFeatures.push({
      ...feature,
      ...(prerequisitesChanged && { prerequisites: newPrerequisites }),
      ...(rulesChanged && { rules: newFeatureRules }),
    });
  }

  return newFeatures;
};

export const reduceExperimentsWithPrerequisites = <
  T extends { experiment: ExperimentInterface },
>(
  experiments: T[],
  features: FeatureInterface[],
  environment: string,
  savedGroups: SavedGroupsValues,
  prereqStateCache: Record<string, PrerequisiteStateResult> = {},
): T[] => {
  const featuresMap = new Map(features.map((f) => [f.id, f]));

  const newExperiments: T[] = [];
  for (const data of experiments) {
    const phaseIndex = data.experiment.phases.length - 1;
    const phase: ExperimentPhase | null =
      data.experiment.phases?.[phaseIndex] ?? null;
    if (!phase) continue;
    const newData = cloneDeep(data);

    const { removeRule, newPrerequisites } =
      getInlinePrerequisitesReductionInfo(
        phase.prerequisites || [],
        featuresMap,
        environment,
        {
          organization: data.experiment.organization,
          gatedBy: data.experiment.id,
        },
        prereqStateCache,
      );
    if (!removeRule) {
      newData.experiment.phases[phaseIndex].prerequisites = newPrerequisites;
      newExperiments.push(newData);
    }
  }
  return newExperiments;
};

const getInlinePrerequisitesReductionInfo = (
  prerequisites: FeaturePrerequisite[],
  featuresMap: Map<string, FeatureInterface>,
  environment: string,
  gatedItem: PrerequisiteGatedItem,
  prereqStateCache: Record<string, PrerequisiteStateResult> = {},
): {
  removeRule: boolean;
  newPrerequisites: FeaturePrerequisite[];
} => {
  let removeRule = false;
  const newPrerequisites: FeaturePrerequisite[] = [];

  for (const pc of prerequisites) {
    const prereqFeature = featuresMap.get(pc.id);
    let state: PrerequisiteStateResult = {
      state: "deterministic",
      value: null,
    };
    if (prereqStateCache[pc.id]) {
      state = prereqStateCache[pc.id];
    } else {
      if (prereqFeature) {
        state = evaluatePrerequisiteState(
          prereqFeature,
          featuresMap,
          environment,
          undefined,
          true,
        );
        if (state.state === "cyclic") {
          logCyclicPrerequisite(prereqFeature, environment);
        }
      }
      prereqStateCache[pc.id] = state;
    }

    switch (state.state) {
      case "conditional":
        // keep the rule and prerequisite
        break;
      case "cyclic":
        // remove the rule
        removeRule = true;
        continue;
      case "deterministic": {
        const evaled = evalDeterministicPrereqValue(
          state.value ?? null,
          pc.condition,
          logMalformedPrerequisiteCondition(pc, gatedItem, environment),
        );
        if (evaled === "fail") {
          // remove the rule
          removeRule = true;
        }
        continue;
      }
    }

    // only keep the prerequisite if switch logic hasn't prevented it
    newPrerequisites.push(pc);
  }

  return {
    removeRule,
    newPrerequisites,
  };
};

export async function getDraftRevision(
  context: ReqContext | ApiReqContext,
  feature: FeatureInterface,
  version: number,
): Promise<FeatureRevisionInterface> {
  // This is the published version, create a new draft revision
  const { org } = context;
  if (version === feature.version) {
    const newRevision = await createRevision({
      context,
      feature,
      user: context.auditUser,
      environments: getEnvironmentIdsFromOrg(context.org),
      baseVersion: version,
      org,
    });

    return newRevision;
  }

  // If this is already a draft, return it
  const revision = await getRevision({
    context,
    organization: feature.organization,
    featureId: feature.id,
    feature,
    version,
  });
  if (!revision) {
    throw new Error("Cannot find revision");
  }
  if (
    !(
      revision.status === "draft" ||
      revision.status === "pending-review" ||
      revision.status === "changes-requested" ||
      revision.status === "approved"
    )
  ) {
    throw new Error("Can only make changes to draft revisions");
  }

  return revision;
}

export async function getLiveRevisionForFeature(
  context: ReqContext | ApiReqContext,
  feature: FeatureInterface,
): Promise<FeatureRevisionInterface> {
  const live = await loadLiveRevision(context, feature);
  if (!live) {
    throw new Error(`Could not find live revision for feature ${feature.id}`);
  }
  return live;
}

// Measured against live AND the draft's base: those two can drift, and unioning
// them means drift only ever demands more authority.
export async function getFeatureReviewFootprint({
  context,
  feature,
  revision,
}: {
  context: ReqContext | ApiReqContext;
  feature: FeatureInterface;
  revision: FeatureRevisionInterface;
}): Promise<ReviewAuthorityFootprint> {
  const { live, base } = await getLiveAndBaseRevisionsForFeature({
    context,
    feature,
    revision,
  });

  return getReviewAuthorityFootprint({
    revision,
    bases: [live, base],
    allEnvironments: getEnvironmentIdsFromOrg(context.org),
    settings: context.org.settings,
    governingProjects: governingReviewProjectsForFeature({
      feature,
      revision,
      settings: context.org.settings,
    }),
  });
}

// Targeting projects whose own reviewers this draft needs, judged against live
// the way the review panel judges it.
// Who may retract a verdict on a draft: anyone who could review it now, or the
// verdict's own author even after the draft or their role moved them out of
// its reviewer set. A key assuming the author's role must be able to review.
export async function assertCanUndoFeatureReview({
  context,
  feature,
  revision,
  user,
}: {
  context: ReqContext | ApiReqContext;
  feature: FeatureInterface;
  revision: FeatureRevisionInterface;
  user: EventUser;
}): Promise<void> {
  const footprint = await getFeatureReviewFootprint({
    context,
    feature,
    revision,
  });
  const approverProjects = await getFeatureReviewApproverProjects({
    context,
    feature,
    revision,
  });
  const canReview = (reviewer: ReqContext | ApiReqContext) =>
    reviewer.permissions.canReviewFeatureDrafts(
      feature,
      footprint,
      approverProjects,
    );
  const ownVerdict =
    !!context.actorId &&
    (revision.reviews ?? []).some((r) => r.userId === eventUserIdentity(user));
  if (ownVerdict && context.authorRightsAllow(canReview)) return;
  if (!canReview(context)) {
    context.permissions.throwPermissionError();
  }
}

export async function getFeatureReviewApproverProjects({
  context,
  feature,
  revision,
}: {
  context: ReqContext | ApiReqContext;
  feature: FeatureInterface;
  revision: FeatureRevisionInterface;
}): Promise<string[]> {
  const live = await getLiveRevisionForFeature(context, feature);
  return (
    getRevisionReviewRequirement({
      feature,
      baseRevision: { ...live, ...liveRevisionFromFeature(live, feature) },
      revision,
      orgEnvironments: getEnvironments(context.org),
      settings: context.org.settings,
      requireApprovalsLicensed: context.hasPremiumFeature("require-approvals"),
    }).approverProjects ?? []
  );
}

export async function getLiveAndBaseRevisionsForFeature({
  context,
  feature,
  revision,
}: {
  context: ReqContext | ApiReqContext;
  feature: FeatureInterface;
  revision: FeatureRevisionInterface;
}): Promise<{
  live: FeatureRevisionInterface;
  base: FeatureRevisionInterface;
}> {
  const live = await getLiveRevisionForFeature(context, feature);

  const base =
    revision.baseVersion === live.version
      ? live
      : await getRevision({
          context,
          organization: feature.organization,
          featureId: feature.id,
          feature,
          version: revision.baseVersion,
        });
  if (!base) {
    throw new Error("Could not lookup feature history");
  }

  return { live, base };
}

// Returns the env list to permission-check publish against. Global field
// changes (defaultValue, prerequisites, archived, metadata) widen to all
// enabled envs; holdout assignment widens to each transitioning holdout's
// enabled envs; per-env rule/toggle changes contribute only their envs.
// Empty contributors fall back to all enabled envs (defensive).
//
// Ramp actions ARE included. The old note said rule diffs cover them; they don't —
// a draft that also edits a dev-only rule makes the env-scoped set non-empty, so
// the all-enabled fallback never fires and the ramp actions' reach was never in the
// footprint at all. `assertCanControlRampSchedule` is called only from the three
// ramp surfaces, never from a revision publish, so arming a schedule through a
// revision consulted no ramp footprint whatsoever: stage a step patch scoping a
// production rule to dev, edit any dev-only rule in the same draft, publish with a
// ["dev"] footprint, and the poller applies it under an admin context.
export async function getMergeResultPublishEnvs({
  context,
  feature,
  filledLiveRules,
  result,
  environmentIds,
  rampActions,
  anchoredUpdates,
}: {
  context: ReqContext | ApiReqContext;
  feature: FeatureInterface;
  filledLiveRules: FeatureRule[];
  result: MergeResultChanges;
  environmentIds: string[];
  /** The revision's ramp actions, whose reach the publish must answer for. */
  rampActions?: RevisionRampAction[];
  /** Ramp anchors this publish rewrites; their replays reach every env the target serves or a patch names. */
  anchoredUpdates?: {
    schedule: Parameters<typeof getEnvsForRampTarget>[0] &
      Pick<RampScheduleInterface, "targets">;
    patches: { targetId: string; ruleId: string }[];
  }[];
}): Promise<string[]> {
  // A project/targeting move makes environments applicable that the pre-move
  // feature excluded, so `environmentIds` (computed against the OLD project)
  // omits them. An env the feature is already enabled in but that only its
  // DESTINATION project serves would then activate on the move with no publish
  // check — the footprint must answer for it too. Widen to the union of pre-move
  // and destination applicability; `servingEnvironments` still narrows to the
  // ones actually enabled, so this cannot over-demand.
  const m = result.metadata;
  const moves =
    m?.project !== undefined ||
    m?.targetingProjects !== undefined ||
    m?.targetingAllProjects !== undefined;
  const effectiveEnvironmentIds = moves
    ? [
        ...new Set([
          ...environmentIds,
          ...filterEnvironmentsByFeature(getEnvironments(context.org), {
            ...feature,
            ...(m?.project !== undefined ? { project: m.project } : {}),
            ...(m?.targetingProjects !== undefined
              ? { targetingProjects: m.targetingProjects }
              : {}),
            ...(m?.targetingAllProjects !== undefined
              ? { targetingAllProjects: m.targetingAllProjects }
              : {}),
          }).map((e) => e.id),
        ]),
      ]
    : environmentIds;

  const base = await featurePublishFootprint({
    feature,
    liveRules: filledLiveRules,
    changes: result,
    environmentIds: effectiveEnvironmentIds,
    holdoutEnvs: await collectHoldoutAffectedEnvs(
      context,
      feature,
      effectiveEnvironmentIds,
      result.holdout,
    ),
  });

  const detachScheduleIds = [
    ...new Set(
      (rampActions ?? []).flatMap((a) =>
        a.mode === "detach" ? [a.rampScheduleId] : [],
      ),
    ),
  ];
  const rampEnvs = rampActionFootprint({
    featureId: feature.id,
    rampActions,
    liveRules: filledLiveRules,
    environmentIds: effectiveEnvironmentIds,
    // Unfiltered, as the detach reads them: a hidden schedule still sizes its reach.
    schedules: detachScheduleIds.length
      ? await context.models.rampSchedules.dangerousGetByIdsBypassPermission(
          detachScheduleIds,
        )
      : [],
  });
  if (rampEnvs === "all") return [...effectiveEnvironmentIds];
  const reached = new Set<string>();
  for (const { schedule, patches } of anchoredUpdates ?? []) {
    for (const { targetId, ruleId } of patches) {
      // A legacy target is bound to one environment; its siblings are not ours.
      const environment =
        schedule.targets.find((t) => t.id === targetId)?.environment ?? null;
      const rules = resolveRampTargets(
        { ruleId, environment },
        filledLiveRules,
      );
      const current = rules.some((r) => r.allEnvironments)
        ? "all"
        : rules.flatMap((r) => r.environments ?? []);
      const envs = getEnvsForRampTarget(schedule, targetId, current);
      if (envs === "all") return [...effectiveEnvironmentIds];
      for (const env of envs) {
        if (effectiveEnvironmentIds.includes(env)) reached.add(env);
      }
    }
  }
  return [...new Set([...base, ...rampEnvs, ...reached])];
}

// `undefined` = merge didn't touch holdout. Otherwise unions the active
// envs of the prior (when changing/clearing) and incoming holdouts.
async function collectHoldoutAffectedEnvs(
  context: ReqContext | ApiReqContext,
  feature: FeatureInterface,
  environmentIds: string[],
  newHoldout: { id: string; value: string } | null | undefined,
): Promise<string[]> {
  if (newHoldout === undefined) return [];

  // Pre-resolve so the composition itself can be the shared, synchronous rule the
  // Publish control also runs. An id that doesn't resolve is a holdout that no
  // longer exists and contributes no environments — the front end treats its own
  // unresolved ids differently, which is why the shared helper reports them
  // instead of deciding.
  const candidateIds = [feature.holdout?.id, newHoldout?.id].filter(
    (id): id is string => !!id,
  );
  const resolved = new Map(
    await Promise.all(
      Array.from(new Set(candidateIds)).map(
        async (id) => [id, await context.models.holdout.getById(id)] as const,
      ),
    ),
  );

  return holdoutEnvsForChange({
    currentHoldoutId: feature.holdout?.id,
    newHoldout,
    environmentIds,
    resolve: (id) => resolved.get(id),
  }).envs;
}

// Whether a draft requires approval before publishing (org review settings, env
// scoping, license). When the base can't be resolved the answer is ambiguous:
// the default treats it as a no-approval change (false), but pass
// `treatUnresolvedBaseAsReview` to fail closed (true) for flows that commit
// locks/schedules and must not engage them on a draft that can't be evaluated.
export async function revisionRequiresReview(
  context: ReqContext | ApiReqContext,
  feature: FeatureInterface,
  draft: FeatureRevisionInterface,
  {
    treatUnresolvedBaseAsReview = false,
  }: { treatUnresolvedBaseAsReview?: boolean } = {},
): Promise<boolean> {
  const baseRevision = await getRevision({
    context,
    organization: feature.organization,
    featureId: feature.id,
    feature,
    version: draft.baseVersion,
  });
  if (!baseRevision) return treatUnresolvedBaseAsReview;

  return checkIfRevisionNeedsReview({
    feature,
    // The draft is a complete snapshot; a legacy base may not be. Diffed raw,
    // every field the base omits reads as a change — and a field it omits that
    // the draft really does change reads as none. `createAndPublishRevision`
    // and `postFeaturePublish` both backfill their baseline; so must this.
    baseRevision: {
      ...baseRevision,
      ...fillRevisionFromFeature(baseRevision, feature),
    },
    revision: draft,
    orgEnvironments: getEnvironments(context.org),
    settings: context.org.settings,
    requireApprovalsLicensed: context.hasPremiumFeature("require-approvals"),
  });
}

// Throws if the draft requires approval and the caller cannot bypass.
export async function assertCanAutoPublish(
  context: ReqContext,
  feature: FeatureInterface,
  draft: FeatureRevisionInterface,
): Promise<void> {
  const requiresReview = await revisionRequiresReview(context, feature, draft);

  if (
    requiresReview &&
    !context.permissions.canBypassFlagApprovalChecks(feature, "feature")
  ) {
    context.permissions.throwPermissionError(
      "This change requires approval before it can be published. Save it as a draft and request a review.",
    );
  }
}
