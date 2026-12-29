import { useCallback, useEffect, useMemo, useState } from "react";
import { FeatureInterface } from "shared/types/feature";
import { SavedGroupMetadata } from "shared/types/saved-group";
import {
  findAllReferencedSavedGroupIds,
  savedGroupIdsInTargeting,
} from "shared/sdk-versioning";
import { ExperimentInterfaceStringDates } from "shared/types/experiment";
import { FeatureRule } from "shared/validators";
import { FeatureRevisionInterface } from "shared/types/feature-revision";
import { Environment } from "shared/types/organization";
import {
  getRulesForEnvironment,
  getTargetingProjectIds,
  ruleProjectScope,
} from "shared/util";
import { useAuth } from "@/services/auth";
import useApi from "@/hooks/useApi";
import {
  buildConflictBanners,
  ConflictBanner,
  DEFAULT_VALUE_RULE,
  getReachabilityCells,
  OTHER_PROJECT_BUCKET,
  SavedGroupForConflicts,
} from "@/services/rule-conflicts";
import { useDefinitions } from "@/services/DefinitionsContext";

export type SavedGroupsForConflicts = {
  savedGroupConflictMap: Map<string, SavedGroupForConflicts>;
  // Saved groups a rule names that no longer exist.
  getMissingSavedGroupIds: (rule: FeatureRule) => string[];
};

export function useSavedGroupsForConflicts(
  rules: FeatureRule[] | undefined,
): SavedGroupsForConflicts {
  const { apiCall } = useAuth();

  // Saved group ids this feature's rules name (any env), in targeting entries
  // and inside conditions.
  const referencedGroupIds = useMemo<string[]>(
    () => [...new Set((rules ?? []).flatMap(savedGroupIdsInTargeting))],
    [rules],
  );

  // Those groups plus the ones they reach through condition groups, without
  // values. Missing entries keep conflict detection conservative.
  const metadataPath = referencedGroupIds.length
    ? `/saved-groups/metadata?ids=${encodeURIComponent(
        referencedGroupIds.join(","),
      )}`
    : "";
  const { data: referencedMetadata } = useApi<{
    savedGroups: SavedGroupMetadata[];
    missingIds: string[];
  }>(metadataPath, { shouldRun: () => !!metadataPath });
  const savedGroupDefs = useMemo<Map<string, SavedGroupForConflicts>>(() => {
    const map = new Map<string, SavedGroupForConflicts>();
    for (const g of referencedMetadata?.savedGroups ?? []) {
      map.set(g.id, {
        type: g.type,
        attributeKey: g.attributeKey,
        condition: g.condition,
      });
    }
    return map;
  }, [referencedMetadata]);
  // Deleted groups a rule names or reaches through condition groups, which
  // serve as empty
  const missingSavedGroupIds = useMemo(
    () => new Set(referencedMetadata?.missingIds ?? []),
    [referencedMetadata],
  );
  const getMissingSavedGroupIds = useCallback(
    (rule: FeatureRule) =>
      missingSavedGroupIds.size
        ? [
            ...findAllReferencedSavedGroupIds(
              savedGroupIdsInTargeting(rule),
              savedGroupDefs,
            ),
          ].filter((id) => missingSavedGroupIds.has(id))
        : [],
    [missingSavedGroupIds, savedGroupDefs],
  );

  // Lists over the conflict-analysis cap stay opaque, so their values are
  // never fetched; empty lists have nothing to fetch.
  const listGroupIdsToLoad = useMemo<string[]>(
    () =>
      (referencedMetadata?.savedGroups ?? [])
        .filter((g) => g.type === "list" && g.hasValues && !g.largeValues)
        .map((g) => g.id),
    [referencedMetadata],
  );

  // Lazily-fetched ID-list values, keyed by saved group id.
  const [listGroupValues, setListGroupValues] = useState<Map<string, string[]>>(
    new Map(),
  );

  useEffect(() => {
    const toFetch = listGroupIdsToLoad.filter((id) => !listGroupValues.has(id));
    if (!toFetch.length) return;
    let cancelled = false;
    Promise.all(
      toFetch.map((id) =>
        apiCall<{ savedGroup?: { values?: string[] } }>(`/saved-groups/${id}`)
          .then((res) => ({ id, values: res.savedGroup?.values ?? [] }))
          .catch(() => ({ id, values: [] as string[] })),
      ),
    ).then((results) => {
      if (cancelled) return;
      setListGroupValues((prev) => {
        const next = new Map(prev);
        for (const { id, values } of results) next.set(id, values);
        return next;
      });
    });
    return () => {
      cancelled = true;
    };
  }, [listGroupIdsToLoad, listGroupValues, apiCall]);

  const savedGroupConflictMap = useMemo<
    Map<string, SavedGroupForConflicts>
  >(() => {
    const map = new Map<string, SavedGroupForConflicts>();
    for (const [id, def] of savedGroupDefs) {
      const values = listGroupValues.get(id);
      map.set(id, values ? { ...def, values } : def);
    }
    return map;
  }, [savedGroupDefs, listGroupValues]);

  return { savedGroupConflictMap, getMissingSavedGroupIds };
}

