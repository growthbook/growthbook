import { addMinutes, differenceInHours, differenceInMinutes } from "date-fns";
import {
  expandMetricGroups,
  getLatestPhaseVariations,
} from "shared/experiments";
import { MetricGroupInterface } from "shared/types/metric-groups";
import {
  DecisionCriteriaAction,
  DecisionCriteriaCondition,
  DecisionCriteriaData,
  DecisionCriteriaRule,
  DecisionFrameworkExperimentRecommendationStatus,
  DecisionFrameworkVariation,
  ExperimentAnalysisSummaryResultsStatus,
  ExperimentAnalysisSummaryScheduleProgress,
  ExperimentAnalysisSummaryVariationStatus,
  ExperimentDataForStatus,
  ExperimentDataForStatusStringDates,
  ExperimentHealthSettings,
  ExperimentResultStatusData,
  ExperimentUnhealthyData,
} from "shared/types/experiment";
import {
  SafeRolloutInterface,
  SafeRolloutSnapshotInterface,
} from "shared/types/safe-rollout";
import { SnapshotVariation } from "shared/types/experiment-snapshot";
import { OrganizationSettings } from "shared/types/organization";
import {
  DEFAULT_CLUSTER_ISSUE_THRESHOLD,
  DEFAULT_DECISION_FRAMEWORK_ENABLED,
  DEFAULT_EXPERIMENT_MIN_LENGTH_DAYS,
  DEFAULT_MULTIPLE_EXPOSURES_ENOUGH_DATA_THRESHOLD,
  DEFAULT_MULTIPLE_EXPOSURES_THRESHOLD,
  DEFAULT_SRM_BANDIT_MINIMINUM_COUNT_PER_VARIATION,
  DEFAULT_SRM_MINIMINUM_COUNT_PER_VARIATION,
  DEFAULT_SRM_THRESHOLD,
} from "../../constants";
import { daysBetween, getValidDate, hoursBetween } from "../../dates";
import {
  getClusterIssueHealthData,
  getMultipleExposureHealthData,
  getSRMHealthData,
} from "../../health";
import { scheduleProgressMatches } from "../schedule-progress";
import {
  PRESET_DECISION_CRITERIA,
  PRESET_DECISION_CRITERIAS,
} from "./constants";

export type MatchResult = "matched" | "not-matched" | "indeterminate";

// Errored metrics make a condition indeterminate unless known metrics decide it.
function evaluateConditionMatch({
  values,
  desiredStatus,
  match,
}: {
  values: (string | undefined)[];
  desiredStatus: string;
  match: DecisionCriteriaCondition["match"];
}): MatchResult {
  const known = values.filter((v) => v !== "errored");
  const anyErrored = values.some((v) => v === "errored");

  switch (match) {
    case "all":
      if (known.some((v) => v !== desiredStatus)) {
        return "not-matched";
      }
      return anyErrored ? "indeterminate" : "matched";

    case "any":
      if (known.some((v) => v === desiredStatus)) {
        return "matched";
      }
      return anyErrored ? "indeterminate" : "not-matched";

    case "none":
      if (known.some((v) => v === desiredStatus)) {
        return "not-matched";
      }
      return anyErrored ? "indeterminate" : "matched";
  }
}

// A rule matches when every condition holds. A definite non-match wins over
// an unresolved condition elsewhere in the rule.
export function evaluateDecisionRuleOnVariation({
  rule,
  variationStatus,
  goalMetrics,
  guardrailMetrics,
  requireSuperStatSig,
}: {
  rule: DecisionCriteriaRule;
  variationStatus: ExperimentAnalysisSummaryVariationStatus;
  goalMetrics: string[];
  guardrailMetrics: string[];
  requireSuperStatSig: boolean;
}): MatchResult {
  const { conditions } = rule;

  let hasIndeterminateCondition = false;
  for (const condition of conditions) {
    const desiredStatus =
      condition.direction === "statsigWinner"
        ? "won"
        : condition.direction === "statsigLoser"
          ? "lost"
          : "neutral";

    let values: (string | undefined)[];
    switch (condition.metrics) {
      case "goals": {
        const fieldToCheck = requireSuperStatSig
          ? "superStatSigStatus"
          : "status";
        values = goalMetrics.map(
          (m) => variationStatus.goalMetrics?.[m]?.[fieldToCheck],
        );
        break;
      }

      case "guardrails":
        values = guardrailMetrics.map(
          (m) => variationStatus.guardrailMetrics?.[m]?.status,
        );
        break;
    }

    const result = evaluateConditionMatch({
      values,
      desiredStatus,
      match: condition.match,
    });

    switch (result) {
      case "matched":
        continue;

      case "not-matched":
        return "not-matched";

      case "indeterminate":
        hasIndeterminateCondition = true;
        continue;
    }
  }

  return hasIndeterminateCondition ? "indeterminate" : "matched";
}

type UndecidedVariation = DecisionFrameworkVariation & { decidingRule: null };

export type VariationDecision =
  | {
      status: "decided";
      variation: DecisionFrameworkVariation;
      decisionCriteriaAction: DecisionCriteriaAction;
    }
  | { status: "pending"; variation: UndecidedVariation }
  | { status: "indeterminate"; variation: UndecidedVariation };

