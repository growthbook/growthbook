import { hoursBetween } from "shared/dates";
import {
  ExperimentAnalysisSummaryScheduleProgress,
  ScheduledEndCondition,
  ScheduleStopAfter,
} from "shared/validators";
import { ExperimentSnapshotTraffic } from "shared/types/experiment-snapshot";
import type { MetricGroupInterface } from "shared/types/metric-groups";
import { expandMetricGroups } from "../experiments/experiments";
import { getLatestPhaseVariations } from "../experiments/variations";
import {
  getAverageExposureOverLastNDays,
  MidExperimentPowerCalculationResult,
} from "./power";

export const SCHEDULE_PROGRESS_EXPOSURE_DAYS = 7;

/**
 * The progress as computed. The same shape the experiment summary persists,
 * with the one field summaries written before it existed may lack always
 * present here.
 */
export type ScheduleProgress = ExperimentAnalysisSummaryScheduleProgress & {
  /** Days until the minimum runtime is over; 0 once it is, null without one. */
  minRuntimeDaysRemaining: number | null;
};

// An errored traffic query carries no usable counts.
export const getDailyExposure = (
  traffic: ExperimentSnapshotTraffic | undefined,
  now: Date,
): number =>
  traffic && !traffic.error
    ? getAverageExposureOverLastNDays(
        traffic,
        SCHEDULE_PROGRESS_EXPOSURE_DAYS,
        now,
      )
    : 0;

export function estimateDaysToUnits({
  target,
  collected,
  dailyExposure,
}: {
  target: number;
  collected: number;
  dailyExposure: number;
}): number | null {
  if (collected >= target) return 0;
  if (dailyExposure <= 0) return null;
  return Math.ceil((target - collected) / dailyExposure);
}

const offsetMs = (o: ScheduleStopAfter) =>
  o.value * (o.unit === "days" ? 24 : 1) * 60 * 60 * 1000;

/**
 * Days until every goal metric is powered on every variation, for a
 * `powered` end condition. The headline `additionalDaysNeeded` is meant for
 * the status pill: it reads the best-powered variation and tolerates a share
 * of failed metric × variation calculations. A rule that stops the
 * experiment may do neither, so any goal metric without a usable result on
 * any variation makes the estimate unknown.
 */
export function getPoweredDaysNeeded(
  power: MidExperimentPowerCalculationResult | undefined,
  goalMetricIds: string[],
  variationCount: number,
): number | undefined {
  if (!power || power.type !== "success") return undefined;
  const results = new Map(
    power.metricVariationPowerResults.map((r) => [
      `${r.metricId}:${r.variation}`,
      r,
    ]),
  );
  let daysNeeded = 0;
  for (const metricId of goalMetricIds) {
    for (let variation = 1; variation < variationCount; variation++) {
      const result = results.get(`${metricId}:${variation}`);
      if (
        !result ||
        result.errorMessage ||
        result.additionalDaysNeeded === undefined
      ) {
        return undefined;
      }
      daysNeeded = Math.max(daysNeeded, result.additionalDaysNeeded);
    }
  }
  return daysNeeded;
}

// Rounded up like the status pill's countdown so a partial final day never
// reads as 0.
const daysUntil = (date: Date, now: Date) =>
  Math.max(0, Math.ceil(hoursBetween(now, date) / 24));

export function getScheduleProgress({
  endCondition,
  minRuntime,
  stopAt,
  phaseStart,
  unitsCollected,
  dailyExposure,
  additionalDaysNeeded,
  targetMDEs,
  now = new Date(),
}: {
  endCondition: ScheduledEndCondition | null | undefined;
  minRuntime?: ScheduleStopAfter | null;
  stopAt?: Date | null;
  phaseStart: Date | null;
  unitsCollected: number | null;
  dailyExposure: number;
  /** Mid-experiment power's estimate; undefined when it did not run. */
  additionalDaysNeeded: number | undefined;
  targetMDEs?: Record<string, number>;
  now?: Date;
}): ScheduleProgress | null {
  if (!endCondition) return null;

  const minRuntimeEnd =
    minRuntime && phaseStart
      ? new Date(phaseStart.getTime() + offsetMs(minRuntime))
      : null;
  // No phase start means the floor cannot be placed, and so is not over.
  const minRuntimeMet =
    !minRuntime || (!!minRuntimeEnd && now >= minRuntimeEnd);
  const minRuntimeDaysRemaining = minRuntime
    ? minRuntimeEnd
      ? daysUntil(minRuntimeEnd, now)
      : null
    : null;
  const daysToMax = stopAt ? daysUntil(stopAt, now) : null;

  let target: number | null = null;
  let collected: number | null = null;
  let estimate: number | null = null;
  let unreachable = false;
  let met = false;

  if (endCondition.type === "sample-size") {
    target = endCondition.units;
    collected = unitsCollected;
    if (collected !== null) {
      estimate = estimateDaysToUnits({
        target,
        collected,
        dailyExposure,
      });
      met = estimate === 0;
    }
  } else if (additionalDaysNeeded !== undefined) {
    if (Number.isFinite(additionalDaysNeeded)) {
      estimate = Math.max(0, Math.ceil(additionalDaysNeeded));
      met = estimate === 0;
    } else {
      unreachable = true;
    }
  }

  const exceedsMax =
    daysToMax !== null &&
    (unreachable || (estimate !== null && estimate > daysToMax));

  return {
    type: endCondition.type,
    target,
    collected,
    estimatedDaysRemaining: estimate,
    unreachable,
    met,
    minRuntimeMet,
    minRuntimeDaysRemaining,
    daysToMax,
    exceedsMax,
    ...(endCondition.type === "powered" && targetMDEs ? { targetMDEs } : {}),
  };
}

