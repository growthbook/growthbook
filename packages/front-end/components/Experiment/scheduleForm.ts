import { addDays, format, startOfDay } from "date-fns";
import { resolveScheduleStopAfter } from "shared/dates";
import { pluralize } from "shared/util";
import type { ExperimentInterfaceStringDates } from "shared/types/experiment";

type Schedule = NonNullable<
  ExperimentInterfaceStringDates["statusUpdateSchedule"]
>;
type Unit = "days" | "hours";
export type RunTime = { value: number | null; unit: Unit };

export type EndMode =
  | "manual"
  | "after"
  | "on-date"
  | "sample-size"
  | "powered";

export type ScheduleEnd = {
  mode: EndMode;
  after: RunTime;
  sampleSize: number | null;
  minRuntime: RunTime;
  maxRuntime: RunTime;
};

// The "After a number of days" preset and the date picker open on the same end.
export const DEFAULT_END_AFTER_DAYS = 30;
export const SUGGESTED_MIN_RUN_DAYS = 14;
export const SUGGESTED_MAX_RUN_DAYS = 28;

export type PowerEstimate = {
  days: number;
  users: number | null;
};

const NO_RUN_TIME: RunTime = { value: null, unit: "days" };
const days = (value: number): RunTime => ({ value, unit: "days" });

export const isDataDrivenEnd = (mode: EndMode) =>
  mode === "sample-size" || mode === "powered";

const HOUR_MS = 60 * 60 * 1000;

// The cap a running experiment stores as a date, shown as time from the start of its phase.
function runTimeUntil(start: Date, end: Date): RunTime {
  const hours = Math.round((end.getTime() - start.getTime()) / HOUR_MS);
  return hours % 24 === 0 ? days(hours / 24) : { value: hours, unit: "hours" };
}

type Offset = { value: number; unit: Unit };

const toHours = ({ value, unit }: Offset) =>
  unit === "days" ? value * 24 : value;

const sameRunTime = (a: RunTime, b: RunTime) =>
  a.value === b.value && a.unit === b.unit;

export function getStoredScheduleEnd(
  schedule: Schedule | null | undefined,
  runStart: Date | null,
): ScheduleEnd {
  const condition = schedule?.endCondition;
  const stopAfter = schedule?.stopAfter;
  if (!condition) {
    return {
      mode: schedule?.stopAt ? "on-date" : stopAfter ? "after" : "manual",
      after: stopAfter ?? days(DEFAULT_END_AFTER_DAYS),
      sampleSize: null,
      minRuntime: days(SUGGESTED_MIN_RUN_DAYS),
      maxRuntime: days(SUGGESTED_MAX_RUN_DAYS),
    };
  }
  return {
    mode: condition.type,
    after: days(DEFAULT_END_AFTER_DAYS),
    sampleSize: condition.type === "sample-size" ? condition.units : null,
    minRuntime: schedule?.minRuntime ?? NO_RUN_TIME,
    maxRuntime:
      stopAfter ??
      (schedule?.stopAt && runStart
        ? runTimeUntil(runStart, new Date(schedule.stopAt))
        : NO_RUN_TIME),
  };
}

export function buildScheduleEnd({
  end,
  stopAt,
  stored,
  runStart,
}: {
  end: ScheduleEnd;
  stopAt: string;
  stored: Schedule | null | undefined;
  runStart: Date | null;
}): Pick<Schedule, "stopAt" | "stopAfter" | "endCondition" | "minRuntime"> {
  if (end.mode === "manual") return {};
  if (end.mode === "on-date") return stopAt ? { stopAt } : {};
  if (end.mode === "after") {
    return end.after.value !== null
      ? { stopAfter: { value: end.after.value, unit: end.after.unit } }
      : {};
  }
  if (end.mode === "sample-size" && end.sampleSize === null) return {};

  const { minRuntime, maxRuntime } = end;
  // An unchanged cap is sent as stored, so a date resolved at start doesn't move.
  const opened = getStoredScheduleEnd(stored, runStart).maxRuntime;
  const cap =
    stored?.endCondition && sameRunTime(maxRuntime, opened)
      ? stored.stopAt
        ? { stopAt: stored.stopAt }
        : stored.stopAfter
          ? { stopAfter: stored.stopAfter }
          : {}
      : maxRuntime.value !== null
        ? { stopAfter: { value: maxRuntime.value, unit: maxRuntime.unit } }
        : {};
  return {
    endCondition:
      end.mode === "sample-size" && end.sampleSize !== null
        ? { type: "sample-size", units: end.sampleSize }
        : { type: "powered" },
    ...(minRuntime.value !== null
      ? { minRuntime: { value: minRuntime.value, unit: minRuntime.unit } }
      : {}),
    ...cap,
  };
}

export function getScheduleEndError({
  end,
  runStart,
  now,
  stored,
}: {
  end: ScheduleEnd;
  runStart: Date | null;
  now: Date;
  stored: Schedule | null | undefined;
}): string | null {
  if (end.mode === "after") {
    if (end.after.value === null) {
      return `Enter a number of ${end.after.unit}`;
    }
    if (
      runStart &&
      resolveScheduleStopAfter(runStart, {
        ...end.after,
        value: end.after.value,
      }) <= now
    ) {
      return "This duration from the phase start has already elapsed — choose a longer duration or a future end date, or stop the experiment manually";
    }
    return null;
  }
  if (!isDataDrivenEnd(end.mode)) return null;
  if (end.mode === "sample-size" && end.sampleSize === null) {
    return "Enter a sample size";
  }
  const { minRuntime: min, maxRuntime: max } = end;
  if (
    min.value !== null &&
    max.value !== null &&
    toHours({ ...min, value: min.value }) >
      toHours({ ...max, value: max.value })
  ) {
    return "Min run time can't be longer than max run time";
  }
  const maxChanged = !sameRunTime(
    max,
    getStoredScheduleEnd(stored, runStart).maxRuntime,
  );
  if (
    runStart &&
    maxChanged &&
    max.value !== null &&
    resolveScheduleStopAfter(runStart, { ...max, value: max.value }) <= now
  ) {
    return "This max run time has already passed — choose a longer one, or stop the experiment manually";
  }
  return null;
}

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
  base: Date;
  unitsPerDay?: number | null;
}): { end?: string; max?: string } {
  const notes: { end?: string; max?: string } = {};
  const maxDays =
    end.maxRuntime.value === null
      ? null
      : toHours({ ...end.maxRuntime, value: end.maxRuntime.value }) / 24;
  if (
    end.mode === "sample-size" &&
    end.sampleSize !== null &&
    maxDays !== null &&
    unitsPerDay !== null &&
    end.sampleSize > unitsPerDay * maxDays
  ) {
    notes.max = `Not expected to reach ${end.sampleSize.toLocaleString()} units by ${end.maxRuntime.unit === "hours" ? "hour" : "day"} ${end.maxRuntime.value}.`;
  }
  if (!estimate) return notes;

  const beforeFullPower = `Ends before full power, estimated at about ${pluralize(estimate.days, "day")}.`;
  if (end.mode === "after" && end.after.value !== null) {
    const days =
      end.after.unit === "days" ? end.after.value : end.after.value / 24;
    if (days < estimate.days) notes.end = beforeFullPower;
  }
  if (end.mode === "on-date" && stopAt) {
    const estimated = addDays(base, estimate.days);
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
  if (end.mode === "powered" && maxDays !== null && maxDays < estimate.days) {
    notes.max = beforeFullPower;
  }
  return notes;
}
