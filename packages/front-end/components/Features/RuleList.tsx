import { ReactNode, useCallback, useEffect, useMemo, useState } from "react";
import { FeatureInterface } from "shared/types/feature";
import { SavedGroupMetadata } from "shared/types/saved-group";
import {
  findAllReferencedSavedGroupIds,
  savedGroupIdsInTargeting,
} from "shared/sdk-versioning";
import { Box, Flex } from "@radix-ui/themes";
import {
  DndContext,
  DragOverlay,
  closestCenter,
  KeyboardSensor,
  MeasuringStrategy,
  PointerSensor,
  useSensor,
  useSensors,
} from "@dnd-kit/core";
import {
  arrayMove,
  SortableContext,
  sortableKeyboardCoordinates,
  verticalListSortingStrategy,
} from "@dnd-kit/sortable";
import { ExperimentInterfaceStringDates } from "shared/types/experiment";
import {
  FeatureRule,
  SafeRolloutInterface,
  HoldoutInterface,
  RampScheduleInterface,
} from "shared/validators";
import {
  FeatureRevisionInterface,
  MinimalFeatureRevisionInterface,
} from "shared/types/feature-revision";
import { Environment } from "shared/types/organization";
import { getTargetingProjectIds, ruleProjectScope } from "shared/util";
import { buildRuleRampScheduleMap } from "@/services/rampScheduleHelpers";
import { useAuth } from "@/services/auth";
import useApi from "@/hooks/useApi";
import { getRules, isRuleInactive } from "@/services/features";
import {
  buildConflictBanners,
  ConflictBanner,
  DEFAULT_VALUE_RULE,
  getReachabilityCells,
  OTHER_PROJECT_BUCKET,
  SavedGroupForConflicts,
} from "@/services/rule-conflicts";
import usePermissionsUtil from "@/hooks/usePermissionsUtils";
import { useDefinitions } from "@/services/DefinitionsContext";
import { Rule, SortableRule } from "./Rule";
import { HoldoutRule } from "./HoldoutRule";
import { RuleCardSideColor } from "./RuleCard";
import cornerStyles from "./CornerActions.module.scss";

type CommonProps = {
  feature: FeatureInterface;
  baseFeature: FeatureInterface;
  mutate: () => void;
  setRuleModal: (args: {
    environment: string;
    i: number;
    ruleId?: string;
    defaultType?: string;
    mode: "create" | "edit" | "duplicate";
    rampToNewValue?: boolean;
  }) => void;
  // Adds a rule at this index of feature.rules. Undefined when rules can't be
  // added.
  onAddRule?: (below: { index: number; cardNumber: number }) => void;
  version: number;
  setVersion: (version: number) => void;
  locked: boolean;
  // `locked` is due to a pending scheduled publish; ramp controls stay interactive.
  lockedBySchedule?: boolean;
  experimentsMap: Map<string, ExperimentInterfaceStringDates>;
  hideInactive?: boolean;
  showRuleIds?: boolean;
  isDraft: boolean;
  safeRolloutsMap: Map<string, SafeRolloutInterface>;
  holdout: HoldoutInterface | undefined;
  holdoutIsDeleted: boolean;
  holdoutIsPendingAdd: boolean;
  openHoldoutModal: () => void;
  revisionList: MinimalFeatureRevisionInterface[];
  rampSchedules?: RampScheduleInterface[];
  draftRevision?: FeatureRevisionInterface | null;
  // The revision the draft is based on — lets us tell an intentional disable
  // (draft changed enabled vs its base) from a stale-inherited one (a rebase
  // would reconcile to live's value).
  baseRevision?: FeatureRevisionInterface | null;
  // allEnvsView visibility filter; reorder still resolves against feature.rules.
  hiddenRuleIds?: Set<string>;
  // The default value's card, after the rules, colored by whether any traffic
  // reaches it.
  renderDefaultValueCard: (sideColor: RuleCardSideColor) => ReactNode;
};