// Only a met condition past its minimum may stop the experiment.
/**
 * Whether a stored progress record belongs to this end condition. The record
 * lives in the analysis summary and is only rewritten on a results refresh,
 * so after the schedule is edited it describes the previous condition until
 * then; a countdown or a stop must not use it meanwhile.
 */
export function scheduleProgressMatches(
  progress: Pick<ScheduleProgress, "type" | "target"> | null | undefined,
  endCondition: ScheduledEndCondition | null | undefined,
): boolean {
  if (!progress || !endCondition) return false;
  if (progress.type !== endCondition.type) return false;
  return (
    endCondition.type !== "sample-size" ||
    progress.target === endCondition.units
  );
}

/**
 * Whether the snapshot a schedule estimate came from counts the experiment
 * as it is now. The counts are collected from the latest phase's start, so a
 * phase start edited in place (same phase, earlier or later date) leaves the
 * snapshot's units and traffic describing a window the experiment no longer
 * has. Compared as the snapshot stores it (`getSnapshotSettings`): the
 * phase's `dateStarted`.
 */
export function snapshotMatchesExperimentWindow(
  experiment: { phases: { dateStarted?: Date | string | null }[] },
  snapshot: { settings: { startDate: Date | string } },
): boolean {
  const phaseStart =
    experiment.phases[experiment.phases.length - 1]?.dateStarted;
  if (!phaseStart) return false;
  return (
    new Date(phaseStart).getTime() ===
    new Date(snapshot.settings.startDate).getTime()
  );
}

/**
 * Whether the snapshot a `powered` estimate came from still describes the
 * experiment's plan: the same goal metrics and variations, and the target
 * MDE the experiment sets for each goal metric. Compared the way the snapshot
 * stores them (`getSnapshotSettings`): goal metrics with metric groups
 * expanded, variations by the latest phase's keys. Only what the experiment
 * itself controls is compared; a target changed on the metric definition is
 * picked up by the next refresh.
 */
export function snapshotMatchesExperimentPlan(
  experiment: Parameters<typeof getLatestPhaseVariations>[0] & {
    goalMetrics: string[];
    decisionFrameworkSettings?: {
      decisionFrameworkMetricOverrides?: { id: string; targetMDE?: number }[];
    };
  },
  snapshot: {
    settings: {
      goalMetrics: string[];
      variations: { id: string }[];
      metricSettings: {
        id: string;
        computedSettings?: { targetMDE?: number };
      }[];
    };
  },
  metricGroups: MetricGroupInterface[],
): boolean {
  const sameSet = (a: string[], b: string[]) =>
    a.length === b.length && a.every((id) => b.includes(id));
  const goalMetrics = expandMetricGroups(experiment.goalMetrics, metricGroups);
  if (!sameSet(goalMetrics, snapshot.settings.goalMetrics)) {
    return false;
  }
  const variationKeys = getLatestPhaseVariations(experiment).map(
    (v, i) => v.key || i + "",
  );
  if (
    !sameSet(
      variationKeys,
      snapshot.settings.variations.map((v) => v.id),
    )
  ) {
    return false;
  }
  const overrides =
    experiment.decisionFrameworkSettings?.decisionFrameworkMetricOverrides ??
    [];
  return goalMetrics.every((metricId) => {
    const override = overrides.find((o) => o.id === metricId);
    if (override?.targetMDE === undefined) return true;
    const evaluated = snapshot.settings.metricSettings.find(
      (m) => m.id === metricId,
    )?.computedSettings?.targetMDE;
    return evaluated !== undefined && evaluated === override.targetMDE;
  });
}

export const scheduleProgressShouldStop = (
  p: Pick<ScheduleProgress, "met" | "minRuntimeMet"> | null,
) => !!p && p.met && p.minRuntimeMet;
