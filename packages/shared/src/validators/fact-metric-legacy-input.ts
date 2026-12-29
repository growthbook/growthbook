import { z } from "zod";
import { legacyMetricTypeEnum } from "./metrics";
import type {
  apiMetricTypeEnum,
  postCappingSettings,
  postWindowSettings,
} from "./fact-metrics";

type LegacyInputIssue = { path: string[]; message: string };
type LegacyInputResult =
  | { ok: true; body: unknown }
  | { ok: false; issues: LegacyInputIssue[] };
type Body = Record<string, unknown>;
type WindowSettingsInput = z.input<typeof postWindowSettings>;
type CappingSettingsInput = z.input<typeof postCappingSettings>;
// Caller-supplied values pass through unchecked; only the key names are typed.
type WithUnchecked<T, K extends keyof T> = Omit<T, K> &
  Partial<Record<K, unknown>>;

const HOURS = "hours" satisfies NonNullable<WindowSettingsInput["windowUnit"]>;

// Anything else left in behavior stays nested, so the strict parse rejects it.
const BEHAVIOR_KEYS = [
  "goal",
  "cap",
  "capping",
  "capValue",
  "conversionWindowStart",
  "conversionWindowEnd",
  "windowSettings",
  "cappingSettings",
  "ignoreNulls",
  "priorSettings",
  "minPercentChange",
  "maxPercentChange",
  "minSampleSize",
  "targetMDE",
  "riskThresholdSuccess",
  "riskThresholdDanger",
] as const;

const LEGACY_METRIC_TYPES: Record<
  z.infer<typeof legacyMetricTypeEnum>,
  {
    metricType: z.infer<typeof apiMetricTypeEnum>;
    defaultColumn?: string;
    columnHolds?: string;
  }
> = {
  binomial: { metricType: "proportion" },
  count: { metricType: "mean", defaultColumn: "$$count" },
  duration: { metricType: "mean", columnHolds: "the duration" },
  revenue: { metricType: "mean", columnHolds: "the revenue amount" },
};

const FACT_TABLE_SQL_HINT =
  "Create a Fact Table with your SQL (POST /api/v1/fact-tables) and set numerator.factTableId to its ID.";

const REJECTED_KEYS: Record<string, string> = {
  ignoreNulls:
    'ignoreNulls is not supported on Fact Metrics. For a close match, use metricType "ratio" with denominator { factTableId, column: "$$distinctUsers", rowFilters: [{ operator: "!=", column, values: ["0"] }] }, with the Fact Table and column from the numerator. If the numerator column is "$$count", leave out rowFilters.',
  sql: `sql is not supported on Fact Metrics. ${FACT_TABLE_SQL_HINT}`,
  sqlBuilder:
    "sqlBuilder is not supported on Fact Metrics. Create a Fact Table for the table (POST /api/v1/fact-tables) and set numerator.factTableId to its ID.",
  queryFormat: `queryFormat is not supported on Fact Metrics. ${FACT_TABLE_SQL_HINT}`,
  mixpanel:
    "mixpanel is not supported on Fact Metrics. To create a metric on a Mixpanel Data Source, use POST /api/v1/metrics.",
  datasourceId:
    "datasourceId is not set on Fact Metrics. The Data Source comes from the Fact Table in numerator.factTableId.",
  userIdTypes:
    "userIdTypes is not set on Fact Metrics. Identifier types come from the Fact Table in numerator.factTableId.",
};

const HOURS_WINDOW_KEYS = [
  "conversionWindowHours",
  "conversionDelayHours",
] as const;
const RANGE_WINDOW_KEYS = [
  "conversionWindowStart",
  "conversionWindowEnd",
] as const;
const LEGACY_WINDOW_KEYS = [...HOURS_WINDOW_KEYS, ...RANGE_WINDOW_KEYS];
const LEGACY_CAPPING_KEYS = ["cap", "capping", "capValue"] as const;

const LEGACY_KEYS = [
  "type",
  "goal",
  ...LEGACY_WINDOW_KEYS,
  ...LEGACY_CAPPING_KEYS,
  ...Object.keys(REJECTED_KEYS),
];

