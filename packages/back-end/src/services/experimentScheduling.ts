import isEqual from "lodash/isEqual";
import { Changeset, ExperimentInterface } from "shared/types/experiment";
import { MetricGroupInterface } from "shared/types/metric-groups";
import {
  expandMetricGroups,
  getVariationIdsInSnapshotOrder,
  carryEndConditionMetAt,
  keepStagedEndConditionStop,
  stampEndConditionArmer,
  withScheduledBy,
} from "shared/experiments";
import { DEFAULT_DECISION_FRAMEWORK_ENABLED } from "shared/constants";
import {
  ExperimentType,
  ScheduledEndCondition,
  ScheduledStopPlan,
  ScheduleStopAfter,
} from "shared/validators";
import {
  getValidDate,
  resolveScheduledStop,
  resolveScheduleStopAfter,
} from "shared/dates";
import {
  buildTiebreakerLiftMap,
  getCurrentPhaseAnalysisSummary,
  getDecisionFrameworkStatus,
  getExperimentResultStatus,
  getHealthSettings,
  resolveScheduledShipDecision,
} from "shared/enterprise";
import { getSnapshotAnalysis, pluralize } from "shared/util";
import { orgHasPremiumFeature } from "back-end/src/enterprise";
import { Context } from "back-end/src/models/BaseModel";
import { getLatestSuccessfulSnapshot } from "back-end/src/models/ExperimentSnapshotModel";
import { updateExperiment } from "back-end/src/models/ExperimentModel";
import {
  getExperimentMetricById,
  getExperimentDecisionCriteria,
} from "back-end/src/services/experiments";
import { BadRequestError } from "back-end/src/util/errors";
import { logger } from "back-end/src/util/logger";
import { stopExperiment } from "./experimentChanges/changeExperimentStatus";

// Auto-ship needs both the commercial feature and the org's decision-framework toggle.
function canAutoShip(context: Context): boolean {
  return (
    orgHasPremiumFeature(context.org, "decision-framework") &&
    (context.org.settings?.decisionFrameworkEnabled ??
      DEFAULT_DECISION_FRAMEWORK_ENABLED)
  );
}

// Used only to break an ambiguous multi-winner tie; null means "no winner".
async function getTiebreakerLiftMap(
  context: Context,
  experiment: ExperimentInterface,
  metricId: string,
): Promise<Record<string, number> | null> {
  const phase = experiment.phases.length - 1;
  if (phase < 0) return null;

  const snapshot = await getLatestSuccessfulSnapshot({
    context,
    experiment: experiment.id,
    phase,
  });
  if (!snapshot) return null;

  const analysis = getSnapshotAnalysis(snapshot);
  const dimension = analysis?.results?.[0];
  if (!dimension) return null;

  const metric = await getExperimentMetricById(context, metricId);

  return buildTiebreakerLiftMap({
    variations: dimension.variations,
    variationIds: getVariationIdsInSnapshotOrder(
      experiment,
      snapshot.settings.variations,
    ),
    metricId,
    inverse: metric?.inverse,
  });
}

export type ScheduledStopOutcome =
  | { kind: "shipped"; variationId: string; forced: boolean }
  | { kind: "stopped" }
  | { kind: "kept-running"; recommendedVariationId: string | null };

// Recorded as analytical metadata, independent of what actually rolls out.
type ScheduledVerdict = {
  results: "won" | "lost" | "inconclusive";
  winnerIndex: number; // -1 when there's no winner
  winnerVariationId: string | null;
};

