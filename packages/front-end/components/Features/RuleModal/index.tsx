import { FormProvider, useForm } from "react-hook-form";
import {
  ExperimentValue,
  FeatureInterface,
  FeatureRule,
  ScheduleRule,
} from "shared/types/feature";
import { useCallback, useMemo, useState, useEffect, useRef } from "react";
import uniqId from "uniqid";
import { ExperimentInterfaceStringDates } from "shared/types/experiment";
import {
  getDefaultHashAttribute,
  filterEnvironmentsByFeature,
  generateVariationId,
  isProjectListValidForProject,
  getReviewSetting,
  getRuleAttributeScopeProjectIds,
  getTargetingProjectIds,
  getRuleTargetingProjectIds,
  rampTargetMatchesRule,
  stemRuleId,
  parsePlainJSONObject,
  stripDefaultsForSparse,
  resolveAnalysisIdentifierType,
} from "shared/util";
import { PiCaretDown, PiCaretRight } from "react-icons/pi";
import { DEFAULT_SEQUENTIAL_TESTING_TUNING_PARAMETER } from "shared/constants";
import { getScopedSettings } from "shared/settings";
import { getAllVariations, getLatestPhaseVariations } from "shared/experiments";
import { cloneDeep, kebabCase, pick } from "lodash";
import { Box, Flex } from "@radix-ui/themes";
import type { MessageDescriptor } from "@lingui/core";
import { msg } from "@lingui/core/macro";
import { Trans, useLingui } from "@lingui/react/macro";
import {
  createSafeRolloutValidator,
  isActiveDraftStatus,
  CreateSafeRolloutInterface,
  RampScheduleInterface,
  RampScheduleTemplateInterface,
  RampStepAction,
  SafeRolloutInterface,
  SafeRolloutRule,
  stripUnknownRuleFields,
} from "shared/validators";
import {
  PostFeatureRuleBody,
  PutFeatureRuleBody,
  PutFeatureRuleConflict,
} from "shared/types/feature-rule";
import {
  FeatureRevisionInterface,
  MinimalFeatureRevisionInterface,
} from "shared/types/feature-revision";
import { withStagedTargeting } from "shared/permissions";
import Button from "@/ui/Button";
import Text from "@/ui/Text";
import {
  NewExperimentRefRule,
  getDefaultRuleValue,
  getFeatureDefaultValue,
  useAttributeSchema,
  useEnvironments,
  validateFeatureRule,
} from "@/services/features";
import track, { entityTrackingHash } from "@/services/track";
import useOrgSettings from "@/hooks/useOrgSettings";
import { useExperiments } from "@/hooks/useExperiments";
import { useDefinitions } from "@/services/DefinitionsContext";
import { useFeatureRevisions } from "@/hooks/useFeatureRevisions";
import { useAuth } from "@/services/auth";
import { useLocalAttributeScopePicker } from "@/components/Experiment/useAttributeScopePicker";
import useSDKConnections from "@/hooks/useSDKConnections";
import useApi from "@/hooks/useApi";
import { allConnectionsSupportBucketingV2 } from "@/components/Experiment/HashVersionSelector";
import Modal from "@/components/Modal";
import {
  CompactInlineDiff,
  stringifyForRawDiff,
} from "@/components/Reviews/Feature/RevisionDiffUtils";
import { normalizeFeatureRules } from "@/components/Features/FeatureDiffRenders";
import { getNewExperimentDatasourceDefaults } from "@/services/datasources";
import PremiumTooltip from "@/components/Marketing/PremiumTooltip";
import { useUser } from "@/services/UserContext";
import RadioCards from "@/ui/RadioCards";
import {
  countRampFallthroughRules,
  getRampStartImpact,
  type RampStartImpact,
} from "@/components/Features/RuleModal/rampStartImpact";
import Callout from "@/ui/Callout";
import ModalWarningBanner from "@/components/Modal/ModalWarningBanner";
import Tooltip from "@/ui/Tooltip";
import HelperText from "@/ui/HelperText";
import PagedModal from "@/components/Modal/PagedModal";
import useUnscopedRuleGate from "@/components/Features/useUnscopedRuleGate";
import {
  ConflictCalloutRow,
  WholeConflictCallout,
  ConflictProvider,
  ConflictResolution,
  ContestedChunk,
} from "@/components/DraftConflicts/ConflictContext";
import { decimalToPercent } from "@/services/utils";
import {
  formatChunkValue,
  namedProjectsFormatter,
  projectFormValues,
} from "@/components/DraftConflicts/conflictValues";
import StandardRuleFields, {
  type ScheduleType,
  deriveScheduleType,
} from "@/components/Features/RuleModal/StandardRuleFields";
import { scheduleAutoName } from "@/components/Features/RuleModal/ScheduleInputs";
import ExperimentRefFields from "@/components/Features/RuleModal/ExperimentRefFields";
import ExperimentRefNewFields from "@/components/Features/RuleModal/ExperimentRefNewFields";
import Page from "@/components/Modal/Page";
import BanditRefNewFields from "@/components/Features/RuleModal/BanditRefNewFields";
import { useIncrementer } from "@/hooks/useIncrementer";
import { useReconciledCustomFields } from "@/hooks/useReconciledCustomFields";

import DraftSelectorForChanges, {
  DraftMode,
} from "@/components/Features/DraftSelectorForChanges";
import { useDefaultDraft } from "@/hooks/useDefaultDraft";
import { useTemplates } from "@/hooks/useTemplates";
import SafeRolloutFields from "@/components/Features/RuleModal/SafeRolloutFields";
import RampScheduleSection from "@/components/Features/RuleModal/RampScheduleSection";
import {
  type RampSectionState,
  defaultRampSectionState,
  rampScheduleToSectionState,
  createActionToSectionState,
  updateActionToSectionState,
  buildRampSteps,
  buildEndActions,
  buildMonitoringConfig,
  isRampSectionConfigured,
  getMonitoringValidationError,
  scrubRampStateForRuleType,
} from "@/components/Features/RuleModal/RampScheduleSection";

function buildRampStartActionsFromRule(
  values: FeatureRule,
  targetId: string,
  ruleId: string,
): RampStepAction[] {
  if (values.type !== "force" && values.type !== "rollout") return [];

  const ruleState = values as FeatureRule & {
    coverage?: number;
    value?: unknown;
  };
  const patch: RampStepAction["patch"] = {
    ruleId,
    coverage: ruleState.coverage ?? null,
    condition: ruleState.condition ?? null,
    savedGroups: ruleState.savedGroups ?? null,
    prerequisites: ruleState.prerequisites ?? null,
    allEnvironments: ruleState.allEnvironments ?? null,
    environments: ruleState.environments ?? null,
  };

  if ("value" in ruleState) {
    patch.force = ruleState.value;
  }

  return [
    {
      targetType: "feature-rule",
      targetId,
      patch,
    },
  ];
}

// A future-dated or approval-gated ramp publishes its rule disabled (zero
// traffic) until the schedule activates or is approved. Only applies pre-start:
// once the schedule is running the ramp owns the rule's enabled state, so a
// later edit must not re-disable a live rollout (requiresStartApproval stays set
// after start — e.g. a running 0-step approval schedule).
function shouldPublishRuleDisabled(
  ramp: Record<string, unknown> | undefined,
  existingScheduleStatus?: string,
): boolean {
  if (!ramp) return false;
  const preStart =
    existingScheduleStatus === undefined ||
    existingScheduleStatus === "pending" ||
    existingScheduleStatus === "ready";
  if (!preStart) return false;
  return (
    ("startDate" in ramp && !!ramp.startDate) ||
    ("requiresStartApproval" in ramp && !!ramp.requiresStartApproval)
  );
}

// Form fields that carry over into the "Ramp to new value" clone.
export const RAMP_TO_NEW_VALUE_CARRIED_FIELDS = [
  "value",
  "sparse",
  "description",
  "condition",
  "savedGroups",
  "prerequisites",
] as const;

// Unsaved edits carried into the "Ramp to new value" clone. Scope doesn't
// carry — the clone must match the source's saved (live) scope to take over.
export interface RampToNewValueSeed {
  rule: Record<(typeof RAMP_TO_NEW_VALUE_CARRIED_FIELDS)[number], unknown>;
  ramp: RampSectionState;
}

// Full-bleed amber strip above the modal CTAs: warns that saving this ramp
// takes traffic away from an already-published rule, and gates Save behind an
// explicit acknowledgment.
function RampImpactBanner({
  impact,
  hasFallthroughRules,
  acknowledged,
  setAcknowledged,
  onRampToNewValue,
}: {
  impact: NonNullable<RampStartImpact>;
  // Whether enabled rules below the target can catch the traffic it drops.
  hasFallthroughRules: boolean;
  acknowledged: boolean;
  setAcknowledged: (value: boolean) => void;
  onRampToNewValue?: () => void;
}) {
  const { t } = useLingui();
  const unenrolledPct =
    impact.kind === "coverage-drop" ? 100 - impact.toPct : null;
  return (
    <ModalWarningBanner
      controls={
        onRampToNewValue && (
          <Tooltip
            content={t`Inserts a ramp-up rule above this one, keeping unenrolled users on the current value.`}
            side="top"
          >
            <Button variant="outline" size="md" onClick={onRampToNewValue}>
              <Trans>Ramp to new value</Trans>
            </Button>
          </Tooltip>
        )
      }
      acknowledged={acknowledged}
      setAcknowledged={setAcknowledged}
    >
      <Trans>This ramp-up will override an already-published rule.</Trans>{" "}
      {unenrolledPct !== null ? (
        hasFallthroughRules ? (
          <Trans>
            Unenrolled users ({unenrolledPct}%) will fall through to the next
            matching rule, or the default value.
          </Trans>
        ) : (
          <Trans>
            Unenrolled users ({unenrolledPct}%) will fall through to the default
            value.
          </Trans>
        )
      ) : hasFallthroughRules ? (
        <Trans>
          This rule will be disabled until the ramp-up starts; until then, all
          traffic will fall through to the next matching rule, or the default
          value.
        </Trans>
      ) : (
        <Trans>
          This rule will be disabled until the ramp-up starts; until then, all
          traffic will fall through to the default value.
        </Trans>
      )}
    </ModalWarningBanner>
  );
}

export interface Props {
  close: () => void;
  // Merged feature (base + draft changes). Use baseFeature to check live/published state.
  feature: FeatureInterface;
  // Published feature before draft changes are applied. Required so we can
  // distinguish a draft-only rule (not yet in live) from a published rule
  // being edited; falling back to `feature` here would silently mis-classify
  // draft-added rules as "live".
  baseFeature: FeatureInterface;
  setVersion: (version: number) => void;
  mutate: () => void;
  // Global flat index in `feature.rules`. Positions new rules; ignored for edit/duplicate.
  i: number;
  environment: string;
  // Required for edit/duplicate.
  ruleId?: string;
  defaultType?: string;
  mode: "create" | "edit" | "duplicate";
  // "Ramp to new value" flow (duplicate mode only): ramp pre-attached, clone
  // inserted directly above the source rule.
  rampToNewValue?: boolean;
  // Reopens this modal in the "Ramp to new value" flow for the given rule.
  onSwitchToRampToNewValue?: (ruleId: string, seed: RampToNewValueSeed) => void;
  // Carried edits when opened via that switch; they seed the clone.
  rampToNewValueSeed?: RampToNewValueSeed;
  safeRolloutsMap?: Map<string, SafeRolloutInterface>;
  revisionList?: MinimalFeatureRevisionInterface[];
  rampSchedules?: RampScheduleInterface[];
  detachRampOnSave?: boolean;
  draftRevision?: FeatureRevisionInterface | null;
}

type RadioSelectorRuleType =
  | "force"
  | "rollout"
  | "experiment"
  | "bandit"
  | "safe-rollout";
type OverviewRuleType =
  | "force"
  | "rollout"
  | "experiment-ref"
  | "experiment-ref-new"
  | "safe-rollout";

export type SafeRolloutRuleCreateFields = SafeRolloutRule & {
  safeRolloutFields: CreateSafeRolloutInterface;
} & {
  sameSeed?: boolean;
};

// Coverage is stored 0-1 but entered as a percentage.
const RULE_VALUE_FORMATTERS: Record<string, (value: unknown) => string> = {
  coverage: (v) =>
    typeof v === "number" ? `${decimalToPercent(v)}%` : String(v),
};

const RULE_FIELD_LABELS: Record<string, MessageDescriptor> = {
  description: msg`Description`,
  environments: msg`Rule Environments`,
  projects: msg`Rule Projects`,
  value: msg`Value`,
  coverage: msg`Rollout Percentage`,
  hashAttribute: msg`Assignment Attribute`,
  seed: msg`Seed`,
  hashVersion: msg`Hashing`,
  savedGroups: msg`Saved Groups`,
  condition: msg`Attributes`,
  prerequisites: msg`Prerequisite Features`,
  scheduleRules: msg`Schedule`,
  enabled: msg`Enabled`,
  variations: msg`Variations`,
  experimentId: msg`Experiment`,
};

