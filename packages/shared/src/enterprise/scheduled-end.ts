import { differenceInCalendarDays } from "date-fns";
import { hoursBetween, resolveScheduleStopAfter } from "shared/dates";
import {
  ExperimentAnalysisSummary,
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

export const SCHEDULED_END_EXPOSURE_DAYS = 7;

// Averaged over the days the phase has fully run: its first day is partial, and a week it has not had would dilute the rate.
export function getDailyExposure(
  traffic: ExperimentSnapshotTraffic | undefined,
  phaseStart: Date | string | null | undefined,
  now: Date,
): number | null {
  if (!traffic || traffic.error || !phaseStart) return null;
  if (!traffic.dimension?.["dim_exposure_date"]) return null;
  const fullDays = Math.min(
    SCHEDULED_END_EXPOSURE_DAYS,
    differenceInCalendarDays(now, new Date(phaseStart)) - 1,
  );
  return fullDays < 1
    ? null
    : getAverageExposureOverLastNDays(traffic, fullDays, now);
}

export function estimateDaysToUnits({
  target,
  collected,
  dailyExposure,
}: {
  target: number;
  collected: number;
  dailyExposure: number | null;
}): number | null {
  if (collected >= target) return 0;
  if (dailyExposure === null || dailyExposure <= 0) return null;
  return Math.ceil((target - collected) / dailyExposure);
}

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

export type ScheduledEndStatus = {
  type: ScheduledEndCondition["type"];
  // Units to collect; null for a powered end
  target: number | null;
  // Null until results for the current phase have been measured
  collected: number | null;
  estimatedDaysRemaining: number | null;
  unreachable: boolean;
  met: boolean;
  minRuntimeMet: boolean;
  minRuntimeDaysRemaining: number | null;
  daysToMax: number | null;
  exceedsMax: boolean;
};

type ScheduledEndExperiment = {
  statusUpdateSchedule?: {
    endCondition?: ScheduledEndCondition | null;
    minRuntime?: ScheduleStopAfter | null;
    stopAt?: Date | string | null;
  } | null;
  decisionFrameworkSettings?: {
    decisionFrameworkMetricOverrides?: { id: string; targetMDE?: number }[];
  } | null;
  phases: { dateStarted?: Date | string | null }[];
  analysisSummary?: Pick<
    ExperimentAnalysisSummary,
    "scheduledEndMeasurement"
  > | null;
};

export function getScheduledEndStatus(
  experiment: ScheduledEndExperiment,
  now: Date = new Date(),
): ScheduledEndStatus | null {
  const schedule = experiment.statusUpdateSchedule;
  const endCondition = schedule?.endCondition;
  if (!schedule || !endCondition) return null;

  const phaseIndex = experiment.phases.length - 1;
  const phaseStart = experiment.phases[phaseIndex]?.dateStarted;
  const stored = experiment.analysisSummary?.scheduledEndMeasurement;
  const measurement = stored?.phase === phaseIndex ? stored : null;

  const minRuntimeEnd =
    schedule.minRuntime && phaseStart
      ? resolveScheduleStopAfter(new Date(phaseStart), schedule.minRuntime)
      : null;
  const daysToMax = schedule.stopAt
    ? daysUntil(new Date(schedule.stopAt), now)
    : null;

  let target: number | null = null;
  let collected: number | null = null;
  let estimatedDaysRemaining: number | null = null;
  let unreachable = false;
  if (endCondition.type === "sample-size") {
    target = endCondition.units;
    collected = measurement?.collected ?? null;
    if (measurement && collected !== null) {
      estimatedDaysRemaining = estimateDaysToUnits({
        target,
        collected,
        dailyExposure: measurement.dailyExposure,
      });
      unreachable = collected < target && measurement.dailyExposure === 0;
    }
  } else if (
    measurement &&
    measuredTargetMDEsAreCurrent(measurement.targetMDEs, experiment)
  ) {
    unreachable = measurement.daysToPower === null;
    if (typeof measurement.daysToPower === "number") {
      estimatedDaysRemaining = Math.max(0, Math.ceil(measurement.daysToPower));
    }
  }

  return {
    type: endCondition.type,
    target,
    collected,
    estimatedDaysRemaining,
    unreachable,
    met: estimatedDaysRemaining === 0,
    minRuntimeMet:
      !schedule.minRuntime || (!!minRuntimeEnd && now >= minRuntimeEnd),
    minRuntimeDaysRemaining: minRuntimeEnd
      ? daysUntil(minRuntimeEnd, now)
      : null,
    daysToMax,
    exceedsMax:
      daysToMax !== null &&
      (unreachable ||
        (estimatedDaysRemaining !== null &&
          estimatedDaysRemaining > daysToMax)),
  };
}

// A target MDE changed since the results were measured makes that power estimate stale.
function measuredTargetMDEsAreCurrent(
  measured: Record<string, number> | undefined,
  experiment: ScheduledEndExperiment,
): boolean {
  const overrides =
    experiment.decisionFrameworkSettings?.decisionFrameworkMetricOverrides ??
    [];
  return overrides.every(
    (o) =>
      o.targetMDE === undefined ||
      measured?.[o.id] === undefined ||
      measured[o.id] === o.targetMDE,
  );
}

export const scheduledEndShouldStop = (status: ScheduledEndStatus | null) =>
  !!status && status.met && status.minRuntimeMet;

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