// Rollback takes priority; an unresolved higher rule blocks ship and review.
function decideVariation({
  variation,
  rules,
  goalMetrics,
  guardrailMetrics,
  requireSuperStatSig,
  fallbackAction,
}: {
  variation: ExperimentAnalysisSummaryVariationStatus;
  rules: DecisionCriteriaRule[];
  goalMetrics: string[];
  guardrailMetrics: string[];
  requireSuperStatSig: boolean;
  fallbackAction: DecisionCriteriaAction | null;
}): VariationDecision {
  let hasIndeterminateRule = false;
  const undecided: UndecidedVariation = {
    variationId: variation.variationId,
    decidingRule: null,
  };

  for (const rule of rules) {
    const outcome = evaluateDecisionRuleOnVariation({
      rule,
      variationStatus: variation,
      goalMetrics,
      guardrailMetrics,
      requireSuperStatSig,
    });

    switch (outcome) {
      case "not-matched":
        continue;

      case "indeterminate":
        hasIndeterminateRule = true;
        continue;

      case "matched":
        if (rule.action === "rollback" || !hasIndeterminateRule) {
          return {
            status: "decided",
            variation: {
              variationId: variation.variationId,
              decidingRule: rule,
            },
            decisionCriteriaAction: rule.action,
          };
        }
        return { status: "indeterminate", variation: undecided };
    }
  }

  if (hasIndeterminateRule) {
    return { status: "indeterminate", variation: undecided };
  }

  if (fallbackAction !== null) {
    return {
      status: "decided",
      variation: undecided,
      decisionCriteriaAction: fallbackAction,
    };
  }
  return { status: "pending", variation: undecided };
}

// Get the decision for each variation based on the decision criteria
export function getVariationDecisions({
  resultsStatus,
  decisionCriteria,
  powerReached,
  goalMetrics,
  guardrailMetrics,
}: {
  resultsStatus: ExperimentAnalysisSummaryResultsStatus;
  decisionCriteria: DecisionCriteriaData;
  powerReached: boolean;
  goalMetrics: string[];
  guardrailMetrics: string[];
}): VariationDecision[] {
  return resultsStatus.variations.map((variation) =>
    decideVariation({
      variation,
      rules: decisionCriteria.rules,
      goalMetrics,
      guardrailMetrics,
      requireSuperStatSig: false,
      // Without power (sequential testing) an unmatched variation stays pending.
      fallbackAction: powerReached ? decisionCriteria.defaultAction : null,
    }),
  );
}

// Early stopping requires "super stat sig" status and never falls back to the
// default action: only stop early on an explicitly met rule.
export function getEarlyStoppingVariationDecisions({
  resultsStatus,
  decisionCriteria,
  goalMetrics,
  guardrailMetrics,
}: {
  resultsStatus: ExperimentAnalysisSummaryResultsStatus;
  decisionCriteria: DecisionCriteriaData;
  goalMetrics: string[];
  guardrailMetrics: string[];
}): VariationDecision[] {
  return resultsStatus.variations.map((variation) =>
    decideVariation({
      variation,
      rules: decisionCriteria.rules,
      goalMetrics,
      guardrailMetrics,
      requireSuperStatSig: true,
      fallbackAction: null,
    }),
  );
}
export function getHealthSettings(
  settings?: OrganizationSettings,
  hasDecisionFramework?: boolean,
): ExperimentHealthSettings {
  return {
    decisionFrameworkEnabled:
      (settings?.decisionFrameworkEnabled ??
        DEFAULT_DECISION_FRAMEWORK_ENABLED) &&
      !!hasDecisionFramework,
    experimentMinLengthDays:
      settings?.experimentMinLengthDays ?? DEFAULT_EXPERIMENT_MIN_LENGTH_DAYS,
    srmThreshold: settings?.srmThreshold ?? DEFAULT_SRM_THRESHOLD,
    multipleExposureMinPercent:
      settings?.multipleExposureMinPercent ??
      DEFAULT_MULTIPLE_EXPOSURES_THRESHOLD,
    clusterIssueMinPercent:
      settings?.clusterIssueMinPercent ?? DEFAULT_CLUSTER_ISSUE_THRESHOLD,
  };
}

function getErroredMetricIds({
  resultsStatus,
  goalMetrics,
  guardrailMetrics,
}: {
  resultsStatus: ExperimentAnalysisSummaryResultsStatus;
  goalMetrics: string[];
  guardrailMetrics: string[];
}): string[] {
  const errored = new Set<string>();
  for (const variation of resultsStatus.variations) {
    for (const m of goalMetrics) {
      const goal = variation.goalMetrics?.[m];
      if (
        goal?.status === "errored" ||
        goal?.superStatSigStatus === "errored"
      ) {
        errored.add(m);
      }
    }
    for (const m of guardrailMetrics) {
      if (variation.guardrailMetrics?.[m]?.status === "errored") errored.add(m);
    }
  }
  return [...errored];
}

