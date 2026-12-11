import stringify from "json-stringify-pretty-compact";
import { FeatureValueType } from "shared/types/feature";
import {
  FeatureUsageRange,
  FeatureUsageResultRow,
  FEATURE_USAGE_OTHER_VALUE,
} from "shared/validators";
import { enumerateProductAnalyticsDateBuckets } from "shared/enterprise";
import { cssColorToHex } from "@/components/DataViz/chart-theme";
import {
  Breakdown,
  DEFAULT_RULE_ID,
  FeatureUsageResponse,
  getBreakdownKey,
  getSourceLabel,
} from "./FeatureUsageGraphContext";

export const RANGE_LABELS: Record<FeatureUsageRange, string> = {
  "1h": "Past hour",
  "1d": "Past 24 hours",
  "7d": "Past 7 days",
  "30d": "Past 30 days",
};

export const compactNumber = new Intl.NumberFormat(undefined, {
  notation: "compact",
  maximumFractionDigits: 1,
});

// Values past this many are grouped as "Other values"
const MAX_SERIES = 8;
// An internal key, so a real value can't collide with the grouped series
export const OTHER = FEATURE_USAGE_OTHER_VALUE;
const OTHER_LABEL = "Other values";

// No green or red, which would read as good and bad; violet is for true
const VALUE_COLORS = [
  "var(--blue-9)",
  "var(--cyan-9)",
  "var(--amber-9)",
  "var(--orange-9)",
  "var(--pink-9)",
  "var(--indigo-9)",
  "var(--teal-9)",
];

// The default value is gray in every breakdown, like false
function seriesColor(key: string, index: number) {
  if (key === "true") return cssColorToHex("var(--violet-9)");
  if (key === "false" || key === "defaultValue" || key === DEFAULT_RULE_ID) {
    return cssColorToHex("var(--gray-7)");
  }
  if (key === OTHER) return cssColorToHex("var(--gray-8)");
  return cssColorToHex(VALUE_COLORS[index % VALUE_COLORS.length]);
}

type Bucket = NonNullable<FeatureUsageResponse["result"]>["bucket"];

// The UTC minute, hour or day a time falls in, like Product Analytics' bucket
// keys
export function bucketKey(iso: string, bucket: Bucket) {
  return iso.slice(0, { minute: 16, hour: 13, day: 10 }[bucket]);
}

/** Every minute, hour or day in the range, so empty buckets show as 0. */
export function getBuckets(
  result: NonNullable<FeatureUsageResponse["result"]>,
): string[] {
  const start = new Date(result.start);
  const end = new Date(result.end ?? result.dateUpdated);
  if (result.bucket === "minute") {
    // Product Analytics has no minute buckets
    const buckets: string[] = [];
    const t = new Date(start);
    t.setUTCSeconds(0, 0);
    for (; t <= end; t.setUTCMinutes(t.getUTCMinutes() + 1)) {
      buckets.push(t.toISOString());
    }
    return buckets;
  }
  return enumerateProductAnalyticsDateBuckets({
    resolvedGranularity: result.bucket,
    rangeStart: start,
    rangeEnd: end,
  });
}

// Only rows in the drawn buckets, so the headline matches the bars
export function getTotal(result: NonNullable<FeatureUsageResponse["result"]>) {
  const keys = new Set(
    getBuckets(result).map((b) => bucketKey(b, result.bucket)),
  );
  return result.rows
    .filter((r) => keys.has(bucketKey(r.t, result.bucket)))
    .reduce((sum, r) => sum + r.evaluations, 0);
}

/** Strings in quotes and JSON tidied, as the old usage graph showed values. */
export function formatValue(value: string, valueType: FeatureValueType) {
  if (valueType === "string") return `"${value}"`;
  if (valueType === "json") {
    try {
      return stringify(JSON.parse(value));
    } catch (e) {
      // Not valid JSON, so shown as sent
    }
  }
  return value || '""';
}

export const percent = (part: number, whole: number) =>
  whole > 0 ? `${Math.round((part / whole) * 100)}%` : "0%";

/**
 * One series per value, value source or rule, most evaluations first. Values
 * past the most common are grouped as Other; rules no longer on the flag are
 * left out, like the old usage graph.
 */
export function getSeries(
  rows: FeatureUsageResultRow[],
  bucket: Bucket,
  breakdown: Breakdown,
  ruleLabels: Map<string, string>,
  valueType: FeatureValueType,
  // Fixed colors by key, so a rule's chart matches the Evaluations graph
  colors?: Map<string, string>,
) {
  const keyed = rows.flatMap((r) => {
    const key = getBreakdownKey(r, breakdown);
    if (breakdown === "rule" && !ruleLabels.has(key)) return [];
    return [{ key, t: bucketKey(r.t, bucket), evaluations: r.evaluations }];
  });
  const totals = new Map<string, number>();
  keyed.forEach((r) =>
    totals.set(r.key, (totals.get(r.key) ?? 0) + r.evaluations),
  );
  const ranked = [...totals.entries()]
    .filter(([k]) => k !== OTHER)
    .sort((a, b) => b[1] - a[1])
    .map(([k]) => k);
  const shown =
    ranked.length > MAX_SERIES ? ranked.slice(0, MAX_SERIES - 1) : ranked;
  const counts = new Map<string, Map<string, number>>();
  keyed.forEach((r) => {
    const key = shown.includes(r.key) ? r.key : OTHER;
    const byTime = counts.get(key) ?? new Map<string, number>();
    byTime.set(r.t, (byTime.get(r.t) ?? 0) + r.evaluations);
    counts.set(key, byTime);
  });
  const label = (key: string) =>
    key === OTHER
      ? breakdown === "value"
        ? OTHER_LABEL
        : "Other"
      : breakdown === "source"
        ? getSourceLabel(key)
        : breakdown === "rule"
          ? (ruleLabels.get(key) ?? key)
          : formatValue(key, valueType);
  return [...shown, ...(counts.has(OTHER) ? [OTHER] : [])].map((key, i) => {
    const byTime = counts.get(key) ?? new Map<string, number>();
    return {
      value: key,
      label: label(key),
      color: colors?.get(key) ?? seriesColor(key, i),
      total: [...byTime.values()].reduce((sum, n) => sum + n, 0),
      counts: byTime,
    };
  });
}

export type Series = ReturnType<typeof getSeries>;