// Null when auto-ship isn't available, so callers can skip metadata tagging.
async function computeScheduledVerdict(
  context: Context,
  experiment: ExperimentInterface,
  tiebreakerMetricId: string | undefined,
  metricGroups: MetricGroupInterface[],
): Promise<ScheduledVerdict | null> {
  if (!canAutoShip(context)) return null;

  const decisionCriteria = await getExperimentDecisionCriteria(
    context,
    experiment,
  );

  const inconclusive: ScheduledVerdict = {
    results: "inconclusive",
    winnerIndex: -1,
    winnerVariationId: null,
  };

  const resultsStatus =
    getCurrentPhaseAnalysisSummary(experiment)?.resultsStatus;
  const expandedGoalMetrics = expandMetricGroups(
    experiment.goalMetrics,
    metricGroups,
  );
  if (!expandedGoalMetrics.length || !resultsStatus) return inconclusive;

  const overallStatus = getExperimentResultStatus({
    experimentData: experiment,
    healthSettings: getHealthSettings(context.org.settings, true),
    decisionCriteria,
    metricGroups,
  });
  if (
    overallStatus?.status === "unhealthy" &&
    (overallStatus.unhealthyData.srm ||
      overallStatus.unhealthyData.multipleExposures ||
      overallStatus.unhealthyData.covariateImbalance ||
      overallStatus.unhealthyData.clusterAssignment ||
      overallStatus.unhealthyData.clusterMapping)
  ) {
    return inconclusive;
  }

  // The experiment is ending regardless, so evaluate on the results as they
  // stand, skipping the target-power (MDE) gate that applies mid-experiment.
  const resultStatus = getDecisionFrameworkStatus({
    resultsStatus,
    decisionCriteria,
    goalMetrics: expandedGoalMetrics,
    guardrailMetrics: expandMetricGroups(
      experiment.guardrailMetrics,
      metricGroups,
    ),
    scheduledEndPassed: true,
  });
  if (!resultStatus) return inconclusive;

  if (resultStatus.status === "ship-now") {
    const isTie = resultStatus.variations.length > 1;
    const tiebreakerLiftByVariationId =
      isTie && tiebreakerMetricId
        ? await getTiebreakerLiftMap(context, experiment, tiebreakerMetricId)
        : null;
    const decision = resolveScheduledShipDecision({
      resultStatus,
      tiebreakerLiftByVariationId,
    });
    if (decision.action === "ship") {
      const winnerIndex = experiment.variations.findIndex(
        (v) => v.id === decision.variationId,
      );
      // A stale snapshot can reference a deleted variation (findIndex → -1);
      // reporting "won" without a valid index would make stopExperiment throw.
      if (winnerIndex >= 0) {
        return {
          results: "won",
          winnerIndex,
          winnerVariationId: decision.variationId,
        };
      }
    }
    return inconclusive;
  }

  // A clear rollback means the control "won" — tag it as a loss.
  if (resultStatus.status === "rollback-now") {
    const control = experiment.variations[0];
    return {
      results: "lost",
      winnerIndex: control ? 0 : -1,
      winnerVariationId: control?.id ?? null,
    };
  }

  return inconclusive;
}

const variationExists = (experiment: ExperimentInterface, id?: string) =>
  !!id && experiment.variations.some((v) => v.id === id);

// Returns the configured variation only if it still exists; a variation deleted
// after config-time validation yields null so callers keep the experiment running.
const resolveForceShipTarget = (
  experiment: ExperimentInterface,
  id?: string,
): string | null => {
  if (variationExists(experiment, id)) return id ?? null;
  if (id) {
    logger.warn(
      `Scheduled force-ship target ${id} no longer exists on experiment ${experiment.id}; keeping the experiment running. Update the scheduled-stop plan to select a valid variation, or stop the experiment manually.`,
    );
  }
  return null;
};