export function getDecisionFrameworkStatus({
  resultsStatus,
  decisionCriteria,
  goalMetrics,
  guardrailMetrics,
  daysNeeded,
  scheduledEndPassed,
}: {
  resultsStatus: ExperimentAnalysisSummaryResultsStatus;
  decisionCriteria: DecisionCriteriaData;
  // Member metric ids with any metric groups already expanded; resultsStatus
  // is keyed by them.
  goalMetrics: string[];
  guardrailMetrics: string[];
  daysNeeded?: number;
  // For experiments that are over regardless of power (e.g. a scheduled end
  // date has passed). The returned `powerReached` stays honest.
  scheduledEndPassed?: boolean;
}): ExperimentResultStatusData | undefined {
  const powerReached = daysNeeded === 0;
  const sequentialTesting = resultsStatus?.settings?.sequentialTesting;

  // Rendering a decision with regular stat sig metrics is only valid
  // if you have reached your needed power or if you used sequential testing
  const decisionReady =
    powerReached || sequentialTesting || !!scheduledEndPassed;

  // When the decision is driven solely by the scheduled end passing (not by
  // reaching power), explain that in the tooltip.
  const scheduledEndDrivesDecision = !!scheduledEndPassed && !powerReached;
  const rollbackTooltip = `The test variation(s) should be rolled back.${
    scheduledEndDrivesDecision
      ? " The scheduled end date has passed and a recommendation can be made."
      : ""
  }`;
  const shipTooltip = `A test variation is ready to ship.${
    scheduledEndDrivesDecision
      ? " The scheduled end date has passed and a recommendation can be made."
      : ""
  }`;
  const reviewTooltip = `A test variation is ready to be reviewed.${
    scheduledEndDrivesDecision
      ? " The scheduled end date has passed and there is no clear ship or rollback recommendation."
      : ""
  }`;

  const dataIncomplete = (): ExperimentResultStatusData => ({
    status: "data-incomplete",
    erroredMetrics: getErroredMetricIds({
      resultsStatus,
      goalMetrics,
      guardrailMetrics,
    }),
  });

  if (decisionReady) {
    const variationDecisions = getVariationDecisions({
      resultsStatus,
      decisionCriteria,
      goalMetrics,
      guardrailMetrics,
      powerReached: powerReached || !!scheduledEndPassed,
    });

    const allRollbackNow =
      variationDecisions.length > 0 &&
      variationDecisions.every(
        (d) =>
          d.status === "decided" && d.decisionCriteriaAction === "rollback",
      );
    if (allRollbackNow) {
      return {
        status: "rollback-now",
        variations: variationDecisions.map(({ variation }) => variation),
        sequentialUsed: sequentialTesting,
        powerReached: powerReached,
        scheduledEndPassed: !!scheduledEndPassed,
        tooltip: rollbackTooltip,
      };
    }

    if (variationDecisions.some((d) => d.status === "indeterminate")) {
      return dataIncomplete();
    }

    const shipVariations = variationDecisions.filter(
      (d) => d.status === "decided" && d.decisionCriteriaAction === "ship",
    );
    if (shipVariations.length > 0) {
      return {
        status: "ship-now",
        variations: shipVariations.map(({ variation }) => variation),
        sequentialUsed: sequentialTesting,
        powerReached: powerReached,
        scheduledEndPassed: !!scheduledEndPassed,
        tooltip: shipTooltip,
      };
    }

    // only return ready for review if power is reached, not for premature
    // sequential results
    if (powerReached || scheduledEndPassed) {
      const reviewVariations = variationDecisions.filter(
        (d) => d.status === "decided" && d.decisionCriteriaAction === "review",
      );
      if (reviewVariations.length > 0) {
        return {
          status: "ready-for-review",
          variations: reviewVariations.map(({ variation }) => variation),
          sequentialUsed: sequentialTesting,
          powerReached: powerReached,
          scheduledEndPassed: !!scheduledEndPassed,
          tooltip: reviewTooltip,
        };
      }
    }
  } else {
    // only return ship or rollback for super stat sig metrics
    // using the strict decision criteria
    const earlyStoppingCriteria = PRESET_DECISION_CRITERIA;

    const superStatSigVariationDecisions = getEarlyStoppingVariationDecisions({
      resultsStatus,
      decisionCriteria: earlyStoppingCriteria,
      goalMetrics,
      guardrailMetrics,
    });

    const allRollbackNow =
      superStatSigVariationDecisions.length > 0 &&
      superStatSigVariationDecisions.every(
        (d) =>
          d.status === "decided" && d.decisionCriteriaAction === "rollback",
      );
    if (allRollbackNow) {
      return {
        status: "rollback-now",
        variations: superStatSigVariationDecisions.map(
          ({ variation }) => variation,
        ),
        sequentialUsed: sequentialTesting,
        powerReached: powerReached,
        scheduledEndPassed: false,
        tooltip: rollbackTooltip,
      };
    }

    if (
      superStatSigVariationDecisions.some((d) => d.status === "indeterminate")
    ) {
      return dataIncomplete();
    }

    // Early stopping should only say ship if one variation is a clear winner
    // and all other variations are clearly not winners
    // So only early stop if you have met shipping criteria with stat sig
    // status and all other variations are rollback

    // For two-armed variations, this means if the one variation is ready to ship
    // early, then we recommend shipping, so this only slows down early shipping
    // if you have many arms, where it requires more logic to determine if you have
    // a clear winner
    const shipVariations = superStatSigVariationDecisions.filter(
      (d) => d.status === "decided" && d.decisionCriteriaAction === "ship",
    );
    const onlyOneShip = shipVariations.length === 1;
    const numberOfRollbackVariations = superStatSigVariationDecisions.filter(
      (d) => d.status === "decided" && d.decisionCriteriaAction === "rollback",
    ).length;

    const restRollback =
      numberOfRollbackVariations === superStatSigVariationDecisions.length - 1;

    if (onlyOneShip && restRollback) {
      return {
        status: "ship-now",
        variations: shipVariations.map(({ variation }) => variation),
        sequentialUsed: sequentialTesting,
        powerReached: powerReached,
        scheduledEndPassed: false,
        tooltip: shipTooltip,
      };
    }
  }
}