// null (all projects) absorbs every other set.
const unionProjectIds = (...sets: (string[] | null)[]): string[] | null =>
  sets.some((s) => s === null)
    ? null
    : Array.from(new Set(sets.flat() as string[]));

export default function RuleModal({
  close,
  feature,
  baseFeature,
  i,
  mutate,
  environment,
  ruleId,
  defaultType = "",
  setVersion,
  mode,
  rampToNewValue = false,
  onSwitchToRampToNewValue,
  rampToNewValueSeed,
  safeRolloutsMap,
  revisionList = [],
  rampSchedules = [],
  detachRampOnSave,
  draftRevision,
}: Props) {
  const { t, i18n } = useLingui();
  const { hasCommercialFeature, organization } = useUser();
  const { apiCall } = useAuth();

  const flatRules = feature.rules ?? [];
  const rule: FeatureRule | undefined = ruleId
    ? flatRules.find((r) => r.id === ruleId)
    : undefined;

  // Rule-level project scope. Absent `allProjects`/`projects` (legacy/default)
  // means "all projects"; `allProjects === false` with a `projects` list scopes
  // the rule. On duplicate/edit, seed from the existing rule.
  const existingRuleAllProjects =
    rule === undefined || rule.allProjects !== false;
  const [scopeAllProjects, setScopeAllProjects] = useState<boolean>(
    () => existingRuleAllProjects,
  );
  const [selectedProjects, setSelectedProjects] = useState<string[]>(() =>
    Array.isArray(rule?.projects) ? (rule?.projects ?? []) : [],
  );

  // `feature` is the merged view where staged targeting REPLACES current, so
  // union the published `baseFeature` with the draft's staged metadata, then
  // narrow to the projects this rule itself targets — the scope the server
  // validates against.
  const attributeScopeProjects = useMemo(
    () =>
      getRuleAttributeScopeProjectIds(baseFeature, draftRevision?.metadata, {
        allProjects: scopeAllProjects,
        projects: selectedProjects,
      }),
    [baseFeature, draftRevision, scopeAllProjects, selectedProjects],
  );
  const { effectiveAttributeProjects, attributeScopeToggle } =
    useLocalAttributeScopePicker(baseFeature.project, attributeScopeProjects);
  const attributeSchema = useAttributeSchema(false, effectiveAttributeProjects);
  // Unfiltered org-wide schema lets validateFeatureRule distinguish between
  // truly-unknown attributes and attributes that exist but aren't scoped to
  // this project, so the client-side error wording matches the server.
  const allAttributesSchema = useAttributeSchema(false);
  // Published version of the rule being edited. Never set for duplicates —
  // they create a new rule even though `ruleId` points at a published one.
  const liveRule =
    mode !== "duplicate" && ruleId
      ? (baseFeature.rules ?? []).find((r) => r.id === ruleId)
      : undefined;
  const isLiveRule = !!liveRule;
  const safeRollout =
    rule?.type === "safe-rollout"
      ? safeRolloutsMap?.get(rule?.safeRolloutId)
      : undefined;

  // Pre-generate a rule ID so we can reference it in the ramp schedule creation
  // without an extra round-trip. The back-end preserves a truthy id sent by the client.
  const [pregenRuleId] = useState(() => uniqId("fr_"));

  // Pinned at open; `feature` is reactive and would retarget the save.
  const [pinnedFeatureVersion] = useState(() => feature.version);
  const [baselineRule, setBaselineRule] = useState<FeatureRule | undefined>(
    () => (rule ? cloneDeep(rule) : undefined),
  );
  const [conflict, setConflict] = useState<
    | (PutFeatureRuleConflict & {
        baseAtConflict: FeatureRule | undefined;
        // Frozen, so "You set …" survives a resolution overwriting the form.
        attempted: FeatureRule | undefined;
      })
    | null
  >(null);
  const [showConflictDetails, setShowConflictDetails] = useState(false);
  const [conflictResolutions, setConflictResolutions] = useState<
    Map<string, "mine" | "theirs">
  >(new Map());
  const myConflictValuesRef = useRef<Map<string, Record<string, unknown>>>(
    new Map(),
  );
  const [claimedConflictKeys, setClaimedConflictKeys] = useState<Set<string>>(
    new Set(),
  );
  const claimConflictKey = useCallback((key: string) => {
    setClaimedConflictKeys((s) => (s.has(key) ? s : new Set(s).add(key)));
  }, []);
  const releaseConflictKey = useCallback((key: string) => {
    setClaimedConflictKeys((s) => {
      if (!s.has(key)) return s;
      const next = new Set(s);
      next.delete(key);
      return next;
    });
  }, []);
  const conflictSignaledRef = useRef(false);

  // Find any existing ramp schedule that already targets this specific rule.
  // Uses stem matching so environment-suffixed rule IDs (e.g. fr_abc__production)
  // still resolve to the same schedule as their bare stem (fr_abc).
  const ruleRampSchedule = rule?.id
    ? rampSchedules.find((rs) =>
        rs.targets.some((t) => rampTargetMatchesRule(t, rule.id)),
      )
    : undefined;

  // Prefetch templates on modal open so they're resolved before the ramp step
  // mounts RampScheduleSection.
  const { data: rampTemplatesData } = useApi<{
    rampScheduleTemplates: RampScheduleTemplateInterface[];
  }>("/ramp-schedule-templates");

  // Check if there's a pending detach action for this rule in the draft.
  // When true, the ramp section should open as "off" so users don't think
  // the schedule is still active. Re-enabling and saving will clear the detach.
  const hasPendingDetach =
    !!rule?.id &&
    (draftRevision?.rampActions ?? []).some(
      (a) =>
        a.mode === "detach" && stemRuleId(a.ruleId) === stemRuleId(rule.id),
    );

  // Find a pending create action for this rule, if any (used when no live schedule exists yet).
  const pendingCreateAction =
    !ruleRampSchedule && !hasPendingDetach && rule?.id
      ? (draftRevision?.rampActions ?? []).find(
          (a) =>
            a.mode === "create" && stemRuleId(a.ruleId) === stemRuleId(rule.id),
        )
      : undefined;
  const pendingCreateActionTyped =
    pendingCreateAction?.mode === "create" ? pendingCreateAction : undefined;

  // Find a pending update action for this rule, if any (used when a live schedule exists
  // but has already been modified in this draft session and the modal is re-opened).
  const pendingUpdateAction =
    ruleRampSchedule && !hasPendingDetach && rule?.id
      ? (draftRevision?.rampActions ?? []).find(
          (a) =>
            a.mode === "update" && stemRuleId(a.ruleId) === stemRuleId(rule.id),
        )
      : undefined;
  const pendingUpdateActionTyped =
    pendingUpdateAction?.mode === "update" ? pendingUpdateAction : undefined;

  const [rampSectionState, setRampSectionState] = useState<RampSectionState>(
    () => {
      if (hasPendingDetach) {
        // Start unchecked ("off"), but keep all the live schedule data so that
        // toggling the checkbox reveals the real steps/settings instead of an empty template.
        if (ruleRampSchedule) {
          return {
            ...rampScheduleToSectionState(ruleRampSchedule),
            mode: "off",
          };
        }
        return defaultRampSectionState(undefined);
      }
      // Duplicates start fresh and never adopt the source's pending ramp
      // action; the "Ramp to new value" flow pre-attaches its carried ramp.
      if (mode === "duplicate") {
        if (rampToNewValue) {
          if (rampToNewValueSeed && rampToNewValueSeed.ramp.mode !== "off") {
            return {
              ...rampToNewValueSeed.ramp,
              mode: "create",
              linkedRampId: "",
            };
          }
          return { ...defaultRampSectionState(undefined), mode: "create" };
        }
        return defaultRampSectionState(undefined);
      }
      // If a pending create action exists in the draft (not yet in DB), pre-populate from it
      if (pendingCreateActionTyped) {
        return createActionToSectionState(pendingCreateActionTyped);
      }
      // If a pending update action exists (modal re-opened after a prior edit in this draft),
      // merge it on top of the live schedule so the user sees their pending changes.
      if (pendingUpdateActionTyped && ruleRampSchedule) {
        return updateActionToSectionState(
          pendingUpdateActionTyped,
          ruleRampSchedule,
        );
      }
      return defaultRampSectionState(ruleRampSchedule);
    },
  );
  const {
    datasources,
    project: currentProject,
    getProjectById,
  } = useDefinitions();
  const { experimentsMap, mutateExperiments } = useExperiments();
  const { templates: allTemplates } = useTemplates();
  const allEnvironments = useEnvironments();
  const environments = filterEnvironmentsByFeature(allEnvironments, feature);
  const disabledEnvironmentIds = environments
    .filter((e) => !feature.environmentSettings[e.id]?.enabled)
    .map((e) => e.id);

  const { data: sdkConnectionsData } = useSDKConnections();
  const hasSDKWithNoBucketingV2 = !allConnectionsSupportBucketingV2(
    sdkConnectionsData?.connections,
    feature.project,
  );

  const [allowDuplicateTrackingKey, setAllowDuplicateTrackingKey] =
    useState(false);
  const [disableBanditConversionWindow, setDisableBanditConversionWindow] =
    useState(false);

  const settings = useOrgSettings();
  const { settings: scopedSettings } = getScopedSettings({ organization });

  const defaultDraft = useDefaultDraft(revisionList);

  const [draftMode, setDraftMode] = useState<DraftMode>(
    defaultDraft !== null ? "existing" : "new",
  );
  const [selectedDraft, setSelectedDraft] = useState<number | null>(
    defaultDraft,
  );

  const targetVersion =
    draftMode === "existing" && selectedDraft !== null
      ? selectedDraft
      : pinnedFeatureVersion;

  // Holdout a newly-created experiment should join: the holdout of the draft the
  // rule is being added to (revision.holdout), not just the live feature's — so
  // a holdout added in that same draft is picked up. Falls back to the merged
  // feature's holdout when the target revision isn't in context (e.g. a new
  // draft branched from the viewed version carries that holdout forward).
  // The draft the rule is written into (it may differ from the viewed one) and
  // the revision that draft was created from. Only an active draft counts: a
  // discarded or published revision's envelope is not what the save lands in.
  const targetRevisions = useFeatureRevisions(feature.id, [
    targetVersion,
    revisionList.find((r) => r.version === targetVersion)?.baseVersion,
  ]);
  const isActiveDraft = (r: FeatureRevisionInterface | null | undefined) =>
    !!r && isActiveDraftStatus(r.status);
  const targetRevision = targetRevisions.get(targetVersion);
  const targetDraft = [targetRevision, draftRevision].find(isActiveDraft);
  const targetDraftBase = targetRevisions.get(targetDraft?.baseVersion);
  const baseRule = targetDraftBase?.rules.find((r) => r.id === ruleId);
  const targetHoldoutId = (
    targetRevision ? targetRevision.holdout : feature.holdout
  )?.id;

  const gatedEnvSet: Set<string> | "all" | "none" = useMemo(() => {
    const raw = settings?.requireReviews;
    if (raw === true) return "all";
    if (!Array.isArray(raw)) return "none";
    const reviewSetting = getReviewSetting(raw, feature);
    if (!reviewSetting?.requireReviewOn) return "none";
    const envList = reviewSetting.environments ?? [];
    return envList.length === 0 ? "all" : new Set(envList);
  }, [settings?.requireReviews, feature]);

  const defaultRuleValues = {
    ...getDefaultRuleValue({
      defaultValue: getFeatureDefaultValue(feature),
      ruleType: defaultType,
      attributeSchema,
      isSafeRolloutAutoRollbackEnabled: true,
      defaultHashVersion: hasSDKWithNoBucketingV2 ? 1 : 2,
    }),
    // hashVersion is computed for all rule types so the hashing widget always
    // has a value. getDefaultRuleValue only sets it for ruleType === "rollout";
    // other rule types ignore it at save time via their Zod validators.
    hashVersion: (hasSDKWithNoBucketingV2 ? 1 : 2) as 1 | 2,
    // Seed sticky bucketing from the org default for new experiment rules. An
    // existing rule's value overrides this via the convertRuleToFormValues spread.
    disableStickyBucketing: !settings.stickyBucketingOnByDefault,
  };

  const convertRuleToFormValues = (rule: FeatureRule | undefined) => {
    if (!rule) return undefined;
    if (rule.type === "safe-rollout") {
      return {
        ...rule,
        /**
         * Rollouts saved before identifiers were stored analyze on their
         * query's original one; fill it in so the required field isn't blank.
         */
        safeRolloutFields: safeRollout && {
          ...safeRollout,
          exposureQueryIdentifierType: resolveAnalysisIdentifierType(
            datasources
              .find((d) => d.id === safeRollout.datasourceId)
              ?.settings?.queries?.exposure?.find(
                (q) => q.id === safeRollout.exposureQueryId,
              ),
            safeRollout.exposureQueryIdentifierType,
          ),
        },
      };
    }
    if (rule.type === "rollout") {
      return {
        ...rule,
        // Existing rules without an explicit hashVersion have always used v1 implicitly.
        // Default to 1 here so a re-save never silently rebuckets existing traffic.
        hashVersion: (rule.hashVersion as 1 | 2 | undefined) ?? 1,
      };
    }
    return rule;
  };

  const baseDefaultValues = {
    ...defaultRuleValues,
    ...convertRuleToFormValues(rule),
    // A duplicated rollout starts seedless so it buckets independently; the Seed
    // field stays editable to reuse the original's cohort. Safe-rollout has its
    // own "Same seed" checkbox, so it's excluded here.
    ...(mode === "duplicate" && rule?.type === "rollout" ? { seed: "" } : {}),
    // Pre-set the ID for new rollout rules so ramp creation can reference it
    // without a second round-trip. Back-end preserves a truthy id from the client.
    ...(mode === "create" && !rule ? { id: pregenRuleId } : {}),
    // Ensure coverage defaults to 1 (100%) for new force rules
    ...(mode === "create" &&
    !rule &&
    defaultRuleValues &&
    "type" in defaultRuleValues &&
    defaultRuleValues.type === "force"
      ? { coverage: 1 }
      : {}),
    // Populate hashAttribute and seed for new force rules so they're ready if converted to rollout
    ...(mode === "create" &&
    !rule &&
    defaultRuleValues &&
    "type" in defaultRuleValues &&
    defaultRuleValues.type === "force"
      ? {
          hashAttribute:
            attributeSchema?.find((a) => a.hashAttribute)?.property ||
            attributeSchema?.[0]?.property ||
            "id",
          seed: "",
        }
      : {}),
    // Backward-compat: rules saved before the stripping logic was removed may
    // have empty targeting on the rule with the real values in startActions.
    // For pre-start/terminal states, restore from startActions if the rule's
    // own fields are empty. For running/paused, the rule's live values are
    // managed by the engine and are always correct.
    ...(() => {
      const isPreStartOrTerminal =
        ruleRampSchedule == null ||
        ["pending", "ready", "rolled-back", "completed"].includes(
          ruleRampSchedule.status,
        );
      if (!isPreStartOrTerminal && !pendingCreateActionTyped) return {};

      const startActions =
        ruleRampSchedule?.startActions ??
        pendingCreateActionTyped?.startActions;
      if (!startActions?.length) return {};
      // Safe to use .find() (first match): per-env entries always share the
      // same targeting fields — only coverage differs across targets.
      const patch = startActions.find(
        (a) => a.targetType === "feature-rule",
      )?.patch;
      if (!patch) return {};
      const restored: Record<string, unknown> = {};
      if (patch.condition != null && !rule?.condition) {
        restored.condition = patch.condition;
      }
      if (patch.savedGroups != null && !rule?.savedGroups?.length) {
        restored.savedGroups = patch.savedGroups;
      }
      if (patch.prerequisites != null && !rule?.prerequisites?.length) {
        restored.prerequisites = patch.prerequisites;
      }
      return restored;
    })(),
  };

  // Carried edits override the source rule's saved state; the cast restores
  // the union a Record spread would widen away.
  const defaultValues =
    mode === "duplicate" && rampToNewValue && rampToNewValueSeed
      ? ({
          ...baseDefaultValues,
          ...rampToNewValueSeed.rule,
        } as typeof baseDefaultValues)
      : baseDefaultValues;

  // Overview Page
  const [newRuleOverviewPage, setNewRuleOverviewPage] = useState<boolean>(
    mode === "create",
  );
  const [overviewRadioSelectorRuleType, setOverviewRadioSelectorRuleType] =
    useState<RadioSelectorRuleType | "">("");
  const [overviewRuleType, setOverviewRuleType] = useState<
    OverviewRuleType | ""
  >("");

  // Paged modal
  const [step, setStep] = useState(0);

  const form = useForm<
    | Exclude<FeatureRule, SafeRolloutRule>
    | NewExperimentRefRule
    | SafeRolloutRuleCreateFields
  >({
    defaultValues,
  });

  const { availableFields: customFields, value: customFieldValues } =
    useReconciledCustomFields({
      section: "experiment",
      project: feature.project,
      value: form.watch("customFields"),
      setValue: (value) => form.setValue("customFields", value),
    });

  // Edit/duplicate seed scope from the rule (legacy `environments` unset = all).
  const existingRuleAllEnvs = rule?.allEnvironments === true;
  const existingRuleEnvList = Array.isArray(rule?.environments)
    ? (rule?.environments ?? [])
    : undefined;
  const existingRuleScopeIsAll =
    existingRuleAllEnvs ||
    (rule !== undefined &&
      rule.allEnvironments !== true &&
      existingRuleEnvList === undefined);

  // react-hook-form can't type a dynamic field name against the rule union,
  // so the cast lives here rather than at every call site.
  const formValues = useCallback(
    () => form.getValues() as unknown as Record<string, unknown>,
    [form],
  );
  const setFormField = useCallback(
    (field: string, value: unknown) =>
      (
        form.setValue as unknown as (
          name: string,
          value: unknown,
          options: { shouldDirty: boolean },
        ) => void
      )(field, value, { shouldDirty: true }),
    [form],
  );

  const [scopeAllEnvs, setScopeAllEnvs] = useState<boolean>(() => {
    if (mode === "edit" || mode === "duplicate") return existingRuleScopeIsAll;
    // New rules: default to "All environments" only when no active env tab.
    return !environment;
  });
  const [selectedEnvironments, setSelectedEnvironments] = useState<string[]>(
    () => {
      if (mode === "edit" || mode === "duplicate") {
        if (existingRuleScopeIsAll) return [];
        return existingRuleEnvList ?? [environment];
      }
      // New rules: pre-select the active env tab (or empty if "All" fallback).
      return environment ? [environment] : [];
    },
  );
  const {
    allowUnscopedRules,
    unscopedRuleBlocksSubmit,
    checkUnscopedRule,
    unscopedRuleBanner,
  } = useUnscopedRuleGate(
    {
      allEnvironments: scopeAllEnvs,
      environments: selectedEnvironments,
      allProjects: scopeAllProjects,
      projects: selectedProjects,
    },
    mode === "edit"
      ? [rule, targetRevision?.rules?.find((r) => r.id === ruleId) ?? liveRule]
      : [],
  );

  const defaultHasSchedule = (defaultValues.scheduleRules || []).some(
    (scheduleRule) => scheduleRule.timestamp !== null,
  );
  const [scheduleToggleEnabled, setScheduleToggleEnabled] =
    useState(defaultHasSchedule);
  const [scheduleType, setScheduleType] = useState<ScheduleType>(() =>
    deriveScheduleType(
      rampSectionState,
      defaultHasSchedule,
      defaultHasSchedule,
      undefined,
    ),
  );

  const orgStickyBucketing = !!settings.useStickyBucketing;
  const hasMultiArmedBanditFeature = hasCommercialFeature(
    "multi-armed-bandits",
  );

  const experimentId = form.watch("experimentId");
  const selectedExperiment = experimentsMap.get(experimentId) || null;

  const ruleType = form.watch("type");
  const experimentType = selectedExperiment
    ? selectedExperiment.type === "multi-armed-bandit"
      ? "bandit"
      : "experiment"
    : overviewRadioSelectorRuleType === "bandit"
      ? "bandit"
      : overviewRadioSelectorRuleType === "experiment"
        ? "experiment"
        : null;

  // Compute header text and tracking event type - must be before conditional returns
  // English only: it derives the tracking event type. The modal shows headerTitle.
  const headerText = useMemo(() => {
    let text =
      mode === "duplicate"
        ? rampToNewValue
          ? "Ramp to New Value: "
          : "Duplicate "
        : mode === "create"
          ? "Add "
          : "Edit ";
    text +=
      ruleType === "force"
        ? `${mode === "create" ? "new " : ""}Force Value Rule`
        : ruleType === "rollout"
          ? `${mode === "create" ? "new " : ""}Percentage Rollout Rule`
          : ["experiment-ref", "experiment-ref-new", "experiment"].includes(
                ruleType ?? "",
              ) && experimentType === "bandit"
            ? `${
                ruleType === "experiment-ref-new" ? "new" : "existing"
              } Bandit as Rule`
            : ["experiment-ref", "experiment-ref-new", "experiment"].includes(
                  ruleType ?? "",
                ) && experimentType === "experiment"
              ? `${
                  ruleType === "experiment-ref-new" ? "new" : "existing"
                } Experiment as Rule`
              : ruleType === "safe-rollout"
                ? "Safe Rollout Rule"
                : "Rule";
    if (ruleType === "safe-rollout") {
      if (environment) text += ` in ${environment}`;
    } else if (scopeAllEnvs) {
      text += ` in All Environments`;
    } else if (selectedEnvironments.length === 0) {
      text += ` (no environments)`;
    } else {
      text += ` in ${selectedEnvironments[0]}${
        selectedEnvironments.length > 1
          ? ` + ${selectedEnvironments.length - 1} more`
          : ""
      }`;
    }
    return text;
  }, [
    ruleType,
    experimentType,
    mode,
    rampToNewValue,
    environment,
    scopeAllEnvs,
    selectedEnvironments,
  ]);

  const headerTitle = useMemo(() => {
    const isExperimentLike = [
      "experiment-ref",
      "experiment-ref-new",
      "experiment",
    ].includes(ruleType ?? "");
    const isNewExperiment = ruleType === "experiment-ref-new";
    const action =
      mode === "duplicate"
        ? rampToNewValue
          ? "rampToNewValue"
          : "duplicate"
        : mode === "create"
          ? "add"
          : "edit";
    const titles = {
      force: {
        rampToNewValue: t`Ramp to New Value: Force Value Rule`,
        duplicate: t`Duplicate Force Value Rule`,
        add: t`Add new Force Value Rule`,
        edit: t`Edit Force Value Rule`,
      },
      rollout: {
        rampToNewValue: t`Ramp to New Value: Percentage Rollout Rule`,
        duplicate: t`Duplicate Percentage Rollout Rule`,
        add: t`Add new Percentage Rollout Rule`,
        edit: t`Edit Percentage Rollout Rule`,
      },
      newBandit: {
        rampToNewValue: t`Ramp to New Value: new Bandit as Rule`,
        duplicate: t`Duplicate new Bandit as Rule`,
        add: t`Add new Bandit as Rule`,
        edit: t`Edit new Bandit as Rule`,
      },
      existingBandit: {
        rampToNewValue: t`Ramp to New Value: existing Bandit as Rule`,
        duplicate: t`Duplicate existing Bandit as Rule`,
        add: t`Add existing Bandit as Rule`,
        edit: t`Edit existing Bandit as Rule`,
      },
      newExperiment: {
        rampToNewValue: t`Ramp to New Value: new Experiment as Rule`,
        duplicate: t`Duplicate new Experiment as Rule`,
        add: t`Add new Experiment as Rule`,
        edit: t`Edit new Experiment as Rule`,
      },
      existingExperiment: {
        rampToNewValue: t`Ramp to New Value: existing Experiment as Rule`,
        duplicate: t`Duplicate existing Experiment as Rule`,
        add: t`Add existing Experiment as Rule`,
        edit: t`Edit existing Experiment as Rule`,
      },
      safeRollout: {
        rampToNewValue: t`Ramp to New Value: Safe Rollout Rule`,
        duplicate: t`Duplicate Safe Rollout Rule`,
        add: t`Add Safe Rollout Rule`,
        edit: t`Edit Safe Rollout Rule`,
      },
      rule: {
        rampToNewValue: t`Ramp to New Value: Rule`,
        duplicate: t`Duplicate Rule`,
        add: t`Add Rule`,
        edit: t`Edit Rule`,
      },
    };
    const kind: keyof typeof titles =
      ruleType === "force"
        ? "force"
        : ruleType === "rollout"
          ? "rollout"
          : isExperimentLike && experimentType === "bandit"
            ? isNewExperiment
              ? "newBandit"
              : "existingBandit"
            : isExperimentLike && experimentType === "experiment"
              ? isNewExperiment
                ? "newExperiment"
                : "existingExperiment"
              : ruleType === "safe-rollout"
                ? "safeRollout"
                : "rule";
    const title = titles[kind][action];
    if (ruleType === "safe-rollout") {
      return environment ? t`${title} in ${environment}` : title;
    }
    if (scopeAllEnvs) return t`${title} in All Environments`;
    if (selectedEnvironments.length === 0) return t`${title} (no environments)`;
    const firstEnvironment = selectedEnvironments[0];
    const moreCount = selectedEnvironments.length - 1;
    return moreCount > 0
      ? t`${title} in ${firstEnvironment} + ${moreCount} more`
      : t`${title} in ${firstEnvironment}`;
  }, [
    t,
    ruleType,
    experimentType,
    mode,
    rampToNewValue,
    environment,
    scopeAllEnvs,
    selectedEnvironments,
  ]);

  const trackingEventModalType = useMemo(
    () => kebabCase(headerText),
    [headerText],
  );

  const availableTemplates = currentProject
    ? allTemplates.filter((t) =>
        isProjectListValidForProject(
          t.project ? [t.project] : [],
          currentProject,
        ),
      )
    : allTemplates;

  const templateRequired =
    hasCommercialFeature("templates") &&
    experimentType !== "bandit" &&
    settings.requireExperimentTemplates &&
    availableTemplates.length >= 1;

  const [ruleCyclicResult, setRuleCyclicResult] = useState({
    wouldBeCyclic: false,
    cyclicFeatureId: null as string | null,
  });
  const isCyclic = ruleCyclicResult.wouldBeCyclic;
  const cyclicFeatureId = ruleCyclicResult.cyclicFeatureId;

  const onRuleCyclicChange = useCallback(
    (result: { wouldBeCyclic: boolean; cyclicFeatureId: string | null }) => {
      setRuleCyclicResult(result);
    },
    [],
  );

  const [prerequisiteTargetingSdkIssues, setPrerequisiteTargetingSdkIssues] =
    useState(false);
  const monitoringErrorDescriptor =
    scheduleType === "ramp"
      ? getMonitoringValidationError(rampSectionState)
      : null;
  const monitoringError = monitoringErrorDescriptor
    ? i18n._(monitoringErrorDescriptor)
    : null;
  const canSubmit = useMemo(() => {
    return !isCyclic && !prerequisiteTargetingSdkIssues && !monitoringError;
  }, [isCyclic, prerequisiteTargetingSdkIssues, monitoringError]);

  const contestedKeys: string[] = conflict
    ? conflict.merge && !conflict.merge.wholeEntity && conflict.current
      ? conflict.merge.contested.map((c) => c.key)
      : ["__rule__"]
    : [];
  // Forking only keeps both versions when their edit is in another draft. Against
  // live, the new draft carries this stale edit on top of their published change.
  const newDraftAvoidsConflict =
    draftMode === "new" && conflict?.draftVersion !== undefined;
  const conflictResolved =
    !conflict ||
    newDraftAvoidsConflict ||
    contestedKeys.every((k) => conflictResolutions.has(k));

  const isRampType = scheduleType === "ramp";
  const hasRampPage =
    isRampType && (ruleType === "force" || ruleType === "rollout");
  const onRampPage = hasRampPage && step === 1;
  const onSavePage = !hasRampPage || step === 1;
  const rampIsEditable =
    !ruleRampSchedule || ruleRampSchedule.status !== "running";

  // Ramping an already-live rule takes traffic away from it: block the ramp
  // page's submit until that's acknowledged. Moot once the ramp has started.
  const rampNotYetStarted =
    !ruleRampSchedule || ["pending", "ready"].includes(ruleRampSchedule.status);
  const rampStartImpact =
    hasRampPage && rampNotYetStarted && rampSectionState.mode !== "off"
      ? getRampStartImpact({
          liveRule,
          firstStepCoveragePct: rampSectionState.steps.find(
            (s) => s.patch.coverage !== undefined,
          )?.patch.coverage,
          hasDelayedStart:
            (!!rampSectionState.startDate &&
              new Date(rampSectionState.startDate) > new Date()) ||
            rampSectionState.requiresStartApproval,
        })
      : null;
  // Acknowledgment binds to the impact's signature, so editing the ramp into
  // a different impact re-arms the gate. A ramp that arrived already saved
  // (pending schedule or draft action) starts acknowledged — its impact was
  // accepted when it was first saved.
  const rampImpactKey = rampStartImpact
    ? rampStartImpact.kind === "coverage-drop"
      ? `drop:${rampStartImpact.fromPct}:${rampStartImpact.toPct}`
      : `delayed:${rampStartImpact.liveCoveragePct}:${rampSectionState.startDate}:${rampSectionState.requiresStartApproval}`
    : "";
  const [rampAcknowledgedKey, setRampAcknowledgedKey] = useState(() =>
    ruleRampSchedule || pendingCreateActionTyped ? rampImpactKey : "",
  );
  const rampImpactAcknowledged =
    rampImpactKey !== "" && rampAcknowledgedKey === rampImpactKey;
  const rampImpactBlocksSubmit = !!rampStartImpact && !rampImpactAcknowledged;
  const rampHasFallthroughRules =
    !!rampStartImpact && countRampFallthroughRules(feature, ruleId) > 0;
  // Hidden when the draft already has a pending ramp — publish would ramp
  // both the source and the clone.
  const switchToRampToNewValue =
    mode === "edit" &&
    isLiveRule &&
    !ruleRampSchedule &&
    !pendingCreateActionTyped &&
    ruleId &&
    onSwitchToRampToNewValue
      ? () =>
          onSwitchToRampToNewValue(ruleId, {
            rule: pick(formValues(), RAMP_TO_NEW_VALUE_CARRIED_FIELDS),
            ramp: rampSectionState,
          })
      : undefined;

  // Reset to page 1 when the ramp page disappears (user switched away from ramp).
  // Only applies to rollout/force rules — experiment rules have their own valid pages.
  useEffect(() => {
    if (
      !hasRampPage &&
      step > 0 &&
      (ruleType === "force" || ruleType === "rollout")
    ) {
      setStep(0);
    }
  }, [hasRampPage, step, ruleType]);

  const [conditionKey, forceConditionRender] = useIncrementer();

  // Watch the values we need to track
  const currentType = form.watch("type");
  const currentCoverage = form.watch("coverage");

  // Auto-manage rule type and coverage based on ramp state and coverage value.
  // Force rule → coverage 100%
  // Coverage < 100% → rollout rule
  // Coverage back to 100% → force rule (clean state)
  // Has ramp affecting coverage → rollout rule
  useEffect(() => {
    // Simple schedules never control coverage — only full ramp-ups do.
    const hasRampWithCoverage =
      isRampType &&
      rampSectionState.mode !== "off" &&
      (rampSectionState.steps.some(
        (step) => step.patch.coverage !== undefined,
      ) ||
        rampSectionState.endPatch.coverage !== undefined);

    // Determine target rule type and coverage based on current state
    let targetType: "force" | "rollout" =
      currentType === "rollout" ? "rollout" : "force";
    let targetCoverage = currentCoverage ?? 1;

    // If there's a ramp with coverage, must be rollout
    if (hasRampWithCoverage) {
      targetType = "rollout";
      if (!isLiveRule) {
        targetCoverage = 0;
      }
    }
    // If coverage < 100%, must be rollout
    else if (currentCoverage !== undefined && currentCoverage < 1) {
      targetType = "rollout";
    }
    // If coverage is 100% (or undefined), can be force
    else if (currentCoverage === undefined || currentCoverage === 1) {
      targetType = "force";
      targetCoverage = 1; // Ensure force rules are always 100%
    }

    // Update type if it changed
    if (
      (currentType === "force" || currentType === "rollout") &&
      currentType !== targetType
    ) {
      form.setValue("type", targetType);
      // When auto-promoting to rollout, ensure hashAttribute has a sensible value
      if (targetType === "rollout") {
        if (!form.getValues("hashAttribute")) {
          form.setValue(
            "hashAttribute",
            getDefaultHashAttribute(attributeSchema),
          );
        }
      }
    }

    // Update coverage if it changed
    if (targetCoverage !== currentCoverage) {
      form.setValue("coverage", targetCoverage);
    }
  }, [
    currentType,
    currentCoverage,
    rampSectionState,
    scheduleType,
    isRampType,
    isLiveRule,
    form,
    attributeSchema,
  ]);

  function changeRuleType(v: string) {
    const existingCondition = form.watch("condition");
    const existingSavedGroups = form.watch("savedGroups");
    const existingHashAttribute = form.watch("hashAttribute");
    const existingSeed = form.watch("seed");
    const newVal = {
      ...getDefaultRuleValue({
        defaultValue: getFeatureDefaultValue(feature),
        ruleType: v,
        attributeSchema,
        settings,
        datasources,
        isSafeRolloutAutoRollbackEnabled: true,
        defaultHashVersion: hasSDKWithNoBucketingV2 ? 1 : 2,
      }),
      description: form.watch("description"),
    };
    if (existingCondition && existingCondition !== "{}") {
      newVal.condition = existingCondition;
    }
    if (existingSavedGroups) {
      newVal.savedGroups = existingSavedGroups;
    }
    // Always carry hashAttribute forward (fall back to schema default so rollout
    // rules are never left without a bucketing attribute).
    const resolvedHash =
      existingHashAttribute ||
      attributeSchema?.find((a) => a.hashAttribute)?.property ||
      attributeSchema?.[0]?.property ||
      "id";
    (newVal as Record<string, unknown>).hashAttribute = resolvedHash;
    if (existingSeed) {
      (newVal as Record<string, unknown>).seed = existingSeed;
    }
    (newVal as Record<string, unknown>).disableStickyBucketing =
      !settings.stickyBucketingOnByDefault;
    // Org opt-in: new JSON rules start in sparse mode with a clean-slate value
    // (strip keys equal to the default) so the editor isn't pre-filled with the
    // whole default object. Only for eligible JSON features; new rules only.
    // Sparse is supported only on force/rollout/experiment-ref rules (and the
    // "experiment-ref-new" form type that becomes one). Legacy inline
    // "experiment" and safe-rollout have no sparse field, so skip them.
    const nv = newVal as Record<string, unknown>;
    const sparseSupportedType =
      nv.type === "force" ||
      nv.type === "rollout" ||
      nv.type === "experiment-ref" ||
      nv.type === "experiment-ref-new";
    if (
      mode === "create" &&
      !rule &&
      settings?.sparseJSONRulesByDefault &&
      sparseSupportedType
    ) {
      const def = getFeatureDefaultValue(feature);
      if (feature.valueType === "json" && parsePlainJSONObject(def) !== null) {
        nv.sparse = true;
        if (typeof nv.value === "string") {
          nv.value = stripDefaultsForSparse(nv.value, def);
        }
        // `values` = experiment-ref-new; `variations` = experiment-ref / bandit.
        // Both carry a per-entry `value` string.
        if (Array.isArray(nv.values)) {
          nv.values = (nv.values as { value: string }[]).map((v) => ({
            ...v,
            value: stripDefaultsForSparse(v.value, def),
          }));
        }
        if (Array.isArray(nv.variations)) {
          nv.variations = (nv.variations as { value: string }[]).map((v) => ({
            ...v,
            value: stripDefaultsForSparse(v.value, def),
          }));
        }
      }
    }
    form.reset(newVal);
    // Preserve the pre-generated rule ID so ramp patches stay in sync with
    // the rule after a type switch. getDefaultRuleValue returns id:"" which
    // would cause the backend to assign a new ID that doesn't match the patches.
    if (mode === "create" && !rule) {
      form.setValue("id", pregenRuleId);
    }
  }

  const submitOverview = () => {
    setNewRuleOverviewPage(false);
    changeRuleType(overviewRuleType);
    // set experiment type:
    if (overviewRuleType === "experiment-ref-new") {
      if (overviewRadioSelectorRuleType === "experiment") {
        form.setValue("experimentType", "standard");
        form.setValue("regressionAdjustmentEnabled", undefined);
        form.setValue("banditScheduleValue", undefined);
        form.setValue("banditScheduleUnit", undefined);
        form.setValue("banditBurnInValue", undefined);
        form.setValue("banditBurnInUnit", undefined);
      } else if (overviewRadioSelectorRuleType === "bandit") {
        form.setValue("experimentType", "multi-armed-bandit");
        form.setValue(
          "regressionAdjustmentEnabled",
          scopedSettings.regressionAdjustmentEnabled.value,
        );
        form.setValue(
          "banditScheduleValue",
          scopedSettings.banditScheduleValue.value,
        );
        form.setValue(
          "banditScheduleUnit",
          scopedSettings.banditScheduleUnit.value,
        );
        form.setValue(
          "banditBurnInValue",
          scopedSettings.banditBurnInValue.value,
        );
        form.setValue(
          "banditBurnInUnit",
          scopedSettings.banditScheduleUnit.value,
        );
      }
    }
  };
  // The values the form opened with; `defaultValues` is rebuilt from the
  // latest page data on every render.
  const [openingSafeRolloutFields] = useState(
    () =>
      (defaultValues as Partial<SafeRolloutRuleCreateFields>).safeRolloutFields,
  );
  const safeRolloutRuleHasChanges = (values: SafeRolloutRuleCreateFields) => {
    return Object.keys(values).some((key) => {
      if (key === "safeRolloutFields") return false;

      const value = values[key];
      const originalValue = defaultValues[key];

      const isDifferent =
        JSON.stringify(value) !== JSON.stringify(originalValue);
      return isDifferent;
    });
  };

  const submit = form.handleSubmit(async (values) => {
    const ruleAction = mode === "create" ? "add" : mode;

    // If the user built a schedule, but disabled the toggle, we ignore the schedule
    if (!scheduleToggleEnabled) {
      values.scheduleRules = [];
    }

    // Reuse pregenRuleId for duplicates so the inline ramp payload targets
    // the rule the backend creates. (Backend preserves a truthy client id.)
    if (mode === "duplicate") {
      values.id = pregenRuleId;
    }

    if (scopeAllEnvs) {
      values = {
        ...values,
        allEnvironments: true,
        environments: [],
      };
    } else {
      values = {
        ...values,
        allEnvironments: false,
        environments: selectedEnvironments,
      };
    }

    // An all-projects rule carries no explicit list, so project-deletion
    // cleanup can never later empty it into "all". A scoped rule keeps its
    // (possibly empty = "no project") list.
    if (scopeAllProjects) {
      values = { ...values, allProjects: true, projects: [] };
    } else {
      values = { ...values, allProjects: false, projects: selectedProjects };
    }

    checkUnscopedRule();

    // Loop through each scheduleRule and convert the timestamp to an ISOString()
    if (values.scheduleRules?.length) {
      values.scheduleRules?.forEach((scheduleRule: ScheduleRule) => {
        if (scheduleRule.timestamp === null) {
          return;
        }
        scheduleRule.timestamp = new Date(scheduleRule.timestamp).toISOString();
      });

      // We currently only support a start date and end date, and if both are null, set schedule to empty array
      if (
        values.scheduleRules[0].timestamp === null &&
        values.scheduleRules[1].timestamp === null
      ) {
        values.scheduleRules = [];
      }
    }

    let safeRolloutFields: Partial<CreateSafeRolloutInterface> | undefined;
    let safeRolloutFieldsChanged = false;
    try {
      if (values.type === "experiment-ref-new") {
        // Make sure there's an experiment name
        if ((values.name?.length ?? 0) < 1) {
          setStep(0);
          throw new Error(t`Name must not be empty`);
        }

        // Apply same validation as we do for legacy experiment rules
        const newRule = validateFeatureRule(
          {
            ...values,
            type: "experiment",
          },
          feature,
          {
            attributeSchema: allAttributesSchema,
            requireRegisteredAttributes: settings.requireRegisteredAttributes,
            attributeProjects: effectiveAttributeProjects,
          },
        );
        if (newRule) {
          form.reset({
            ...newRule,
            type: "experiment-ref-new",
            name: values.name,
          });
          throw new Error(
            t`We fixed some errors in the rule. If it looks correct, submit again.`,
          );
        }

        if (!values.templateId && templateRequired) {
          setStep(0);
          throw new Error(t`You must select a template`);
        }

        if (prerequisiteTargetingSdkIssues) {
          throw new Error(t`Prerequisite targeting issues must be resolved`);
        }

        const shouldIncludeConversionWindow =
          values.experimentType === "multi-armed-bandit" &&
          !disableBanditConversionWindow &&
          (!settings.useStickyBucketing || values.disableStickyBucketing);
        if (values.experimentType === "multi-armed-bandit") {
          if (!hasCommercialFeature("multi-armed-bandits")) {
            throw new Error(t`Bandits are a premium feature`);
          }
          values.statsEngine = "bayesian";
          if (!values.datasource) {
            throw new Error(t`You must select a datasource`);
          }
          if ((values.goalMetrics?.length ?? 0) !== 1) {
            throw new Error(t`You must select 1 decision metric`);
          }
          if (
            shouldIncludeConversionWindow &&
            (!values.banditConversionWindowValue ||
              !values.banditConversionWindowUnit)
          ) {
            throw new Error(
              t`Enter a conversion window override or disable the conversion window override`,
            );
          }
        }

        // @ts-expect-error Mangled types when coming from a feature rule
        if (values.skipPartialData === "strict") {
          values.skipPartialData = true;
        }
        // @ts-expect-error Mangled types when coming from a feature rule
        else if (values.skipPartialData === "loose") {
          values.skipPartialData = false;
        }

        const variations = values.values.map((v, i) => ({
          id: uniqId("var_"),
          key: i + "",
          name: v.name || (i ? `Variation ${i}` : "Control"),
          screenshots: [],
        }));
        const variationWeights = values.values.map((v) => v.weight);
        const phases = [
          {
            condition: values.condition || "",
            savedGroups: values.savedGroups || [],
            prerequisites: values.prerequisites || [],
            coverage: values.coverage ?? 1,
            dateStarted: new Date().toISOString().substr(0, 16),
            name: "Main",
            namespace: values.namespace || {
              enabled: false,
              name: "",
              range: [0, 1],
            },
            reason: "",
            variationWeights,
            variations: variations.map((v) => ({
              id: v.id,
              status: "active" as const,
            })),
          },
        ];
        // All looks good, create experiment
        const disableStickyBucketing =
          values.disableStickyBucketing ?? !settings.stickyBucketingOnByDefault;
        // A template's data source and assignment query, else the defaults.
        const datasourceDefaults = values.datasource
          ? {
              datasource: values.datasource,
              exposureQueryId: values.exposureQueryId || "",
              exposureQueryIdentifierType: values.exposureQueryIdentifierType,
            }
          : getNewExperimentDatasourceDefaults({
              datasources,
              settings,
              project: feature.project || "",
              initialHashAttribute: values.hashAttribute,
            });
        const exp: Partial<ExperimentInterfaceStringDates> = {
          archived: false,
          autoSnapshots: true,
          ...datasourceDefaults,
          hashAttribute: values.hashAttribute,
          fallbackAttribute: disableStickyBucketing
            ? ""
            : values.fallbackAttribute || "",
          disableStickyBucketing,
          goalMetrics: values.goalMetrics || [],
          secondaryMetrics: values.secondaryMetrics || [],
          guardrailMetrics: values.guardrailMetrics || [],
          activationMetric: values.activationMetric || "",
          segment: values.segment || "",
          skipPartialData: values.skipPartialData,
          name: values.name,
          hashVersion: (values.hashVersion ||
            (hasSDKWithNoBucketingV2 ? 1 : 2)) as 1 | 2,
          owner: "",
          status: "draft",
          tags: feature.tags || [],
          trackingKey:
            values.trackingKey ||
            (settings.experimentKeyRegexValidator ? "" : feature.id),
          description: values.description,
          hypothesis: values.hypothesis,
          linkedFeatures: [feature.id],
          attributionModel: settings?.attributionModel || "firstExposure",
          targetURLRegex: "",
          ideaSource: "",
          project: feature.project,
          variations,
          phases,
          sequentialTestingEnabled:
            values.experimentType === "multi-armed-bandit"
              ? false
              : (values.sequentialTestingEnabled ??
                !!settings?.sequentialTestingEnabled),
          sequentialTestingTuningParameter:
            values.sequentialTestingTuningParameter ??
            settings?.sequentialTestingTuningParameter ??
            DEFAULT_SEQUENTIAL_TESTING_TUNING_PARAMETER,
          regressionAdjustmentEnabled:
            values.regressionAdjustmentEnabled ?? undefined,
          statsEngine: values.statsEngine ?? undefined,
          type: values.experimentType,
          holdoutId:
            values.experimentType === "standard" ? targetHoldoutId : undefined,
        };

        if (values?.customFields) {
          exp.customFields = values.customFields;
        }
        if (values.experimentType === "multi-armed-bandit") {
          Object.assign(exp, {
            banditScheduleValue: values.banditScheduleValue ?? 1,
            banditScheduleUnit: values.banditScheduleUnit ?? "days",
            banditBurnInValue: values.banditBurnInValue ?? 1,
            banditBurnInUnit: values.banditBurnInUnit ?? "days",
            ...(shouldIncludeConversionWindow && {
              banditConversionWindowValue: values.banditConversionWindowValue,
              banditConversionWindowUnit: values.banditConversionWindowUnit,
            }),
          });
        }

        const res = await apiCall<
          | { experiment: ExperimentInterfaceStringDates }
          | { duplicateTrackingKey: true; existingId: string }
        >(
          `/experiments${
            allowDuplicateTrackingKey ? "?allowDuplicateTrackingKey=true" : ""
          }`,
          {
            method: "POST",
            body: JSON.stringify(exp),
          },
        );

        if ("duplicateTrackingKey" in res) {
          setAllowDuplicateTrackingKey(true);
          throw new Error(
            t`Warning: An experiment with that tracking key already exists. To continue anyway, click 'Save' again.`,
          );
        }

        track(
          values.experimentType === "multi-armed-bandit"
            ? "Create Bandit"
            : "Create Experiment",
          {
            source: "experiment-ref-new-rule-modal",
            numTags: feature.tags?.length || 0,
            numMetrics: 0,
            numVariations: values.values.length || 0,
          },
        );

        // Experiment created, treat it as an experiment ref rule now
        values = {
          type: "experiment-ref",
          description: "",
          experimentId: res.experiment.id,
          id: values.id,
          allEnvironments: values.allEnvironments ?? false,
          environments: values.environments,
          allProjects: values.allProjects ?? true,
          projects: values.projects,
          condition: "",
          savedGroups: [],
          enabled: values.enabled ?? true,
          variations: values.values.map((v, i) => ({
            value: v.value,
            variationId: getAllVariations(res.experiment)[i]?.id || "",
          })),
          scheduleRules: values.scheduleRules || [],
          ...(form.watch("sparse") ? { sparse: true } : {}),
        };
        mutateExperiments();
      } else if (values.type === "experiment-ref") {
        // Validate a proper experiment was chosen and it has a value for every variation id
        const experimentId = values.experimentId;
        const exp = experimentsMap.get(experimentId);
        if (!exp) throw new Error(t`Must select an experiment`);

        const valuesByIndex = values.variations.map((v) => v.value);
        const valuesByVariationId = new Map(
          values.variations.map((v) => [v.variationId, v.value]),
        );

        values.variations = getLatestPhaseVariations(exp).map((v, i) => {
          return {
            variationId: v.id,
            value: valuesByVariationId.get(v.id) ?? valuesByIndex[i] ?? "",
          };
        });

        delete (values as FeatureRule).condition;
        delete (values as FeatureRule).savedGroups;
        delete (values as FeatureRule).prerequisites;
        // eslint-disable-next-line
        delete (values as any).value;
      } else if (values.type === "safe-rollout") {
        safeRolloutFields = values.safeRolloutFields;
        // Only the settings this form edits, against the values it opened
        // with: the rollout also carries server-updated fields like
        // lastSnapshotAttempt, which change under an open editor.
        const editable = (fields: unknown) =>
          JSON.stringify(
            pick(fields, Object.keys(createSafeRolloutValidator.shape)),
          );
        safeRolloutFieldsChanged =
          editable(safeRolloutFields) !== editable(openingSafeRolloutFields);
        // Ensure we pass the ramp up schedule enabled flag to the backend (it builds the rest)
        const rampUpSchedule = safeRolloutFields["rampUpSchedule"] || {};
        // backend deals with the rest
        safeRolloutFields["rampUpSchedule"] = {};
        safeRolloutFields["rampUpSchedule"]["enabled"] =
          rampUpSchedule["enabled"] ?? true;

        // eslint-disable-next-line
        delete (values as any).safeRolloutFields;
        // eslint-disable-next-line
        delete (values as any).value; //saferollout uses controlValue so we want to remove the value
        // eslint-disable-next-line
        delete (values as any).trackingKey;
        if (mode === "duplicate" && !values.sameSeed) {
          // eslint-disable-next-line
          delete (values as any).seed;
        }
        // eslint-disable-next-line
        delete (values as any).sameSeed;

        if (safeRolloutFields?.maxDuration) {
          safeRolloutFields.maxDuration.unit = "days";
        }
      } else if (values.type === "force") {
        // Force rules don't support hashAttribute, seed, or hashVersion; strip
        // them from the form. They're only in the form state to be ready if
        // converted to rollout. hashVersion in particular is computed for the
        // hashing widget regardless of rule type, so without this a force-rule
        // edit (e.g. just changing a schedule's cutoff date) shows a spurious
        // "Hash Version: unset → 2" change in the draft.
        // eslint-disable-next-line
        delete (values as any).hashAttribute;
        // eslint-disable-next-line
        delete (values as any).seed;
        delete (values as { hashVersion?: number }).hashVersion;
        delete (values as { fallbackAttribute?: string }).fallbackAttribute;
      } else if (values.type === "rollout") {
        // An empty seed means "stamp this rule's own id" (the default for
        // duplicates) — omit it rather than submitting "".
        if (!values.seed) {
          // eslint-disable-next-line
          delete (values as any).seed;
        }
        if (!values.fallbackAttribute) delete values.fallbackAttribute;
      }
      if (
        values.scheduleRules &&
        values.scheduleRules.length === 0 &&
        !rule?.scheduleRules
      ) {
        delete values.scheduleRules;
      }

      // Only inline experiment rules store disableStickyBucketing; on every
      // other type it's a stray form default
      if (values.type !== "experiment") {
        delete (values as { disableStickyBucketing?: boolean })
          .disableStickyBucketing;
      }

      const correctedRule = validateFeatureRule(
        values as FeatureRule,
        feature,
        {
          attributeSchema: allAttributesSchema,
          requireRegisteredAttributes: settings.requireRegisteredAttributes,
          attributeProjects: effectiveAttributeProjects,
        },
      );
      if (correctedRule) {
        form.reset(correctedRule);
        throw new Error(
          t`We fixed some errors in the rule. If it looks correct, submit again.`,
        );
      }

      if (
        (values.type === "rollout" || values.type === "force") &&
        rampSectionState.mode !== "off" &&
        !isRampSectionConfigured(rampSectionState)
      ) {
        throw new Error(
          t`Ramp schedule requires either steps or scheduled start or end dates.`,
        );
      }

      // Rollout rules with sub-100% coverage and ramp-up schedules that control
      // coverage both require a bucketing attribute to be set.
      const rampHasCoverage =
        isRampType &&
        rampSectionState.mode !== "off" &&
        rampSectionState.steps.some((s) => s.patch.coverage !== undefined);
      if (
        (values.type === "rollout" || rampHasCoverage) &&
        !(values as Record<string, unknown>).hashAttribute
      ) {
        throw new Error(
          t`A "Sample based on attribute" must be selected when using coverage or a ramp schedule that controls coverage.`,
        );
      }

      track("Save Feature Rule", {
        entity_id_hash: entityTrackingHash(feature.id),
        source: ruleAction,
        ruleIndex: i,
        environment,
        type: values.type,
        hasCondition: values.condition && values.condition.length > 2,
        hasSavedGroups: !!values.savedGroups?.length,
        hasPrerequisites: !!values.prerequisites?.length,
        hasDescription: values.description && values.description.length > 0,
        numEnvironments: selectedEnvironments.length,
      });
      // The form carries widget-only fields for every rule type; drop the ones
      // this type doesn't store, or they read as changes in every later diff.
      values = stripUnknownRuleFields(values);
      let res: { version: number } | undefined;

      if (mode === "edit") {
        if (!ruleId) throw new Error("Missing ruleId for edit");
        // Changing a started rollout's settings takes publish access, so a
        // drafter's edit to the rule itself must not depend on this request.
        if (values.type === "safe-rollout" && safeRolloutFieldsChanged) {
          res = await apiCall(`/safe-rollout/${values.safeRolloutId}`, {
            method: "PUT",
            body: JSON.stringify({
              safeRolloutFields,
            }),
          });
        }
        if (
          values.type !== "safe-rollout" ||
          (values.type === "safe-rollout" &&
            safeRolloutRuleHasChanges(values as SafeRolloutRuleCreateFields))
        ) {
          // Build optional inline ramp payload to batch with the rule PUT
          let rampScheduleInline:
            | PutFeatureRuleBody["rampSchedule"]
            | undefined;
          // When removing a schedule that never fired, restore the rule to
          // enabled. New rules with a future schedule are stored as
          // enabled:false on POST; detaching/clearing the schedule before it
          // ran would otherwise leave the rule permanently disabled.
          let restoreEnabledOnDetach = false;
          const scheduleNeverFired =
            !ruleRampSchedule ||
            ruleRampSchedule.status === "pending" ||
            ruleRampSchedule.status === "ready";
          if (
            (values.type === "rollout" || values.type === "force") &&
            rule?.id
          ) {
            const ruleId = rule.id;

            // If detachRampOnSave flag is set, send a detach payload
            if (detachRampOnSave && ruleRampSchedule?.id) {
              rampScheduleInline = {
                mode: "detach",
                rampScheduleId: ruleRampSchedule.id,
                deleteScheduleWhenEmpty: true,
              };
              restoreEnabledOnDetach = scheduleNeverFired;
            } else if (hasPendingDetach && rampSectionState.mode === "edit") {
              // User re-enabled the ramp section to restore the detached schedule — cancel the removal
              rampScheduleInline = { mode: "clear" };
            } else {
              // Otherwise, use normal ramp section state logic
              // Defensively scrub patches to only include fields valid for this rule type
              const rampState =
                values.type === "force" || values.type === "rollout"
                  ? scrubRampStateForRuleType(rampSectionState)
                  : rampSectionState;
              // "schedule" mode = simple date window (no intermediate steps).
              // Driven by the RadioGroup selection — reliable regardless of step count in state.
              const isScheduleMode = scheduleType === "schedule";

              // A "schedule" type with no start date and no end date is a no-op —
              // no schedule should be created or updated in this case.
              // A ramp with zero steps and no bounding dates is equally meaningless
              // and would Zod-fail at publish time; treat it the same way.
              const isNoOpSchedule =
                (isScheduleMode &&
                  !rampState.startDate &&
                  !rampState.endScheduleAt) ||
                (!isScheduleMode &&
                  rampState.steps.length === 0 &&
                  !rampState.startDate &&
                  !rampState.cutoffDate);
              const activeTargetId =
                ruleRampSchedule?.targets.find((t) => t.status === "active")
                  ?.id ?? "t1";

              if (
                rampState.mode === "create" &&
                !isNoOpSchedule &&
                rampState.name.trim()
              ) {
                rampScheduleInline = {
                  mode: "create",
                  name: isScheduleMode
                    ? scheduleAutoName(rampState)
                    : rampState.name.trim(),
                  environment,
                  ...(!isScheduleMode
                    ? {
                        startActions: buildRampStartActionsFromRule(
                          values as FeatureRule,
                          "t1",
                          ruleId,
                        ),
                      }
                    : {}),
                  steps: buildRampSteps(rampState.steps, "t1", ruleId),
                  endActions: !isScheduleMode
                    ? buildEndActions(rampState.endPatch, ruleId)
                    : rampState.endScheduleAt
                      ? [
                          {
                            targetType: "feature-rule" as const,
                            targetId: "t1",
                            patch: { ruleId, enabled: false },
                          },
                        ]
                      : undefined,
                  startDate: rampState.startDate || null,
                  cutoffDate: isScheduleMode
                    ? rampState.endScheduleAt || null
                    : rampState.cutoffDate || null,
                  monitoringConfig: buildMonitoringConfig(
                    rampState.monitoring,
                    rampState.steps,
                  ),
                  requiresStartApproval: rampState.requiresStartApproval
                    ? true
                    : null,
                  ...(rampState.lockFeature
                    ? { lockdownConfig: { mode: "locked" as const } }
                    : { lockdownConfig: { mode: "none" as const } }),
                };
              } else if (
                !isNoOpSchedule &&
                rampState.mode === "edit" &&
                ruleRampSchedule?.id &&
                // Multi-step ramps can't be edited once running (re-capturing
                // steps/startDate mid-ramp is unsafe). Simple schedules have no
                // step machinery — editing a running one only changes its
                // cutoffDate/name, which the publish-time applier handles safely
                // (FeatureModel.createRampSchedulesForRevision) — so allow it.
                (isScheduleMode || ruleRampSchedule.status !== "running")
              ) {
                rampScheduleInline = {
                  mode: "update",
                  rampScheduleId: ruleRampSchedule.id,
                  name: isScheduleMode
                    ? scheduleAutoName(rampState)
                    : rampState.name.trim() || undefined,
                  ...(!isScheduleMode
                    ? {
                        // Only re-capture startActions for ramps that haven't
                        // started yet. Once a ramp is paused/running, startActions
                        // represent the pre-ramp rule state (the rollback restore
                        // point) and must not be overwritten with the current
                        // runtime coverage.
                        ...(["pending", "ready"].includes(
                          ruleRampSchedule?.status ?? "",
                        )
                          ? {
                              startActions: buildRampStartActionsFromRule(
                                values as FeatureRule,
                                activeTargetId,
                                ruleId,
                              ),
                            }
                          : {}),
                      }
                    : {}),
                  steps: buildRampSteps(
                    rampState.steps,
                    activeTargetId,
                    ruleId,
                  ),
                  endActions: !isScheduleMode
                    ? buildEndActions(rampState.endPatch, ruleId)
                    : rampState.endScheduleAt
                      ? [
                          {
                            targetType: "feature-rule" as const,
                            targetId: activeTargetId,
                            patch: { ruleId, enabled: false },
                          },
                        ]
                      : undefined,
                  startDate: rampState.startDate || null,
                  cutoffDate: isScheduleMode
                    ? rampState.endScheduleAt || null
                    : rampState.cutoffDate || null,
                  monitoringConfig: buildMonitoringConfig(
                    rampState.monitoring,
                    rampState.steps,
                  ),
                  requiresStartApproval: rampState.requiresStartApproval
                    ? true
                    : null,
                  ...(rampState.lockFeature
                    ? { lockdownConfig: { mode: "locked" as const } }
                    : { lockdownConfig: { mode: "none" as const } }),
                };
              } else if (
                isNoOpSchedule &&
                rampState.mode === "edit" &&
                ruleRampSchedule?.id
              ) {
                // Schedule became a no-op (e.g. user switched to "Immediately"
                // with no end date) — detach the existing schedule.
                rampScheduleInline = {
                  mode: "detach",
                  rampScheduleId: ruleRampSchedule.id,
                  deleteScheduleWhenEmpty: true,
                };
                restoreEnabledOnDetach = scheduleNeverFired;
              } else if (
                isNoOpSchedule &&
                rampState.mode === "create" &&
                pendingCreateAction
              ) {
                // Pending-create schedule reduced to a no-op (e.g. user cleared
                // the dates) — drop the pending create from the draft so we
                // don't publish a useless schedule doc.
                rampScheduleInline = { mode: "clear" };
                restoreEnabledOnDetach = true;
              } else if (rampState.mode === "off" && ruleRampSchedule?.id) {
                // User unchecked the ramp schedule checkbox — detach this rule from the ramp
                rampScheduleInline = {
                  mode: "detach",
                  rampScheduleId: ruleRampSchedule.id,
                  deleteScheduleWhenEmpty: true,
                };
                restoreEnabledOnDetach = scheduleNeverFired;
              } else if (rampState.mode === "off" && pendingCreateAction) {
                // Pending-create schedule only exists in the draft (not yet published) —
                // user removed the schedule, so clear the create action from the draft.
                rampScheduleInline = { mode: "clear" };
                restoreEnabledOnDetach = true;
              } else if (rampState.mode === "off" && hasPendingDetach) {
                // User saved without re-configuring a schedule while a pending detach exists —
                // clear the detach action from the draft (cancel the pending removal)
                rampScheduleInline = { mode: "clear" };
              }
            }
          }

          if (restoreEnabledOnDetach && !values.enabled) {
            values.enabled = true;
          }

          // Targeting fields (condition, savedGroups, prerequisites) are always
          // written directly to the rule — they must be live immediately. For
          // pre-start ramps (pending/ready), they're ALSO captured into
          // startActions by buildRampStartActionsFromRule above, so the ramp
          // knows the initial state for rollback purposes. We no longer strip
          // these fields from the rule: the ramp engine overlays them via
          // computeEffectivePatch (which seeds from startActions) when it
          // advances, but the rule must have them set immediately for the period
          // between publish and ramp-start (or if the ramp never starts).

          if (
            shouldPublishRuleDisabled(
              rampScheduleInline,
              ruleRampSchedule?.status,
            )
          ) {
            values = { ...values, enabled: false };
          }

          res = await apiCall<{ version: number }>(
            `/feature/${feature.id}/${targetVersion}/rule`,
            {
              method: "PUT",
              body: JSON.stringify({
                rule: values,
                ruleId,
                // A fork compares against live, which only the
                // pre-conflict baseline describes.
                ...(baselineRule
                  ? {
                      baseline: {
                        rule:
                          newDraftAvoidsConflict && conflict
                            ? (conflict.baseAtConflict ?? baselineRule)
                            : baselineRule,
                      },
                    }
                  : {}),
                ...(rampScheduleInline
                  ? { rampSchedule: rampScheduleInline }
                  : {}),
                allowUnscopedRules,
              } as PutFeatureRuleBody),
            },
            (responseData) => {
              if (responseData?.status === 409 && responseData?.conflict) {
                conflictSignaledRef.current = true;
                const payload = responseData.conflict as PutFeatureRuleConflict;
                setConflict({
                  ...payload,
                  baseAtConflict: baselineRule,
                  attempted: values as unknown as FeatureRule,
                });
                setConflictResolutions(new Map());
                myConflictValuesRef.current = new Map();
                if (
                  payload.merge &&
                  !payload.merge.wholeEntity &&
                  payload.current
                ) {
                  const cur = payload.current as unknown as Record<
                    string,
                    unknown
                  >;
                  for (const f of payload.merge.theirFields) {
                    setFormField(f, cur[f]);
                  }
                }
                setBaselineRule(
                  payload.current ? cloneDeep(payload.current) : undefined,
                );
              }
            },
          );
        }
      } else {
        // Build optional inline ramp payload for atomic rule+ramp creation
        let rampScheduleInline: PostFeatureRuleBody["rampSchedule"] | undefined;
        if (
          (values.type === "rollout" || values.type === "force") &&
          rampSectionState.mode !== "off"
        ) {
          const effectiveRuleId = pregenRuleId;
          // Defensively scrub patches to only include fields valid for this rule type
          const rampState =
            values.type === "force" || values.type === "rollout"
              ? scrubRampStateForRuleType(rampSectionState)
              : rampSectionState;
          const isScheduleMode = scheduleType === "schedule";
          const isNoOpSchedule =
            isScheduleMode && !rampState.startDate && !rampState.endScheduleAt;
          if (rampState.mode === "create" && !isNoOpSchedule) {
            rampScheduleInline = {
              mode: "create",
              name: isScheduleMode
                ? scheduleAutoName(rampState)
                : rampState.name.trim(),
              // Single environment: scope patches to that env only.
              // Multiple environments: omit so the ramp applies to all matching ruleIds.
              environment:
                !scopeAllEnvs && selectedEnvironments.length === 1
                  ? selectedEnvironments[0]
                  : undefined,
              ...(!isScheduleMode
                ? {
                    startActions: buildRampStartActionsFromRule(
                      values as FeatureRule,
                      "t1",
                      effectiveRuleId,
                    ),
                  }
                : {}),
              steps: buildRampSteps(rampState.steps, "t1", effectiveRuleId),
              endActions: !isScheduleMode
                ? buildEndActions(rampState.endPatch, effectiveRuleId)
                : rampState.endScheduleAt
                  ? [
                      {
                        targetType: "feature-rule" as const,
                        targetId: "t1",
                        patch: { ruleId: effectiveRuleId, enabled: false },
                      },
                    ]
                  : undefined,
              startDate: rampState.startDate || null,
              cutoffDate: isScheduleMode
                ? rampState.endScheduleAt || null
                : rampState.cutoffDate || null,
              monitoringConfig: buildMonitoringConfig(
                rampState.monitoring,
                rampState.steps,
              ),
              requiresStartApproval: rampState.requiresStartApproval
                ? true
                : null,
              ...(rampState.lockFeature
                ? { lockdownConfig: { mode: "locked" as const } }
                : { lockdownConfig: { mode: "none" as const } }),
            };
          }
        }

        if (shouldPublishRuleDisabled(rampScheduleInline)) {
          values = { ...values, enabled: false };
        }

        // Targeting is always written directly to the rule so it's live
        // immediately. For pre-start ramps, buildRampStartActionsFromRule
        // (above) also captures it into startActions for rollback purposes.
        // We no longer strip condition/savedGroups/prerequisites from the rule.

        res = await apiCall<{ version: number }>(
          `/feature/${feature.id}/${targetVersion}/rule`,
          {
            method: "POST",
            body: JSON.stringify({
              rule: values,
              environments: scopeAllEnvs
                ? environments.map((e) => e.id)
                : selectedEnvironments,
              safeRolloutFields,
              rampSchedule: rampScheduleInline,
              // Land the clone directly above its source rule.
              insertBeforeRuleId:
                mode === "duplicate" && rampToNewValue ? ruleId : undefined,
              allowUnscopedRules,
            } as PostFeatureRuleBody),
          },
        );
      }

      await mutate();
      setVersion(res?.version ?? targetVersion);
    } catch (e) {
      track("Feature Rule Error", {
        entity_id_hash: entityTrackingHash(feature.id),
        source: ruleAction,
        ruleIndex: i,
        environment,
        numEnvironments: selectedEnvironments.length,
        type: values.type,
        hasCondition: values.condition && values.condition.length > 2,
        hasSavedGroups: !!values.savedGroups?.length,
        hasPrerequisites: !!values.prerequisites?.length,
        hasDescription: values.description.length > 0,
        error: e.message,
      });
      forceConditionRender();
      // Empty message: the conflict renders its own banner.
      if (conflictSignaledRef.current) {
        conflictSignaledRef.current = false;
        throw new Error("");
      }
      throw e;
    }
  });

  const conflictAlert = conflict ? (
    <HelperText status="warning" icon={null}>
      {!conflict.current
        ? t`This rule was removed while you had it open. Saving re-adds it.`
        : newDraftAvoidsConflict
          ? t`This rule was modified while you were editing. Saving to a new draft keeps both versions.`
          : conflictResolved
            ? t`This rule was modified while you were editing.`
            : draftMode === "new"
              ? t`This rule was modified while you were editing. Resolve the conflicts below.`
              : t`This rule was modified while you were editing. Resolve the conflicts below, or save to a new draft.`}
    </HelperText>
  ) : undefined;

  const conflictDetails =
    conflict && conflict.current ? (
      <Box mt="-4" mb="3">
        <Button
          variant="ghost"
          size="sm"
          icon={showConflictDetails ? <PiCaretDown /> : <PiCaretRight />}
          onClick={() => setShowConflictDetails((s) => !s)}
        >
          {showConflictDetails ? (
            <Trans>Hide comparison</Trans>
          ) : (
            <Trans>Compare versions</Trans>
          )}
        </Button>
        {showConflictDetails && (
          <Box
            mt="2"
            style={{
              background: "var(--color-surface)",
              borderRadius: "var(--radius-2)",
              overflow: "hidden",
            }}
          >
            <CompactInlineDiff
              a={stringifyForRawDiff(normalizeFeatureRules([conflict.current]))}
              b={stringifyForRawDiff(
                normalizeFeatureRules([
                  projectFormValues(formValues(), [
                    conflict.current,
                    conflict.baseAtConflict,
                  ]) as unknown as FeatureRule,
                ]),
              )}
              leftTitle={t`Modified version`}
              rightTitle={t`My version`}
            />
          </Box>
        )}
      </Box>
    ) : null;

  const contestedChunks: ContestedChunk[] =
    conflict?.merge && !conflict.merge.wholeEntity && conflict.current
      ? conflict.merge.contested
      : [];

  const resolveConflict = useCallback(
    (chunk: ContestedChunk, choice: ConflictResolution) => {
      if (!conflict) return;
      const values = formValues();
      const stash = myConflictValuesRef.current;
      if (choice === "theirs" && !stash.has(chunk.key)) {
        stash.set(
          chunk.key,
          Object.fromEntries(chunk.fields.map((f) => [f, values[f]])),
        );
      }
      const source =
        choice === "theirs"
          ? (conflict.current as unknown as Record<string, unknown> | null)
          : stash.get(chunk.key);
      // Keeping mine on the first click has nothing to write — the form already
      // holds it — but the choice still resolves the chunk.
      if (source) {
        for (const f of chunk.fields) {
          setFormField(f, source[f]);
        }
        // The condition builder seeds its own state from a prop.
        forceConditionRender();
      }
      setConflictResolutions((m) => new Map([...m, [chunk.key, choice]]));
    },
    [conflict, formValues, setFormField, forceConditionRender],
  );

  const conflictFieldLabel = useCallback(
    (chunk: ContestedChunk) => {
      const label = RULE_FIELD_LABELS[chunk.key];
      return label ? i18n._(label) : chunk.key;
    },
    [i18n],
  );

  const formatConflictValue = useCallback(
    (chunk: ContestedChunk, side: ConflictResolution) =>
      formatChunkValue(
        side === "theirs"
          ? (conflict?.current ?? null)
          : (conflict?.attempted ?? null),
        chunk.fields,
        {
          ...RULE_VALUE_FORMATTERS,
          projects: namedProjectsFormatter(getProjectById),
        },
      ),
    [conflict, getProjectById],
  );

  const conflictCallouts = conflict ? (
    <>
      {contestedChunks.length ? (
        contestedChunks
          .filter((c) => !claimedConflictKeys.has(c.key))
          .map((chunk) => (
            <ConflictCalloutRow
              chunk={chunk}
              showMine
              stateful
              key={chunk.key}
            />
          ))
      ) : (
        <WholeConflictCallout
          chunkKey="__rule__"
          message={
            conflict.current
              ? t`This rule was restructured by someone else. Saving keeps your version.`
              : t`This rule was deleted by someone else. Saving re-adds it.`
          }
        />
      )}
    </>
  ) : null;

  if (newRuleOverviewPage) {
    const newOrExisting = (createLabel: string, addLabel: string) => (
      <RadioCards
        columns="2"
        width="100%"
        labelSize="md"
        labelWeight="medium"
        options={[
          { value: "experiment-ref-new", label: createLabel },
          { value: "experiment-ref", label: addLabel },
        ]}
        value={overviewRuleType}
        setValue={(v) => setOverviewRuleType(v as OverviewRuleType)}
      />
    );
    return (
      <Modal
        trackingEventModalType="feature-rule-overview"
        open={true}
        close={close}
        size="lg"
        cta={
          <>
            <Trans>Next</Trans>{" "}
            <PiCaretRight className="position-relative" style={{ top: -1 }} />
          </>
        }
        ctaEnabled={!!overviewRuleType}
        header={t`New Rule`}
        submit={submitOverview}
        autoCloseOnSubmit={false}
      >
        <DraftSelectorForChanges
          feature={feature}
          revisionList={revisionList}
          mode={draftMode}
          setMode={setDraftMode}
          selectedDraft={selectedDraft}
          setSelectedDraft={setSelectedDraft}
          canAutoPublish={false}
          gatedEnvSet={gatedEnvSet}
        />
        <Text size="xl" weight="semibold" as="div" mb="4">
          <Trans>Rule Type</Trans>
        </Text>
        <RadioCards
          mt="4"
          mb="2"
          width="100%"
          options={[
            {
              value: "force",
              label: t`Targeting rule`,
              description: t`Release a feature value with optional targeting, schedule, ramp-up, and monitoring`,
            },
            {
              value: "experiment",
              label: t`Experiment`,
              description: t`Measure the impact of this feature on your key metrics`,
              selectedContent: newOrExisting(
                t`Create new Experiment`,
                t`Add existing Experiment`,
              ),
            },
            {
              value: "bandit",
              disabled: !hasMultiArmedBanditFeature,
              label: (
                <PremiumTooltip
                  commercialFeature="multi-armed-bandits"
                  usePortal={true}
                >
                  <Trans>Bandit</Trans>
                </PremiumTooltip>
              ),
              description: t`Find a winner among many variations on one goal metric`,
              selectedContent: newOrExisting(
                t`Create new Bandit`,
                t`Add existing Bandit`,
              ),
            },
          ]}
          value={overviewRadioSelectorRuleType}
          setValue={(v: "force" | "rollout" | "experiment" | "bandit") => {
            setOverviewRadioSelectorRuleType(v);
            if (v === "force") {
              setOverviewRuleType("force");
            } else if (v === "rollout") {
              setOverviewRuleType("rollout");
            } else {
              setOverviewRuleType("experiment-ref-new");
            }
          }}
        />

        <Callout status="wizard" mt="6" size="sm">
          <Flex align="center" gap="2">
            <Box flexGrow="1">
              <Text as="div">
                <Trans>
                  Looking for <strong>Safe Rollouts</strong>?
                </Trans>
              </Text>
              <Text as="div" size="sm" mt="1">
                <Trans>
                  Guardrail monitoring can now be added to a Targeting
                  Rule&apos;s <strong>Ramp-up</strong> schedule
                </Trans>
              </Text>
            </Box>
            {hasCommercialFeature("safe-rollout") ? (
              <Button
                color="inherit"
                variant="soft"
                size="sm"
                onClick={() => {
                  setOverviewRadioSelectorRuleType("rollout");
                  setOverviewRuleType("rollout");
                  setNewRuleOverviewPage(false);
                  changeRuleType("rollout");
                  setScheduleType("ramp");
                  setRampSectionState((prev) => ({
                    ...prev,
                    mode: prev.mode === "off" ? "create" : prev.mode,
                    steps: prev.steps.map((s) => ({
                      ...s,
                      monitored: true,
                    })),
                  }));
                }}
              >
                <Trans>Show me</Trans>
              </Button>
            ) : (
              <PremiumTooltip commercialFeature="safe-rollout" usePortal={true}>
                <Button color="inherit" variant="soft" size="sm" disabled>
                  <Trans>Show me</Trans>
                </Button>
              </PremiumTooltip>
            )}
          </Flex>
        </Callout>
      </Modal>
    );
  }

  const envScopeProps = {
    environments,
    allEnvironments: scopeAllEnvs,
    setAllEnvironments: setScopeAllEnvs,
    selectedEnvironments,
    setSelectedEnvironments,
    disabledEnvironmentIds,
  };

  const projectScopeProps = {
    allProjects: scopeAllProjects,
    setAllProjects: setScopeAllProjects,
    selectedProjects,
    setSelectedProjects,
    // The delivery set (null = all projects) of the viewed feature, the live
    // feature, the target draft, and the revision that draft began from, plus
    // this rule's scope live and in that revision, so a removed scope can be
    // put back.
    allowedProjectIds: unionProjectIds(
      getTargetingProjectIds(feature),
      getTargetingProjectIds(baseFeature),
      getTargetingProjectIds(
        withStagedTargeting(baseFeature, targetDraft?.metadata),
      ),
      targetDraftBase
        ? getTargetingProjectIds(
            withStagedTargeting(baseFeature, targetDraftBase.metadata),
          )
        : [],
      liveRule?.projects ?? [],
      baseRule?.projects ?? [],
    ),
  };

  // Resolved env list used by child components that care about which envs the
  // rule currently covers (prereq cycle checks, targeting previews, etc).
  // When `allEnvironments` is on, treat every applicable env as in-scope.
  const effectiveEnvList = scopeAllEnvs
    ? environments.map((e) => e.id)
    : selectedEnvironments;

  const savedGroupProjects = settings.enforceSavedGroupProjectScope
    ? getRuleTargetingProjectIds(
        targetDraft
          ? withStagedTargeting(baseFeature, targetDraft.metadata)
          : feature,
        { allProjects: scopeAllProjects, projects: selectedProjects },
      )
    : undefined;

  const newExperimentPageNames = [
    t`Overview`,
    t`Traffic`,
    t`Targeting`,
    t`Metrics`,
  ];

  const modalContent = (
    <FormProvider {...form}>
      <PagedModal
        trackingEventModalType={trackingEventModalType}
        close={close}
        size="lg"
        cta={
          hasRampPage && step === 0 ? (
            <>
              <Trans>Next: Ramp-up</Trans>{" "}
              <PiCaretRight className="position-relative" style={{ top: -1 }} />
            </>
          ) : (
            t`Save to Draft`
          )
        }
        forceCtaText={hasRampPage && step === 0}
        ctaEnabled={
          newRuleOverviewPage
            ? ruleType !== undefined
            : hasRampPage && step === 0
              ? !isCyclic && !prerequisiteTargetingSdkIssues
              : canSubmit &&
                conflictResolved &&
                !rampImpactBlocksSubmit &&
                !unscopedRuleBlocksSubmit &&
                !targetRevisions.loading
        }
        disabledMessage={
          hasRampPage && step === 0
            ? undefined
            : !conflictResolved
              ? t`Resolve the conflicting edits above, or save to a new draft.`
              : !canSubmit
                ? (monitoringError ?? undefined)
                : rampImpactBlocksSubmit
                  ? t`Acknowledge the traffic warning to save`
                  : unscopedRuleBlocksSubmit
                    ? t`Acknowledge the warning to save`
                    : undefined
        }
        aboveFooterContent={
          (onRampPage && rampStartImpact) ||
          (onSavePage && unscopedRuleBanner) ? (
            <>
              {onRampPage && rampStartImpact ? (
                <RampImpactBanner
                  impact={rampStartImpact}
                  hasFallthroughRules={rampHasFallthroughRules}
                  acknowledged={rampImpactAcknowledged}
                  setAcknowledged={(v) =>
                    setRampAcknowledgedKey(v ? rampImpactKey : "")
                  }
                  onRampToNewValue={switchToRampToNewValue}
                />
              ) : null}
              {onSavePage ? unscopedRuleBanner : null}
            </>
          ) : undefined
        }
        header={headerTitle}
        docSection={
          ruleType === "experiment-ref-new"
            ? "experimentConfiguration"
            : undefined
        }
        step={step}
        setStep={setStep}
        hideNav={
          !hasRampPage &&
          ruleType !== "experiment-ref-new" &&
          ruleType !== "experiment"
        }
        backButton={true}
        onBackFirstStep={
          mode === "create" ? () => setNewRuleOverviewPage(true) : undefined
        }
        submit={submit}
        bodyPrefix={
          <>
            <DraftSelectorForChanges
              feature={feature}
              revisionList={revisionList}
              mode={draftMode}
              setMode={setDraftMode}
              selectedDraft={selectedDraft}
              setSelectedDraft={setSelectedDraft}
              canAutoPublish={false}
              gatedEnvSet={gatedEnvSet}
              alert={conflictAlert}
              alertActive={!conflictResolved}
            />
            {!newDraftAvoidsConflict && conflictDetails}
            {!newDraftAvoidsConflict && conflictCallouts}
          </>
        }
      >
        {(ruleType === "force" || ruleType === "rollout") && (
          <Page display={t`Rule Configuration`}>
            <StandardRuleFields
              ruleType={ruleType}
              feature={feature}
              attributeProjects={effectiveAttributeProjects}
              savedGroupProjects={savedGroupProjects}
              attributeSelectIndicator={attributeScopeToggle}
              environments={effectiveEnvList}
              defaultValues={defaultValues}
              setPrerequisiteTargetingSdkIssues={
                setPrerequisiteTargetingSdkIssues
              }
              isCyclic={isCyclic}
              cyclicFeatureId={cyclicFeatureId}
              conditionKey={conditionKey}
              scheduleToggleEnabled={scheduleToggleEnabled}
              setScheduleToggleEnabled={setScheduleToggleEnabled}
              ruleRampSchedule={ruleRampSchedule}
              rampSectionState={rampSectionState}
              setRampSectionState={setRampSectionState}
              scheduleType={scheduleType}
              setScheduleType={setScheduleType}
              envScope={envScopeProps!}
              projectScope={projectScopeProps}
              isLiveRule={isLiveRule}
              isNew={mode === "create"}
              onRuleCyclicChange={onRuleCyclicChange}
            />
          </Page>
        )}

        {hasRampPage && (
          <Page display={t`Ramp-up Schedule`}>
            <RampScheduleSection
              ruleRampSchedule={ruleRampSchedule}
              state={rampSectionState}
              setState={setRampSectionState}
              pendingDetach={hasPendingDetach}
              preloadedTemplates={rampTemplatesData?.rampScheduleTemplates}
              embedded
              readOnly={!!ruleRampSchedule && !rampIsEditable}
              hideNameField={true}
              feature={feature}
              attributeProjects={effectiveAttributeProjects}
              savedGroupProjects={savedGroupProjects}
              attributeSelectIndicator={attributeScopeToggle}
              environments={environments.map((e) => e.id)}
              hashAttribute={form.watch("hashAttribute") as string}
              setHashAttribute={(v) => form.setValue("hashAttribute", v)}
              seed={form.watch("seed") as string}
              setSeed={(v) => form.setValue("seed", v)}
              hashVersion={form.watch("hashVersion") as 1 | 2 | undefined}
              setHashVersion={(v: 1 | 2) => form.setValue("hashVersion", v)}
              attributeSchema={attributeSchema}
              ruleId={form.watch("id") as string}
              featureId={feature.id}
              sparse={!!form.watch("sparse")}
            />
          </Page>
        )}

        {ruleType === "safe-rollout" && (
          <SafeRolloutFields
            feature={feature}
            attributeProjects={effectiveAttributeProjects}
            savedGroupProjects={savedGroupProjects}
            attributeSelectIndicator={attributeScopeToggle}
            environment={environment}
            defaultValues={defaultValues}
            setPrerequisiteTargetingSdkIssues={
              setPrerequisiteTargetingSdkIssues
            }
            isCyclic={isCyclic}
            cyclicFeatureId={cyclicFeatureId}
            conditionKey={conditionKey}
            scheduleToggleEnabled={scheduleToggleEnabled}
            setScheduleToggleEnabled={setScheduleToggleEnabled}
            mode={mode}
            isDraft={!safeRollout?.startedAt}
            envScope={envScopeProps}
            projectScope={projectScopeProps}
            onRuleCyclicChange={onRuleCyclicChange}
          />
        )}

        {(ruleType === "experiment-ref" || ruleType === "experiment") &&
        experimentType === "experiment" ? (
          <ExperimentRefFields
            kind="experiment"
            feature={feature}
            existingRule={mode === "edit"}
            defaultValues={defaultValues}
            changeRuleType={changeRuleType}
            noSchedule={!defaultHasSchedule}
            scheduleToggleEnabled={scheduleToggleEnabled}
            setScheduleToggleEnabled={setScheduleToggleEnabled}
            envScope={envScopeProps!}
            projectScope={projectScopeProps}
          />
        ) : null}

        {(ruleType === "experiment-ref" || ruleType === "experiment") &&
        experimentType === "bandit" ? (
          <ExperimentRefFields
            kind="bandit"
            feature={feature}
            existingRule={mode === "edit"}
            changeRuleType={changeRuleType}
            envScope={envScopeProps!}
            projectScope={projectScopeProps}
          />
        ) : null}

        {(ruleType === "experiment-ref-new" &&
          experimentType === "experiment") ||
        ruleType === "experiment"
          ? newExperimentPageNames.map((p, i) => (
              <Page display={p} key={i}>
                <ExperimentRefNewFields
                  step={i}
                  source="rule"
                  // Experiment start and stop schedules replace rule dates;
                  // only a rule that already has them keeps the inputs.
                  noSchedule={!defaultHasSchedule}
                  feature={feature}
                  project={feature.project}
                  attributeProjects={effectiveAttributeProjects}
                  savedGroupProjects={savedGroupProjects}
                  attributeSelectIndicator={attributeScopeToggle}
                  environments={effectiveEnvList}
                  defaultValues={defaultValues}
                  prerequisiteValue={form.watch("prerequisites") || []}
                  setPrerequisiteValue={(prerequisites) =>
                    form.setValue("prerequisites", prerequisites)
                  }
                  setPrerequisiteTargetingSdkIssues={
                    setPrerequisiteTargetingSdkIssues
                  }
                  isCyclic={isCyclic}
                  cyclicFeatureId={cyclicFeatureId}
                  savedGroupValue={form.watch("savedGroups") || []}
                  setSavedGroupValue={(savedGroups) =>
                    form.setValue("savedGroups", savedGroups)
                  }
                  defaultConditionValue={form.watch("condition") || ""}
                  setConditionValue={(value) =>
                    form.setValue("condition", value)
                  }
                  conditionKey={conditionKey}
                  scheduleToggleEnabled={scheduleToggleEnabled}
                  setScheduleToggleEnabled={setScheduleToggleEnabled}
                  coverage={form.watch("coverage") || 0}
                  setCoverage={(coverage) =>
                    form.setValue("coverage", coverage)
                  }
                  setWeight={(i, weight) =>
                    form.setValue(`values.${i}.weight`, weight)
                  }
                  variations={
                    form
                      .watch("values")
                      ?.map((v: ExperimentValue & { id?: string }) => {
                        return {
                          value: v.value || "",
                          name: v.name,
                          weight: v.weight,
                          id: v.id || generateVariationId(),
                        };
                      }) || []
                  }
                  setVariations={(variations) =>
                    form.setValue("values", variations)
                  }
                  variationValuesAsIds={false}
                  hideVariationIds={true}
                  startEditingIndexes={true}
                  orgStickyBucketing={orgStickyBucketing}
                  customFields={customFields}
                  customFieldValues={customFieldValues}
                  setCustomFields={(value) =>
                    form.setValue("customFields", value)
                  }
                  envScope={i === 0 ? envScopeProps : undefined}
                  projectScope={i === 0 ? projectScopeProps : undefined}
                  onRuleCyclicChange={onRuleCyclicChange}
                />
              </Page>
            ))
          : null}

        {ruleType === "experiment-ref-new" && experimentType === "bandit"
          ? newExperimentPageNames.map((p, i) => (
              <Page display={p} key={i}>
                <BanditRefNewFields
                  step={i}
                  source="rule"
                  feature={feature}
                  project={feature.project}
                  attributeProjects={effectiveAttributeProjects}
                  savedGroupProjects={savedGroupProjects}
                  attributeSelectIndicator={attributeScopeToggle}
                  environments={effectiveEnvList}
                  prerequisiteValue={form.watch("prerequisites") || []}
                  setPrerequisiteValue={(prerequisites) =>
                    form.setValue("prerequisites", prerequisites)
                  }
                  setPrerequisiteTargetingSdkIssues={
                    setPrerequisiteTargetingSdkIssues
                  }
                  isCyclic={isCyclic}
                  cyclicFeatureId={cyclicFeatureId}
                  savedGroupValue={form.watch("savedGroups") || []}
                  setSavedGroupValue={(savedGroups) =>
                    form.setValue("savedGroups", savedGroups)
                  }
                  defaultConditionValue={form.watch("condition") || ""}
                  setConditionValue={(value) =>
                    form.setValue("condition", value)
                  }
                  conditionKey={conditionKey}
                  coverage={form.watch("coverage") || 0}
                  setCoverage={(coverage) =>
                    form.setValue("coverage", coverage)
                  }
                  setWeight={(i, weight) =>
                    form.setValue(`values.${i}.weight`, weight)
                  }
                  variations={
                    form
                      .watch("values")
                      ?.map((v: ExperimentValue & { id?: string }) => {
                        return {
                          value: v.value || "",
                          name: v.name,
                          weight: v.weight,
                          id: v.id || generateVariationId(),
                        };
                      }) || []
                  }
                  setVariations={(variations) =>
                    form.setValue("values", variations)
                  }
                  disableBanditConversionWindow={disableBanditConversionWindow}
                  setDisableBanditConversionWindow={
                    setDisableBanditConversionWindow
                  }
                  customFields={customFields}
                  customFieldValues={customFieldValues}
                  setCustomFields={(value) =>
                    form.setValue("customFields", value)
                  }
                  envScope={i === 0 ? envScopeProps : undefined}
                  projectScope={i === 0 ? projectScopeProps : undefined}
                  onRuleCyclicChange={onRuleCyclicChange}
                />
              </Page>
            ))
          : null}
      </PagedModal>
    </FormProvider>
  );

  return (
    <ConflictProvider
      contested={newDraftAvoidsConflict ? [] : contestedChunks}
      resolutions={conflictResolutions}
      resolve={resolveConflict}
      format={formatConflictValue}
      labelFor={conflictFieldLabel}
      claimed={claimedConflictKeys}
      claim={claimConflictKey}
      release={releaseConflictKey}
    >
      {modalContent}
    </ConflictProvider>
  );
}
