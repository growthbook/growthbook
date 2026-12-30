import { differenceInCalendarDays } from "date-fns";
import { hoursBetween, resolveScheduleStopAfter } from "shared/dates";
import {
  ExperimentAnalysisSummary,
  ScheduledEndCondition,
  ScheduleStopAfter,
} from "shared/validators";
import { ExperimentSnapshotTraffic } from "shared/types/experiment-snapshot";
import { getAverageExposureOverLastNDays } from "./power";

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

const daysUntil = (date: Date, now: Date) =>
  Math.max(0, Math.ceil(hoursBetween(now, date) / 24));

export type ScheduledEndStatus = {
  type: ScheduledEndCondition["type"];
  target: number;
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

  const target = endCondition.units;
  const collected = measurement?.collected ?? null;
  const estimatedDaysRemaining =
    measurement && collected !== null
      ? estimateDaysToUnits({
          target,
          collected,
          dailyExposure: measurement.dailyExposure,
        })
      : null;
  const unreachable =
    collected !== null &&
    collected < target &&
    measurement?.dailyExposure === 0;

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
