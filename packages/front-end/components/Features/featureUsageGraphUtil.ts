import stringify from "json-stringify-pretty-compact";
import { FeatureValueType } from "shared/types/feature";
import {
  FeatureUsageRange,
  FeatureUsageResultRow,
  FEATURE_USAGE_OTHER_VALUE,
} from "shared/validators";
import { enumerateProductAnalyticsDateBuckets } from "shared/enterprise";
import {
  cssColorToHex,
  FEATURE_USAGE_COLORS,
} from "@/components/DataViz/chart-theme";
import { getDifferingPaths } from "./jsonDiffPaths";
import { getJsonValueLabels } from "./jsonValueLabels";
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

/** Series shown before the rest are grouped as Other: the top 3 and Other. */
export const COLLAPSED_SERIES = 4;
// An internal key, so a real value can't collide with the grouped series
export const OTHER = FEATURE_USAGE_OTHER_VALUE;
const OTHER_LABEL = "Other values";

/**
 * A swatch's CSS background. Other is hatched, as in the chart, so the many
 * small values it groups don't read as one big one.
 */
export function swatchBackground(s: { value: string; color: string }) {
  return s.value === OTHER
    ? `repeating-linear-gradient(135deg, ${s.color} 0 1.5px, color-mix(in srgb, ${s.color} 35%, transparent) 1.5px 3px)`
    : s.color;
}
/** Values listed in a rule's or source's hover card before the rest combine */
const MAX_LISTED_VALUES = 5;

// The feature page's usage colors, as the old usage graph used them
const VALUE_COLORS = FEATURE_USAGE_COLORS.categorical;

/** A fixed color for true, false, the default value and Other, if any. */
function reservedColor(key: string, isDefaultValue: boolean): string | null {
  // Green like the dot for true on feature pages
  if (key === "true") return "var(--green-9)";
  if (
    isDefaultValue ||
    key === "false" ||
    key === "defaultValue" ||
    key === DEFAULT_RULE_ID
  ) {
    return FEATURE_USAGE_COLORS.false;
  }
  if (key === OTHER) return FEATURE_USAGE_COLORS.other;
  return null;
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

function sortKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortKeys);
  if (value !== null && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value)
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
        .map(([k, v]) => [k, sortKeys(v)]),
    );
  }
  return value;
}

function jsonIdentity(value: string): string {
  try {
    return JSON.stringify(sortKeys(JSON.parse(value)));
  } catch {
    return value;
  }
}