export async function applyScheduledExperimentStop({
  context,
  experiment,
  metricGroups,
}: {
  context: Context;
  experiment: ExperimentInterface;
  metricGroups: MetricGroupInterface[];
}): Promise<ScheduledStopOutcome> {
  const plan = experiment.statusUpdateSchedule?.scheduledStopPlan;
  const mode = plan?.mode ?? "notify";
  const tiebreakerMetricId = plan?.tiebreakerMetricId;

  const nameFor = (id?: string | null) =>
    experiment.variations.find((v) => v.id === id)?.name ??
    "the selected variation";

  if (mode === "auto-ship" && canAutoShip(context)) {
    const verdict = await computeScheduledVerdict(
      context,
      experiment,
      tiebreakerMetricId,
      metricGroups,
    );
    if (verdict?.results === "won" && verdict.winnerVariationId) {
      await stopExperiment({
        context,
        input: {
          experimentId: experiment.id,
          results: "won",
          winnerVariationId: verdict.winnerVariationId,
          releasedVariationId: verdict.winnerVariationId,
          enableTemporaryRollout: true,
          reason: "Scheduled end: auto-shipped the winning variation.",
          analysis: `Automatically stopped at the scheduled end date. The winning variation **${nameFor(
            verdict.winnerVariationId,
          )}** was shipped as a temporary rollout.`,
        },
      });
      return {
        kind: "shipped",
        variationId: verdict.winnerVariationId,
        forced: false,
      };
    }

    const fallbackTarget =
      plan?.fallback === "force-ship"
        ? resolveForceShipTarget(experiment, plan.fallbackVariationId)
        : null;
    if (fallbackTarget) {
      await stopExperiment({
        context,
        input: {
          experimentId: experiment.id,
          results: verdict?.results ?? "inconclusive",
          winner: verdict?.winnerIndex,
          releasedVariationId: fallbackTarget,
          enableTemporaryRollout: true,
          reason:
            "Scheduled end: no clear winner — force-shipped the configured variation.",
          analysis: `Automatically stopped at the scheduled end date with no clear winner; the pre-selected fallback variation **${nameFor(
            fallbackTarget,
          )}** was shipped.`,
        },
      });
      return {
        kind: "shipped",
        variationId: fallbackTarget,
        forced: true,
      };
    }

    logger.info(
      `Scheduled end reached with no clear winner; keeping experiment ${experiment.id} running (notify).`,
    );
    return {
      kind: "kept-running",
      recommendedVariationId: verdict?.winnerVariationId ?? null,
    };
  }

  const forceShipTarget =
    mode === "force-ship"
      ? resolveForceShipTarget(experiment, plan?.fallbackVariationId)
      : null;
  if (forceShipTarget) {
    const verdict = await computeScheduledVerdict(
      context,
      experiment,
      tiebreakerMetricId,
      metricGroups,
    );
    await stopExperiment({
      context,
      input: {
        experimentId: experiment.id,
        // Record the verdict as metadata when available; without EDF stay
        // inconclusive but still release the configured variation.
        results: verdict?.results ?? "inconclusive",
        winner: verdict?.winnerIndex,
        releasedVariationId: forceShipTarget,
        enableTemporaryRollout: true,
        reason: "Scheduled end: shipped the pre-selected variation.",
        analysis: `Automatically stopped at the scheduled end date. The pre-selected variation **${nameFor(
          forceShipTarget,
        )}** was shipped.`,
      },
    });
    return { kind: "shipped", variationId: forceShipTarget, forced: true };
  }

  if (mode === "stop") {
    const verdict = await computeScheduledVerdict(
      context,
      experiment,
      tiebreakerMetricId,
      metricGroups,
    );
    await stopExperiment({
      context,
      input: {
        experimentId: experiment.id,
        results: verdict?.results ?? "inconclusive",
        winner: verdict?.winnerIndex ?? -1,
        enableTemporaryRollout: false,
        reason: "Scheduled end reached.",
        analysis:
          "Automatically stopped at the scheduled end date. No variation was shipped.",
      },
    });
    return { kind: "stopped" };
  }

  const verdict = await computeScheduledVerdict(
    context,
    experiment,
    tiebreakerMetricId,
    metricGroups,
  );
  logger.info(
    `Scheduled end reached; keeping experiment ${experiment.id} running (notify).`,
  );
  return {
    kind: "kept-running",
    recommendedVariationId: verdict?.winnerVariationId ?? null,
  };
}