function getScheduleProgressStatus(
  progress: ExperimentAnalysisSummaryScheduleProgress,
  scheduledDaysLeft: number | null,
): ExperimentResultStatusData | undefined {
  const target =
    progress.type === "sample-size"
      ? `the target of ${progress.target?.toLocaleString() ?? "?"} units`
      : "the target power for all goal metrics";
  const collected =
    progress.type === "sample-size" && progress.collected !== null
      ? ` ${progress.collected.toLocaleString()} collected so far.`
      : "";

  if (progress.exceedsMax || progress.unreachable) {
    const daysLeft = scheduledDaysLeft ?? progress.estimatedDaysRemaining;
    if (daysLeft === null) return undefined;
    return {
      status: "days-left",
      daysLeft: Math.max(1, daysLeft),
      scheduleWarning: "unlikely-to-reach-target",
      tooltip: progress.unreachable
        ? `At recent traffic levels this experiment is not expected to reach ${target}.${collected}`
        : `At recent traffic levels this experiment needs about ${progress.estimatedDaysRemaining} more days to reach ${target}, past its scheduled end in ${scheduledDaysLeft} days.${collected}`,
    };
  }

  if (progress.estimatedDaysRemaining === null) return undefined;
  // The stop waits for the minimum runtime as well as the target, so the
  // countdown is to whichever comes later, and never reads 0.
  const daysLeft = Math.max(
    1,
    progress.estimatedDaysRemaining,
    progress.minRuntimeDaysRemaining ?? 0,
  );
  const heldByMinRuntime =
    (progress.minRuntimeDaysRemaining ?? 0) > progress.estimatedDaysRemaining;
  const minRuntimeNote = heldByMinRuntime
    ? ` Its minimum runtime ends in ${daysLeft} ${daysLeft === 1 ? "day" : "days"}.`
    : "";
  return {
    status: "days-left",
    daysLeft,
    tooltip: progress.met
      ? `This experiment has reached ${target} and will end once its minimum runtime has passed.${minRuntimeNote}${collected}`
      : `At recent traffic levels this experiment will take about ${Math.max(1, progress.estimatedDaysRemaining)} more ${
          progress.estimatedDaysRemaining <= 1 ? "day" : "days"
        } to reach ${target}.${minRuntimeNote}${collected}`,
  };
}

function getDaysLeftStatus({
  daysNeeded,
}: {
  daysNeeded: number;
}): DecisionFrameworkExperimentRecommendationStatus | undefined {
  // TODO: Right now midExperimentPowerEnable is controlling the whole "Days Left" status
  // but we should probably split it when considering Experiment Runtime length without power
  if (daysNeeded > 0) {
    return {
      status: "days-left",
      daysLeft: daysNeeded,
    };
  }
}

// A cluster experiment checks SRM on clusters and multiple exposures on
// subunits; each check is skipped rather than run on the other grain's count.
// `multipleExposures` is null when there are no units at its grain to judge.
export function getSrmAndMultipleExposuresHealth({
  srm,
  multipleExposures,
  totalUsers,
  srmTotalUnits,
  subUnitMultipleExposures,
  isClusterExperiment,
  numOfVariations,
  minUsersPerVariation,
  healthSettings,
}: {
  srm: number;
  multipleExposures: number;
  totalUsers: number | null;
  srmTotalUnits?: number | null;
  subUnitMultipleExposures?: {
    totalSubUnits: number;
    multipleExposedSubUnits: number;
  } | null;
  isClusterExperiment: boolean;
  numOfVariations: number;
  minUsersPerVariation: number;
  healthSettings: ExperimentHealthSettings;
}) {
  const srmUnits =
    (isClusterExperiment ? srmTotalUnits : (srmTotalUnits ?? totalUsers)) ??
    null;

  const exposures = isClusterExperiment
    ? subUnitMultipleExposures
      ? {
          count: subUnitMultipleExposures.multipleExposedSubUnits,
          total: subUnitMultipleExposures.totalSubUnits,
        }
      : null
    : totalUsers
      ? { count: multipleExposures, total: totalUsers }
      : null;

  return {
    srm: {
      status: srmUnits
        ? getSRMHealthData({
            srm,
            srmThreshold: healthSettings.srmThreshold,
            totalUsersCount: srmUnits,
            numOfVariations,
            minUsersPerVariation,
          })
        : ("not-enough-traffic" as const),
      totalUnits: srmUnits,
    },
    multipleExposures:
      exposures && exposures.total > 0
        ? {
            ...getMultipleExposureHealthData({
              multipleExposuresCount: exposures.count,
              totalUsersCount: exposures.total,
              minCountThreshold:
                DEFAULT_MULTIPLE_EXPOSURES_ENOUGH_DATA_THRESHOLD,
              minPercentThreshold: healthSettings.multipleExposureMinPercent,
            }),
            count: exposures.count,
            totalUnits: exposures.total,
          }
        : null,
  };
}

// The summary is only rewritten when the latest phase gets a successful
// snapshot, so after a new phase starts it still describes the previous one.
// Summaries written before `phase` was recorded are assumed current. A
// holdout's analysis phase continues the same population, so it keeps its
// summary.
export function getCurrentPhaseAnalysisSummary<
  T extends { phase?: number },
>(experiment: {
  type?: string;
  phases: unknown[];
  analysisSummary?: T;
}): T | undefined {
  const summary = experiment.analysisSummary;
  const phase = summary?.phase;
  return phase === undefined ||
    experiment.type === "holdout" ||
    phase === experiment.phases.length - 1
    ? summary
    : undefined;
}

