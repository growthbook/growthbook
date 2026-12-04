import { format } from "date-fns";
import type { NumberValue, ScaleTime } from "d3-scale";

// Room for one date label, so they never run into each other.
const TICK_SPACING = 90;
const MINUTE_MS = 60 * 1000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;
const MONTH_MS = 28 * DAY_MS;

// As many dates as fit the width (each point's own, when there are that few),
// formatted as finely as their spacing needs.
export function dateAxisTicks(
  scale: ScaleTime<number, number>,
  width: number,
  points: Date[] = [],
): { ticks: Date[]; format: (d: Date | NumberValue) => string } {
  const count = Math.max(2, Math.floor(width / TICK_SPACING));
  const ticks =
    points.length && points.length <= count ? points : scale.ticks(count);
  const step =
    ticks.length > 1 ? ticks[1].getTime() - ticks[0].getTime() : DAY_MS;
  const pattern =
    step >= MONTH_MS
      ? "MMM yyyy"
      : step >= DAY_MS
        ? "MMM d"
        : step >= HOUR_MS
          ? "MMM d, h a"
          : step >= MINUTE_MS
            ? "h:mm a"
            : "h:mm:ss a";
  return { ticks, format: (d) => format(d.valueOf(), pattern) };
}

// Keeps events at least `gap` pixels apart, so a burst reads as one.
export function spacedOut(
  times: number[],
  scale: ScaleTime<number, number>,
  gap: number,
): number[] {
  let last = -Infinity;
  return times.filter((t) => {
    const x = scale(t);
    if (x - last < gap) return false;
    last = x;
    return true;
  });
}