// Raw schedule fields as they arrive from any write path; dates may be strings
// (API/controller payloads) or Dates (full-replace).
export type ScheduleUpdateInput = {
  startAt?: string | Date | null;
  stopAt?: string | Date | null;
  stopAfter?: ScheduleStopAfter | null;
  minRuntime?: ScheduleStopAfter | null;
  maxRuntime?: ScheduleStopAfter | null;
  endCondition?: ScheduledEndCondition | null;
  scheduledStopPlan?: ScheduledStopPlan | null;
};

// A powered end is judged by the experiment's power analysis and by mid-experiment power, which needs the health traffic query.
export async function assertPoweredEndPrerequisites(
  context: Context,
  experimentId: string | undefined,
  incoming: { endCondition?: { type: string } | null } | null | undefined,
): Promise<void> {
  if (incoming?.endCondition?.type !== "powered") return;
  if (!context.org.settings?.runHealthTrafficQuery) {
    throw new BadRequestError(
      'Ending an experiment when fully powered needs the health traffic query. Turn on "Run traffic query by default" in your experiment settings first.',
    );
  }
  const calculation = experimentId
    ? await context.models.powerCalculations.getByExperimentId(experimentId)
    : null;
  if (!calculation) {
    throw new BadRequestError(
      "Add a power analysis to this experiment before ending it when fully powered.",
    );
  }
}

type StoredSchedule = NonNullable<ExperimentInterface["statusUpdateSchedule"]>;
type StoredScheduledEnd = Pick<
  StoredSchedule,
  | "stopAt"
  | "stopAfter"
  | "endCondition"
  | "endConditionMetAt"
  | "minRuntime"
  | "maxRuntime"
>;

const sameOffset = (
  a: ScheduleStopAfter | null | undefined,
  b: ScheduleStopAfter | null | undefined,
) => !!a && !!b && a.value === b.value && a.unit === b.unit;

const describeOffset = (o: ScheduleStopAfter) =>
  pluralize(o.value, o.unit === "days" ? "day" : "hour");

// Every write path builds a schedule's end here, so its rules live in one place.
// A relative end resolves to a date once the experiment is running and stays relative for a draft.
export function buildScheduledEnd({
  incoming,
  stored,
  running,
  phaseStart,
  armer,
  now = new Date(),
}: {
  incoming: Pick<
    ScheduleUpdateInput,
    "stopAt" | "stopAfter" | "minRuntime" | "maxRuntime" | "endCondition"
  >;
  stored?: StoredScheduledEnd | null;
  running: boolean;
  phaseStart?: Date | string | null;
  armer?: { userId?: string; apiKey?: string };
  now?: Date;
}): {
  end: StoredScheduledEnd;
  stagedStop: { type: "stop"; date: Date } | null;
} {
  const base = phaseStart ? getValidDate(phaseStart) : now;
  const { stopAt, stopAfter, minRuntime, maxRuntime } = incoming;

  if (!incoming.endCondition) {
    if (minRuntime || maxRuntime) {
      throw new BadRequestError(
        "minRuntime and maxRuntime require an endCondition.",
      );
    }
    const resolved = resolveScheduledStop({
      stopAt,
      stopAfter,
      base,
      active: running,
      now,
    });
    return {
      end: {
        ...(resolved.stopAt ? { stopAt: resolved.stopAt } : {}),
        ...(resolved.stopAfter ? { stopAfter: resolved.stopAfter } : {}),
      },
      stagedStop: resolved.stagedStop,
    };
  }

  if (stopAt || stopAfter) {
    throw new BadRequestError(
      "With an endCondition, cap the experiment with maxRuntime instead of stopAt or stopAfter.",
    );
  }
  if (
    minRuntime &&
    maxRuntime &&
    resolveScheduleStopAfter(base, minRuntime) >
      resolveScheduleStopAfter(base, maxRuntime)
  ) {
    throw new BadRequestError("minRuntime must not be longer than maxRuntime.");
  }

  const resolved = resolveScheduledStop({
    stopAfter: maxRuntime,
    base,
    active: running,
    now,
  });
  if (
    maxRuntime &&
    resolved.stopAt &&
    resolved.stopAt <= now &&
    !sameOffset(maxRuntime, stored?.maxRuntime)
  ) {
    throw new BadRequestError(
      `This experiment has already run longer than a maxRuntime of ${describeOffset(maxRuntime)}. Choose a longer maximum, or stop the experiment manually.`,
    );
  }

  const endCondition = stampEndConditionArmer(incoming.endCondition, armer);
  const endConditionMetAt = carryEndConditionMetAt(stored, endCondition);
  return {
    end: {
      ...(resolved.stopAt ? { stopAt: resolved.stopAt } : {}),
      ...(endCondition ? { endCondition } : {}),
      ...(endConditionMetAt ? { endConditionMetAt } : {}),
      ...(minRuntime ? { minRuntime } : {}),
      ...(maxRuntime ? { maxRuntime } : {}),
    },
    stagedStop: endConditionMetAt ? null : resolved.stagedStop,
  };
}

