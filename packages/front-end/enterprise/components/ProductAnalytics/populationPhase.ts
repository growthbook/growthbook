import { parseWarehouseDate } from "shared/dates";
import type {
  ExplorationDateRange,
  ExplorationPopulationPhase,
} from "shared/validators";

/** The experiment phase a population's members were exposed in. */
export type PopulationPhaseDates = {
  index: number;
  startDate: Date;
  /** Null while the phase is still running. */
  endDate: Date | null;
};

export function toPopulationPhaseDates(
  phase: ExplorationPopulationPhase,
): PopulationPhaseDates {
  return {
    index: phase.index,
    startDate: new Date(phase.startDate),
    endDate: phase.endDate ? new Date(phase.endDate) : null,
  };
}

export type PopulationPhaseMarker = {
  kind: "start" | "end";
  /** The start of the date bucket the phase starts or ends in. */
  time: number;
  label: string;
};

type DateWindow = { startDate: Date; endDate: Date };

function endOfUtcDay(date: Date): number {
  const end = new Date(date);
  end.setUTCHours(23, 59, 59, 999);
  return end.getTime();
}

function bucketTimeAt(bucketTimes: number[], time: number): number | null {
  const atOrBefore = bucketTimes.filter((t) => t <= time);
  return atOrBefore.length ? Math.max(...atOrBefore) : null;
}

/**
 * Where to mark a phase's start and end on a chart by date. A date outside the
 * chart's range gets no marker, and a running phase has no end.
 */
export function getPopulationPhaseMarkers({
  phase,
  bucketIsos,
  range,
}: {
  phase: PopulationPhaseDates;
  bucketIsos: readonly string[];
  range: DateWindow;
}): PopulationPhaseMarker[] {
  const bucketTimes = bucketIsos
    .map((iso) => parseWarehouseDate(iso).getTime())
    .filter((t) => Number.isFinite(t));
  const name = `Phase ${phase.index + 1}`;
  const dates: [PopulationPhaseMarker["kind"], Date | null][] = [
    ["start", phase.startDate],
    ["end", phase.endDate],
  ];

  const markers: PopulationPhaseMarker[] = [];
  for (const [kind, date] of dates) {
    if (!date) continue;
    const time = date.getTime();
    if (time < range.startDate.getTime() || time > range.endDate.getTime()) {
      continue;
    }
    const bucketTime = bucketTimeAt(bucketTimes, time);
    if (bucketTime === null) continue;
    markers.push({ kind, time: bucketTime, label: `${name} ${kind}` });
  }
  return markers;
}

/**
 * The date buckets after the one the phase ended in. Events after the phase
 * aren't counted, so a line ends there instead of dropping to 0.
 */
export function getBucketsAfterPhaseEnd(
  bucketIsos: readonly string[],
  phaseEnd: Date,
): string[] {
  const times = bucketIsos.map((iso) => parseWarehouseDate(iso).getTime());
  const endBucket = bucketTimeAt(
    times.filter((t) => Number.isFinite(t)),
    phaseEnd.getTime(),
  );
  // The phase ended before the first bucket, so none of them has its events.
  if (endBucket === null) return [...bucketIsos];
  return bucketIsos.filter((_, i) => times[i] > endBucket);
}

/** How a chart's date range sits against the phase its population comes from. */
export function comparePhaseToDateRange(
  phase: PopulationPhaseDates,
  range: DateWindow,
): {
  /** Activity between the phase's start and the range's is left out. */
  startsAfterPhaseStart: boolean;
  /** The range covers days after the phase ended, which aren't counted. */
  runsPastPhaseEnd: boolean;
} {
  return {
    startsAfterPhaseStart:
      range.startDate.getTime() > phase.startDate.getTime(),
    runsPastPhaseEnd:
      phase.endDate !== null &&
      range.endDate.getTime() > endOfUtcDay(phase.endDate),
  };
}

function toUtcYyyyMmDd(date: Date): string {
  return date.toISOString().slice(0, 10);
}

/** A custom date range covering the phase, up to today while it's running. */
export function getPhaseDateRange(
  phase: PopulationPhaseDates,
  now: Date = new Date(),
): ExplorationDateRange {
  return {
    predefined: "customDateRange",
    lookbackValue: null,
    lookbackUnit: null,
    startDate: toUtcYyyyMmDd(phase.startDate),
    endDate: toUtcYyyyMmDd(phase.endDate ?? now),
  };
}
