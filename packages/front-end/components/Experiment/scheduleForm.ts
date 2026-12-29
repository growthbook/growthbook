import { addDays, addHours, format, startOfDay } from "date-fns";
import type { ExperimentInterfaceStringDates } from "shared/types/experiment";

type Schedule = NonNullable<
  ExperimentInterfaceStringDates["statusUpdateSchedule"]
>;
type Offset = { value: number; unit: "days" | "hours" };

export type EndMode =
  | "manual"
  | "after"
  | "on-date"
  | "sample-size"
  | "powered";

export type ScheduleEnd = {
  mode: EndMode;
  after: { value: number | null; unit: "days" | "hours" };
  sampleSize: number | null;
  // Whole days from the start of the run; null leaves the limit off.
  minDays: number | null;
  maxDays: number | null;
};

// What the power analysis estimates the experiment needs, from its start.
export type PowerEstimate = {
  days: number;
  users: number | null;
};

export const SUGGESTED_MIN_RUN_DAYS = 14;
export const SUGGESTED_MAX_RUN_DAYS = 28;

export const isDataDrivenEnd = (mode: EndMode) =>
  mode === "sample-size" || mode === "powered";

const offsetDays = (offset: Offset) =>
  offset.unit === "days" ? offset.value : Math.ceil(offset.value / 24);

const resolveOffset = (base: Date, offset: Offset) =>
  offset.unit === "days"
    ? addDays(base, offset.value)
    : addHours(base, offset.value);

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * The End fields as a stored schedule fills them. `capBase` is where a max
 * run time counts from: the running phase's start, else the planned start.
 */
export function getStoredScheduleEnd(
  schedule: Schedule | null | undefined,
  capBase: Date,
): ScheduleEnd {
  const condition = schedule?.endCondition;
  const stopAfter = schedule?.stopAfter;
  const after = {
    value: !condition && stopAfter ? stopAfter.value : null,
    unit: (!condition && stopAfter ? stopAfter.unit : "days") as Offset["unit"],
  };
  if (!condition) {
    return {
      mode: schedule?.stopAt ? "on-date" : stopAfter ? "after" : "manual",
      after,
      sampleSize: null,
      minDays: SUGGESTED_MIN_RUN_DAYS,
      maxDays: SUGGESTED_MAX_RUN_DAYS,
    };
  }
  // Once running, the cap is stored as the date its offset resolved to.
  const maxDays = stopAfter
    ? offsetDays(stopAfter)
    : schedule?.stopAt
      ? Math.max(
          1,
          Math.round(
            (new Date(schedule.stopAt).getTime() - capBase.getTime()) / DAY_MS,
          ),
        )
      : null;
  return {
    mode: condition.type,
    after,
    sampleSize: condition.type === "sample-size" ? condition.units : null,
    minDays: schedule?.minRuntime ? offsetDays(schedule.minRuntime) : null,
    maxDays,
  };
}

/**
 * The end a save sends. Only what the chosen option uses persists, so a stale
 * value can't resurface when the user later switches options. A min or max
 * run time left as it opened is sent back as stored: a stored one need not be
 * a whole number of days.
 */
export function buildScheduleEnd({
  end,
  stopAt,
  stored,
  storedEnd,
}: {
  end: ScheduleEnd;
  // The "On a specific date" field.
  stopAt: string;
  stored: Schedule | null | undefined;
  storedEnd: ScheduleEnd;
}): Pick<Schedule, "stopAt" | "stopAfter" | "endCondition" | "minRuntime"> {
  if (end.mode === "manual") return {};
  if (end.mode === "on-date") return stopAt ? { stopAt } : {};
  if (end.mode === "after") {
    return end.after.value !== null
      ? { stopAfter: { value: end.after.value, unit: end.after.unit } }
      : {};
  }
  if (end.mode === "sample-size" && end.sampleSize === null) return {};

  const wasDataDriven = isDataDrivenEnd(storedEnd.mode);
  const minRuntime =
    end.minDays === null
      ? undefined
      : wasDataDriven && end.minDays === storedEnd.minDays && stored?.minRuntime
        ? stored.minRuntime
        : { value: end.minDays, unit: "days" as const };
  const keepCap = wasDataDriven && end.maxDays === storedEnd.maxDays;
  const cap =
    end.maxDays === null
      ? {}
      : keepCap && stored?.stopAt
        ? { stopAt: stored.stopAt }
        : keepCap && stored?.stopAfter
          ? { stopAfter: stored.stopAfter }
          : { stopAfter: { value: end.maxDays, unit: "days" as const } };
  return {
    endCondition:
      end.mode === "sample-size" && end.sampleSize !== null
        ? { type: "sample-size", units: end.sampleSize }
        : { type: "powered" },
    ...(minRuntime ? { minRuntime } : {}),
    ...cap,
  };
}

