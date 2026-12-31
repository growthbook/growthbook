import { FeatureInterface } from "shared/types/feature";
import { ReactNode, useMemo, useState } from "react";
import { PiPlusBold } from "react-icons/pi";
import { ExperimentInterfaceStringDates } from "shared/types/experiment";
import {
  SafeRolloutInterface,
  HoldoutInterface,
  RampScheduleInterface,
} from "shared/validators";
import {
  FeatureRevisionInterface,
  MinimalFeatureRevisionInterface,
} from "shared/types/feature-revision";
import { Environment } from "shared/types/organization";
import { Box, Flex } from "@radix-ui/themes";
import RuleModal, {
  type RampToNewValueSeed,
} from "@/components/Features/RuleModal/index";
import RuleList from "@/components/Features/RuleList";
import RuleViewOptions from "@/components/Features/RuleViewOptions";
import { RuleCardSideColor } from "@/components/Features/RuleCard";
import track, { entityTrackingHash } from "@/services/track";
import {
  getRules,
  isRuleInactive,
  FEATURE_RULES_ALL_ENVS,
  getInsertAfterRuleIds,
} from "@/services/features";
import { useLocalStorage } from "@/hooks/useLocalStorage";
import { isHoldoutEnabledAnyEnv } from "@/hooks/useHoldouts";
import useApi from "@/hooks/useApi";
import Button from "@/ui/Button";
import UITooltip from "@/ui/Tooltip";
import { SCHEDULE_EDIT_LOCK_REASON } from "@/components/Features/ScheduleLock";
import Badge from "@/ui/Badge";
import Text from "@/ui/Text";
import { Tabs, TabsList, TabsTrigger } from "@/ui/Tabs";
import SectionFrame from "@/components/SectionFrame";
import HoldoutValueModal from "./HoldoutValueModal";