export function getExperimentResultStatus({
  experimentData,
  healthSettings,
  decisionCriteria,
  metricGroups,
}: {
  experimentData: ExperimentDataForStatus | ExperimentDataForStatusStringDates;
  healthSettings: ExperimentHealthSettings;
  decisionCriteria: DecisionCriteriaData;
  // Goal/guardrail lists may hold metric-group ids; resultsStatus is keyed by
  // member id.
  metricGroups: MetricGroupInterface[];
}): ExperimentResultStatusData | undefined {
  const unhealthyData: ExperimentUnhealthyData = {};
  const analysisSummary = getCurrentPhaseAnalysisSummary(experimentData);
  const healthSummary = analysisSummary?.health;
  const resultsStatus = analysisSummary?.resultsStatus;
  const type = experimentData.type === "holdout" ? "holdout" : "experiment";
  const lastPhase = experimentData.phases[experimentData.phases.length - 1];
  const beforeMinDuration =
    lastPhase?.dateStarted &&
    daysBetween(lastPhase.dateStarted, new Date()) <
      healthSettings.experimentMinLengthDays;

  const withinFirstDay = lastPhase?.dateStarted
    ? daysBetween(lastPhase.dateStarted, new Date()) < 1
    : false;

  const isLowPowered =
    healthSummary?.power?.type === "success"
      ? healthSummary.power.isLowPowered
      : undefined;
  const daysNeeded =
    healthSummary?.power?.type === "success"
      ? healthSummary.power.additionalDaysNeeded
      : undefined;

  // Past its scheduled end, the experiment is over regardless of power, so
  // render a decision even if the target MDE hasn't been reached.
  const scheduledStopAt = experimentData.statusUpdateSchedule?.stopAt;
  // A met end condition ends the schedule as a passed stop date does, even
  // while the stop date (the max) is still ahead.
  const scheduledEndPassed =
    experimentData.status === "running" &&
    ((!!scheduledStopAt && getValidDate(scheduledStopAt) <= new Date()) ||
      !!experimentData.statusUpdateSchedule?.endConditionMetAt);

  // A future scheduled end date sets the remaining run time directly, instead
  // of the estimated time to reach the targeted statistical power. Round up so
  // a still-running experiment never shows "0 days left" (daysBetween would
  // truncate a partial final day to 0).
  const scheduledDaysLeft =
    experimentData.status === "running" &&
    !!scheduledStopAt &&
    !scheduledEndPassed
      ? Math.max(
          1,
          Math.ceil(
            hoursBetween(new Date(), getValidDate(scheduledStopAt)) / 24,
          ),
        )
      : null;

  const expandedGoalMetrics = expandMetricGroups(
    experimentData.goalMetrics,
    metricGroups,
  );

  // Fully skip decision framework if there are no goal metrics
  // TODO @dmf-experiment: Add front-end information about this
  let decisionStatus: ExperimentResultStatusData | undefined = undefined;
  if (expandedGoalMetrics.length && resultsStatus) {
    decisionStatus = getDecisionFrameworkStatus({
      resultsStatus,
      decisionCriteria,
      goalMetrics: expandedGoalMetrics,
      guardrailMetrics: expandMetricGroups(
        experimentData.guardrailMetrics,
        metricGroups,
      ),
      daysNeeded,
      scheduledEndPassed,
    });
  }

  const daysLeftStatus = daysNeeded
    ? getDaysLeftStatus({ daysNeeded })
    : undefined;

  const isClusterSummary = !!(
    healthSummary?.clusterAssignment ||
    healthSummary?.clusterSubUnitMapping ||
    healthSummary?.subUnitMultipleExposures
  );
  // The summary alone can miss a cluster experiment whose cluster checks
  // failed, and the flag alone can be newer than the summary.
  const isClusterExperiment =
    !!experimentData.isClusterExperiment || isClusterSummary;

  if (healthSummary) {
    const { srm, multipleExposures } = getSrmAndMultipleExposuresHealth({
      srm: healthSummary.srm,
      multipleExposures: healthSummary.multipleExposures,
      totalUsers: healthSummary.totalUsers,
      srmTotalUnits: healthSummary.srmTotalUnits,
      subUnitMultipleExposures: healthSummary.subUnitMultipleExposures ?? null,
      isClusterExperiment,
      numOfVariations: getLatestPhaseVariations(experimentData).length,
      minUsersPerVariation:
        experimentData.type === "multi-armed-bandit"
          ? DEFAULT_SRM_BANDIT_MINIMINUM_COUNT_PER_VARIATION
          : DEFAULT_SRM_MINIMINUM_COUNT_PER_VARIATION,
      healthSettings,
    });
    if (srm.status === "unhealthy") {
      unhealthyData.srm = true;
    }
    if (multipleExposures?.status === "unhealthy") {
      unhealthyData.multipleExposures = {
        rawDecimal: multipleExposures.rawDecimal,
        multipleExposedUsers: multipleExposures.count,
      };
    }
  }

  if (healthSummary?.totalUsers) {
    if (healthSummary.covariateImbalance?.isImbalanced) {
      unhealthyData.covariateImbalance = true;
    }

    if (
      isLowPowered &&
      healthSettings.decisionFrameworkEnabled &&
      // override low powered status if shipping criteria are ready
      // or before min duration
      !decisionStatus &&
      !beforeMinDuration &&
      // a scheduled end date sets the run time, so the mid-experiment
      // low-power warning no longer applies
      !scheduledStopAt &&
      // ignore if user has dismissed the warning
      !experimentData.dismissedWarnings?.includes("low-power")
    ) {
      unhealthyData.lowPowered = true;
    }
  }

  if (healthSummary?.clusterAssignment) {
    const { mixedClusters, totalClusters } = healthSummary.clusterAssignment;
    const clusterAssignmentHealth = getClusterIssueHealthData({
      affectedCount: mixedClusters,
      totalCount: totalClusters,
      minPercentThreshold: healthSettings.clusterIssueMinPercent,
    });
    if (clusterAssignmentHealth.status === "unhealthy") {
      unhealthyData.clusterAssignment = {
        rawDecimal: clusterAssignmentHealth.rawDecimal,
        mixedClusters,
      };
    }
  }

  if (healthSummary?.clusterSubUnitMapping) {
    const { multiClusterUnits, totalUnits } =
      healthSummary.clusterSubUnitMapping;
    const clusterMappingHealth = getClusterIssueHealthData({
      affectedCount: multiClusterUnits,
      totalCount: totalUnits,
      minPercentThreshold: healthSettings.clusterIssueMinPercent,
    });
    if (clusterMappingHealth.status === "unhealthy") {
      unhealthyData.clusterMapping = {
        rawDecimal: clusterMappingHealth.rawDecimal,
        multiClusterUnits,
      };
    }
  }

  const unhealthyStatuses = [
    ...(unhealthyData.srm ? ["SRM"] : []),
    ...(unhealthyData.multipleExposures
      ? [isClusterSummary ? "Subunit multiple exposures" : "Multiple exposures"]
      : []),
    ...(unhealthyData.lowPowered ? ["Low powered"] : []),
    ...(unhealthyData.covariateImbalance ? ["Pre-exposure bias"] : []),
    ...(unhealthyData.clusterAssignment ? ["Mixed cluster assignment"] : []),
    ...(unhealthyData.clusterMapping ? ["Units in multiple clusters"] : []),
  ];
  // 1. Always show unhealthy status if they exist
  if (unhealthyStatuses.length > 0) {
    return {
      status: "unhealthy",
      unhealthyData: unhealthyData,
      tooltip: unhealthyStatuses.join(", "),
    };
  }

  // 2. Show no data if no data is present
  if (healthSummary?.totalUsers === 0 && !withinFirstDay) {
    return {
      status: "no-data",
    };
  }

  // 2.5 - No data source configured for experiment
  if (!experimentData.datasource) {
    return {
      status: "no-data",
      tooltip: `No data source configured for ${type}`,
    };
  }

  // 2.6 - No metrics configured for experiment
  if (
    !experimentData.goalMetrics?.length &&
    !experimentData.secondaryMetrics?.length &&
    !experimentData.guardrailMetrics?.length
  ) {
    return {
      status: "no-data",
      tooltip: `No metrics configured for ${type} yet`,
    };
  }

  // 3. If early in the experiment, just say running with a tooltip — unless the
  // scheduled end has already passed, in which case the min-duration wait no
  // longer applies.
  if (beforeMinDuration && !scheduledEndPassed) {
    return {
      status: "before-min-duration",
      tooltip: `Estimated days left or decision recommendations will appear after the minimum experiment duration of ${healthSettings.experimentMinLengthDays} is reached.`,
    };
  }

  // 4. If the Decision Framework produced a clear recommendation, show it.
  if (healthSettings.decisionFrameworkEnabled && decisionStatus) {
    return decisionStatus;
  }

  // 5. The scheduled end has passed but there is no recommendation. Explain why
  // and prompt a manual review. Not gated on the Decision Framework.
  if (scheduledEndPassed) {
    const reason = !expandedGoalMetrics.length
      ? "No goal metrics are configured, so no recommendation can be made."
      : !resultsStatus
        ? "Results are not available yet."
        : !healthSettings.decisionFrameworkEnabled
          ? "The Experiment Decision Framework is not enabled, so no recommendation can be made."
          : "No decision criteria were met.";
    return {
      status: "scheduled-end-review",
      tooltip: `The scheduled end date has passed and this experiment is still running. ${reason} Review the results and decide whether to ship a variation, roll back, or keep running.`,
    };
  }

  // 6a. A data-driven scheduled end counts down to its own estimate, capped by
  // the scheduled stop; an unknown estimate falls through to the date.
  const scheduleProgress = analysisSummary?.scheduleProgress;
  if (
    experimentData.status === "running" &&
    scheduleProgress &&
    scheduleProgressMatches(
      scheduleProgress,
      experimentData.statusUpdateSchedule?.endCondition,
    )
  ) {
    const status = getScheduleProgressStatus(
      scheduleProgress,
      scheduledDaysLeft,
    );
    if (status) return status;
  }

  // 6. A future scheduled end date drives the days-left countdown, ahead of and
  // regardless of the power-based estimate. Not gated on the Decision Framework.
  if (scheduledDaysLeft !== null) {
    return {
      status: "days-left",
      daysLeft: scheduledDaysLeft,
      tooltip: `This experiment is scheduled to end in about ${scheduledDaysLeft} ${
        scheduledDaysLeft === 1 ? "day" : "days"
      }.`,
    };
  }

  // 7. Otherwise fall back to the power-based days-left estimate.
  if (healthSettings.decisionFrameworkEnabled && daysLeftStatus) {
    return daysLeftStatus;
  }
}