function isObject(value: unknown): value is Body {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isSet(value: unknown): boolean {
  return (value ?? null) !== null;
}

function legacyTypeRow(value: unknown) {
  const parsed = legacyMetricTypeEnum.safeParse(value);
  return parsed.success ? LEGACY_METRIC_TYPES[parsed.data] : undefined;
}

function hasLegacyName(body: Body): boolean {
  return (
    "behavior" in body ||
    LEGACY_KEYS.some((key) => key in body) ||
    typeof body.denominator === "string" ||
    legacyTypeRow(body.metricType) !== undefined
  );
}

export function normalizeLegacyFactMetricInput(
  raw: unknown,
): LegacyInputResult {
  if (!isObject(raw) || !hasLegacyName(raw)) return { ok: true, body: raw };

  const body: Body = { ...raw };
  const issues: LegacyInputIssue[] = [];
  const origins: Record<string, string[]> = {};
  const pathOf = (key: string) => origins[key] ?? [key];
  const nameOf = (key: string) => pathOf(key).join(".");
  const fail = (key: string, message: string) =>
    issues.push({ path: pathOf(key), message });

  if (!isSet(body.behavior)) {
    delete body.behavior;
  } else if (!isObject(body.behavior)) {
    fail("behavior", "behavior must be an object.");
  } else {
    const rest = { ...body.behavior };
    for (const key of BEHAVIOR_KEYS) {
      if (!(key in rest)) continue;
      if (!isSet(rest[key]) && key !== "capping") {
        delete rest[key];
        continue;
      }
      if (isSet(body[key])) {
        issues.push({
          path: ["behavior", key],
          message:
            key === "windowSettings" || key === "cappingSettings"
              ? `Send either ${key} or behavior.${key}, not both. behavior.${key} is a legacy name; use ${key}.`
              : `Send ${key} either at the top level or in behavior, not both.`,
        });
      } else {
        body[key] = rest[key];
        origins[key] = ["behavior", key];
      }
      delete rest[key];
    }
    if (Object.keys(rest).length) body.behavior = rest;
    else delete body.behavior;
  }

  for (const key of LEGACY_KEYS) {
    if (key in body && !isSet(body[key]) && key !== "capping") delete body[key];
  }

  for (const [key, message] of Object.entries(REJECTED_KEYS)) {
    if (key in body) fail(key, message);
  }
  if (typeof body.denominator === "string") {
    fail(
      "denominator",
      'denominator must be an object, not a metric ID. To divide by another value, use metricType "ratio" with denominator { factTableId, column, aggregation }.',
    );
  }

  translateMetricType(body, fail);
  translateGoal(body, fail, nameOf);
  translateWindow(body, fail, nameOf);
  translateCapping(body, fail, nameOf, origins);

  return issues.length ? { ok: false, issues } : { ok: true, body };
}

type Fail = (key: string, message: string) => void;
type NameOf = (key: string) => string;

function translateMetricType(body: Body, fail: Fail) {
  const sources = (["type", "metricType"] as const).filter((key) =>
    isSet(body[key]),
  );
  const resolved = sources.map((key) => {
    const value = body[key];
    const row = legacyTypeRow(value);
    return { key, value, row, metricType: row ? row.metricType : value };
  });
  if (!resolved.length) return;
  delete body.type;

  if (resolved.some((r) => r.metricType !== resolved[0].metricType)) {
    fail(
      "type",
      "Send either type or metricType, not both. type is the legacy name for metricType.",
    );
    return;
  }
  body.metricType = resolved[0].metricType;

  const legacy = resolved.find((r) => r.row);
  if (!legacy?.row || legacy.row.metricType !== "mean") return;
  const { columnHolds, defaultColumn } = legacy.row;
  const numerator = isObject(body.numerator) ? { ...body.numerator } : null;
  const columnSet = isSet(numerator?.column) && numerator?.column !== "";
  const prefix = `type "${legacy.value}" is a legacy metric type. Use metricType "mean" and`;

  if (columnHolds && !columnSet) {
    fail(
      legacy.key,
      `${prefix} set numerator.column to the column that holds ${columnHolds}.`,
    );
    return;
  }
  if (!numerator) {
    fail(
      legacy.key,
      `${prefix} send numerator { factTableId, column }; column defaults to "${defaultColumn}" when omitted.`,
    );
    return;
  }
  if (!columnSet) numerator.column = defaultColumn;
  numerator.aggregation ??= "sum";
  body.numerator = numerator;
}

function translateGoal(body: Body, fail: Fail, nameOf: NameOf) {
  if (!("goal" in body)) return;
  const { goal } = body;
  delete body.goal;
  const name = nameOf("goal");
  if (isSet(body.inverse)) {
    fail(
      "goal",
      `Send either inverse or ${name}, not both. ${name} is a legacy name; use inverse.`,
    );
  } else if (goal !== "decrease" && goal !== "increase") {
    fail(
      "goal",
      `${name} must be "increase" or "decrease". ${name} is a legacy name; use inverse.`,
    );
  } else {
    body.inverse = goal === "decrease";
  }
}

function translateWindow(body: Body, fail: Fail, nameOf: NameOf) {
  const sent = LEGACY_WINDOW_KEYS.filter((key) => key in body);
  if (!sent.length) return;
  const [hours, range] = [HOURS_WINDOW_KEYS, RANGE_WINDOW_KEYS].map((keys) =>
    keys.filter((key) => key in body),
  );
  const values = Object.fromEntries(sent.map((key) => [key, body[key]]));
  sent.forEach((key) => delete body[key]);

  if (isSet(body.windowSettings)) {
    sent.forEach((key) =>
      fail(
        key,
        `Send either windowSettings or ${nameOf(key)}, not both. ${nameOf(key)} is a legacy name; use windowSettings.`,
      ),
    );
  } else if (hours.length && range.length) {
    fail(
      range[0],
      "Send either conversionWindowStart and conversionWindowEnd, or conversionWindowHours and conversionDelayHours, not both. Or use windowSettings.",
    );
  } else if (hours.length) {
    const { conversionWindowHours: window, conversionDelayHours: delay } =
      values;
    if (window === undefined) {
      fail(
        "conversionDelayHours",
        `Send conversionWindowHours with ${nameOf("conversionDelayHours")}, or use windowSettings.`,
      );
      return;
    }
    body.windowSettings = {
      type: "conversion",
      windowValue: window,
      windowUnit: HOURS,
      ...(delay !== undefined && { delayValue: delay, delayUnit: HOURS }),
    } satisfies WithUnchecked<
      WindowSettingsInput,
      "windowValue" | "delayValue"
    >;
  } else if (range.length !== 2) {
    fail(
      range[0],
      "Send both conversionWindowStart and conversionWindowEnd, or neither. Or use windowSettings.",
    );
  } else {
    const { conversionWindowStart: start, conversionWindowEnd: end } = values;
    if (typeof start === "number" && typeof end === "number" && end <= start) {
      fail(
        "conversionWindowEnd",
        "conversionWindowEnd must be greater than conversionWindowStart.",
      );
      return;
    }
    body.windowSettings = {
      type: "conversion",
      delayValue: start,
      delayUnit: HOURS,
      windowValue:
        typeof start === "number" && typeof end === "number"
          ? end - start
          : end,
      windowUnit: HOURS,
    } satisfies WithUnchecked<
      WindowSettingsInput,
      "windowValue" | "delayValue"
    >;
  }
}

function translateCapping(
  body: Body,
  fail: Fail,
  nameOf: NameOf,
  origins: Record<string, string[]>,
) {
  const settings = body.cappingSettings;
  if (origins.cappingSettings && isObject(settings) && settings.type === null) {
    body.cappingSettings = { ...settings, type: "none" };
  }

  const sent = LEGACY_CAPPING_KEYS.filter((key) => key in body);
  if (!sent.length) return;
  const { cap, capping, capValue } = body;
  sent.forEach((key) => delete body[key]);
  const capValueSent = sent.includes("capValue");

  if (isSet(body.cappingSettings)) {
    sent.forEach((key) =>
      fail(
        key,
        `Send either cappingSettings or ${nameOf(key)}, not both. ${nameOf(key)} is a legacy name; use cappingSettings.`,
      ),
    );
  } else if (sent.includes("cap")) {
    if (sent.length > 1) {
      fail(
        "cap",
        "Send either cap or capping with capValue, not both. Use cappingSettings { type, value }.",
      );
    } else {
      body.cappingSettings =
        cap === 0
          ? ({ type: "none" } satisfies CappingSettingsInput)
          : ({ type: "absolute", value: cap } satisfies WithUnchecked<
              CappingSettingsInput,
              "value"
            >);
    }
  } else if (!isSet(capping) && capValueSent) {
    fail(
      "capValue",
      `capping is required when ${nameOf("capValue")} is set. Or use cappingSettings { type, value }.`,
    );
  } else if (!isSet(capping)) {
    body.cappingSettings = { type: "none" } satisfies CappingSettingsInput;
  } else if (!capValueSent) {
    if (origins.capping) origins.capValue = ["behavior", "capValue"];
    fail(
      "capValue",
      `${nameOf("capValue")} is required when capping is set. Or use cappingSettings { type, value }.`,
    );
  } else {
    body.cappingSettings =
      capValue === 0
        ? ({ type: "none" } satisfies CappingSettingsInput)
        : ({ type: capping, value: capValue } satisfies WithUnchecked<
            CappingSettingsInput,
            "type" | "value"
          >);
  }
}

export function withLegacyFactMetricInput<T extends z.ZodType>(schema: T) {
  return z.preprocess((raw, ctx) => {
    const result = normalizeLegacyFactMetricInput(raw);
    if (result.ok) return result.body;
    result.issues.forEach((issue) =>
      ctx.addIssue({ code: "custom", ...issue }),
    );
    return z.NEVER;
  }, schema);
}