/** Why the End fields can't be saved as they are; null when they can. */
export function getScheduleEndError({
  end,
  runStart,
  now,
}: {
  end: ScheduleEnd;
  // Start of the running phase; null before the experiment starts.
  runStart: Date | null;
  now: Date;
}): string | null {
  if (end.mode === "after") {
    if (end.after.value === null) {
      return `Enter a number of ${end.after.unit}`;
    }
    // A duration counts from the phase start, so it can already be over.
    if (
      runStart &&
      resolveOffset(runStart, { ...end.after, value: end.after.value }) <= now
    ) {
      return "This duration from the phase start has already elapsed — choose a longer duration or a future end date, or stop the experiment manually";
    }
    return null;
  }
  if (!isDataDrivenEnd(end.mode)) return null;
  if (end.mode === "sample-size" && end.sampleSize === null) {
    return "Enter a sample size";
  }
  if (
    end.minDays !== null &&
    end.maxDays !== null &&
    end.minDays > end.maxDays
  ) {
    return "Min run time can't be longer than max run time";
  }
  if (
    runStart &&
    end.maxDays !== null &&
    addDays(runStart, end.maxDays) <= now
  ) {
    return "This max run time has already passed — choose a longer one, or stop the experiment manually";
  }
  return null;
}

/** What the power analysis would put in an End field; null without one. */
export function getEstimatedEndDate(
  estimate: PowerEstimate | null,
  base: Date,
): Date | null {
  return estimate ? addDays(base, estimate.days) : null;
}

const dayCount = (days: number) => `${days} ${days === 1 ? "day" : "days"}`;

/**
 * Where the End fields differ from what the power analysis estimates: `end`
 * belongs under the End field, `max` beside the max run time. Informational;
 * neither blocks a save.
 */
export function getScheduleEndNotes({
  end,
  stopAt,
  estimate,
  base,
  unitsPerDay = null,
}: {
  end: ScheduleEnd;
  stopAt: string;
  estimate: PowerEstimate | null;
  // Where the estimate counts from: the phase start or the planned start.
  base: Date;
  // The traffic the power analysis expects; null when it isn't known.
  unitsPerDay?: number | null;
}): { end?: string; max?: string } {
  const notes: { end?: string; max?: string } = {};
  if (
    end.mode === "sample-size" &&
    end.sampleSize !== null &&
    end.maxDays !== null &&
    unitsPerDay !== null &&
    end.sampleSize > unitsPerDay * end.maxDays
  ) {
    notes.max = `Not expected to reach ${end.sampleSize.toLocaleString()} units by day ${end.maxDays}.`;
  }
  if (!estimate) return notes;

  const beforeFullPower = `Ends before full power, estimated at about ${dayCount(estimate.days)}.`;
  if (end.mode === "after" && end.after.value !== null) {
    const days =
      end.after.unit === "days" ? end.after.value : end.after.value / 24;
    if (days < estimate.days) notes.end = beforeFullPower;
  }
  if (end.mode === "on-date" && stopAt) {
    const estimated = addDays(base, estimate.days);
    // By the day: the estimate has no time of day worth comparing.
    if (startOfDay(new Date(stopAt)) < startOfDay(estimated)) {
      notes.end = `Ends before full power, estimated around ${format(estimated, "MMM d")}.`;
    }
  }
  if (
    end.mode === "sample-size" &&
    end.sampleSize !== null &&
    estimate.users !== null &&
    end.sampleSize < estimate.users
  ) {
    notes.end = `Below the ${estimate.users.toLocaleString()} units the power analysis estimates.`;
  }
  if (
    end.mode === "powered" &&
    end.maxDays !== null &&
    end.maxDays < estimate.days
  ) {
    notes.max = beforeFullPower;
  }
  return notes;
}
