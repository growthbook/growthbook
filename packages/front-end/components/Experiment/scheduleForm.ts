import { addDays, addHours, format, startOfDay } from "date-fns";
import { pluralize } from "shared/util";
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
  minDays: number | null;
  maxDays: number | null;
};

// The "After a number of days" preset and the date picker open on the same end.
export const DEFAULT_END_AFTER_DAYS = 30;
export const SUGGESTED_MIN_RUN_DAYS = 14;
export const SUGGESTED_MAX_RUN_DAYS = 28;

export type PowerEstimate = {
  days: number;
  users: number | null;
};

export const isDataDrivenEnd = (mode: EndMode) =>
  mode === "sample-size" || mode === "powered";

const offsetDays = (offset: Offset) =>
  offset.unit === "days" ? offset.value : Math.ceil(offset.value / 24);

const resolveOffset = (base: Date, offset: Offset) =>
  offset.unit === "days"
    ? addDays(base, offset.value)
    : addHours(base, offset.value);

export function getStoredScheduleEnd(
  schedule: Schedule | null | undefined,
): ScheduleEnd {
  const condition = schedule?.endCondition;
  const stopAfter = schedule?.stopAfter;
  if (!condition) {
    return {
      mode: schedule?.stopAt ? "on-date" : stopAfter ? "after" : "manual",
      after: {
        value: stopAfter ? stopAfter.value : DEFAULT_END_AFTER_DAYS,
        unit: stopAfter ? stopAfter.unit : "days",
      },
      sampleSize: null,
      minDays: SUGGESTED_MIN_RUN_DAYS,
      maxDays: SUGGESTED_MAX_RUN_DAYS,
    };
  }
  return {
    mode: condition.type,
    after: { value: DEFAULT_END_AFTER_DAYS, unit: "days" },
    sampleSize: condition.type === "sample-size" ? condition.units : null,
    minDays: schedule?.minRuntime ? offsetDays(schedule.minRuntime) : null,
    maxDays: schedule?.maxRuntime ? offsetDays(schedule.maxRuntime) : null,
  };
}

// A run time the user did not change keeps its stored unit, which the API may have set in hours.
const toRuntime = (days: number | null, stored: Offset | null | undefined) =>
  days === null
    ? undefined
    : stored && offsetDays(stored) === days
      ? stored
      : { value: days, unit: "days" as const };

export function buildScheduleEnd({
  end,
  stopAt,
  stored,
}: {
  end: ScheduleEnd;
  stopAt: string;
  stored: Schedule | null | undefined;
}): Pick<
  Schedule,
  "stopAt" | "stopAfter" | "endCondition" | "minRuntime" | "maxRuntime"
> {
  if (end.mode === "manual") return {};
  if (end.mode === "on-date") return stopAt ? { stopAt } : {};
  if (end.mode === "after") {
    return end.after.value !== null
      ? { stopAfter: { value: end.after.value, unit: end.after.unit } }
      : {};
  }
  if (end.mode === "sample-size" && end.sampleSize === null) return {};

  const minRuntime = toRuntime(end.minDays, stored?.minRuntime);
  const maxRuntime = toRuntime(end.maxDays, stored?.maxRuntime);
  return {
    endCondition:
      end.mode === "sample-size" && end.sampleSize !== null
        ? { type: "sample-size", units: end.sampleSize }
        : { type: "powered" },
    ...(minRuntime ? { minRuntime } : {}),
    ...(maxRuntime ? { maxRuntime } : {}),
  };
}

export function getScheduleEndError({
  end,
  runStart,
  now,
}: {
  end: ScheduleEnd;
  runStart: Date | null;
  now: Date;
}): string | null {
  if (end.mode === "after") {
    if (end.after.value === null) {
      return `Enter a number of ${end.after.unit}`;
    }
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

export function getEstimatedEndDate(
  estimate: PowerEstimate | null,
  base: Date,
): Date | null {
  return estimate ? addDays(base, estimate.days) : null;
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
  if (
    end.mode === "powered" &&
    end.maxDays !== null &&
    end.maxDays < estimate.days
  ) {
    notes.max = beforeFullPower;
  }
  return notes;
}
