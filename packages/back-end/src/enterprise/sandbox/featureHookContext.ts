import { pick } from "lodash";
import type { FeatureHookContextArg } from "shared/validators";
import { savedGroupIdsInTargeting } from "shared/sdk-versioning";
import type { FeatureInterface } from "shared/types/feature";
import type { Context } from "back-end/src/models/BaseModel";
import {
  getFeaturesByIds,
  getFeaturesWithPrerequisitesOn,
} from "back-end/src/models/FeatureModel";
import { getPrerequisiteIdsInFeatures } from "back-end/src/util/features";
import { loadSavedGroupsWithNested } from "back-end/src/util/featureDefinitionReferences.util";

// The part of a Feature Flag a change can alter that decides what it depends on.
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

// Builds what a Feature Flag hook can read beyond the flag. One loader serves
// the proposed state and the state before it, so shared lookups run once.
// The context decides what is read: every hook run uses an org-wide one.
export function featureHookContextLoader(context: Context) {
  const cache = new Map<string, FeatureInterface | null>();
  const loadFeatures = async (ids: string[]) => {
    const missing = ids.filter((id) => !cache.has(id));
    if (missing.length) {
      missing.forEach((id) => cache.set(id, null));
      (await getFeaturesByIds(context, missing)).forEach((f) =>
        cache.set(f.id, f),
      );
    }
    return ids.flatMap((id) => cache.get(id) ?? []);
  };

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

  const dependentClosures = new Map<string, Promise<FeatureInterface[]>>();
  const dependentClosure = (featureId: string) => {
    const load = async () => {
      const found = new Map<string, FeatureInterface>();
      let frontier = [featureId];
      while (frontier.length) {
        const candidates = await getFeaturesWithPrerequisitesOn(
          context,
          frontier,
        );
        const next: string[] = [];
        for (const candidate of candidates) {
          if (candidate.id === featureId || found.has(candidate.id)) continue;
          const names = directPrerequisiteIds([candidate]);
          if (!names.some((id) => frontier.includes(id))) continue;
          found.set(candidate.id, candidate);
          next.push(candidate.id);
        }
        frontier = next;
      }
      return [...found.values()];
    };
    const existing = dependentClosures.get(featureId);
    if (existing) return existing;
    const pending = load();
    dependentClosures.set(featureId, pending);
    return pending;
  };

  return async (
    names: FeatureHookContextArg[],
    state: FeatureHookState,
  ): Promise<FeatureHookContext> => {
    const wants = (name: FeatureHookContextArg) => names.includes(name);
    const out: FeatureHookContext = {};

    if (wants("attributes")) {
      out.attributes = (context.org.settings?.attributeSchema ?? []).map(
        (attribute) => ({
          property: attribute.property,
          datatype: attribute.datatype,
          projects: attribute.projects ?? [],
          archived: !!attribute.archived,
        }),
      );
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
        (ids) => context.models.savedGroups.getAllWithoutValues(ids),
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

    return out;
  };
}
