import { parseWarehouseDate } from "shared/dates";
import { nextDateBucketStart, ResolvedGranularity } from "shared/enterprise";

export interface ChartAnnotation {
  date: string; // A calendar day, YYYY-MM-DD
  endDate?: string; // Set when the note covers a range of days
  text: string;
  byline?: string; // Who added it and when
  // Set for people who may change it: the hover card then carries the buttons.
  onEdit?: () => void;
  onDelete?: () => void;
}

// The start (UTC ms) of the time bucket each note falls in; a note whose days all fall outside the chart's range is dropped.
export function placeChartAnnotations(
  annotations: ChartAnnotation[],
  buckets: string[],
  granularity: ResolvedGranularity,
): { at: number; end?: number; text: string }[] {
  // Parsed the way the chart parses them, so a note cannot shift with the viewer's time zone.
  const starts = buckets.map((b) => parseWarehouseDate(b).getTime());
  if (!starts.length) return [];
  const last = starts[starts.length - 1];
  const rangeEnd = nextDateBucketStart(last, granularity);
  // Walks the calendar, not the data: a bucket with no rows still holds its notes.
  const bucketOf = (day: number) => {
    let start = starts[0];
    for (
      let next = nextDateBucketStart(start, granularity);
      next <= day;
      next = nextDateBucketStart(start, granularity)
    ) {
      start = next;
    }
    return start;
  };

  const DAY = 24 * 60 * 60 * 1000;
  return annotations.flatMap((a) => {
    const day = parseWarehouseDate(a.date).getTime();
    const endDay = a.endDate ? parseWarehouseDate(a.endDate).getTime() : NaN;
    // Both days are whole days: the note runs to the end of its last one.
    const until = (Number.isNaN(endDay) ? day : endDay) + DAY;
    if (Number.isNaN(day) || until <= starts[0] || day >= rangeEnd) return [];
    // A note that starts before the chart, or runs past it, stops at its edge.
    const at = bucketOf(Math.max(day, starts[0]));
    const end = Number.isNaN(endDay)
      ? at
      : until > rangeEnd
        ? last
        : bucketOf(until - 1);
    return [{ at, ...(end > at ? { end } : {}), text: a.text }];
  });
}