export function getContextualBanditResultStatus({
  srm,
  totalUsers,
  multipleExposures = 0,
  numOfVariations,
  healthSettings,
}: {
  srm: number | null;
  totalUsers: number;
  multipleExposures?: number;
  numOfVariations: number;
  healthSettings: ExperimentHealthSettings;
}): ExperimentResultStatusData | undefined {
  if (totalUsers === 0) {
    return {
      status: "no-data",
    };
  }

  const unhealthyData: ExperimentUnhealthyData = {};

  const srmHealthData = getSRMHealthData({
    // A missing SRM p-value can't be unhealthy; Infinity keeps it "healthy".
    srm: srm ?? Infinity,
    srmThreshold: healthSettings.srmThreshold,
    totalUsersCount: totalUsers,
    numOfVariations,
    // Bandits reweight frequently, so use the bandit-specific minimum.
    minUsersPerVariation: DEFAULT_SRM_BANDIT_MINIMINUM_COUNT_PER_VARIATION,
  });
  if (srmHealthData === "unhealthy") {
    unhealthyData.srm = true;
  }

  const multipleExposuresHealthData = getMultipleExposureHealthData({
    multipleExposuresCount: multipleExposures,
    totalUsersCount: totalUsers,
    minCountThreshold: DEFAULT_MULTIPLE_EXPOSURES_ENOUGH_DATA_THRESHOLD,
    minPercentThreshold: healthSettings.multipleExposureMinPercent,
  });
  if (multipleExposuresHealthData.status === "unhealthy") {
    unhealthyData.multipleExposures = {
      rawDecimal: multipleExposuresHealthData.rawDecimal,
      multipleExposedUsers: multipleExposures,
    };
  }

  if (unhealthyData.srm || unhealthyData.multipleExposures) {
    return {
      status: "unhealthy",
      unhealthyData,
      tooltip: [
        unhealthyData.srm ? "SRM" : null,
        unhealthyData.multipleExposures ? "Multiple exposures" : null,
      ]
        .filter(Boolean)
        .join(", "),
    };
  }

  return undefined;
}