// Builds the whole stored schedule and the stop to stage for it.
export function buildSchedule({
  incoming,
  experiment,
  armer,
}: {
  incoming: ScheduleUpdateInput;
  experiment: Pick<
    ExperimentInterface,
    "status" | "phases" | "statusUpdateSchedule" | "nextScheduledStatusUpdate"
  >;
  armer?: { userId?: string; apiKey?: string };
}): {
  statusUpdateSchedule: StoredSchedule | null;
  nextScheduledStatusUpdate: ExperimentInterface["nextScheduledStatusUpdate"];
} {
  const { end, stagedStop } = buildScheduledEnd({
    incoming,
    stored: experiment.statusUpdateSchedule,
    running: experiment.status === "running",
    phaseStart: experiment.phases[experiment.phases.length - 1]?.dateStarted,
    armer,
  });
  const startAt = incoming.startAt ? getValidDate(incoming.startAt) : null;
  const hasEnd = Object.keys(end).length > 0;
  return {
    statusUpdateSchedule:
      startAt || hasEnd
        ? {
            ...(startAt ? { startAt } : {}),
            ...end,
            // A stop plan only fires at a scheduled end
            ...(hasEnd && incoming.scheduledStopPlan
              ? { scheduledStopPlan: incoming.scheduledStopPlan }
              : {}),
          }
        : null,
    nextScheduledStatusUpdate: end.endConditionMetAt
      ? keepStagedEndConditionStop(experiment.nextScheduledStatusUpdate)
      : withScheduledBy(stagedStop, armer),
  };
}

