/**
 * Parses `value` as an integer. Use when reading datasource / form fields
 * that may be string, number, or missing.
 *
 * Uses `Number(value)` (after trimming strings), then
 * `Number.isInteger(n) ? n : Math.trunc(n)` so decimals truncate toward zero
 * and `NaN`/`Infinity` are rejected. Unlike `parseInt`, there is no partial
 * parse of strings (`"123abc"` → `NaN`). Blank strings are treated as missing.
 *
 * Results must be **safe integers**; values outside that range return
 * `undefined`.
 *
 * Returns `fallback` for `undefined`, `null`, blank strings, non-finite
 * numbers, or any other invalid input.
 */
export function parseIntWithDefault(value: unknown, fallback: number): number {
  const n = parseOptionalInt(value);
  if (n === undefined) return fallback;
  return n;
}

/** Parsed integer or `undefined` when missing, blank, or not a valid integer. */
export function parseOptionalInt(value: unknown): number | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value === "string" && value.trim() === "") return undefined;
  const n = typeof value === "string" ? Number(value.trim()) : Number(value);
  if (!Number.isFinite(n)) return undefined;
  const int = Number.isInteger(n) ? n : Math.trunc(n);
  if (!Number.isSafeInteger(int)) return undefined;
  return int;
}

/**
 * Parse an integer with `fallback` when missing/invalid, then cap at `max`.
 * Typical for query limits where values above `max` should become `max`, not the default.
 */
export function parseIntWithDefaultCapped(
  value: unknown,
  fallback: number,
  max: number,
): number {
  return Math.min(parseIntWithDefault(value, fallback), max);
}

export type ParseEnvIntOptions = {
  /** Env var name (for warnings when the value is invalid or outside bounds). */
  name: string;
  min?: number;
  max?: number;
};

/**
 * Parse an integer from a Node `process.env` entry (`string | undefined`).
 * Only `undefined` is treated as unset (uses `defaultValue`). Other values
 * are parsed with `parseOptionalInt`; invalid or out-of-range values fall back
 * to `defaultValue` and emit **`console.warn`**.
 */
export function parseEnvInt(
  value: string | undefined,
  defaultValue: number,
  opts: ParseEnvIntOptions,
): number {
  if (value === undefined) return defaultValue;
  const n = parseEnvIntValue(value, opts);
  if (n === undefined) {
    // eslint-disable-next-line no-console -- shared does not import app loggers
    console.warn(
      `WARNING! Invalid value for ${opts.name}: "${value ?? ""}". Falling back to default: ${defaultValue}`,
    );
    return defaultValue;
  }
  return n;
}

/**
 * Parse `name:integer` pairs separated by commas (`key_a:120, key_b:30`) from a
 * Node `process.env` entry. Invalid or out-of-range entries are skipped with a
 * **`console.warn`**; a repeated name keeps its last value.
 */
export function parseEnvIntMap(
  value: string | undefined,
  opts: ParseEnvIntOptions,
): Map<string, number> {
  const map = new Map<string, number>();
  for (const raw of (value ?? "").split(",")) {
    const entry = raw.trim();
    if (!entry) continue;
    // The first colon, so a mistyped separator (`a:1;b:2`) fails the integer
    // check instead of silently becoming a name.
    const separator = entry.indexOf(":");
    const name = separator > 0 ? entry.slice(0, separator).trim() : "";
    const n = name
      ? parseEnvIntValue(entry.slice(separator + 1), opts)
      : undefined;
    if (n === undefined) {
      // eslint-disable-next-line no-console -- shared does not import app loggers
      console.warn(
        `WARNING! Invalid entry in ${opts.name}: "${entry}". Ignoring it.`,
      );
      continue;
    }
    map.set(name, n);
  }
  return map;
}

function parseEnvIntValue(
  value: string,
  opts: ParseEnvIntOptions,
): number | undefined {
  const n = parseOptionalInt(value);
  if (n === undefined) return undefined;
  if (opts.min !== undefined && n < opts.min) return undefined;
  if (opts.max !== undefined && n > opts.max) return undefined;
  return n;
}

/**
 * Relative change as a signed percent with one decimal and no trailing zero:
 * 0.061 -> "+6.1%", -0.08 -> "-8%".
 */
export function formatPercentChange(fraction: number): string {
  const pct = Math.round(fraction * 1000) / 10;
  return `${pct > 0 ? "+" : ""}${pct}%`;
}

const integerFormatter = new Intl.NumberFormat("en-US", {
  maximumFractionDigits: 0,
});

/** Whole number with thousands separators: 6213 -> "6,213". */
export function formatInteger(value: number): string {
  return integerFormatter.format(value);
}

/**
 * Formats a p-value for display, collapsing anything below the smallest
 * representable value at `digits` precision to `<0.001`-style text.
 */
export function pValueFormatter(pValue: number, digits: number = 3): string {
  if (typeof pValue !== "number") {
    return "";
  }
  return pValue < Math.pow(10, -digits)
    ? `<0.${"0".repeat(digits - 1)}1`
    : pValue.toFixed(digits);
}

/**
 * Display arbitrary table / query cell values for UI:
 * - `null` / `undefined` → empty string
 * - booleans → `"true"` / `"false"`
 * - finite numbers → `toLocaleString()` without rounding the fraction;
 *   non-finite → `String(number)`
 * - strings → trim; if the trim is exactly how JS writes a finite number,
 *   format like numbers; other strings (e.g. `"02139"`, integers beyond
 *   `Number.MAX_SAFE_INTEGER`) and whitespace-only strings are returned unchanged
 * - `Date` (finite) → `toLocaleString()`
 * - `bigint` → decimal string
 * - plain objects and arrays → `JSON.stringify`
 * - symbols and other values → `String(value)`
 */
export function formatNumericLikeForDisplay(value: unknown): string {
  if (value == null) return "";
  if (typeof value === "boolean") return String(value);
  if (typeof value === "bigint") return value.toString();
  if (typeof value === "number") {
    return Number.isFinite(value)
      ? value.toLocaleString(undefined, { maximumFractionDigits: 20 })
      : String(value);
  }
  if (typeof value === "string") {
    const t = value.trim();
    if (t === "") return value;
    const n = Number(t);
    if (Number.isFinite(n) && String(n) === t) {
      return n.toLocaleString(undefined, { maximumFractionDigits: 20 });
    }
    return value;
  }
  if (typeof value === "symbol") return String(value);
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? "" : value.toLocaleString();
  }
  if (typeof value === "object") {
    return JSON.stringify(value);
  }
  return String(value);
}