const MINUTES_PER_DURATION_UNIT: Record<
  SafeRolloutInterface["maxDuration"]["unit"],
  number
> = {
  weeks: 7 * 1440,
  days: 1440,
  hours: 60,
  minutes: 1,
};

export function maxDurationMinutes({
  amount,
  unit,
}: SafeRolloutInterface["maxDuration"]): number {
  return amount * MINUTES_PER_DURATION_UNIT[unit];
}

// Measures from the latest snapshot unless `now` is given.
export function getSafeRolloutDaysLeft({
  safeRollout,
  snapshotWithResults,
  now,
}: {
  safeRollout: SafeRolloutInterface;
  snapshotWithResults?: SafeRolloutSnapshotInterface;
  now?: Date;
}) {
  const durationMinutes = maxDurationMinutes(safeRollout.maxDuration);
  const startDate = safeRollout.startedAt
    ? new Date(safeRollout.startedAt)
    : new Date();
  const endDate = addMinutes(startDate, durationMinutes);
  const from =
    now ??
    (snapshotWithResults?.runStarted
      ? new Date(snapshotWithResults.runStarted)
      : null);

  return from
    ? differenceInMinutes(endDate, from) / 1440
    : durationMinutes / 1440;
}

export function getSafeRolloutResultStatus({
  safeRollout,
  healthSettings,
  daysLeft,
}: {
  safeRollout: SafeRolloutInterface;
  healthSettings: ExperimentHealthSettings;
  daysLeft: number;
}): ExperimentResultStatusData | undefined {
  const unhealthyData: ExperimentUnhealthyData = {};
  const healthSummary = safeRollout.analysisSummary?.health;
  const resultsStatus = safeRollout.analysisSummary?.resultsStatus;
  const hoursRunning = differenceInHours(
    Date.now(),
    safeRollout.startedAt ? new Date(safeRollout.startedAt) : Date.now(),
  );

  // If the safe rollout has been running for over 24 hours and no data has come in
  // return no data
  if (!healthSummary?.totalUsers && hoursRunning > 24) {
    return {
      status: "no-data",
    };
  } else if (healthSummary?.totalUsers) {
    const srmHealthData = getSRMHealthData({
      srm: healthSummary.srm,
      srmThreshold: healthSettings.srmThreshold,
      totalUsersCount: healthSummary.totalUsers,
      numOfVariations: 2,
      minUsersPerVariation: DEFAULT_SRM_MINIMINUM_COUNT_PER_VARIATION,
    });

    if (srmHealthData === "unhealthy") {
      unhealthyData.srm = true;
    }

    const multipleExposuresHealthData = getMultipleExposureHealthData({
      multipleExposuresCount: healthSummary.multipleExposures,
      totalUsersCount: healthSummary.totalUsers,
      minCountThreshold: DEFAULT_MULTIPLE_EXPOSURES_ENOUGH_DATA_THRESHOLD,
      minPercentThreshold: healthSettings.multipleExposureMinPercent,
    });

    if (multipleExposuresHealthData.status === "unhealthy") {
      unhealthyData.multipleExposures = {
        rawDecimal: multipleExposuresHealthData.rawDecimal,
        multipleExposedUsers: healthSummary.multipleExposures,
      };
    }
  }

  const ROLLBACK_SAFE_ROLLOUT_DECISION_CRITERIA: DecisionCriteriaData = {
    id: "gbdeccrit_rollback_safe_rollout",
    name: "Rollback Safe Rollout",
    description: "",
    rules: [
      {
        conditions: [
          {
            match: "any",
            metrics: "guardrails",
            direction: "statsigLoser",
          },
        ],
        action: "rollback",
      },
    ],
    defaultAction: "review",
  };

  const decisionStatus = resultsStatus
    ? getDecisionFrameworkStatus({
        resultsStatus,
        decisionCriteria: ROLLBACK_SAFE_ROLLOUT_DECISION_CRITERIA,
        goalMetrics: [],
        // Safe rollouts do not expand metric-group guardrails yet.
        guardrailMetrics: safeRollout.guardrailMetricIds,
        daysNeeded: Infinity, // sequential relied upon solely for safe rollouts
      })
    : undefined;

  // If unhealthy, return unhealthy status
  if (unhealthyData.srm || unhealthyData.multipleExposures) {
    return {
      status: "unhealthy",
      unhealthyData,
    };
  }

  // If rollback now, return rollback now
  if (decisionStatus?.status === "rollback-now") {
    return {
      status: "rollback-now",
      variations: decisionStatus.variations,
      sequentialUsed: true,
      powerReached: false,
      scheduledEndPassed: false,
    };
  }

  if (decisionStatus?.status === "data-incomplete") {
    return decisionStatus;
  }

  // If no decision status, return days left status
  if (daysLeft > 0) {
    return {
      status: "days-left",
      daysLeft,
    };
  }

  if (daysLeft <= 0 && resultsStatus) {
    // If no days left, return ship decision
    return {
      status: "ship-now",
      variations: [
        {
          variationId: "1",
          decidingRule: null,
        },
      ],
      sequentialUsed: true,
      powerReached: false,
      scheduledEndPassed: false,
    };
  }
}