// Shared schedule validation for every write path. Throws BadRequestError on
// hard errors; returns soft warnings from the stop-plan check. `existingSchedule`
// is the stored schedule (null on create) and drives the "changed" guards;
// `variations`/`goalMetrics` are the effective (post-update) values.
export function validateScheduleUpdate({
  context,
  experimentType,
  status,
  archived,
  phaseStart,
  existingSchedule,
  variations,
  goalMetrics,
  incoming,
}: {
  context: Context;
  experimentType: ExperimentType;
  status: ExperimentInterface["status"];
  archived: boolean;
  phaseStart?: Date | string | null;
  existingSchedule?: ExperimentInterface["statusUpdateSchedule"];
  variations: ExperimentInterface["variations"];
  goalMetrics: string[];
  incoming: ScheduleUpdateInput;
}): string[] {
  if (experimentType === "multi-armed-bandit") {
    throw new BadRequestError(
      "Scheduling is not supported for Bandit experiments.",
    );
  }
  if (archived || status === "stopped") {
    throw new BadRequestError(
      "Cannot change the schedule of a stopped or archived experiment.",
    );
  }

  const now = new Date();
  const running = status === "running";

  // A start can only be (re)scheduled into the future, but skip the check when
  // it's unchanged so end/plan edits don't trip on a now-past start.
  const startAtDate = incoming.startAt ? getValidDate(incoming.startAt) : null;
  if (startAtDate) {
    const existingStartAt = existingSchedule?.startAt ?? null;
    const startAtChanged =
      !existingStartAt ||
      getValidDate(existingStartAt).getTime() !== startAtDate.getTime();
    if (startAtChanged && startAtDate <= now) {
      throw new BadRequestError("startAt must be in the future.");
    }
  }

  const { end } = buildScheduledEnd({
    incoming,
    stored: existingSchedule,
    running,
    phaseStart,
    now,
  });
  const resolvedStopAt = incoming.endCondition ? null : (end.stopAt ?? null);

  if (resolvedStopAt && startAtDate && resolvedStopAt <= startAtDate) {
    throw new BadRequestError("stopAt must be after startAt.");
  }

  // A past stop is never staged. An absolute stopAt is rejected only when newly
  // set or changed, so unrelated edits that resubmit a passed end don't trip; a
  // relative stopAfter resolving into the past is always rejected.
  if (resolvedStopAt && resolvedStopAt <= now) {
    const existingStopAt = existingSchedule?.stopAt ?? null;
    const stopAtUnchanged =
      !!incoming.stopAt &&
      !!existingStopAt &&
      getValidDate(existingStopAt).getTime() === resolvedStopAt.getTime();
    if (!stopAtUnchanged) {
      throw new BadRequestError(
        incoming.stopAt
          ? "stopAt must be in the future. Choose a future end date, or stop the experiment manually."
          : `stopAfter of ${incoming.stopAfter?.value} ${incoming.stopAfter?.unit} resolves to ${resolvedStopAt.toISOString()}, which has already passed. Choose a longer duration or a future stopAt, or stop the experiment manually.`,
      );
    }
  }

  // Validate the plan against the end this request is setting, not the stored one.
  const warnings: string[] = [];
  if (incoming.scheduledStopPlan) {
    const hasScheduledEnd = Object.keys(end).length > 0;
    warnings.push(
      ...validateScheduledStopPlan(
        context,
        { variations, goalMetrics },
        incoming.scheduledStopPlan,
        hasScheduledEnd,
      ),
    );
  }
  return warnings;
}

// Validate the scheduled-stop plan against the experiment and the end this update
// is setting. Throws on hard config errors; returns soft warnings.
function validateScheduledStopPlan(
  context: Context,
  experiment: Pick<ExperimentInterface, "variations" | "goalMetrics">,
  plan: ScheduledStopPlan,
  hasScheduledEnd: boolean,
): string[] {
  const warnings: string[] = [];
  const mode = plan.mode;
  const hasEDF = canAutoShip(context);

  // Auto-ship needs the decision framework to pick a winner.
  if (mode === "auto-ship" && !hasEDF) {
    throw new BadRequestError(
      "Auto-ship requires the Decision Framework (Pro+ and enabled in org settings)",
    );
  }
  // Auto-ship requires a fallback to specify what to do when there's no winner.
  if (mode === "auto-ship" && !plan.fallback) {
    throw new BadRequestError('fallback is required when mode is "auto-ship".');
  }
  // force-ship/stop work without EDF, but no win/loss verdict is recorded.
  if ((mode === "force-ship" || mode === "stop") && !hasEDF) {
    warnings.push(
      `The Decision Framework isn't available, so no win/loss verdict will be recorded; the experiment will still ${
        mode === "force-ship"
          ? "roll out the selected variation"
          : "stop with no rollout"
      } at the end date.`,
    );
  }
  // Every mode except "notify" only acts at a scheduled end.
  if (mode !== "notify" && !hasScheduledEnd) {
    throw new BadRequestError(
      `You must set a scheduled end (stopAt, stopAfter or endCondition) to use ${mode}.`,
    );
  }
  // A valid variation must be set when force-shipping (top-level or auto-ship fallback).
  const requiresVariation =
    mode === "force-ship" ||
    (mode === "auto-ship" && plan.fallback === "force-ship");
  if (requiresVariation) {
    if (!plan.fallbackVariationId) {
      throw new BadRequestError(
        "fallbackVariationId is required when force-shipping a variation.",
      );
    }
    if (!experiment.variations.some((v) => v.id === plan.fallbackVariationId)) {
      throw new BadRequestError(
        "fallbackVariationId must match an experiment variation.",
      );
    }
  }
  // The tiebreaker feeds the EDF verdict for auto-ship, force-ship, and stop.
  if (
    mode !== "notify" &&
    plan.tiebreakerMetricId &&
    !(experiment.goalMetrics ?? []).includes(plan.tiebreakerMetricId)
  ) {
    throw new BadRequestError("tiebreakerMetricId must be a goal metric.");
  }
  return warnings;
}