export default function FeatureRules({
  environments,
  feature,
  isLocked,
  lockedBySchedule,
  canEditDrafts,
  experimentsMap,
  mutate,
  currentVersion,
  setVersion,
  isDraft,
  safeRolloutsMap,
  holdout,
  baseFeature,
  revisionList,
  rampSchedules,
  draftRevision,
  baseRevision,
  rulesEnv,
  setRulesEnv,
  stickyHeaderTop,
  renderDefaultValueCard,
}: {
  environments: Environment[];
  feature: FeatureInterface;
  baseFeature: FeatureInterface;
  isLocked: boolean;
  // `isLocked` is due to a pending scheduled publish; ramp controls stay interactive.
  lockedBySchedule?: boolean;
  canEditDrafts: boolean;
  experimentsMap: Map<string, ExperimentInterfaceStringDates>;
  mutate: () => Promise<unknown>;
  currentVersion: number;
  setVersion: (v: number) => void;
  isDraft: boolean;
  safeRolloutsMap: Map<string, SafeRolloutInterface>;
  holdout: HoldoutInterface | undefined;
  revisionList: MinimalFeatureRevisionInterface[];
  rampSchedules?: RampScheduleInterface[];
  draftRevision?: FeatureRevisionInterface | null;
  // The revision the draft is based on — used to tell an intentional disable
  // from a stale-inherited one when live has diverged.
  baseRevision?: FeatureRevisionInterface | null;
  // Selected env tab, lifted to the parent so the Default Value display can
  // resolve for the same environment. null = "All Environments" view.
  rulesEnv: string | null;
  setRulesEnv: (v: string | null) => void;
  // Where the header, with its tabs and add button, sticks while the rules
  // scroll under it.
  stickyHeaderTop: number;
  // Last under the rules, as what anyone no rule matches gets.
  renderDefaultValueCard: (sideColor: RuleCardSideColor) => ReactNode;
}) {
  const envs = environments.map((e) => e.id);
  const storedEnv = rulesEnv;
  const setEnv = setRulesEnv;
  const [hideInactive, setHideInactive] = useLocalStorage(
    "hide-disabled-rules",
    false,
  );
  const [showRuleIds, setShowRuleIds] = useLocalStorage("show-rule-ids", false);
  const [showOrphaned, setShowOrphaned] = useLocalStorage(
    "show-orphaned-rules",
    false,
  );
  const hasInactiveRules = (feature.rules ?? []).some((r) =>
    isRuleInactive(r, experimentsMap),
  );

  // Orphaned: non-empty `environments` list referencing only deleted envs.
  // `environments: []` (pending) and `allEnvironments: true` are not orphaned.
  // Memoized so RuleList's `hiddenRuleIds` effect dep stays stable.
  const orphanedRuleIds = useMemo(() => {
    const knownEnvIds = new Set(environments.map((e) => e.id));
    return new Set<string>(
      (feature.rules ?? [])
        .filter(
          (r) =>
            r &&
            !r.allEnvironments &&
            Array.isArray(r.environments) &&
            r.environments.length > 0 &&
            r.environments.every((e) => !knownEnvIds.has(e)),
        )
        .map((r) => r.id)
        .filter((id): id is string => !!id),
    );
  }, [feature.rules, environments]);
  const hasOrphanedRules = orphanedRuleIds.size > 0;

  const [ruleModal, setRuleModal] = useState<{
    i: number;
    environment: string;
    ruleId?: string;
    insertAfter?: { cardNumber: number; ruleIds: string[] };
    defaultType?: string;
    mode: "create" | "edit" | "duplicate";
    rampToNewValue?: boolean;
    rampToNewValueSeed?: RampToNewValueSeed;
    detachRampOnSave?: boolean;
  } | null>(null);
  const [holdoutModal, setHoldoutModal] = useState<boolean>(false);

  // Stored env may be stale (renamed/removed/cross-org); fall back to All
  // for this render without persisting.
  const env =
    storedEnv !== null && !envs.includes(storedEnv) ? null : storedEnv;

  const rulesByEnv = Object.fromEntries(
    environments.map((e) => {
      const rules = getRules(feature, e.id);
      return [e.id, rules];
    }),
  );

  const activeEnv =
    env === null ? null : (environments.find((e) => e.id === env) ?? null);
  const holdoutEnabledInActiveEnv =
    !!activeEnv && !!holdout?.environmentSettings?.[activeEnv.id]?.enabled;
  const liveHoldoutActive = !!holdout && holdoutEnabledInActiveEnv;
  const draftDeletesHoldout =
    !feature.holdout?.id &&
    !!baseFeature.holdout?.id &&
    holdoutEnabledInActiveEnv;

  // A draft adds a holdout when the merged (viewed) feature references one that
  // live doesn't. The page-level `holdout` prop is resolved from the live
  // feature, so it's undefined here — fetch the added holdout to know which
  // envs it's enabled in (SWR dedupes with HoldoutRule's own fetch).
  const draftAddsHoldoutBase =
    !!feature.holdout?.id && !baseFeature.holdout?.id;
  const { data: addedHoldoutData } = useApi<{ holdout: HoldoutInterface }>(
    `/holdout/${feature.holdout?.id}?summary=1`,
    { shouldRun: () => draftAddsHoldoutBase },
  );
  const addedHoldout = draftAddsHoldoutBase
    ? addedHoldoutData?.holdout
    : undefined;
  const draftAddsHoldout =
    draftAddsHoldoutBase &&
    !!activeEnv &&
    !!addedHoldout?.environmentSettings?.[activeEnv.id]?.enabled;

  const includeHoldoutRule =
    liveHoldoutActive || draftDeletesHoldout || draftAddsHoldout;

  // Show holdout in All-Envs whenever it's enabled in any of the org's envs.
  const holdoutEnabledAnyEnv = isHoldoutEnabledAnyEnv(holdout, envs);
  const liveHoldoutActiveAnyEnv = !!feature.holdout?.id && holdoutEnabledAnyEnv;
  const draftDeletesHoldoutAnyEnv =
    !feature.holdout?.id && !!baseFeature.holdout?.id && holdoutEnabledAnyEnv;
  const draftAddsHoldoutAnyEnv =
    draftAddsHoldoutBase && isHoldoutEnabledAnyEnv(addedHoldout, envs);
  const includeHoldoutRuleAllEnvs =
    liveHoldoutActiveAnyEnv ||
    draftDeletesHoldoutAnyEnv ||
    draftAddsHoldoutAnyEnv;

  // Whether a holdout row occupies the given env's rule list — the live/deleted
  // holdout (from the page `holdout` prop) or a draft-added one.
  const holdoutRowInEnv = (envId: string) =>
    !!holdout?.environmentSettings?.[envId]?.enabled ||
    !!addedHoldout?.environmentSettings?.[envId]?.enabled;

  const tabCounts = [
    {
      value: FEATURE_RULES_ALL_ENVS,
      label: "All Environments",
      count: (feature.rules?.length ?? 0) + (includeHoldoutRuleAllEnvs ? 1 : 0),
    },
    ...envs.map((id) => ({
      value: id,
      label: id,
      count: rulesByEnv[id].length + (holdoutRowInEnv(id) ? 1 : 0),
    })),
  ];

  // Into the open tab's environment, or every one from "All Environments".
  const addRuleEnv = env === null ? "" : (activeEnv?.id ?? null);
  const addRule =
    canEditDrafts && addRuleEnv !== null
      ? (below?: { index: number; cardNumber: number }) => {
          const rules = feature.rules ?? [];
          setRuleModal({
            environment: addRuleEnv,
            i: below?.index ?? rules.length,
            insertAfter: below && {
              cardNumber: below.cardNumber,
              ruleIds: getInsertAfterRuleIds(rules, below.index),
            },
            mode: "create",
          });
          track("Viewed Rule Modal", {
            entity_id_hash: entityTrackingHash(feature.id),
            source: "add-rule",
            type: "force",
          });
        }
      : undefined;

  const tabs = (
    <Flex align="center" gap="4">
      <Box flexGrow="1" minWidth="0">
        <Tabs
          value={env ?? FEATURE_RULES_ALL_ENVS}
          onValueChange={(v) => setEnv(v === FEATURE_RULES_ALL_ENVS ? null : v)}
        >
          <TabsList
            className="feature-rules-tabs"
            style={{ boxShadow: "none" }}
          >
            {tabCounts.map(({ value, label, count }) => (
              <TabsTrigger key={value} value={value}>
                <Flex align="center" gap="2">
                  {label}
                  <Badge
                    label={String(count)}
                    radius="full"
                    variant="soft"
                    color="gray"
                    size="sm"
                    style={{ marginRight: -4 }}
                  />
                </Flex>
              </TabsTrigger>
            ))}
          </TabsList>
        </Tabs>
      </Box>
      <RuleViewOptions
        options={[
          {
            label: "Show inactive rules",
            value: !hideInactive,
            defaultValue: true,
            onChange: (v) => setHideInactive(!v),
            disabled: !hasInactiveRules,
          },
          {
            label: "Show rule IDs",
            value: showRuleIds,
            defaultValue: false,
            onChange: setShowRuleIds,
          },
          ...(env === null && hasOrphanedRules
            ? [
                {
                  label: "Show missing environment rules",
                  value: showOrphaned,
                  defaultValue: false,
                  onChange: setShowOrphaned,
                },
              ]
            : []),
        ]}
      />
    </Flex>
  );

  return (
    <>
      <SectionFrame
        title="Rules"
        // Its header pads its own top, for when it's pinned.
        mt="-3"
        bare
        stickyTop={stickyHeaderTop}
        actions={
          addRule && (!isLocked || lockedBySchedule) ? (
            <UITooltip
              content={SCHEDULE_EDIT_LOCK_REASON}
              enabled={!!lockedBySchedule}
            >
              <Button
                disabled={!!lockedBySchedule}
                onClick={() => addRule()}
                icon={<PiPlusBold />}
              >
                Add rule
              </Button>
            </UITooltip>
          ) : null
        }
        tabs={tabs}
      >
        {env === null ? (
          <>
            {(feature.rules ?? []).length > 0 || includeHoldoutRuleAllEnvs ? (
              <RuleList
                allEnvsView
                environments={environments}
                feature={feature}
                baseFeature={baseFeature}
                mutate={mutate}
                setRuleModal={setRuleModal}
                onAddRule={isLocked ? undefined : addRule}
                version={currentVersion}
                setVersion={setVersion}
                locked={isLocked}
                lockedBySchedule={lockedBySchedule}
                experimentsMap={experimentsMap}
                hideInactive={hideInactive}
                showRuleIds={showRuleIds}
                isDraft={isDraft}
                safeRolloutsMap={safeRolloutsMap}
                holdout={liveHoldoutActiveAnyEnv ? holdout : undefined}
                holdoutIsDeleted={draftDeletesHoldoutAnyEnv}
                holdoutIsPendingAdd={draftAddsHoldoutAnyEnv}
                openHoldoutModal={() => setHoldoutModal(true)}
                revisionList={revisionList}
                rampSchedules={rampSchedules}
                draftRevision={draftRevision}
                baseRevision={baseRevision}
                hiddenRuleIds={showOrphaned ? undefined : orphanedRuleIds}
                renderDefaultValueCard={renderDefaultValueCard}
              />
            ) : (
              <>
                <Text as="p" color="text-low" mb="0">
                  No rules yet. Everyone gets the default value.
                </Text>
                <Box mt="5">{renderDefaultValueCard("active")}</Box>
              </>
            )}
          </>
        ) : activeEnv ? (
          <>
            {rulesByEnv[activeEnv.id]?.length > 0 || includeHoldoutRule ? (
              <RuleList
                environment={activeEnv.id}
                feature={feature}
                baseFeature={baseFeature}
                mutate={mutate}
                setRuleModal={setRuleModal}
                onAddRule={isLocked ? undefined : addRule}
                version={currentVersion}
                setVersion={setVersion}
                locked={isLocked}
                lockedBySchedule={lockedBySchedule}
                experimentsMap={experimentsMap}
                hideInactive={hideInactive}
                showRuleIds={showRuleIds}
                isDraft={isDraft}
                safeRolloutsMap={safeRolloutsMap}
                holdout={liveHoldoutActive ? holdout : undefined}
                holdoutIsDeleted={draftDeletesHoldout}
                holdoutIsPendingAdd={draftAddsHoldout}
                openHoldoutModal={() => setHoldoutModal(true)}
                revisionList={revisionList}
                rampSchedules={rampSchedules}
                draftRevision={draftRevision}
                baseRevision={baseRevision}
                renderDefaultValueCard={renderDefaultValueCard}
              />
            ) : (
              <>
                <Text as="p" color="text-low" mb="0">
                  No rules in {activeEnv.id}. Everyone there gets the default
                  value.
                </Text>
                <Box mt="5">{renderDefaultValueCard("active")}</Box>
              </>
            )}
          </>
        ) : null}
      </SectionFrame>
      {ruleModal !== null && (
        <RuleModal
          // Remount when the ramp-to-new-value switch retargets the open modal.
          key={`${ruleModal.mode}-${ruleModal.ruleId ?? "new"}`}
          feature={feature}
          baseFeature={baseFeature}
          close={() => setRuleModal(null)}
          i={ruleModal.i}
          ruleId={ruleModal.ruleId}
          insertAfter={ruleModal.insertAfter}
          safeRolloutsMap={safeRolloutsMap}
          environment={ruleModal.environment}
          mutate={mutate}
          defaultType={ruleModal.defaultType || ""}
          setVersion={setVersion}
          mode={ruleModal.mode}
          rampToNewValue={ruleModal.rampToNewValue}
          rampToNewValueSeed={ruleModal.rampToNewValueSeed}
          onSwitchToRampToNewValue={(sourceRuleId, seed) =>
            setRuleModal({
              i: ruleModal.i,
              environment: ruleModal.environment,
              ruleId: sourceRuleId,
              mode: "duplicate",
              rampToNewValue: true,
              rampToNewValueSeed: seed,
            })
          }
          revisionList={revisionList}
          rampSchedules={rampSchedules}
          detachRampOnSave={ruleModal.detachRampOnSave}
          draftRevision={draftRevision}
        />
      )}
      {holdoutModal && (
        <HoldoutValueModal
          feature={feature}
          revisionList={revisionList}
          close={() => setHoldoutModal(false)}
          mutate={mutate}
          setVersion={setVersion}
        />
      )}
    </>
  );
}
