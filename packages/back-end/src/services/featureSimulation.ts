import {
  Attributes,
  FeatureDefinition as SDKFeatureDefinition,
  GrowthBook,
} from "@growthbook/growthbook";
import isEqual from "lodash/isEqual";
import { buildConstantValueMap } from "shared/sdk-versioning";
import {
  filterEnvironmentsByFeature,
  getSavedGroupsValuesFromGroupMap,
  includeExperimentInPayload,
  mergeRevision,
} from "shared/util";
import type { ArchetypeAttributeValues } from "shared/types/archetype";
import type { ExperimentInterface } from "shared/types/experiment";
import type { FeatureInterface, FeatureTestResult } from "shared/types/feature";
import type { FeatureRevisionInterface } from "shared/types/feature-revision";
import type { Environment } from "shared/types/organization";
import type { FeatureDefinition } from "shared/types/sdk";
import type { ApiReqContext } from "back-end/types/api";
import type { ReqContext } from "back-end/types/request";
import { getExperimentsByIds } from "back-end/src/models/ExperimentModel";
import { getAllFeatures } from "back-end/src/models/FeatureModel";
import {
  generateHoldoutsPayload,
  getSavedGroupMap,
  loadSavedGroupsForDefinitions,
  SDKPayloadRawData,
} from "back-end/src/services/features";
import {
  getContextForAgendaJobByOrgObject,
  getEnvironments,
} from "back-end/src/services/organizations";
import { getResolvableValues } from "back-end/src/services/resolvableValues";
import { BadRequestError } from "back-end/src/util/errors";
import { getSafeRolloutIdsForFeatureDefinitions } from "back-end/src/util/featureDefinitionReferences.util";
import {
  getFeatureDefinition,
  getHoldoutFeatureDefId,
  getPrerequisiteIdsInFeatures,
  getReferenceIdsInFeatures,
  PREREQUISITE_MAX_DEPTH,
} from "back-end/src/util/features";

type Context = ReqContext | ApiReqContext;

type DefinitionSources = Pick<
  SDKPayloadRawData,
  | "features"
  | "experimentMap"
  | "savedGroups"
  | "groupMap"
  | "holdoutsMap"
  | "safeRolloutMap"
  | "constants"
>;

type Simulation = {
  organization: Context["org"];
  // Everything the features depend on, whoever may read it. Never return it
  sources: DefinitionSources;
  readableSources: DefinitionSources;
  remoteGroups: { id: string; name: string }[];
};

type EvaluatedFeature = {
  result: NonNullable<FeatureTestResult["result"]>;
  log: NonNullable<FeatureTestResult["log"]>;
};

async function loadFeaturesWithPrerequisites(
  context: Context,
  simulated: FeatureInterface[],
): Promise<Pick<DefinitionSources, "features" | "experimentMap">> {
  const features = [...simulated];
  const experimentMap = new Map<string, ExperimentInterface>();
  const requested = {
    features: new Set(simulated.map((f) => f.id)),
    experiments: new Set<string>(),
  };
  const takeNew = (ids: string[], seen: Set<string>) => {
    const fresh = ids.filter((id) => !seen.has(id));
    fresh.forEach((id) => seen.add(id));
    return fresh;
  };

  let level = simulated;
  for (let depth = 0; level.length; depth++) {
    const experiments = await getExperimentsByIds(
      context,
      takeNew(
        getReferenceIdsInFeatures(level, "experiment-ref"),
        requested.experiments,
      ),
    );
    experiments
      .filter((e) => includeExperimentInPayload(e))
      .forEach((e) => experimentMap.set(e.id, e));

    const prerequisiteIds = takeNew(
      getPrerequisiteIdsInFeatures({
        features: level,
        experimentMap,
        environment: null,
      }),
      requested.features,
    );
    if (prerequisiteIds.length && depth >= PREREQUISITE_MAX_DEPTH) {
      throw new BadRequestError(
        `Can't simulate prerequisites nested more than ${PREREQUISITE_MAX_DEPTH} levels deep`,
      );
    }
    const prerequisites = await getAllFeatures(context, {
      ids: prerequisiteIds,
      includeArchived: true,
    });
    features.push(...prerequisites);
    level = prerequisites.filter((f) => !f.archived);
  }
  return { features, experimentMap };
}

async function loadSources(
  context: Context,
  simulated: FeatureInterface[],
): Promise<DefinitionSources> {
  const { features, experimentMap } = await loadFeaturesWithPrerequisites(
    context,
    simulated,
  );
  const holdoutsMap = await context.models.holdout.getRunningHoldoutsByIds(
    features.flatMap((f) => (f.holdout ? [f.holdout.id] : [])),
  );
  const savedGroups = await loadSavedGroupsForDefinitions(context, {
    features,
    // Definitions read an experiment's last phase and a holdout's first
    experiments: [
      ...[...experimentMap.values()].map((e) => ({
        phases: e.phases.slice(-1),
      })),
      ...[...holdoutsMap.values()].map(({ holdoutExperiment }) => ({
        phases: holdoutExperiment.phases.slice(0, 1),
      })),
    ],
  });
  const safeRollouts = await context.models.safeRollout.getByIds(
    getSafeRolloutIdsForFeatureDefinitions({ features }),
  );
  return {
    features,
    experimentMap,
    holdoutsMap,
    savedGroups,
    groupMap: await getSavedGroupMap(context, savedGroups),
    safeRolloutMap: new Map(safeRollouts.map((r) => [r.id, r])),
    constants: await getResolvableValues(context),
  };
}