/**
 * Normalize `statusUpdateSchedule` / `nextScheduledStatusUpdate` on an in-progress
 * Changeset:
 *  - Explicit null clears both the schedule and any staged start.
 *  - An unchanged schedule is no change: a staged start stays.
 *  - If `statusUpdateSchedule` is not in the payload but `status` is moving out
 *    of draft, clear any pending staged start so the agenda job won't fire it.
 */
export function normalizeStatusUpdateScheduleChanges(
  experiment: ExperimentInterface,
  changes: Changeset,
  by?: { userId?: string; apiKey?: string },
): void {
  if ("statusUpdateSchedule" in changes) {
    const incoming = changes.statusUpdateSchedule;
    if (incoming === null) {
      changes.statusUpdateSchedule = null;
      changes.nextScheduledStatusUpdate = null;
    } else {
      // Built from the stored status: a draft that is starting in this change resolves its end at the real start.
      const built = buildSchedule({
        incoming: incoming ?? {},
        experiment,
        armer: by,
      });
      if (
        isEqual(built.statusUpdateSchedule, experiment.statusUpdateSchedule)
      ) {
        delete changes.statusUpdateSchedule;
      } else {
        changes.statusUpdateSchedule = built.statusUpdateSchedule;
        changes.nextScheduledStatusUpdate = built.nextScheduledStatusUpdate;
      }
    }
  }
  if (
    !("statusUpdateSchedule" in changes) &&
    changes.status &&
    changes.status !== "draft" &&
    experiment.nextScheduledStatusUpdate
  ) {
    changes.nextScheduledStatusUpdate = null;
  }
}

// Full-replace of an experiment's schedule and scheduled-stop plan in a single
// write; the arguments are the complete desired state, so anything left
// undefined/null is cleared. Hard config errors throw; soft issues are warnings.
export async function setExperimentSchedule({
  context,
  experiment,
  startAt,
  stopAt,
  stopAfter,
  minRuntime,
  maxRuntime,
  endCondition,
  scheduledStopPlan,
}: {
  context: Context;
  experiment: ExperimentInterface;
  startAt?: string | Date | null;
  stopAt?: string | Date | null;
  stopAfter?: ScheduleStopAfter | null;
  minRuntime?: ScheduleStopAfter | null;
  maxRuntime?: ScheduleStopAfter | null;
  endCondition?: ScheduledEndCondition | null;
  scheduledStopPlan?: ScheduledStopPlan | null;
}): Promise<{ experiment: ExperimentInterface; warnings: string[] }> {
  const incoming = {
    startAt,
    stopAt,
    stopAfter,
    minRuntime,
    maxRuntime,
    endCondition,
    scheduledStopPlan,
  };
  const warnings = validateScheduleUpdate({
    context,
    experimentType: experiment.type ?? "standard",
    status: experiment.status,
    archived: !!experiment.archived,
    phaseStart: experiment.phases[experiment.phases.length - 1]?.dateStarted,
    existingSchedule: experiment.statusUpdateSchedule,
    variations: experiment.variations,
    goalMetrics: experiment.goalMetrics,
    incoming,
  });

  await assertPoweredEndPrerequisites(context, experiment.id, incoming);

  const changes: Partial<ExperimentInterface> = buildSchedule({
    incoming,
    experiment,
    armer: context.armer,
  });

  const updated = await updateExperiment({ context, experiment, changes });
  return { experiment: updated, warnings };
}
