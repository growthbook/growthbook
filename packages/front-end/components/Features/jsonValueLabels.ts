import { getDifferingPaths } from "./jsonDiffPaths";

/** Longest legend label for a JSON value. */
const MAX_LABEL = 32;
/** Longest field value a label shows; longer ones show the field name only. */
const MAX_VALUE = 24;
/** Most fields a value may change before its label is where it comes from. */
const MAX_CHANGED = 3;

export type JsonValueLabel = {
  /** Null when nothing tells this value apart from another */
  label: string | null;
  /** Fields that differ from the default value, for highlighting. */
  changedPaths: string[][];
};

function parse(json: string): { ok: true; value: unknown } | { ok: false } {
  try {
    return { ok: true, value: JSON.parse(json) };
  } catch {
    return { ok: false };
  }
}

function valueAt(value: unknown, path: string[]): unknown {
  return path.reduce<unknown>(
    (v, key) =>
      v !== null && typeof v === "object"
        ? (v as Record<string, unknown>)[key]
        : undefined,
    value,
  );
}

// "version: 5.6", "tags removed", or just "systemPrompt" when the value is long
function fieldText(value: unknown, path: string[]): string {
  const at = valueAt(value, path);
  if (at === undefined) return `${path.join(".")} removed`;
  const text = typeof at === "string" ? at : JSON.stringify(at);
  const name = path.join(".");
  return (text ?? "").length > MAX_VALUE ? name : `${name}: ${text}`;
}

// Two fields, else (when one is long) their names, else one, else its name,
// plus a count of the rest; null when nothing fits
function diffLabel(value: unknown, paths: string[][]): string | null {
  if (!paths.length) return "Default value";
  const more = (n: number) => (n > 0 ? ` +${n}` : "");
  const firstTwo = paths.slice(0, 2);
  const hasLong = firstTwo.some((p) => fieldText(value, p) === p.join("."));
  const options = [
    paths.length >= 2
      ? firstTwo.map((p) => fieldText(value, p)).join(", ") +
        more(paths.length - 2)
      : null,
    paths.length >= 2 && hasLong
      ? firstTwo.map((p) => p.join(".")).join(", ") + more(paths.length - 2)
      : null,
    fieldText(value, paths[0]) + more(paths.length - 1),
    paths[0].join(".") + more(paths.length - 1),
  ];
  return options.find((t) => t !== null && t.length <= MAX_LABEL) ?? null;
}

/**
 * Legend labels for JSON values: what each changes from the default value,
 * such as "version: 5.6". A value that changes more than three fields, or
 * whose label won't fit, is labeled by where it comes from instead, as are
 * values whose labels would match. A label still shared is null. Null when the
 * values aren't JSON.
 */
export function getJsonValueLabels(
  values: string[],
  defaultValue: string,
  sourceLabels: string[],
): JsonValueLabel[] | null {
  const base = parse(defaultValue);
  const parsed = values.map(parse);
  if (!base.ok) return null;
  const changed: string[][][] = [];
  for (const p of parsed) {
    if (!p.ok) return null;
    changed.push(getDifferingPaths([base.value, p.value]));
  }
  const sharedOf = (labels: (string | null)[]) => {
    const counts = new Map<string, number>();
    labels.forEach(
      (l) => l !== null && counts.set(l, (counts.get(l) ?? 0) + 1),
    );
    return (l: string | null) => l !== null && (counts.get(l) ?? 0) > 1;
  };
  const labels = parsed.map(
    (p, i) =>
      (p.ok &&
      changed[i].length <= MAX_CHANGED &&
      // A path of [] means the whole value differs, such as another type
      !changed[i].some((path) => !path.length)
        ? diffLabel(p.value, changed[i])
        : null) ??
      sourceLabels[i] ??
      null,
  );
  // A shared label tells neither value apart, so try their sources
  const isShared = sharedOf(labels);
  const bySource = labels.map((l, i) =>
    isShared(l) ? (sourceLabels[i] ?? null) : l,
  );
  const stillShared = sharedOf(bySource);
  return bySource.map((l, i) => ({
    label: stillShared(l) ? null : l,
    changedPaths: changed[i],
  }));
}