type RuleListProps = CommonProps &
  (
    | {
        allEnvsView: true;
        environments: Environment[];
        environment?: undefined;
      }
    | {
        allEnvsView?: false;
        environment: string;
        environments?: undefined;
      }
  );

export default function RuleList(props: RuleListProps) {
  const {
    feature,
    baseFeature,
    mutate,
    setRuleModal,
    onAddRule,
    version,
    setVersion,
    locked,
    lockedBySchedule,
    experimentsMap,
    hideInactive,
    showRuleIds,
    isDraft,
    safeRolloutsMap,
    holdout,
    holdoutIsDeleted,
    holdoutIsPendingAdd,
    openHoldoutModal,
    revisionList,
    rampSchedules,
    draftRevision,
    baseRevision,
    allEnvsView,
    hiddenRuleIds,
    renderDefaultValueCard,
  } = props;

  const { apiCall } = useAuth();
  const permissionsUtil = usePermissionsUtil();
  const { getProjectById } = useDefinitions();
  const [activeId, setActiveId] = useState<string | null>(null);

  // Saved group ids this feature's rules name (any env), in targeting entries
  // and inside conditions.
  const referencedGroupIds = useMemo<string[]>(
    () => [...new Set((feature.rules ?? []).flatMap(savedGroupIdsInTargeting))],
    [feature.rules],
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

  // allEnvsView: flat feature.rules narrowed by hiddenRuleIds.
  // single-env: project via getRules to honor env applicability + inheritance.
  const projectItems = (): FeatureRule[] => {
    if (!allEnvsView) return getRules(feature, props.environment);
    const flat = feature.rules ?? [];
    return hiddenRuleIds && hiddenRuleIds.size > 0
      ? flat.filter((r) => !hiddenRuleIds.has(r.id))
      : flat;
  };
  const [items, setItems] = useState<FeatureRule[]>(projectItems);

  useEffect(() => {
    setItems(projectItems());
  }, [
    feature.rules,
    allEnvsView,
    allEnvsView ? null : props.environment,
    hiddenRuleIds,
  ]);

  const sensors = useSensors(
    useSensor(PointerSensor),
    useSensor(KeyboardSensor, {
      coordinateGetter: sortableKeyboardCoordinates,
    }),
  );

  // Ramp schedules: in single-env mode filter to that env so only rules
  // visible in this projection get pending-publish badges. In all-envs mode
  // we want every pending schedule, regardless of env.
  // The PERSISTED schedules and the LIVE rules, for the runtime-control authority
  // check only. `rampSchedulesMap` merges draft steps and `feature` is the draft
  // projection, so measuring runtime controls against either diverged from the gate,
  // which reads both from live state.
  const liveRampSchedulesMap = useMemo(() => {
    const map = new Map<string, RampScheduleInterface>();
    for (const schedule of rampSchedules ?? []) {
      for (const target of schedule.targets ?? []) {
        if (target.ruleId) map.set(target.ruleId, schedule);
      }
    }
    return map;
  }, [rampSchedules]);

  const liveRulesById = useMemo(
    () => new Map((baseFeature.rules ?? []).map((r) => [r.id ?? "", r])),
    [baseFeature],
  );

  const rampSchedulesMap = buildRuleRampScheduleMap({
    rampSchedules,
    draftRevision,
    environment: allEnvsView ? undefined : props.environment,
  });
  // Env-unfiltered: "Ramp to new value" must be blocked when the rule is
  // ramping in any environment, not just the viewed one.
  const anyEnvRampSchedulesMap = allEnvsView
    ? rampSchedulesMap
    : buildRuleRampScheduleMap({
        rampSchedules,
        draftRevision,
        environment: undefined,
      });

  // Reachability & targeting-conflict detection.
  //   single-env: per-rule analysis of `items` in evaluation order.
  //   all-envs: analyze each environment separately, then group a rule's
  //     environments by the status they share into one banner each — so a rule
  //     unreachable in production but only soft-conflicting in dev shows both,
  //     each naming its environments. Rules with no env footprint never apply
  //     anywhere and are surfaced via the "No environments" badge.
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
    const rulesByEnv = allEnvsView
      ? props.environments.map((e) => ({
          env: e.id,
          rules: [...getRules(feature, e.id), DEFAULT_VALUE_RULE],
        }))
      : [{ env: props.environment, rules: [...items, DEFAULT_VALUE_RULE] }];
    return getReachabilityCells(
      rulesByEnv,
      projectBuckets,
      experimentsMap,
      savedGroupConflictMap,
    );
  }, [
    allEnvsView,
    props.environments,
    props.environment,
    feature,
    items,
    projectBuckets,
    experimentsMap,
    savedGroupConflictMap,
  ]);

  // Per-rule conflict banners. Multi-project features add "…for project X" when a
  // status is confined to some projects. "rule number" = 1-based position (+1 for holdout).
  const bannersByRule = useMemo<Map<string, ConflictBanner[]>>(() => {
    const flat = feature.rules ?? [];
    const offset = holdout || holdoutIsPendingAdd ? 2 : 1;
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
        buildConflictBanners(cells, ruleNumber, !!allEnvsView, {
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
    holdout,
    holdoutIsPendingAdd,
    getProjectById,
  ]);

  const inactiveRules = items.filter((r) => isRuleInactive(r, experimentsMap));

  const defaultValueCard = renderDefaultValueCard(
    isUnreachable(DEFAULT_VALUE_RULE.id) ? "unreachable" : "active",
  );

  if (!items.length && !holdout && !holdoutIsDeleted && !holdoutIsPendingAdd) {
    return (
      <Flex direction="column" gap="5">
        <Box px="3">
          <em>None</em>
        </Box>
        {defaultValueCard}
      </Flex>
    );
  }

  function getRuleIndex(id: string) {
    for (let i = 0; i < items.length; i++) {
      if (items[i].id === id) return i;
    }
    return -1;
  }

  // Cosmetic only; the rule modal addresses by rule.id. Single-env passes
  // the active env; all-envs derives a representative env per rule.
  function displayEnvForRule(rule: FeatureRule): string {
    if (!allEnvsView) return props.environment;
    if (rule.allEnvironments === true || !rule.environments?.length) {
      return props.environments[0]?.id ?? "";
    }
    return rule.environments[0];
  }

  // Items-index → feature.rules flat index. Always id-lookup so allEnvsView
  // stays correct when items is filtered.
  function flatIndexOf(ruleId: string, fallback: number) {
    const flat = feature.rules ?? [];
    const idx = flat.findIndex((r) => r.id === ruleId);
    return idx === -1 ? fallback : idx;
  }

  function ruleConflictBanners(ruleId: string): ConflictBanner[] {
    return bannersByRule.get(ruleId) ?? [];
  }

  function isUnreachable(ruleId: string): boolean {
    return ruleConflictBanners(ruleId).some((b) => b.isUnreachable);
  }

  const activeRule = activeId ? items[getRuleIndex(activeId)] : null;

  const canEdit = permissionsUtil.canEditFeatureDrafts(feature);

  // Not mid-drag, when the cards are moving.
  const addRuleAt = (index: number) =>
    onAddRule && !activeId
      ? (cardNumber: number) => onAddRule({ index, cardNumber })
      : undefined;

  // Optimistic reorder + flat-index API call. Used by both DnD onDragEnd and
  // the per-rule "Move up/down" menu items, so they share the same translation
  // logic between projection-relative and feature.rules-flat indices.
  async function reorderByRuleId(activeRuleId: string, overRuleId: string) {
    const oldIndex = getRuleIndex(activeRuleId);
    const newIndex = getRuleIndex(overRuleId);
    if (oldIndex === -1 || newIndex === -1 || oldIndex === newIndex) return;
    const newRules = arrayMove(items, oldIndex, newIndex);
    setItems(newRules);
    const flatOldIndex = flatIndexOf(activeRuleId, oldIndex);
    const flatNewIndex = flatIndexOf(overRuleId, newIndex);
    if (flatOldIndex === -1 || flatNewIndex === -1) return;
    const res = await apiCall<{ version: number }>(
      `/feature/${feature.id}/${version}/reorder`,
      {
        method: "POST",
        body: JSON.stringify({ from: flatOldIndex, to: flatNewIndex }),
      },
    );
    await mutate();
    if (res.version) setVersion(res.version);
  }

  return (
    <Flex direction="column" gap="5">
      <DndContext
        sensors={sensors}
        collisionDetection={closestCenter}
        // Rules off screen render as they scroll in, changing height mid-drag
        measuring={{ droppable: { strategy: MeasuringStrategy.Always } }}
        onDragEnd={async ({ active, over }) => {
          if (!canEdit) {
            setActiveId(null);
            return;
          }
          if (over && active.id !== over.id) {
            await reorderByRuleId(active.id as string, over.id as string);
          }
          setActiveId(null);
        }}
        onDragStart={({ active }) => {
          if (!canEdit) {
            return;
          }
          setActiveId(active.id);
        }}
      >
        {inactiveRules.length === items.length && hideInactive && (
          <div className="px-3 mb-3">
            <em>No Active Rules</em>
          </div>
        )}
        {(holdout || holdoutIsDeleted || holdoutIsPendingAdd) && (
          <HoldoutRule
            feature={holdoutIsDeleted ? baseFeature : feature}
            isDeleted={holdoutIsDeleted}
            isPendingAdd={holdoutIsPendingAdd}
            setRuleModal={openHoldoutModal}
            mutate={mutate}
            revisionList={revisionList}
            setVersion={setVersion}
            isLocked={locked}
            lockedBySchedule={lockedBySchedule}
            currentEnvironment={allEnvsView ? undefined : props.environment}
            showRuleIds={showRuleIds}
            onAddBelow={addRuleAt(0)}
          />
        )}
        <SortableContext items={items} strategy={verticalListSortingStrategy}>
          {items.map((rule, i) => {
            const prevId = i > 0 ? items[i - 1].id : null;
            const nextId = i < items.length - 1 ? items[i + 1].id : null;
            const firstId = items.length > 0 ? items[0].id : null;
            const lastId = items.length > 0 ? items[items.length - 1].id : null;
            // Don't show "move to top" if already at top
            const canMoveToTop = canEdit && i > 0;
            // Don't show "move to bottom" if already at bottom
            const canMoveToBottom = canEdit && i < items.length - 1;
            // Divergence signals for a draft whose base is behind live.
            const draftBehindLive =
              isDraft &&
              (draftRevision?.baseVersion ?? Infinity) < baseFeature.version;
            const liveRule = (baseFeature.rules ?? []).find(
              (r) => r.id === rule.id,
            );
            // Aggressive: the draft intentionally disabled a rule that's enabled
            // in live (the disable is the draft's own change vs its base, not
            // stale-inherited) — publishing really would revert a schedule-driven
            // enable. `baseRevRuleEnabled === false` means the draft inherited the
            // disable, so it would NOT revert.
            const baseRevRuleEnabled = (baseRevision?.rules ?? []).find(
              (r) => r.id === rule.id,
            )?.enabled;
            const willRevertScheduleEnable =
              draftBehindLive &&
              !rule.enabled &&
              !!liveRule?.enabled &&
              baseRevRuleEnabled !== false;
            // Gentle: the draft is behind live and this rule's shown state
            // (enabled or coverage) differs from live for a non-reverting
            // reason — a rebase reconciles it. One message per rule.
            const enabledDiffers =
              draftBehindLive &&
              !!liveRule &&
              !!liveRule.enabled !== !!rule.enabled;
            const coverageDiffers =
              draftBehindLive &&
              rule.type === "rollout" &&
              liveRule?.type === "rollout" &&
              (liveRule.coverage ?? 1) !== (rule.coverage ?? 1);
            const draftBehindLiveStale =
              !willRevertScheduleEnable && (enabledDiffers || coverageDiffers);
            return (
              <SortableRule
                key={rule.id || i}
                environment={displayEnvForRule(rule)}
                i={flatIndexOf(rule.id, i)}
                rule={rule}
                feature={feature}
                mutate={mutate}
                setRuleModal={setRuleModal}
                unreachable={isUnreachable(rule.id)}
                conflictBanners={ruleConflictBanners(rule.id)}
                getMissingSavedGroupIds={getMissingSavedGroupIds}
                version={version}
                setVersion={setVersion}
                locked={locked}
                lockedBySchedule={lockedBySchedule}
                experimentsMap={experimentsMap}
                hideInactive={hideInactive}
                showRuleIds={showRuleIds}
                isDraft={isDraft}
                safeRolloutsMap={safeRolloutsMap}
                holdout={holdout}
                revisionList={revisionList}
                rampSchedule={rampSchedulesMap.get(rule.id ?? "")}
                hasAnyEnvRampSchedule={anyEnvRampSchedulesMap.has(
                  rule.id ?? "",
                )}
                liveRampSchedule={liveRampSchedulesMap.get(rule.id ?? "")}
                liveRule={liveRulesById.get(rule.id ?? "")}
                draftRevision={draftRevision}
                isAllEnvsView={allEnvsView}
                willRevertScheduleEnable={willRevertScheduleEnable}
                draftBehindLiveStale={draftBehindLiveStale}
                onAddBelow={addRuleAt(flatIndexOf(rule.id, i) + 1)}
                onMoveUp={
                  canEdit && prevId
                    ? () => reorderByRuleId(rule.id, prevId)
                    : undefined
                }
                onMoveDown={
                  canEdit && nextId
                    ? () => reorderByRuleId(rule.id, nextId)
                    : undefined
                }
                onMoveToTop={
                  canMoveToTop && firstId
                    ? () => reorderByRuleId(rule.id, firstId)
                    : undefined
                }
                onMoveToBottom={
                  canMoveToBottom && lastId
                    ? () => reorderByRuleId(rule.id, lastId)
                    : undefined
                }
              />
            );
          })}
        </SortableContext>
        <DragOverlay className={cornerStyles.showActions}>
          {activeRule ? (
            <Rule
              i={flatIndexOf(
                activeId as string,
                getRuleIndex(activeId as string),
              )}
              environment={displayEnvForRule(activeRule)}
              rule={activeRule}
              feature={feature}
              mutate={mutate}
              setRuleModal={setRuleModal}
              version={version}
              setVersion={setVersion}
              locked={locked}
              lockedBySchedule={lockedBySchedule}
              experimentsMap={experimentsMap}
              hideInactive={hideInactive}
              showRuleIds={showRuleIds}
              unreachable={isUnreachable(activeId as string)}
              conflictBanners={ruleConflictBanners(activeId as string)}
              isDraft={isDraft}
              safeRolloutsMap={safeRolloutsMap}
              holdout={holdout}
              revisionList={revisionList}
              rampSchedule={rampSchedulesMap.get(activeRule.id ?? "")}
              hasAnyEnvRampSchedule={anyEnvRampSchedulesMap.has(
                activeRule.id ?? "",
              )}
              liveRampSchedule={liveRampSchedulesMap.get(activeRule.id ?? "")}
              liveRule={liveRulesById.get(activeRule.id ?? "")}
              draftRevision={draftRevision}
              isAllEnvsView={allEnvsView}
            />
          ) : null}
        </DragOverlay>
      </DndContext>
      {defaultValueCard}
    </Flex>
  );
}