function pickReadable(
  { permissions }: Context,
  sources: DefinitionSources,
): DefinitionSources {
  const savedGroups = sources.savedGroups.filter((g) =>
    permissions.canReadMultiProjectResource(g.projects),
  );
  const savedGroupIds = new Set(savedGroups.map((g) => g.id));
  return {
    ...sources,
    savedGroups,
    features: sources.features.filter((f) =>
      permissions.canReadTargetingScopedResource(f),
    ),
    experimentMap: new Map(
      [...sources.experimentMap].filter(([, e]) =>
        permissions.canReadSingleProjectResource(e.project),
      ),
    ),
    groupMap: new Map(
      [...sources.groupMap].filter(([id]) => savedGroupIds.has(id)),
    ),
    constants: sources.constants?.filter((c) =>
      permissions.canReadSingleProjectResource(c.project),
    ),
  };
}

async function loadSimulation(
  context: Context,
  simulated: FeatureInterface[],
): Promise<Simulation> {
  const orgWideContext =
    context.scanContextOverride ??
    getContextForAgendaJobByOrgObject(context.org);
  const sources = await loadSources(orgWideContext, simulated);
  const readableSources = pickReadable(context, sources);
  return {
    organization: context.org,
    sources,
    readableSources,
    remoteGroups: readableSources.savedGroups
      .filter((g) => g.type === "remote")
      .map((g) => ({ id: g.id, name: g.groupName })),
  };
}

export async function getFeatureSimulationData(
  context: Context,
  liveFeature: FeatureInterface,
  revision: FeatureRevisionInterface,
) {
  const allEnvironments = getEnvironments(context.org);
  const feature =
    revision.version === liveFeature.version
      ? liveFeature
      : mergeRevision(
          liveFeature,
          revision,
          allEnvironments.map((e) => e.id),
        );
  return {
    ...(await loadSimulation(context, [feature])),
    feature,
    revision,
    environments: filterEnvironmentsByFeature(allEnvironments, feature),
  };
}

function buildDefinitions(
  { features, constants, ...sources }: DefinitionSources,
  {
    environment,
    ...options
  }: {
    environment: string;
    organization: Context["org"];
    revision?: FeatureRevisionInterface;
    date?: Date;
  },
): Record<string, FeatureDefinition> {
  const constantMap = constants?.length
    ? buildConstantValueMap(constants, environment)
    : undefined;
  const definitions = generateHoldoutsPayload(sources);
  for (const feature of features) {
    const definition = getFeatureDefinition({
      ...sources,
      ...options,
      feature,
      environment,
      constantMap,
      revision:
        options.revision?.featureId === feature.id
          ? options.revision
          : undefined,
    });
    if (definition) definitions[feature.id] = definition;
  }
  return definitions;
}

const getParentIds = (definition?: FeatureDefinition) => [
  ...new Set(
    (definition?.rules ?? []).flatMap((r) =>
      (r.parentConditions ?? []).map((p) => p.id),
    ),
  ),
];