// Resolution order: the experiment's own criteria, then the org default, then
// the main preset. An id that matches neither a preset nor a custom criteria
// (e.g. one that was deleted) falls through to the next candidate.
export function resolveDecisionCriteria({
  experimentCriteriaId,
  orgDefaultCriteriaId,
  customCriteria,
}: {
  experimentCriteriaId: string | undefined;
  orgDefaultCriteriaId: string | undefined;
  customCriteria: DecisionCriteriaData[];
}): DecisionCriteriaData {
  for (const id of [experimentCriteriaId, orgDefaultCriteriaId]) {
    if (!id) continue;
    const criteria =
      PRESET_DECISION_CRITERIAS.find((dc) => dc.id === id) ??
      customCriteria.find((dc) => dc.id === id);
    if (criteria) return criteria;
  }
  return PRESET_DECISION_CRITERIA;
}

// Pure mapping of a snapshot dimension's variations to their tiebreaker-metric
// relative lift, keyed by the snapshot's own variation ids (index-aligned with
// the analysis results). Callers own loading the snapshot/metric.
// `variationIds` names each of `variations` as the decision status does;
// `getVariationIdsInSnapshotOrder` gives them for a snapshot's results.
export function buildTiebreakerLiftMap({
  variations,
  variationIds,
  metricId,
  inverse,
}: {
  variations: SnapshotVariation[];
  variationIds: string[];
  metricId: string;
  inverse?: boolean;
}): Record<string, number> | null {
  // For a lower-is-better (inverse) metric, flip the sign so that "highest
  // lift" selects the best variation, not the worst. `expected` is the raw
  // relative lift and is not direction-adjusted.
  const sign = inverse ? -1 : 1;
  const map: Record<string, number> = {};
  variations.forEach((dv, i) => {
    const id = variationIds[i];
    const expected = dv?.metrics?.[metricId]?.expected;
    if (id && typeof expected === "number") map[id] = expected * sign;
  });
  return Object.keys(map).length > 0 ? map : null;
}

/**
 * Of ship winners tied on the criteria, the one clearly ahead on a metric: its
 * lift interval wholly above each other's (below, for a lower-is-better
 * metric). Null when none is, or any lacks an interval.
 */
export function clearLeader({
  variations,
  variationIds,
  tiedVariationIds,
  metricId,
  inverse,
}: {
  variations: SnapshotVariation[];
  variationIds: string[];
  tiedVariationIds: string[];
  metricId: string;
  inverse?: boolean;
}): string | null {
  const intervals = tiedVariationIds.flatMap((id) => {
    const ci = variations[variationIds.indexOf(id)]?.metrics?.[metricId]?.ci;
    return ci ? [{ id, ci: inverse ? [-ci[1], -ci[0]] : ci }] : [];
  });
  if (intervals.length < 2 || intervals.length < tiedVariationIds.length) {
    return null;
  }
  const leader = intervals.find((v) =>
    intervals.every((other) => other === v || v.ci[0] > other.ci[1]),
  );
  return leader?.id ?? null;
}

export type ScheduledShipDecision =
  | { action: "ship"; variationId: string }
  | { action: "no-winner" };

/**
 * Resolve the auto-ship decision at an experiment's scheduled end, given the
 * decision-framework result status.
 *  - A single ship-now winner ships directly.
 *  - Multiple ship-now winners are an ambiguous tie: if a tiebreaker metric's
 *    relative lift is provided per variation, ship the one with the highest
 *    lift; otherwise there's no clear winner.
 *  - Anything else (rollback / review / inconclusive) has no clear winner.
 * The caller owns the fallback (notify vs force-ship a chosen variation).
 */
export function resolveScheduledShipDecision({
  resultStatus,
  tiebreakerLiftByVariationId,
}: {
  resultStatus: ExperimentResultStatusData | undefined;
  tiebreakerLiftByVariationId?: Record<string, number> | null;
}): ScheduledShipDecision {
  if (resultStatus?.status !== "ship-now") return { action: "no-winner" };

  const variations = resultStatus.variations;
  if (variations.length === 1) {
    return { action: "ship", variationId: variations[0].variationId };
  }
  if (variations.length === 0) return { action: "no-winner" };

  // Ambiguous multi-winner tie — break by highest lift on the tiebreaker metric.
  if (!tiebreakerLiftByVariationId) return { action: "no-winner" };
  let winner: string | null = null;
  let bestLift = -Infinity;
  for (const v of variations) {
    const lift = tiebreakerLiftByVariationId[v.variationId];
    if ((lift ?? null) === null) continue;
    if (lift > bestLift) {
      bestLift = lift;
      winner = v.variationId;
    }
  }
  return winner !== null
    ? { action: "ship", variationId: winner }
    : { action: "no-winner" };
}