type ConflictScope = {
  feature: FeatureInterface;
  draftRevision?: FeatureRevisionInterface | null;
  // The rules to report on, in evaluation order.
  items: FeatureRule[];
  experimentsMap: Map<string, ExperimentInterfaceStringDates>;
  // A holdout takes the first rule number.
  holdoutAbove: boolean;
  // One environment's rules, or every environment's when none is named.
  environment?: string;
  environments?: Environment[];
};

// Reachability & targeting-conflict detection.
//   single-env: per-rule analysis of `items` in evaluation order.
//   all-envs: analyze each environment separately, then group a rule's
//     environments by the status they share into one banner each — so a rule
//     unreachable in production but only soft-conflicting in dev shows both,
//     each naming its environments. Rules with no env footprint never apply
//     anywhere and are surfaced via the "No environments" badge.
export function useRuleConflictBanners({
  feature,
  draftRevision,
  items,
  experimentsMap,
  holdoutAbove,
  environment,
  environments,
  savedGroupConflictMap,
}: ConflictScope & {
  savedGroupConflictMap: Map<string, SavedGroupForConflicts>;
}): Map<string, ConflictBanner[]> {
  const { getProjectById } = useDefinitions();
  const allEnvsView = environment === undefined;

  // Project buckets from the staged revision scope (falling back to the live feature).
  const projectBuckets = useMemo<string[]>(() => {
    const meta = draftRevision?.metadata;
    const deliveryIds = getTargetingProjectIds({
      project: meta?.project ?? feature.project,
      targetingProjects: meta?.targetingProjects ?? feature.targetingProjects,
      targetingAllProjects:
        meta?.targetingAllProjects ?? feature.targetingAllProjects,
    });
    if (deliveryIds === null) {
      // Delivers to all projects (can't enumerate): partition by rule-scoped projects + sentinel.
      const scoped = new Set<string>();
      for (const r of feature.rules ?? []) {
        ruleProjectScope(r)?.forEach((p) => scoped.add(p));
      }
      return [...scoped, OTHER_PROJECT_BUCKET];
    }
    return deliveryIds.length ? deliveryIds : [""];
  }, [
    draftRevision,
    feature.project,
    feature.targetingProjects,
    feature.targetingAllProjects,
    feature.rules,
  ]);

  // A feature reaching >1 project gets project-nuanced conflict messaging.
  const multiProject = projectBuckets.length > 1;

  const cellsByRule = useMemo(() => {
    const rulesByEnv =
      environment === undefined
        ? (environments ?? []).map((e) => ({
            env: e.id,
            rules: [
              ...getRulesForEnvironment(feature.rules, e.id),
              DEFAULT_VALUE_RULE,
            ],
          }))
        : [{ env: environment, rules: [...items, DEFAULT_VALUE_RULE] }];
    return getReachabilityCells(
      rulesByEnv,
      projectBuckets,
      experimentsMap,
      savedGroupConflictMap,
    );
  }, [
    environments,
    environment,
    feature.rules,
    items,
    projectBuckets,
    experimentsMap,
    savedGroupConflictMap,
  ]);

  // Per-rule conflict banners. Multi-project features add "…for project X" when a
  // status is confined to some projects. "rule number" = 1-based position (+1 for holdout).
  return useMemo<Map<string, ConflictBanner[]>>(() => {
    const flat = feature.rules ?? [];
    const offset = holdoutAbove ? 2 : 1;
    const ruleNumber = (id: string) => {
      const idx = flat.findIndex((r) => r.id === id);
      return idx === -1 ? undefined : idx + offset;
    };
    const projectLabel = (id: string) => getProjectById(id)?.name ?? id;
    const out = new Map<string, ConflictBanner[]>();
    for (const rule of [...items, DEFAULT_VALUE_RULE]) {
      const cells = cellsByRule.get(rule.id) ?? [];
      out.set(
        rule.id,
        buildConflictBanners(cells, ruleNumber, allEnvsView, {
          multiProject,
          projectLabel,
        }),
      );
    }
    return out;
  }, [
    items,
    cellsByRule,
    allEnvsView,
    multiProject,
    feature.rules,
    holdoutAbove,
    getProjectById,
  ]);
}

export function useRuleConflicts(scope: ConflictScope): {
  bannersByRule: Map<string, ConflictBanner[]>;
  getMissingSavedGroupIds: (rule: FeatureRule) => string[];
} {
  const { savedGroupConflictMap, getMissingSavedGroupIds } =
    useSavedGroupsForConflicts(scope.feature.rules);
  const bannersByRule = useRuleConflictBanners({
    ...scope,
    savedGroupConflictMap,
  });
  return { bannersByRule, getMissingSavedGroupIds };
}