/** SDKs in different languages can log the same JSON with its keys in another order. */
export function mergeEquivalentJsonValues(
  rows: FeatureUsageResultRow[],
): FeatureUsageResultRow[] {
  const tally = new Map<string, Map<string, number>>();
  rows.forEach((r) => {
    const id = jsonIdentity(r.value);
    const byValue = tally.get(id) ?? new Map<string, number>();
    byValue.set(r.value, (byValue.get(r.value) ?? 0) + r.evaluations);
    tally.set(id, byValue);
  });
  const chosen = new Map(
    [...tally.entries()].map(([id, byValue]) => [
      id,
      [...byValue.entries()].sort(
        (a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1),
      )[0][0],
    ]),
  );
  return rows.map((r) => {
    const value = chosen.get(jsonIdentity(r.value)) ?? r.value;
    return value === r.value ? r : { ...r, value };
  });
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

/** A JSON value a series serves, with what it changes from the default. */
export type SeriesJson = { value: string; changedPaths: string[][] };

function isJsonText(text: string): boolean {
  try {
    JSON.parse(text);
    return true;
  } catch {
    return false;
  }
}

function changedFromDefault(value: string, defaultValue: string): string[][] {
  try {
    return getDifferingPaths([JSON.parse(defaultValue), JSON.parse(value)]);
  } catch {
    return [];
  }
}

/**
 * One series per value, value source or rule, most evaluations first. Past
 * maxSeries, the least evaluated are grouped as Other; rules no longer on the flag are
 * left out, like the old usage graph. JSON values are labeled by what they
 * change from `defaultValue`, and carry the JSON for their hover card.
 */
export function getSeries(
  rows: FeatureUsageResultRow[],
  bucket: Bucket,
  breakdown: Breakdown,
  ruleLabels: Map<string, string>,
  valueType: FeatureValueType,
  {
    colors,
    labels,
    defaultValue,
    maxSeries = COLLAPSED_SERIES,
  }: {
    /** Fixed colors by key, so a rule's chart matches the Evaluations graph */
    colors?: Map<string, string>;
    /** Past this many, the least evaluated are grouped as Other */
    maxSeries?: number;
    /** Fixed labels by key, for the same reason */
    labels?: Map<string, string>;
    defaultValue?: string;
  } = {},
) {
  const keyed = rows.flatMap((r) => {
    const key = getBreakdownKey(r, breakdown);
    if (breakdown === "rule" && !ruleLabels.has(key)) return [];
    return [
      { key, t: bucketKey(r.t, bucket), evaluations: r.evaluations, row: r },
    ];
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
    ranked.length > maxSeries ? ranked.slice(0, maxSeries - 1) : ranked;
  const counts = new Map<string, Map<string, number>>();
  keyed.forEach((r) => {
    const key = shown.includes(r.key) ? r.key : OTHER;
    const byTime = counts.get(key) ?? new Map<string, number>();
    byTime.set(r.t, (byTime.get(r.t) ?? 0) + r.evaluations);
    counts.set(key, byTime);
  });

  // The most evaluated value or source behind each key
  const topOf = (pickKey: (r: FeatureUsageResultRow) => string) => {
    const tally = new Map<string, Map<string, number>>();
    keyed.forEach(({ key, row, evaluations }) => {
      const byKey = tally.get(key) ?? new Map<string, number>();
      const k = pickKey(row);
      byKey.set(k, (byKey.get(k) ?? 0) + evaluations);
      tally.set(key, byKey);
    });
    return (key: string) =>
      [...(tally.get(key)?.entries() ?? [])].sort(
        (a, b) => b[1] - a[1],
      )[0]?.[0];
  };
  const isJson = valueType === "json" && defaultValue !== undefined;
  const sourceOf = topOf((r) => {
    const rule = getBreakdownKey(r, "rule");
    return ruleLabels.get(rule) ?? getSourceLabel(r.source ?? "");
  });
  const valueOf = topOf((r) => r.value);
  const jsonLabels =
    isJson && breakdown === "value" && !labels
      ? getJsonValueLabels(shown, defaultValue, shown.map(sourceOf))
      : null;

  const label = (key: string, i: number) =>
    key === OTHER
      ? breakdown === "value"
        ? OTHER_LABEL
        : "Other"
      : (labels?.get(key) ??
        jsonLabels?.[i]?.label ??
        (breakdown === "source"
          ? getSourceLabel(key)
          : breakdown === "rule"
            ? (ruleLabels.get(key) ?? key)
            : formatValue(key, valueType)));
  // What Other groups, most evaluated first. Values the query already grouped
  // can't be named, so they stay one line.
  const memberLabel = (key: string) =>
    key === OTHER
      ? "Less common values"
      : (labels?.get(key) ??
        (breakdown === "source"
          ? getSourceLabel(key)
          : breakdown === "rule"
            ? (ruleLabels.get(key) ?? key)
            : // A JSON value is too long to read here, so name its source
              isJson
              ? `${sourceOf(key)} value`
              : formatValue(key, valueType)));
  const grouped = [
    ...ranked.filter((k) => !shown.includes(k)),
    ...(totals.has(OTHER) ? [OTHER] : []),
  ].map((k) => ({ key: k, label: memberLabel(k), total: totals.get(k) ?? 0 }));
  // By rule or by source, the values each series served, most evaluated
  // first. JSON values are too long to list, so those show the top value.
  const valuesFor = (key: string) => {
    if (breakdown === "value" || isJson || key === OTHER) return null;
    const tally = new Map<string, number>();
    keyed.forEach(({ key: k, row, evaluations }) => {
      if (k === key) {
        tally.set(row.value, (tally.get(row.value) ?? 0) + evaluations);
      }
    });
    const sorted = [...tally.entries()].sort((a, b) => b[1] - a[1]);
    const listed = sorted.slice(0, MAX_LISTED_VALUES).map(([v, total]) => ({
      key: v,
      label: v === OTHER ? OTHER_LABEL : formatValue(v, valueType),
      total,
    }));
    const rest = sorted
      .slice(MAX_LISTED_VALUES)
      .reduce((sum, [, n]) => sum + n, 0);
    return rest
      ? [...listed, { key: OTHER, label: OTHER_LABEL, total: rest }]
      : listed;
  };
  const jsonFor = (key: string): SeriesJson | null => {
    if (!isJson || key === OTHER) return null;
    const value = breakdown === "value" ? key : valueOf(key);
    if (value === undefined) return null;
    return { value, changedPaths: changedFromDefault(value, defaultValue) };
  };
  // By value, the default value is gray like it is by rule and by source
  const isDefaultValue = (key: string) =>
    breakdown === "value" &&
    defaultValue !== undefined &&
    key !== OTHER &&
    (key === defaultValue ||
      (isJson &&
        changedFromDefault(key, defaultValue).length === 0 &&
        isJsonText(key)));
  // Other series take the palette in order, skipping the reserved ones
  let nextColor = 0;
  return [...shown, ...(counts.has(OTHER) ? [OTHER] : [])].map((key, i) => {
    const byTime = counts.get(key) ?? new Map<string, number>();
    return {
      value: key,
      label: label(key, i),
      /** Where a value mostly comes from, for its hover card */
      detail: breakdown === "value" && key !== OTHER ? sourceOf(key) : null,
      json: jsonFor(key),
      /** For Other, the series it groups */
      grouped: key === OTHER ? grouped : null,
      /** By rule or by source, the values served, for its hover card */
      values: valuesFor(key),
      // ECharts draws on canvas, which can't read CSS variables
      color:
        colors?.get(key) ??
        cssColorToHex(
          reservedColor(key, isDefaultValue(key)) ??
            VALUE_COLORS[nextColor++ % VALUE_COLORS.length],
        ),
      total: [...byTime.values()].reduce((sum, n) => sum + n, 0),
      counts: byTime,
    };
  });
}

export type Series = ReturnType<typeof getSeries>;
