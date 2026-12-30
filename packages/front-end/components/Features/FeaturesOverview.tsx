import {
  FeatureInterface,
  FeaturePrerequisite,
  FeatureRule,
} from "shared/types/feature";
import { FeatureRevisionInterface } from "shared/types/feature-revision";
import { useCallback, useMemo, useState, useEffect, useRef } from "react";
import omit from "lodash/omit";
import omitBy from "lodash/omitBy";
import { PiCaretRightBold, PiCaretDownBold } from "react-icons/pi";
import {
  evalDeterministicPrereqValue,
  filterEnvironmentsByFeature,
  getMalformedPrereqConditionError,
  getFeatureBaseConfigKey,
  getReviewSetting,
  getTargetingProjectIds,
  namespacesToMap,
  sdkValueResolver,
} from "shared/util";
import { isRevisionEditLockedBySchedule } from "shared/enterprise";
import { canOfferEnvironmentToggle } from "shared/permissions";
import { ExperimentInterfaceStringDates } from "shared/types/experiment";
import { Box, Flex, VisuallyHidden } from "@radix-ui/themes";
import {
  CONFIG_REF_PATTERN,
  CONSTANT_REF_PATTERN,
  isActiveDraftStatus,
  SafeRolloutInterface,
  HoldoutInterface,
  MinimalFeatureRevisionInterface,
  RampScheduleInterface,
} from "shared/validators";
import {
  buildConstantValueMap,
  ConstantValueMap,
  resolveConstantRefs,
} from "shared/sdk-versioning";
import Button from "@/ui/Button";
import Switch from "@/ui/Switch";
import { FeatureBadge } from "@/components/Features/FeatureBadge";
import Callout from "@/ui/Callout";
import HelperText from "@/ui/HelperText";
import ForceSummary from "@/components/Features/ForceSummary";
import RuleCard, {
  RuleCardSideColor,
  ruleRowMenuClass,
  RuleEditButton,
  ruleHeaderRowClass,
} from "@/components/Features/RuleCard";
import Heading from "@/ui/Heading";
import track, { entityTrackingHash } from "@/services/track";
import { useAuth } from "@/services/auth";
import EditDefaultValueModal from "@/components/Features/EditDefaultValueModal";
import KillSwitchModal from "@/components/Features/KillSwitchModal";
import {
  getFeatureDefaultValue,
  getKillSwitchGatedEnvs,
  useEnvironments,
  getRules,
  isRuleInactive,
  useFeatureRulesEnv,
} from "@/services/features";
import {
  getEnvironmentStatus,
  holdoutTrafficStep,
  PrerequisiteResult,
  ruleProjectReach,
  sdkValueText,
  ruleTrafficStep,
  TrafficStep,
} from "@/services/environmentStatus";
import { ResolvableInput } from "@/services/configBackedValue";
import useApi from "@/hooks/useApi";
import { useContextualBandits } from "@/hooks/useContextualBandits";
import PremiumTooltip from "@/components/Marketing/PremiumTooltip";
import { useUser } from "@/services/UserContext";
import EvaluationsGraph, {
  EvaluationsSmallChart,
} from "@/components/Features/EvaluationsGraph";
import {
  DEFAULT_RULE_ID,
  FeatureUsageGraphProvider,
} from "@/components/Features/FeatureUsageGraphContext";
import RuleEvaluations from "@/components/Features/RuleEvaluations";
import useMediaQuery from "@/hooks/useMediaQuery";
import { PHONE_QUERY } from "@/components/Layout/constants";
import {
  FeatureUsageSparkline,
  useFeatureUsage,
} from "@/components/Features/FeatureUsageGraph";
import useOrgSettings from "@/hooks/useOrgSettings";
import usePermissionsUtil from "@/hooks/usePermissionsUtils";
import CustomMarkdown from "@/components/Markdown/CustomMarkdown";
import Text from "@/ui/Text";
import Link from "@/ui/Link";
import UITooltip from "@/ui/Tooltip";
import {
  PrerequisiteStateResult,
  useBatchPrerequisiteStates,
  usePrerequisiteStates,
} from "@/hooks/usePrerequisiteStates";
import {
  DropdownMenu,
  DropdownMenuItem,
  DropdownMenuSeparator,
  MoreMenuTrigger,
} from "@/ui/DropdownMenu";
import {
  LockedRowMenu,
  SCHEDULE_EDIT_LOCK_REASON,
} from "@/components/Features/ScheduleLock";
import { findOwnDraft, isAtDraftCap } from "@/hooks/useDefaultDraft";
import EditableValueFrame from "@/components/Features/EditableValueFrame";
import OverviewSection from "@/components/Features/OverviewSection";
import { BOOLEAN_DOT_PX } from "@/components/Features/ValueDisplay";
import { useHoldouts } from "@/hooks/useHoldouts";
import { EnvironmentToggleChange } from "@/components/Features/FeatureDiffRenders";
import EnvironmentStatusCards, {
  EnvironmentCard,
  PrerequisiteList,
} from "./EnvironmentStatusCards";
import { DraftChangeMark } from "./DraftChangesPopover";
import { PrerequisiteStatesCols } from "./PrerequisiteStatesCols";
import { isRuleSkipped } from "./Rule";
import PrerequisiteAlerts from "./PrerequisiteAlerts";
import ManagePrerequisitesModal, {
  prerequisitesActionLabel,
} from "./ManagePrerequisitesModal";
import FeatureRules from "./FeatureRules";
import StateIcon from "./StateIcon";
import cornerStyles from "./CornerActions.module.scss";

// `version` is null until the first save starts the draft.
type FlipDraft = { version: number | null };
type Flip = { on: boolean; from: number; draft: FlipDraft; saved?: boolean };

