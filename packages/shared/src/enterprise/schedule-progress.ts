import { hoursBetween } from "shared/dates";
import { ScheduledEndCondition, ScheduleStopAfter } from "shared/validators";
import { ExperimentSnapshotTraffic } from "shared/types/experiment-snapshot";
import { getAverageExposureOverLastNDays } from "./power";

export const SCHEDULE_PROGRESS_EXPOSURE_DAYS = 7;

export interface ScheduleProgress {
  type: ScheduledEndCondition["type"];
  /** Units for `sample-size`; null for `powered`. */
  target: number | null;
  collected: number | null;
  /** Days until the condition is met at current traffic; null when unknown. */
  estimatedDaysRemaining: number | null;
  /** The condition cannot be met at current traffic (estimate is infinite). */
  unreachable: boolean;
  met: boolean;
  minRuntimeMet: boolean;
  /** Days until the scheduled stop; null without one. */
  daysToMax: number | null;
  /** The estimate runs past the scheduled stop. */
  exceedsMax: boolean;
  /** `powered` only: the target MDE each goal metric was evaluated against. */
  targetMDEs?: Record<string, number>;
}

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

  const minRuntimeMet =
    !minRuntime ||
    (!!phaseStart &&
      now.getTime() >= phaseStart.getTime() + offsetMs(minRuntime));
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
    daysToMax,
    exceedsMax,
    ...(endCondition.type === "powered" && targetMDEs ? { targetMDEs } : {}),
  };
}

// Only a met condition past its minimum may stop the experiment.
export const scheduleProgressShouldStop = (p: ScheduleProgress | null) =>
  !!p && p.met && p.minRuntimeMet;
