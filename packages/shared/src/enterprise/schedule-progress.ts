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

export type ScheduleProgress = ExperimentAnalysisSummaryScheduleProgress & {
  minRuntimeDaysRemaining: number | null;
};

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
  additionalDaysNeeded: number | undefined;
  targetMDEs?: Record<string, number>;
  now?: Date;
}): ScheduleProgress | null {
  if (!endCondition) return null;

  const minRuntimeEnd =
    minRuntime && phaseStart
      ? new Date(phaseStart.getTime() + offsetMs(minRuntime))
      : null;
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