// The SDK alone reruns a prerequisite once per path to it, which is exponential
function createEvaluator(
  gb: GrowthBook<Record<string, unknown>, Attributes>,
  definitions: Record<string, FeatureDefinition>,
) {
  const evaluated = new Map<string, EvaluatedFeature>();

  const knownValue = (value: unknown): SDKFeatureDefinition => ({
    defaultValue: value,
  });
  // Gated on itself, so the SDK reports a cycle to whatever reads it
  const cycle = (id: string): SDKFeatureDefinition => ({
    rules: [{ parentConditions: [{ id, condition: {} }] }],
  });

  function evaluateWithKnownParents(
    id: string,
    definition?: FeatureDefinition,
  ): EvaluatedFeature {
    const parentIds = getParentIds(definition);
    const parents = parentIds.map((parentId) => {
      const result = evaluated.get(parentId)?.result;
      return [
        parentId,
        result && result.source !== "cyclicPrerequisite"
          ? knownValue(result.value)
          : cycle(parentId),
      ];
    });

    // Experiments log their key as id
    const ownIds = new Set([
      id,
      ...(definition?.rules ?? []).map((r) => r.key),
    ]);
    const log: EvaluatedFeature["log"] = [];
    gb.log = (msg, ctx) => {
      const logId = ctx?.id;
      if (msg === "Use default value" && logId !== id) return;
      const isOwn =
        typeof logId === "string" ? ownIds.has(logId) : !parentIds.length;
      if (isOwn) log.push([msg, ctx]);
    };
    gb.setFeatures({
      ...Object.fromEntries(parents),
      ...(definition && { [id]: definition }),
    });
    return { result: gb.evalFeature(id), log };
  }

  // Deepest first, with a stack since recursion could overflow
  function evaluatePrerequisites(ids: string[]) {
    const inProgress = new Set<string>();
    const stack = [...ids];
    while (stack.length) {
      const id = stack[stack.length - 1];
      if (evaluated.has(id)) {
        stack.pop();
      } else if (inProgress.has(id)) {
        stack.pop();
        evaluated.set(id, evaluateWithKnownParents(id, definitions[id]));
      } else {
        inProgress.add(id);
        getParentIds(definitions[id])
          .filter((p) => !evaluated.has(p) && !inProgress.has(p))
          .forEach((p) => stack.push(p));
      }
    }
  }

  return function evaluate(id: string, definition: FeatureDefinition) {
    const parentIds = getParentIds(definition);
    evaluatePrerequisites(parentIds);
    return {
      ...evaluateWithKnownParents(id, definition),
      parents: parentIds.map((parentId) => ({
        id: parentId,
        value: evaluated.get(parentId)?.result.value ?? null,
      })),
    };
  };
}

function simulateInEnvironment({
  simulation: { organization, sources, readableSources },
  features,
  attributes,
  environment,
  revision,
  date,
}: {
  simulation: Simulation;
  features: FeatureInterface[];
  attributes: ArchetypeAttributeValues;
  environment: string;
  revision?: FeatureRevisionInterface;
  date?: Date;
}): FeatureTestResult[] {
  const options = { environment, organization, revision, date };
  const definitions = buildDefinitions(sources, options);
  const readableDefinitions = buildDefinitions(readableSources, options);
  const readableIds = new Set(readableSources.features.map((f) => f.id));
  // A value can come from an experiment or config the user can't read
  const canSeeValue = (id: string) =>
    readableIds.has(id) && isEqual(definitions[id], readableDefinitions[id]);

  // Evaluates a customer's feature, so opt out of our own registered types
  const gb = new GrowthBook<Record<string, unknown>, Attributes>({
    savedGroups: getSavedGroupsValuesFromGroupMap(sources.groupMap),
    attributes: attributes ?? {},
  });
  gb.debug = true;
  const evaluate = createEvaluator(gb, definitions);
  const holdoutPrefix = getHoldoutFeatureDefId("");

  const results = features.map((feature): FeatureTestResult => {
    const base = {
      env: environment,
      enabled: feature.environmentSettings[environment]?.enabled ?? false,
      defaultValue: revision?.defaultValue ?? feature.defaultValue,
    };
    const definition = readableDefinitions[feature.id];
    if (!definition) return { ...base, result: null };

    const { result, log, parents } = evaluate(feature.id, definition);
    const holdout = parents.find((p) => p.id.startsWith(holdoutPrefix));
    return {
      ...base,
      result,
      log,
      featureDefinition: definition,
      prerequisites: parents
        .filter((p) => p !== holdout)
        .map(({ id, value }) =>
          canSeeValue(id) ? { id, value } : { id, hidden: true },
        ),
      ...(holdout && { inHoldout: holdout.value === "holdoutcontrol" }),
    };
  });
  gb.destroy();
  return results;
}

// The SDK only logs its steps outside of production
function withSDKLogs<T>(run: () => T): T {
  const { NODE_ENV } = process.env;
  process.env = { ...process.env, NODE_ENV: "development" };
  try {
    return run();
  } finally {
    process.env = { ...process.env, NODE_ENV };
  }
}

export function evaluateFeature({
  feature,
  revision,
  environments,
  attributes,
  date = new Date(),
  ...simulation
}: Awaited<ReturnType<typeof getFeatureSimulationData>> & {
  attributes: ArchetypeAttributeValues;
  date?: Date;
}): FeatureTestResult[] {
  return withSDKLogs(() =>
    environments.flatMap((env) =>
      simulateInEnvironment({
        simulation,
        features: [feature],
        revision,
        attributes,
        environment: env.id,
        date,
      }),
    ),
  );
}

export async function evaluateAllFeatures({
  features,
  context,
  attributeValues,
  environments,
}: {
  features: FeatureInterface[];
  context: Context;
  attributeValues: ArchetypeAttributeValues;
  environments: Environment[];
}): Promise<{ [key: string]: FeatureTestResult }[]> {
  const simulation = await loadSimulation(context, features);
  return withSDKLogs(() =>
    environments.flatMap((env) =>
      simulateInEnvironment({
        simulation,
        features,
        attributes: attributeValues,
        environment: env.id,
      }).map((result, i) => ({ [features[i].id]: result })),
    ),
  );
}
