import { memoize, pick } from "lodash";
import type { FeatureHookContextArg } from "shared/validators";
import { savedGroupIdsInTargeting } from "shared/sdk-versioning";
import type { FeatureInterface } from "shared/types/feature";
import type { Context } from "back-end/src/models/BaseModel";
import { getAllExperimentsForStaleGraph } from "back-end/src/models/ExperimentModel";
import {
  getAllFeaturesForGraph,
  getFeaturesWithPrerequisitesOn,
} from "back-end/src/models/FeatureModel";
import { getPrerequisiteIdsInFeatures } from "back-end/src/util/features";
import { loadSavedGroupsWithNested } from "back-end/src/util/featureDefinitionReferences.util";

export type FeatureHookState = Pick<
  FeatureInterface,
  "id" | "prerequisites" | "rules"
>;

export type FeatureHookContext = Partial<
  Record<FeatureHookContextArg, unknown>
>;

// A rule's value can be large or sensitive and has no part in targeting.
const RULE_TARGETING_FIELDS = [
  "id",
  "type",
  "description",
  "enabled",
  "allEnvironments",
  "environments",
  "allProjects",
  "projects",
  "condition",
  "savedGroups",
  "prerequisites",
  "hashAttribute",
  "fallbackAttribute",
  "experimentId",
];

const directPrerequisiteIds = (
  features: Pick<FeatureInterface, "prerequisites" | "rules">[],
) => getPrerequisiteIdsInFeatures({ features, environment: null });

const deliveryScope = (feature: FeatureInterface) => ({
  project: feature.project ?? "",
  targetingProjects: feature.targetingProjects ?? [],
  targetingAllProjects: !!feature.targetingAllProjects,
});

const targetingOf = (
  state: Pick<FeatureInterface, "prerequisites" | "rules">,
) =>
  [{ prerequisites: state.prerequisites }, ...(state.rules ?? [])].flatMap(
    (targeting) => savedGroupIdsInTargeting(targeting),
  );

type FeatureHookContextLoader = ReturnType<typeof featureHookContextLoader>;

const requestLoaders = new WeakMap<
  Context,
  Map<string, FeatureHookContextLoader>
>();

// A save runs a flag's hooks several times; they share one loader, so lookups run once.
export function requestFeatureHookContextLoader(
  request: Context,
  featureId: string,
  read: Context,
): FeatureHookContextLoader {
  const loaders = requestLoaders.get(request) ?? new Map();
  requestLoaders.set(request, loaders);
  const loader = loaders.get(featureId) ?? featureHookContextLoader(read);
  loaders.set(featureId, loader);
  return loader;
}

function loadOnce<T extends { id: string }>(
  load: (ids: string[]) => Promise<T[]>,
) {
  const byId = new Map<string, Promise<T | undefined>>();
  return async (ids: string[]): Promise<T[]> => {
    const missing = ids.filter((id) => !byId.has(id));
    if (missing.length) {
      const loaded = load(missing).then(
        (docs) => new Map(docs.map((doc) => [doc.id, doc])),
      );
      missing.forEach((id) =>
        byId.set(
          id,
          loaded.then((docs) => docs.get(id)),
        ),
      );
    }
    const docs = await Promise.all(ids.map((id) => byId.get(id)));
    return docs.flatMap((doc) => doc ?? []);
  };
}

// Serves the proposed state and the one before it from the same lookups.
export function featureHookContextLoader(context: Context) {
  const loadFeatures = loadOnce((ids) =>
    getAllFeaturesForGraph(context, { ids, includeArchived: true }),
  );
  const loadSavedGroups = loadOnce((ids) =>
    context.models.savedGroups.getAllWithoutValues(ids),
  );

  const prerequisiteClosure = async (state: FeatureHookState) => {
    const found = new Map<string, FeatureInterface>();
    let wanted = directPrerequisiteIds([state]);
    while (wanted.length) {
      const features = await loadFeatures(
        wanted.filter((id) => id !== state.id && !found.has(id)),
      );
      features.forEach((f) => found.set(f.id, f));
      wanted = directPrerequisiteIds(features);
    }
    return [...found.values()];
  };

  const dependentClosure = memoize(async (featureId: string) => {
    const found = new Map<string, FeatureInterface>();
    let frontier = new Set([featureId]);
    while (frontier.size) {
      const candidates = await getFeaturesWithPrerequisitesOn(
        context,
        [...frontier],
        { includeNamed: false },
      );
      const next = new Set<string>();
      for (const candidate of candidates) {
        if (candidate.id === featureId || found.has(candidate.id)) continue;
        const names = directPrerequisiteIds([candidate]);
        if (!names.some((id) => frontier.has(id))) continue;
        found.set(candidate.id, candidate);
        next.add(candidate.id);
      }
      frontier = next;
    }
    return [...found.values()];
  });

  // Experiments gated on the flag or on a flag that depends on it.
  const dependentExperiments = memoize(async (featureId: string) => {
    const gates = new Set([
      featureId,
      ...(await dependentClosure(featureId)).map((feature) => feature.id),
    ]);
    const experiments = await getAllExperimentsForStaleGraph(context, {
      prerequisiteIds: [...gates],
    });
    return experiments.flatMap((experiment) => {
      const prerequisites = (
        experiment.phases[experiment.phases.length - 1]?.prerequisites ?? []
      ).map((prerequisite) => prerequisite.id);
      if (!prerequisites.some((id) => gates.has(id))) return [];
      return {
        id: experiment.id,
        name: experiment.name,
        project: experiment.project ?? "",
        status: experiment.status,
        prerequisites,
      };
    });
  });

  return async (
    names: FeatureHookContextArg[],
    state: FeatureHookState,
  ): Promise<FeatureHookContext> => {
    const wants = (name: FeatureHookContextArg) => names.includes(name);
    const out: FeatureHookContext = {};

    if (wants("attributes")) {
      out.attributes = (context.org.settings?.attributeSchema ?? [])
        .filter((attribute) =>
          context.permissions.canReadMultiProjectResource(attribute.projects),
        )
        .map((attribute) => ({
          property: attribute.property,
          datatype: attribute.datatype,
          projects: attribute.projects ?? [],
          archived: !!attribute.archived,
        }));
    }

    const prerequisites =
      wants("prerequisites") || wants("savedGroups")
        ? await prerequisiteClosure(state)
        : [];
    if (wants("prerequisites")) {
      out.prerequisites = prerequisites.map((feature) => ({
        id: feature.id,
        ...deliveryScope(feature),
        archived: !!feature.archived,
        prerequisites: feature.prerequisites ?? [],
        rules: (feature.rules ?? []).map((rule) =>
          pick(rule, RULE_TARGETING_FIELDS),
        ),
      }));
    }

    if (wants("savedGroups")) {
      const groups = await loadSavedGroupsWithNested(
        [...new Set([state, ...prerequisites].flatMap(targetingOf))],
        loadSavedGroups,
      );
      out.savedGroups = groups.map((group) =>
        pick(group, [
          "id",
          "groupName",
          "type",
          "attributeKey",
          "condition",
          "projects",
        ]),
      );
    }

    if (wants("dependents")) {
      out.dependents = (await dependentClosure(state.id)).map((feature) => ({
        id: feature.id,
        ...deliveryScope(feature),
      }));
    }

    if (wants("dependentExperiments")) {
      out.dependentExperiments = await dependentExperiments(state.id);
    }

    return out;
  };
}