function EnvironmentSwitch({
  environment,
  enabled,
  onToggle,
  disabled = false,
  changed = false,
}: {
  environment: string;
  enabled: boolean;
  onToggle: (on: boolean) => void;
  disabled?: boolean;
  // Differs from live, in a draft: ringed in amber.
  changed?: boolean;
}) {
  return (
    <span
      style={{
        display: "inline-flex",
        borderRadius: "var(--radius-thumb)",
        boxShadow: changed ? "0 0 0 2px var(--amber-9)" : undefined,
      }}
    >
      <Switch
        color="green"
        ariaLabel={environment}
        value={enabled}
        onChange={onToggle}
        disabled={disabled}
      />
    </span>
  );
}

export default function FeaturesOverview({
  baseFeature,
  feature,
  revision,
  revisionList,
  revisions,
  experiments,
  mutate,
  version,
  setVersion,
  safeRollouts,
  holdout,
  rampSchedules,
  stickyTop,
}: {
  baseFeature: FeatureInterface;
  feature: FeatureInterface;
  revision: FeatureRevisionInterface;
  revisionList: MinimalFeatureRevisionInterface[];
  revisions: FeatureRevisionInterface[];
  experiments: ExperimentInterfaceStringDates[] | undefined;
  safeRollouts: SafeRolloutInterface[] | undefined;
  holdout: HoldoutInterface | undefined;
  rampSchedules: RampScheduleInterface[] | undefined;
  mutate: () => Promise<unknown>;
  version: number | null;
  setVersion: (v: number) => void;
  // Where headers stick: under the page's tabs and their status bar.
  stickyTop: number;
}) {
  // On phones the rule chart crowds the title, so it gets its own row
  const narrow = useMediaQuery(PHONE_QUERY);
  const settings = useOrgSettings();
  const namespaces = settings?.namespaces;
  const [edit, setEdit] = useState(false);
  const [showInvalidPrereqs, setShowInvalidPrereqs] = useState(false);
  const [managingPrerequisites, setManagingPrerequisites] = useState(false);
  const permissionsUtil = usePermissionsUtil();

  const [killSwitchTarget, setKillSwitchTarget] = useState<{
    desiredStates: Record<string, boolean>;
    header: string;
  } | null>(null);
  // Switches flipped but not yet saved, the version each was flipped on, and
  // the draft it goes to. One flipped on live stays, once saved, until the
  // page has moved to that draft.
  const [unsavedFlips, setUnsavedFlips] = useState<Record<string, Flip>>({});
  // The draft being started from live, which further flips there join.
  const startingDraft = useRef<FlipDraft | null>(null);
  // What's on screen by the time a save finishes.
  const shown = useRef<{ featureId: string; version: number } | null>(null);
  useEffect(() => {
    shown.current = { featureId: feature.id, version: revision.version };
    return () => {
      shown.current = null;
    };
  }, [feature.id, revision.version]);
  // One at a time: each save writes the draft's whole environment map, so two
  // at once would drop one.
  const flipQueue = useRef<Promise<void>>(Promise.resolve());
  // A switch's save the server refused, on the revision it was made on.
  const [envError, setEnvError] = useState<{
    envId: string;
    on: boolean;
    message: string;
  } | null>(null);
  useEffect(() => {
    setEnvError(null);
    setUnsavedFlips((flips) => omitBy(flips, "saved"));
  }, [revision.version]);
  const { apiCall } = useAuth();

  const { hasCommercialFeature, userId, featureDiagnostics } = useUser();

  const { showFeatureUsage } = useFeatureUsage();

  const allEnvironments = useEnvironments();
  const environments = useMemo(
    () => filterEnvironmentsByFeature(allEnvironments, feature),
    [allEnvironments, feature],
  );
  const envs = useMemo(() => environments.map((e) => e.id), [environments]);
  // Selected rules env tab, lifted here so the Default Value display resolves a
  // config-backed value for the same environment the rules are filtered to.
  // null = "All Environments".
  const [rulesEnv, setRulesEnv] = useFeatureRulesEnv();
  const prerequisites = feature?.prerequisites || [];

  const { states: prereqStatesRaw, mutate: mutatePrereqStates } =
    usePrerequisiteStates({
      featureId: feature.id,
      environments: envs,
      enabled: !!feature,
      skipRootConditions: true,
      // Live until the page settles on a version, so landing on live asks once
      version: version ?? feature?.version,
    });

  // Each prerequisite's own state per environment, for what its condition
  // makes of it.
  // Live's too, to compare a past revision against what's served now.
  // And the ones gating its rules, which the payload settles the same way.
  const rulePrerequisites = (f: FeatureInterface) =>
    envs
      .flatMap((env) => getRules(f, env))
      .flatMap((rule) => [
        ...(rule.prerequisites ?? []),
        ...(rule.type === "experiment-ref"
          ? (experiments?.find((e) => e.id === rule.experimentId)?.phases.at(-1)
              ?.prerequisites ?? [])
          : []),
      ]);
  const prerequisiteIds = [
    ...new Set(
      [
        ...prerequisites,
        ...(baseFeature.prerequisites ?? []),
        ...rulePrerequisites(feature),
        ...rulePrerequisites(baseFeature),
      ].map((p) => p.id),
    ),
  ];
  const {
    results: parentStates,
    loading: parentStatesLoading,
    error: parentStatesError,
    mutate: retryParentStates,
  } = useBatchPrerequisiteStates({
    baseFeatureId: feature.id,
    featureIds: prerequisiteIds,
    environments: envs,
    enabled: prerequisiteIds.length > 0,
  });
  // The constants and configs the flag's values name, its own config among
  // them; the server adds what those reach, as the payload resolves them.
  const resolvableKeys = useMemo(() => {
    const text = JSON.stringify([
      feature.defaultValue,
      feature.rules,
      feature.holdout,
    ]);
    const refs = (pattern: string) =>
      [...text.matchAll(new RegExp(pattern, "g"))].map((m) => m[1]);
    const list = (keys: string[]) => [...new Set(keys)].sort().join(",");
    const baseConfig = getFeatureBaseConfigKey(feature);
    return {
      constants: list(refs(CONSTANT_REF_PATTERN)),
      configs: list([
        ...refs(CONFIG_REF_PATTERN),
        ...(baseConfig ? [baseConfig] : []),
      ]),
    };
  }, [feature]);
  const needsResolvables = !!(
    resolvableKeys.constants || resolvableKeys.configs
  );
  const { data: resolvables, error: resolvablesError } = useApi<{
    constants: ResolvableInput[];
  }>(
    `/constants-resolvables?project=${feature.project || ""}&constants=${
      resolvableKeys.constants
    }&configs=${resolvableKeys.configs}`,
    { shouldRun: () => needsResolvables },
  );
  // The holdout's own experiment says how much of the traffic it holds back.
  const { experimentsMap: holdoutExperiments, loading: holdoutsLoading } =
    useHoldouts(undefined, false, {
      enabled: !!holdout,
    });
  // To leave out contextual bandit rules the SDK skips, as the rule list does.
  const { contextualBanditsMap } = useContextualBandits();
  const prerequisitesSignature = useMemo(
    () =>
      JSON.stringify(
        (feature?.prerequisites ?? []).map((p) => ({
          id: p.id,
          condition: p.condition,
        })),
      ),
    [feature?.prerequisites],
  );

  const prereqStatesInvalidateRef = useRef<{
    featureId: string;
    signature: string;
  } | null>(null);

  useEffect(() => {
    if (!feature?.id) return;
    const prev = prereqStatesInvalidateRef.current;
    if (!prev || prev.featureId !== feature.id) {
      prereqStatesInvalidateRef.current = {
        featureId: feature.id,
        signature: prerequisitesSignature,
      };
      return;
    }
    if (prev.signature !== prerequisitesSignature) {
      prereqStatesInvalidateRef.current = {
        featureId: feature.id,
        signature: prerequisitesSignature,
      };
      void mutatePrereqStates();
    }
  }, [feature?.id, prerequisitesSignature, mutatePrereqStates]);

  // Combine prereq states with kill switch so toggles reflect immediately without refetching.
  const prereqStates = useMemo(() => {
    if (!prereqStatesRaw || !feature) return prereqStatesRaw;

    const finalStates: Record<string, PrerequisiteStateResult> = {};
    for (const env of envs) {
      if (!feature.environmentSettings?.[env]?.enabled) {
        finalStates[env] = { state: "deterministic", value: null };
      } else {
        finalStates[env] = prereqStatesRaw[env] || {
          state: "deterministic",
          value: null,
        };
      }
    }
    return finalStates;
  }, [prereqStatesRaw, feature, envs]);

  const experimentsMap = useMemo<
    Map<string, ExperimentInterfaceStringDates>
  >(() => {
    if (!experiments) return new Map();
    return new Map(experiments.map((exp) => [exp.id, exp]));
  }, [experiments]);

  const safeRolloutsMap = useMemo<Map<string, SafeRolloutInterface>>(() => {
    if (!safeRollouts) return new Map();
    return new Map(safeRollouts.map((rollout) => [rollout.id, rollout]));
  }, [safeRollouts]);

  const hasConditionalState =
    prereqStates &&
    Object.values(prereqStates).some((s) => s.state === "conditional");

  const hasPrerequisitesCommercialFeature =
    hasCommercialFeature("prerequisites");

  const currentVersion = version || baseFeature.version;

  const baseVersion = revision.baseVersion || feature.version;
  const baseRevision = revisions.find((r) => r.version === baseVersion);
  const isLive = revision.version === feature.version;
  const isDraft = isActiveDraftStatus(revision.status);

  const projectId = feature.project;

  const isDiscarded = revision.status === "discarded";
  // Draft frozen by a pending scheduled publish with "lock edits" (parallel to a
  // ramp lockdown). Rebase is still allowed via the publish modal.
  const editLockedBySchedule =
    isDraft && isRevisionEditLockedBySchedule(revision);
  const isReadOnly =
    isDiscarded ||
    (revision.status === "published" && !isLive) ||
    editLockedBySchedule;
  // Past revisions show no controls; a locked draft shows them disabled.
  const showsControls = !isReadOnly || editLockedBySchedule;
  const lockReason = editLockedBySchedule ? SCHEDULE_EDIT_LOCK_REASON : null;

  // TODO: support multiple per-project approval configs
  const featureReviewConfig = getReviewSetting(
    Array.isArray(settings?.requireReviews)
      ? settings.requireReviews
      : settings?.requireReviews === true
        ? [
            {
              requireReviewOn: true,
              resetReviewOnChange: false,
              environments: [],
              projects: [],
            },
          ]
        : [],
    feature,
  );
  const approvalsEngaged = !!featureReviewConfig?.requireReviewOn;
  const gatedEnvSet: Set<string> | "all" | "none" = (() => {
    if (!approvalsEngaged) return "none";
    const envList = featureReviewConfig?.environments ?? [];
    return envList.length === 0 ? "all" : new Set(envList);
  })();

  // Judged on the LIVE flag, like the toggle endpoint — `feature` is the draft
  // projection, so a draft staging a project move judged the wrong project.
  const canEditDrafts = permissionsUtil.canEditFeatureDrafts(baseFeature);

  const canToggleEnvironment = (envId: string) =>
    canOfferEnvironmentToggle(permissionsUtil, baseFeature, envId);
  // Without draft rights, publishing is the only route, which review closes.
  const killSwitchGated = getKillSwitchGatedEnvs(
    settings?.requireReviews,
    baseFeature,
  );
  const needsDraftToFlip = (envId: string) =>
    !canEditDrafts &&
    !permissionsUtil.canBypassFlagApprovalChecks(baseFeature, "feature") &&
    (killSwitchGated === "all" ||
      (killSwitchGated !== "none" && killSwitchGated.has(envId)));
  const envBlockedReason = (envId: string) =>
    lockReason ??
    (!canToggleEnvironment(envId)
      ? "You don't have permission to publish this environment."
      : needsDraftToFlip(envId)
        ? "This change needs review before it can be published, and you don't have permission to put it in a draft."
        : null);
  const liveEnabled = (envId: string) =>
    baseFeature.environmentSettings?.[envId]?.enabled ?? false;

  const ownDraft = findOwnDraft(revisionList, userId);
  // Without draft rights, or room for another draft, a modal offers what's left.
  const asksWhereToSave =
    !canEditDrafts ||
    (!isDraft &&
      ownDraft === null &&
      isAtDraftCap(revisionList, settings?.maxConcurrentDrafts));
  const liveSwitchNote =
    isDraft || asksWhereToSave
      ? null
      : ownDraft !== null
        ? `Changes your draft, Revision ${ownDraft}`
        : "Starts a new draft";

  // A stale switch can't conflict: whoever flipped it first flipped it the
  // same way. Any refusal is shown on the card.
  const toggleEnvironment = (envId: string, on: boolean) => {
    setEnvError(null);
    if (asksWhereToSave) {
      setKillSwitchTarget({
        desiredStates: { [envId]: on },
        header: `${on ? "Enable" : "Disable"} ${envId}`,
      });
      return;
    }
    let draft: FlipDraft;
    if (isDraft) {
      draft = { version: revision.version };
    } else if (startingDraft.current) {
      draft = startingDraft.current;
    } else {
      draft = { version: ownDraft };
      if (ownDraft === null) startingDraft.current = draft;
      else setVersion(ownDraft);
    }
    const flip: Flip = { on, from: revision.version, draft };
    setUnsavedFlips((flips) => ({ ...flips, [envId]: flip }));
    // Unless it's been flipped again since.
    const settle = (saved: boolean) =>
      setUnsavedFlips((flips) => {
        if (flips[envId] !== flip) return flips;
        return saved && !isDraft && shown.current?.version === flip.from
          ? { ...flips, [envId]: { ...flip, saved } }
          : omit(flips, envId);
      });
    const save = async () => {
      const startsDraft = draft.version === null;
      try {
        const res = await apiCall<{ draftVersion?: number }>(
          `/feature/${feature.id}/toggle`,
          {
            method: "POST",
            body: JSON.stringify({
              environments: { [envId]: on },
              ...(startsDraft
                ? { forceNewDraft: true }
                : { draftVersion: draft.version }),
            }),
          },
        );
        track("Feature Environment Toggle", {
          entity_id_hash: entityTrackingHash(feature.id),
          environments: { [envId]: on },
          autoPublish: false,
        });
        if (startsDraft) draft.version = res.draftVersion ?? null;
        await mutate();
        if (
          startsDraft &&
          draft.version !== null &&
          shown.current?.featureId === feature.id
        ) {
          setVersion(draft.version);
        }
        settle(draft.version !== null);
      } catch (e) {
        setEnvError({
          envId,
          on,
          message: e instanceof Error ? e.message : "There was an error",
        });
        // The draft may have been published, discarded or locked meanwhile.
        await mutate();
        settle(false);
      } finally {
        if (startsDraft && startingDraft.current === draft) {
          startingDraft.current = null;
        }
      }
    };
    flipQueue.current = flipQueue.current.then(save, save);
  };
  // Switches show when any environment can change; each one is disabled where
  // it can't.
  const canChangeEnvironments = envs.some(canToggleEnvironment);

  const prerequisiteResult = useCallback(
    (
      prerequisite: FeaturePrerequisite,
      env: string,
    ): PrerequisiteResult | null => {
      if (prereqStates?.[env]?.state === "cyclic") return "cycle";
      // Unknown until they load, or if they don't.
      if (!parentStates) return null;
      // A parent the states don't include (archived, deleted, or out of view)
      // reaches the SDK as an unknown feature: null.
      const parent = parentStates[prerequisite.id]?.states[env] ?? {
        state: "deterministic" as const,
        value: null,
      };
      if (parent.state === "cyclic") return "cycle";
      if (parent.state === "conditional") return "varies";
      return evalDeterministicPrereqValue(
        parent.value ?? null,
        prerequisite.condition,
      ) === "pass"
        ? "met"
        : "unmet";
    },
    [prereqStates, parentStates],
  );
  const prerequisiteState = (
    prerequisiteId: string,
    stateEnvs: string[],
    { named = false, inline = false } = {},
  ) => {
    // A parent the states don't include reaches the SDK as an unknown
    // feature, null, as prerequisiteResult counts it.
    const states = parentStates
      ? (parentStates[prerequisiteId]?.states ??
        Object.fromEntries(
          stateEnvs.map((env) => [
            env,
            { state: "deterministic" as const, value: null },
          ]),
        ))
      : undefined;
    return (
      <PrerequisiteStatesCols
        prereqStates={states}
        envs={stateEnvs}
        loading={parentStatesLoading}
        colWidth={inline ? 12 : 20}
        compact
        iconSize={inline ? 12 : named ? BOOLEAN_DOT_PX.md : undefined}
        named={named}
      />
    );
  };
  const sameJson = (a: unknown, b: unknown) =>
    JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
  const livePrerequisites = baseFeature.prerequisites ?? [];
  const prerequisiteChange = (p: FeaturePrerequisite) => {
    if (!isDraft) return null;
    const live = livePrerequisites.find((l) => l.id === p.id);
    if (!live) return "added" as const;
    return sameJson(live, p) ? null : ("edited" as const);
  };
  const removedPrerequisites = isDraft
    ? livePrerequisites
        .filter((live) => !prerequisites.some((p) => p.id === live.id))
        .map((live) => live.id)
    : [];
  // Each prerequisite the draft adds, edits or removes.
  const prerequisiteChangeRows = [
    ...prerequisites.flatMap((p) => {
      const change = prerequisiteChange(p);
      if (!change) return [];
      return [
        {
          label: <DraftChangeMark change={change} />,
          value: p.id,
          text: `${change} ${p.id}`,
        },
      ];
    }),
    ...removedPrerequisites.map((id) => ({
      label: <DraftChangeMark change="removed" />,
      value: id,
      text: `removed ${id}`,
    })),
  ];
  // What the flag serves in each environment, worked out again only when
  // something it depends on changes; null until its prerequisites' states,
  // constants and holdouts load.
  const environmentStatuses = useMemo(() => {
    // The rules the rule list doesn't mark inactive or skipped.
    const liveRules = (env: string): FeatureRule[] =>
      getRules(feature, env).filter(
        (rule) =>
          !isRuleInactive(rule, experimentsMap) &&
          !isRuleSkipped({
            rule,
            linkedExperiment:
              rule.type === "experiment-ref"
                ? experimentsMap.get(rule.experimentId)
                : undefined,
            linkedContextualBandit:
              rule.type === "contextual-bandit-ref"
                ? contextualBanditsMap.get(rule.contextualBanditId)
                : undefined,
          }),
      );
    // A value as the SDK receives it in an environment. A config-backed flag's
    // object values are patches over its config (or the descendant config they
    // name), resolved per environment; a rule's lands on the resolved default.
    // One resolver per environment, as the payload builds it, so the default
    // is parsed and resolved once.
    const inputs = resolvables?.constants;
    const resolvers = new Map<string, ReturnType<typeof sdkValueResolver>>();
    const servedValue = (
      value: string,
      env: string,
      { sparse = false, arm = false } = {},
    ): string => {
      let resolver = resolvers.get(env);
      if (!resolver) {
        let map: ConstantValueMap | undefined;
        resolver = sdkValueResolver({
          valueType: feature.valueType,
          baseConfig: feature.baseConfig,
          defaultValue: feature.defaultValue,
          resolveRefs: inputs
            ? (v) =>
                resolveConstantRefs(
                  v,
                  (map ??= buildConstantValueMap(inputs, env)),
                  undefined,
                  undefined,
                  feature.project || "",
                  env,
                )
            : undefined,
        });
        resolvers.set(env, resolver);
      }
      // As the payload decides it: a rule's value is a patch when the rule
      // says so or the flag is config-backed; a safe rollout's or holdout's
      // never is.
      return sdkValueText(
        feature.valueType,
        resolver.serve(value, arm && (sparse || resolver.configBacked)),
      );
    };
    // The holdout's control group, then the live rules.
    // The payload holds back traffic only while the holdout's experiment runs.
    const holdoutExperiment = holdout
      ? holdoutExperiments.get(holdout.experimentId)
      : undefined;
    const holdoutRunning =
      holdoutExperiment?.status === "running" && !holdoutExperiment.archived;
    const namespaceDefinitions = namespacesToMap(namespaces);
    const trafficSteps = (env: string): TrafficStep[] => [
      ...(holdout &&
      holdoutRunning &&
      feature.holdout?.id === holdout.id &&
      holdout.environmentSettings?.[env]?.enabled
        ? [
            holdoutTrafficStep(
              servedValue(feature.holdout.value, env),
              holdoutExperiment,
            ),
          ]
        : []),
      ...liveRules(env).flatMap((rule) => {
        // Dropped for connections outside the rule's own projects.
        const reach = ruleProjectReach(rule, getTargetingProjectIds(feature));
        if (reach === "none") return [];
        const experiment =
          rule.type === "experiment-ref"
            ? experimentsMap.get(rule.experimentId)
            : undefined;
        const phase = experiment?.phases.at(-1);
        // As the payload settles a deterministic gate: met, it's dropped;
        // unmet or circular, the rule is. One that varies stays as targeting.
        const gates = [
          ...(rule.prerequisites ?? []),
          ...(phase?.prerequisites ?? []),
        ];
        const blocked = gates.some((p) => {
          const result = prerequisiteResult(p, env);
          return result === "unmet" || result === "cycle";
        });
        const unsettled = (list?: FeaturePrerequisite[]) =>
          list?.filter((p) => prerequisiteResult(p, env) !== "met");
        const step = ruleTrafficStep(
          { ...rule, prerequisites: unsettled(rule.prerequisites) },
          {
            namespaces: namespaceDefinitions,
            resolveValue: (value, options) => servedValue(value, env, options),
            experiment:
              experiment && phase
                ? {
                    ...experiment,
                    phases: [
                      ...experiment.phases.slice(0, -1),
                      {
                        ...phase,
                        prerequisites: unsettled(phase.prerequisites),
                      },
                    ],
                  }
                : experiment,
            safeRollout:
              rule.type === "safe-rollout"
                ? safeRolloutsMap.get(rule.safeRolloutId)
                : undefined,
          },
        );
        if (blocked) {
          return [
            {
              ...step,
              traffic: { participation: 0, shares: step.traffic?.shares ?? [] },
            },
          ];
        }
        // Served to only some connections, what it serves depends on which.
        return [{ ...step, targeted: step.targeted || reach === "some" }];
      }),
    ];
    const environmentStatus = (env: string) => {
      const results = (feature.prerequisites ?? []).map((p) => ({
        id: p.id,
        result: prerequisiteResult(p, env),
      }));
      if (results.some((p) => !p.result)) return null;
      // Values aren't known until their constants and configs load; if that
      // fails, they show as stored.
      if (needsResolvables && !resolvables && !resolvablesError) return null;
      // Nor whether a holdout runs until the holdouts load.
      if (feature.holdout && holdoutsLoading) return null;
      return getEnvironmentStatus({
        enabled: feature.environmentSettings?.[env]?.enabled ?? false,
        archived: !!feature.archived,
        prerequisites: results.flatMap((p) =>
          p.result ? [{ id: p.id, result: p.result }] : [],
        ),
        steps: trafficSteps(env),
        defaultValue: servedValue(feature.defaultValue, env),
        isBoolean: feature.valueType === "boolean",
      });
    };
    return new Map(environments.map((en) => [en.id, environmentStatus(en.id)]));
  }, [
    feature,
    environments,
    experimentsMap,
    contextualBanditsMap,
    safeRolloutsMap,
    holdout,
    holdoutExperiments,
    holdoutsLoading,
    namespaces,
    prerequisiteResult,
    needsResolvables,
    resolvables,
    resolvablesError,
  ]);
  // The draft turning this environment on or off.
  const environmentChanges = (envId: string) => {
    const to = feature.environmentSettings?.[envId]?.enabled ?? false;
    const from = liveEnabled(envId);
    return isDraft && from !== to
      ? [
          {
            title: "Environment",
            rows: [
              {
                label: envId,
                value: (
                  <EnvironmentToggleChange
                    from={from}
                    to={to}
                    besideApprovals={false}
                  />
                ),
                // Said beside the environment's name, which it'd repeat.
                text: `turned ${to ? "on" : "off"}`,
              },
            ],
          },
        ]
      : null;
  };
  const environmentCards: EnvironmentCard[] = environments.map((en) => {
    return {
      id: en.id,
      status: environmentStatuses.get(en.id) ?? null,
      prerequisites: prerequisites.map((p, index) => ({
        id: p.id,
        index,
        result: prerequisiteResult(p, en.id),
      })),
      environmentChanges: environmentChanges(en.id),
    };
  });
  const openPrerequisites = () => {
    setManagingPrerequisites(true);
    track("Viewed prerequisite feature modal", {
      entity_id_hash: entityTrackingHash(feature.id),
      source: "manage-prerequisites",
    });
  };
  const allEnvironmentsOff = envs.every(
    (envId) => !feature.environmentSettings?.[envId]?.enabled,
  );
  // Without draft rights it can only publish, which every environment it
  // turns off has to allow; the first that doesn't says why.
  const turnOffAllBlockedReason = canEditDrafts
    ? null
    : (envs
        .filter(liveEnabled)
        .map(envBlockedReason)
        .find((reason) => reason !== null) ?? null);
  const listedPrerequisites =
    prerequisites.length + removedPrerequisites.length;
  const offersFirstPrerequisite = canEditDrafts && !listedPrerequisites;
  const prerequisitesItem = (
    <DropdownMenuItem
      // Without the plan, existing ones can still be removed or put back.
      disabled={!hasPrerequisitesCommercialFeature && !listedPrerequisites}
      onClick={openPrerequisites}
    >
      <PremiumTooltip commercialFeature="prerequisites">
        {prerequisitesActionLabel(listedPrerequisites)}
      </PremiumTooltip>
    </DropdownMenuItem>
  );
  const prerequisiteActions =
    showsControls && canEditDrafts ? (
      lockReason ? (
        <LockedRowMenu style={{ margin: 0 }} />
      ) : (
        <DropdownMenu
          trigger={<MoreMenuTrigger label="Prerequisite actions" />}
          menuPlacement="end"
          variant="soft"
        >
          {prerequisitesItem}
        </DropdownMenu>
      )
    ) : null;
  const environmentActions =
    showsControls && (offersFirstPrerequisite || canChangeEnvironments) ? (
      lockReason ? (
        <LockedRowMenu style={{ margin: 0 }} />
      ) : (
        <DropdownMenu
          trigger={<MoreMenuTrigger label="Environment actions" />}
          menuPlacement="end"
          variant="soft"
        >
          {offersFirstPrerequisite ? prerequisitesItem : null}
          {offersFirstPrerequisite && canChangeEnvironments ? (
            <DropdownMenuSeparator />
          ) : null}
          {canChangeEnvironments ? (
            <DropdownMenuItem
              color="red"
              disabled={allEnvironmentsOff || !!turnOffAllBlockedReason}
              tooltip={
                allEnvironmentsOff
                  ? "Already off in all environments"
                  : (turnOffAllBlockedReason ?? undefined)
              }
              onClick={() =>
                setKillSwitchTarget({
                  desiredStates: Object.fromEntries(
                    envs.map((envId) => [envId, false]),
                  ),
                  header: "Turn off ALL environments",
                })
              }
            >
              Turn off ALL environments
            </DropdownMenuItem>
          ) : null}
        </DropdownMenu>
      )
    ) : null;

  const invalidPrereqs: {
    key: string;
    ruleId: string | null;
    where: string;
    id: string;
    error: string;
  }[] = [];
  prerequisites.forEach((p, i) => {
    const error = getMalformedPrereqConditionError(p.condition);
    if (error) {
      invalidPrereqs.push({
        key: `flag-${i}`,
        ruleId: null,
        where: "this Feature Flag",
        id: p.id,
        error,
      });
    }
  });
  const seenRuleIds = new Set<string>();
  const ruleNumberOffset = holdout ? 2 : 1;
  environments.forEach((e) => {
    const r = getRules(feature, e.id) || [];
    r.forEach((rule) => {
      if (rule.enabled === false || seenRuleIds.has(rule.id)) return;
      seenRuleIds.add(rule.id);
      (rule.prerequisites ?? []).forEach((p, j) => {
        const error = getMalformedPrereqConditionError(p.condition);
        if (error) {
          invalidPrereqs.push({
            key: `${rule.id}-${j}`,
            ruleId: rule.id,
            where: rule.description
              ? `rule "${rule.description}"`
              : `Rule #${(feature.rules ?? []).findIndex((fr) => fr.id === rule.id) + ruleNumberOffset}`,
            id: p.id,
            error,
          });
        }
      });
    });
  });
  const invalidRuleCount = new Set(
    invalidPrereqs.map((p) => p.ruleId).filter((id) => id !== null),
  ).size;
  const invalidPrereqBlocking = `An invalid prerequisite condition is blocking ${[
    invalidPrereqs.some((p) => p.ruleId === null) ? "this Feature Flag" : null,
    invalidRuleCount === 1
      ? "a rule"
      : invalidRuleCount > 1
        ? `${invalidRuleCount} rules`
        : null,
  ]
    .filter((part) => part !== null)
    .join(" and ")}`;

  const variables = {
    featureKey: feature.id,
    featureType: feature.valueType,
    tags: feature.tags || [],
  };

  // Match FeatureRules' tab: ignore a stored env that isn't one of this
  // feature's environments (falls back to base).
  const defaultValueEnv =
    rulesEnv !== null && envs.includes(rulesEnv) ? rulesEnv : undefined;

  // Config-backed values are JSON too.
  const isJson = feature.valueType === "json";
  const defaultValueProps = {
    label: null,
    value: getFeatureDefaultValue(feature),
    feature,
    isDefault: true,
    environment: defaultValueEnv,
  };

  const renderDefaultValueCard = (sideColor: RuleCardSideColor) => (
    <RuleCard
      sideColor={sideColor}
      header={
        <Box>
          <Flex justify="between" align="start" gap="3">
            <Flex align="center" gap="3" className={ruleHeaderRowClass}>
              <Heading as="h4" size="sm" weight="medium" mb="0">
                Default Value
              </Heading>
              {sideColor === "unreachable" ? (
                <HelperText status="attention" size="sm">
                  Unreachable
                </HelperText>
              ) : null}
            </Flex>
            <Flex
              align="center"
              gap="3"
              flexShrink="0"
              className={ruleHeaderRowClass}
            >
              {!narrow && (
                <RuleEvaluations
                  ruleId={DEFAULT_RULE_ID}
                  name="the default value"
                />
              )}
              {!canEditDrafts || !showsControls ? null : lockReason ? (
                <LockedRowMenu className={ruleRowMenuClass} />
              ) : (
                <RuleEditButton
                  name="the default value"
                  onClick={() => setEdit(true)}
                />
              )}
            </Flex>
          </Flex>
          {narrow && (
            <RuleEvaluations
              ownRow
              ruleId={DEFAULT_RULE_ID}
              name="the default value"
            />
          )}
        </Box>
      }
    >
      <ForceSummary
        value={getFeatureDefaultValue(feature)}
        feature={feature}
        isDefault={true}
        environment={defaultValueEnv}
      />
    </RuleCard>
  );

  // Evaluations are live traffic, so rules are named as the live revision
  // and the live holdout have them
  const liveRevision =
    revisions.find((r) => r.version === baseFeature.version) ?? revision;

  return (
    <FeatureUsageGraphProvider feature={baseFeature} revision={liveRevision}>
      <Box className="contents container-fluid pagecontents">
        {invalidPrereqs.length > 0 && (
          <Callout status="error" mt="2" mb="3">
            <Button
              variant="ghost"
              color="inherit"
              size="sm"
              aria-expanded={showInvalidPrereqs}
              onClick={() => setShowInvalidPrereqs((v) => !v)}
              icon={
                showInvalidPrereqs ? <PiCaretDownBold /> : <PiCaretRightBold />
              }
              iconPosition="right"
            >
              {invalidPrereqBlocking}
            </Button>
            {showInvalidPrereqs && (
              <Flex direction="column" gap="1" mt="2">
                {invalidPrereqs.map((p) => (
                  <Flex key={p.key} align="center" gap="1" wrap="wrap">
                    <Text>Blocking {p.where}: prerequisite</Text>
                    <FeatureBadge featureId={p.id} />
                    <Text>— {p.error}</Text>
                  </Flex>
                ))}
                <Text>Edit the prerequisite to fix it.</Text>
              </Flex>
            )}
          </Callout>
        )}

        {/* Its box brings its own margin; without markdown it renders nothing. */}
        <CustomMarkdown page={"feature"} variables={variables} />
        {featureDiagnostics?.enabled ? (
          <Box minWidth="0">
            <EvaluationsGraph />
          </Box>
        ) : null}
        <OverviewSection
          title="Environments"
          headingGap="2"
          actions={
            <Flex align="center" gap="5">
              {showFeatureUsage ? (
                <FeatureUsageSparkline valueType={feature.valueType} />
              ) : null}
              <EvaluationsSmallChart />
              {environmentActions}
            </Flex>
          }
        >
          {parentStatesError ? (
            <Callout status="warning" mb="3">
              Couldn&apos;t load prerequisite states, so what each environment
              serves can&apos;t be shown.{" "}
              <Link onClick={() => retryParentStates()}>Try again</Link>
            </Callout>
          ) : null}
          {environments.length > 0 ? (
            <EnvironmentStatusCards
              cards={environmentCards}
              valueType={feature.valueType}
              prerequisiteState={prerequisiteState}
              renderToggle={(envId) => {
                const flip = unsavedFlips[envId];
                const enabled =
                  flip &&
                  (flip.from === currentVersion ||
                    (!flip.saved && flip.draft.version === currentVersion))
                    ? flip.on
                    : (feature.environmentSettings?.[envId]?.enabled ?? false);
                const blocked = envBlockedReason(envId);
                const note = blocked ?? liveSwitchNote;
                return showsControls && canChangeEnvironments ? (
                  <UITooltip content={note} enabled={!!note} keepTrigger>
                    {/* A DOM trigger, which the switch component isn't; and
                        focusable while the switch is disabled, so the reason
                        reaches the keyboard too. */}
                    <span
                      tabIndex={blocked ? 0 : undefined}
                      style={{ display: "inline-flex" }}
                    >
                      <EnvironmentSwitch
                        environment={envId}
                        enabled={enabled}
                        onToggle={(on) => toggleEnvironment(envId, on)}
                        disabled={!!blocked}
                        changed={isDraft && enabled !== liveEnabled(envId)}
                      />
                    </span>
                  </UITooltip>
                ) : (
                  <>
                    <StateIcon state={enabled ? "on" : "off"} />
                    <VisuallyHidden>{enabled ? "On" : "Off"}</VisuallyHidden>
                  </>
                );
              }}
            />
          ) : (
            <Callout status="warning">
              <strong>This Feature Flag has no associated environments.</strong>{" "}
              Ensure that this Feature Flag&apos;s project is included in at
              least one environment to use it.{" "}
              <Link href="/environments">Manage environments</Link>
            </Callout>
          )}
          {envError ? (
            <HelperText status="error" size="sm" mt="3">
              Couldn&apos;t turn {envError.envId} {envError.on ? "on" : "off"}:{" "}
              {/* Several validation hooks' messages arrive one per line. */}
              <span style={{ whiteSpace: "pre-line" }}>{envError.message}</span>
            </HelperText>
          ) : null}
        </OverviewSection>

        {listedPrerequisites ? (
          <PrerequisiteList
            prerequisites={prerequisites.map((p, index) => ({
              id: p.id,
              index,
              change: prerequisiteChange(p),
            }))}
            removed={removedPrerequisites}
            changes={
              prerequisiteChangeRows.length
                ? [{ title: "Prerequisites", rows: prerequisiteChangeRows }]
                : null
            }
            environments={environments.map((en) => en.id)}
            prerequisiteState={prerequisiteState}
            actions={prerequisiteActions}
          >
            {hasConditionalState && (
              <PrerequisiteAlerts
                environments={envs}
                type="feature"
                project={projectId ?? ""}
                mt="2"
                mb="0"
              />
            )}
          </PrerequisiteList>
        ) : null}

        <OverviewSection
          title="Default Value"
          headingGap={isJson ? "2" : "1"}
          // Its copy and fullscreen buttons show while it's hovered, as a
          // rule's do.
          className={cornerStyles.hoverActions}
          actions={
            canEditDrafts && showsControls ? (
              <UITooltip content={lockReason} enabled={!!lockReason}>
                <Button
                  variant="outline"
                  size="sm"
                  disabled={!!lockReason}
                  onClick={() => setEdit(true)}
                >
                  Edit
                </Button>
              </UITooltip>
            ) : null
          }
        >
          {isJson ? (
            <EditableValueFrame code tall framed flush>
              {({ actionsOverlay }) => (
                <ForceSummary
                  {...defaultValueProps}
                  actionsOverlay={actionsOverlay}
                  fullWidth
                />
              )}
            </EditableValueFrame>
          ) : (
            <ForceSummary {...defaultValueProps} />
          )}
        </OverviewSection>

        {environments.length > 0 ? (
          <FeatureRules
            environments={environments}
            feature={feature}
            baseFeature={baseFeature}
            isLocked={isReadOnly}
            lockedBySchedule={editLockedBySchedule}
            canEditDrafts={canEditDrafts}
            experimentsMap={experimentsMap}
            mutate={mutate}
            currentVersion={currentVersion}
            setVersion={setVersion}
            isDraft={isDraft}
            safeRolloutsMap={safeRolloutsMap}
            holdout={holdout}
            revisionList={revisionList}
            rampSchedules={rampSchedules}
            draftRevision={revision}
            rulesEnv={rulesEnv}
            setRulesEnv={setRulesEnv}
            baseRevision={baseRevision}
            stickyHeaderTop={stickyTop}
            renderDefaultValueCard={renderDefaultValueCard}
          />
        ) : (
          <OverviewSection title="Rules">
            <p>
              You need at least one environment to add rules. Add powerful logic
              on top of your feature. The first rule that matches will be
              applied and override the default value.
            </p>
            {renderDefaultValueCard("active")}
          </OverviewSection>
        )}

        {/* Modals */}

        {edit && (
          <EditDefaultValueModal
            close={() => setEdit(false)}
            feature={feature}
            revisionList={revisionList}
            mutate={mutate}
            setVersion={setVersion}
          />
        )}
        {managingPrerequisites && (
          <ManagePrerequisitesModal
            feature={feature}
            published={livePrerequisites}
            revisionList={revisionList}
            gatedEnvSet={gatedEnvSet}
            close={() => setManagingPrerequisites(false)}
            mutate={mutate}
            setVersion={setVersion}
          />
        )}
        {killSwitchTarget && (
          <KillSwitchModal
            feature={feature}
            baseFeature={baseFeature}
            desiredStates={killSwitchTarget.desiredStates}
            header={killSwitchTarget.header}
            currentVersion={currentVersion}
            revisionList={revisionList}
            mutate={mutate}
            setVersion={setVersion}
            close={() => setKillSwitchTarget(null)}
          />
        )}
      </Box>
    </FeatureUsageGraphProvider>
  );
}
