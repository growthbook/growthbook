import { z } from "zod";
import isEqual from "lodash/isEqual";
import omit from "lodash/omit";
import { MAX_DESCRIPTION_LENGTH } from "shared/constants";
import { MAX_FUNNEL_STEPS } from "shared/funnels";
import type { FactMetricInterface } from "shared/types/fact-table";
import { ownerEmailField, ownerField, ownerInputField } from "./owner-field";
import { apiPaginationFieldsValidator, paginationQueryFields } from "./shared";

import { componentSchema, namedSchema } from "./openapi-helpers";
import {
  apiAggregatedTableRefreshTriggerValidator,
  apiAggregatedTableRunSummaryValidator,
  apiAggregatedTableRunValidator,
} from "./aggregated-fact-table-run";
import {
  GENERIC_NAME_DESCRIPTION,
  MARKDOWN_DESCRIPTION,
  PLAIN_DESCRIPTION,
} from "./api-field-descriptions";

// If you change these types, also update the factTableColumnTypeValidator to match
export const factTableColumnTypes = [
  "number",
  "string",
  "date",
  "boolean",
  "json",
  "binary",
  "other",
  "",
];
// Duplicate of the above as we can't use `as const` without breaking imports in the frontend
export const factTableColumnTypeValidator = z.enum([
  "number",
  "string",
  "date",
  "boolean",
  "json",
  "binary",
  "other",
  "",
]);

export const numberFormatValidator = z.enum([
  "",
  "currency",
  "time:seconds",
  "time:milliseconds",
  "memory:bytes",
  "memory:kilobytes",
]);

export const factTableTypeValidator = z
  .enum(["event", "model", "rollup", "other"])
  .describe(
    'The shape of the underlying table. "event" is a stream of many event types told apart by a type column, "model" models one specific object type (orders, signups, etc.), "rollup" is pre-aggregated with one row per user per day.',
  );

export const timestampColumnField = z
  .string()
  .describe(
    'The column holding the event timestamp. Must be a date column on this fact table. Defaults to "timestamp" when unset.',
  );

export const userIdColumnsField = z
  .record(z.string(), z.string())
  .describe(
    'Maps an identifier type to the column holding it, for SQL that does not alias its columns to the identifier type names, e.g. `{"user_id": "userId"}`. May also be a single-level field path into a JSON column (`properties.userId`). Unmapped types use the identifier type name as the column name.',
  );

/** Persisted JSON fields: every field has a datatype (`""` until detected). */
export const jsonColumnFieldsValidator = z.record(
  z.string(),
  z.object({
    datatype: factTableColumnTypeValidator,
    // Written only by updateColumnsTopValues
    topValues: z.array(z.string()).optional(),
  }),
);

/**
 * Input JSON fields may omit datatype; buildColumnInterface normalizes
 * omitted values to `""`.
 */
export const jsonColumnFieldsInputValidator = z.record(
  z.string(),
  z.object({
    datatype: factTableColumnTypeValidator.optional(),
  }),
);

/**
 * For an `alwaysInlineFilter` column: value -> extra column to also prompt for
 * when a metric filters this column to that value. The extra column may be a
 * JSON field path, e.g. { "Page View": "path", "Modal Open": "properties.modalType" }.
 */
export const conditionalInlineFiltersValidator = z.record(
  z.string(),
  z.string(),
);

export const createColumnPropsValidator = z
  .object({
    column: z.string(),
    name: z.string().optional(),
    description: z.string().max(MAX_DESCRIPTION_LENGTH).optional(),
    numberFormat: numberFormatValidator.optional(),
    // Omitted datatype means auto-detect later
    datatype: factTableColumnTypeValidator.optional(),
    jsonFields: jsonColumnFieldsInputValidator.optional(),
    deleted: z.boolean().optional(),
    alwaysInlineFilter: z.boolean().optional(),
    conditionalInlineFilters: conditionalInlineFiltersValidator.optional(),
    disableTopValues: z.boolean().optional(),
    isAutoSliceColumn: z.boolean().optional(),
    autoSlices: z.array(z.string()).optional(),
    lockedAutoSlices: z.array(z.string()).optional(),
    // Virtual (computed) column inputs.
    isVirtual: z.boolean().optional(),
    sql: z.string().optional(),
  })
  .strict();

// Input for the internal "create virtual column" route. Intentionally a
// narrow subset of `createColumnPropsValidator`: it omits auto-slice fields
// (`isAutoSliceColumn`/`autoSlices`/`lockedAutoSlices`) — an enterprise
// feature that is not premium-gated on this path — as well as fields only
// meaningful for SQL-detected columns (`deleted`, `alwaysInlineFilter`,
// `topValues`). `sql` and `datatype` are required; the handler forces
// `isVirtual: true`, so it is not accepted from the caller.
export const createVirtualColumnPropsValidator = z
  .object({
    column: z.string(),
    name: z.string().optional(),
    description: z.string().max(MAX_DESCRIPTION_LENGTH).optional(),
    numberFormat: numberFormatValidator.optional(),
    datatype: factTableColumnTypeValidator,
    sql: z.string(),
  })
  .strict();

export const updateColumnPropsValidator = z
  .object({
    name: z.string().optional(),
    description: z.string().max(MAX_DESCRIPTION_LENGTH).optional(),
    numberFormat: numberFormatValidator.optional(),
    datatype: factTableColumnTypeValidator.optional(),
    jsonFields: jsonColumnFieldsInputValidator.optional(),
    alwaysInlineFilter: z.boolean().optional(),
    conditionalInlineFilters: conditionalInlineFiltersValidator.optional(),
    disableTopValues: z.boolean().optional(),
    deleted: z.boolean().optional(),
    isAutoSliceColumn: z.boolean().optional(),
    autoSlices: z.array(z.string()).optional(),
    lockedAutoSlices: z.array(z.string()).optional(),
    // Only a virtual column's expression is editable. `isVirtual` (a column's
    // origin) is intentionally omitted so a SQL-detected column can never be
    // flipped to virtual via the update route.
    sql: z.string().optional(),
  })
  .strict();

export const testVirtualColumnPropsValidator = z
  .object({
    sql: z.string(),
    datatype: factTableColumnTypeValidator,
    // The column id to use as the SELECT alias in the test query, so the
    // preview matches the real column name. Sanitized server-side.
    columnId: z.string().optional(),
  })
  .strict();

export const aggregatedFactTableSettingsValidator = z
  .object({
    idTypes: z.array(z.string()),
    updateTime: z
      .object({
        time: z.string(),
        timezone: z.string(),
      })
      .strict(),
    lookbackWindow: z.number().int().positive(),
    // How many days each sequential INSERT covers when fullRestate rebuilds
    // the table. Smaller chunks keep each query's output inside the engine's
    // per-stage write budget on wide fact tables. Unset = no chunking (a single
    // full-window INSERT).
    restateChunkDays: z.number().int().min(1).max(7).optional(),
  })
  .strict();

// "dbt" and "terraform" are locked like "api"; they mark what each tool owns, e.g. so the dbt sync's --prune leaves other API resources alone.
export const factManagedByValidator = z.enum([
  "",
  "api",
  "admin",
  "dbt",
  "terraform",
]);

export const isExternallyManaged = (managedBy?: string | null): boolean =>
  managedBy === "api" || managedBy === "dbt" || managedBy === "terraform";

export const externallyManagedError = (
  action: "create" | "update" | "delete",
  resource: "fact table" | "fact metric" | "fact filter",
  managedBy?: string | null,
): string =>
  managedBy === "dbt"
    ? `Cannot ${action} ${resource} managed by dbt. Change it in your dbt project and sync again.`
    : managedBy === "terraform"
      ? `Cannot ${action} ${resource} managed by Terraform. Change it in your Terraform configuration and apply again.`
      : `Cannot ${action} ${resource} managed by API if the request isn't from the API.`;

export const createFactTablePropsValidator = z
  .object({
    name: z.string(),
    description: z.string().max(MAX_DESCRIPTION_LENGTH),
    id: z.string().optional(),
    // Only being used in middleware for fact-table POST request so this is safe
    // Remove when we migrate FactTableModel to use the BaseModel and use defaultValues instead
    // eslint-disable-next-line no-restricted-syntax
    owner: ownerInputField.default(""),
    projects: z.array(z.string()),
    tags: z.array(z.string()),
    datasource: z.string(),
    userIdTypes: z.array(z.string()),
    userIdColumns: userIdColumnsField.optional(),
    sql: z.string(),
    timestampColumn: timestampColumnField.optional(),
    eventName: z.string(),
    tableType: factTableTypeValidator.optional(),
    columns: z.array(createColumnPropsValidator).optional(),
    managedBy: factManagedByValidator.optional(),
    autoSliceUpdatesEnabled: z.boolean().optional(),
    aggregatedFactTableSettings:
      aggregatedFactTableSettingsValidator.optional(),
    columnRefreshPending: z.boolean().optional(),
  })
  .strict();

export const updateFactTablePropsValidator = z
  .object({
    name: z.string().optional(),
    description: z.string().max(MAX_DESCRIPTION_LENGTH).optional(),
    owner: ownerInputField.optional(),
    projects: z.array(z.string()).optional(),
    tags: z.array(z.string()).optional(),
    userIdTypes: z.array(z.string()).optional(),
    userIdColumns: userIdColumnsField.optional(),
    sql: z.string().optional(),
    timestampColumn: timestampColumnField.optional(),
    eventName: z.string().optional(),
    tableType: factTableTypeValidator.optional(),
    columns: z.array(createColumnPropsValidator).optional(),
    // Changes only these fields of each named column, in the same write.
    // Fields that need more checks go through the column endpoint.
    columnUpdates: z
      .record(
        z.string(),
        updateColumnPropsValidator.pick({
          name: true,
          description: true,
          numberFormat: true,
          alwaysInlineFilter: true,
        }),
      )
      .optional(),
    managedBy: factManagedByValidator.optional(),
    archived: z.boolean().optional(),
    autoSliceUpdatesEnabled: z.boolean().optional(),
    aggregatedFactTableSettings: aggregatedFactTableSettingsValidator
      .nullable()
      .optional(),
    columnRefreshPending: z.boolean().optional(),
  })
  .strict();

// The internal PUT /fact-tables/:id. A whole column list would replace stored
// columns without the official and virtual column checks; column edits go
// through columnUpdates or the column endpoints.
export const putFactTableBodyValidator = updateFactTablePropsValidator.omit({
  columns: true,
});

export const columnAggregationValidator = z.enum([
  "sum",
  "max",
  "count distinct",
  // The column is a pre-built HLL sketch (e.g. BigQuery BYTES from
  // HLL_COUNT.INIT). Per-user aggregation merges sketches and extracts the
  // cardinality; downstream stats treat it as a numeric value per user.
  "hll merge",
  // The column is a pre-built KLL sketch (e.g. BigQuery BYTES from
  // KLL_QUANTILES.INIT_*). Only valid for event-quantile metrics. Per-user
  // aggregation merges sketches; variation stats reuse the two-pass KLL path.
  "kll merge",
]);

export const rowFilterOperators = [
  "=",
  "!=",
  "<",
  "<=",
  ">",
  ">=",
  "between",
  "not_between",
  "in",
  "not_in",
  "contains",
  "not_contains",
  "matches_pattern",
  "not_matches_pattern",
  "starts_with",
  "ends_with",
  "is_null",
  "not_null",
  "is_true",
  "is_false",
  "sql_expr",
  "saved_filter",
] as const;

/** Operators that check the column itself and take no values. */
export const columnOnlyRowFilterOperators = [
  "is_true",
  "is_false",
  "is_null",
  "not_null",
] as const;

/**
 * The operators that compare a column against plain string values. Every one is
 * safe to accept from an untrusted caller: the column is an identifier the
 * caller must still allowlist, and the values are escaped as string literals.
 *
 * The set deliberately excludes `sql_expr` and `saved_filter`, whose values
 * `getRowFilterSQL` interpolates into the WHERE clause verbatim — an endpoint
 * that accepts row filters over the wire must not accept those.
 */
export const stringRowFilterOperators = [
  "=",
  "!=",
  "in",
  "not_in",
  "contains",
  "not_contains",
  "matches_pattern",
  "not_matches_pattern",
  "starts_with",
  "ends_with",
  "is_null",
  "not_null",
] as const;

/** A row filter restricted to {@link stringRowFilterOperators}, with a column. */
export const stringRowFilterValidator = z.object({
  operator: z.enum(stringRowFilterOperators),
  column: z.string().min(1),
  values: z.array(z.string()).optional(),
});

/**
 * `between` / `not_between` describe a lower and an upper bound, so a third
 * value has no meaning — reject it rather than silently ignoring it. Either
 * bound may be blank, which the query builder reads as an open-ended range
 * (`["2024-01-01", ""]` becomes `>= 2024-01-01`).
 */
export const ROW_FILTER_RANGE_LENGTH_MESSAGE =
  "between and not_between take at most two values (a lower and an upper bound)";

export function isValidRowFilterRangeLength(filter: {
  operator: string;
  values?: string[];
}): boolean {
  if (filter.operator !== "between" && filter.operator !== "not_between") {
    return true;
  }
  return (filter.values?.length ?? 0) <= 2;
}

export const rowFilterValidator = z
  .object({
    operator: z.enum(rowFilterOperators),
    column: z.string().optional(),
    values: z.array(z.string()).optional(),
  })
  .refine(isValidRowFilterRangeLength, {
    message: ROW_FILTER_RANGE_LENGTH_MESSAGE,
    path: ["values"],
  });

export const columnRefValidator = z
  .object({
    factTableId: z.string(),
    column: z.string(),
    aggregation: columnAggregationValidator.optional(),
    rowFilters: z.array(rowFilterValidator).optional(),
    aggregateFilter: z.string().optional(),
    aggregateFilterColumn: z.string().optional(),
  })
  .strict();

export const cappingTypeValidator = z.enum(["absolute", "percentile", ""]);
export const conversionWindowUnitValidator = z.enum([
  "weeks",
  "days",
  "hours",
  "minutes",
]);
export const windowTypeValidator = z.enum(["conversion", "lookback", ""]);

export const cappingSettingsValidator = z
  .object({
    type: cappingTypeValidator,
    value: z.number(),
    ignoreZeros: z.boolean().nullable().optional(),
  })
  .strict();

/**
 * Minimal shape for evaluating whether a single capping tail is active
 * (API, DB, forms). Upper and lower tails are configured independently, each
 * with its own settings object of this shape.
 */
const cappingSettingsPatchValidator = cappingSettingsValidator.extend({
  type: cappingTypeValidator.or(z.literal("none")),
  value: z.number().optional(),
});

export type CappingSettingsTailInput = Partial<
  z.infer<typeof cappingSettingsPatchValidator>
>;

export type CappingTailState = {
  upperPercentileCapped: boolean;
  upperAbsoluteCapped: boolean;
  lowerPercentileCapped: boolean;
  lowerAbsoluteCapped: boolean;
  anyCap: boolean;
  usesPercentile: boolean;
};

function normalizeCappingTypeForTails(
  type: CappingSettingsTailInput["type"],
): "" | "absolute" | "percentile" {
  if (type === undefined || type === "" || type === "none") return "";
  return type;
}

function isValidTailValue(
  value: number | null | undefined,
  type: "" | "absolute" | "percentile",
  isLower: boolean,
): boolean {
  if (type === "") return false;
  if (value === undefined || value === null || !Number.isFinite(value))
    return false;
  if (type === "percentile") {
    return value > 0 && value < 1;
  }
  return isLower || value > 0;
}

/**
 * Upper tail activation for a capping settings object.
 * Percentile: `value` ∈ (0,1). Absolute: `value` > 0.
 */
function getUpperTailFlags(cs: CappingSettingsTailInput | null | undefined): {
  upperPercentileCapped: boolean;
  upperAbsoluteCapped: boolean;
} {
  const type = normalizeCappingTypeForTails(cs?.type);
  const value = cs?.value;
  return {
    upperPercentileCapped:
      type === "percentile" && isValidTailValue(value, type, false),
    upperAbsoluteCapped:
      type === "absolute" && isValidTailValue(value, type, false),
  };
}

/**
 * Lower tail activation for a capping settings object.
 * Percentile: `value` ∈ (0,1). Absolute: finite `value` (incl. 0, may be negative).
 */
function getLowerTailFlags(cs: CappingSettingsTailInput | null | undefined): {
  lowerPercentileCapped: boolean;
  lowerAbsoluteCapped: boolean;
} {
  const type = normalizeCappingTypeForTails(cs?.type);
  const value = cs?.value;
  return {
    lowerPercentileCapped:
      type === "percentile" && isValidTailValue(value, type, true),
    lowerAbsoluteCapped:
      type === "absolute" && isValidTailValue(value, type, true),
  };
}

/**
 * Per-tail activation for fact-metric style capping. Upper and lower tails are
 * independent settings objects, each with its own `type`/`value`/`ignoreZeros`,
 * so mixed configurations (e.g. absolute lower + percentile upper) are allowed.
 */
export function getCappingTailState(
  upper: CappingSettingsTailInput | null | undefined,
  lower?: CappingSettingsTailInput | null | undefined,
): CappingTailState {
  const { upperPercentileCapped, upperAbsoluteCapped } =
    getUpperTailFlags(upper);
  const { lowerPercentileCapped, lowerAbsoluteCapped } =
    getLowerTailFlags(lower);
  const anyCap =
    upperPercentileCapped ||
    upperAbsoluteCapped ||
    lowerPercentileCapped ||
    lowerAbsoluteCapped;
  const usesPercentile = upperPercentileCapped || lowerPercentileCapped;

  return {
    upperPercentileCapped,
    upperAbsoluteCapped,
    lowerPercentileCapped,
    lowerAbsoluteCapped,
    anyCap,
    usesPercentile,
  };
}

/**
 * Cross-object ordering validation for the upper and lower capping tails.
 * When both tails share a type, require lower value < upper value (and, for
 * percentiles, both strictly within (0,1)). Mixed types have no ordering
 * constraint (e.g. absolute-0 lower + percentile upper is valid).
 */
export function validateCappingSettingsOrdering(
  upper: CappingSettingsTailInput | null | undefined,
  lower?: CappingSettingsTailInput | null | undefined,
): void {
  const upperType = normalizeCappingTypeForTails(upper?.type);
  const lowerType = normalizeCappingTypeForTails(lower?.type);
  const upperValue = upper?.value;
  const lowerValue = lower?.value;

  validateCappingSettingsValueEntered(upper, false);
  validateCappingSettingsValueEntered(lower, true);

  // When both tails are absolute, the lower floor must be below the upper cap.
  if (
    upperType === "absolute" &&
    lowerType === "absolute" &&
    upperValue !== undefined &&
    upperValue !== null &&
    lowerValue !== undefined &&
    lowerValue !== null &&
    upperValue > 0 &&
    lowerValue >= upperValue
  ) {
    throw new Error(
      "Lower tail value must be less than upper tail value when both are absolute.",
    );
  }

  // When both tails are percentiles, the lower percentile must be below the upper.
  if (
    upperType === "percentile" &&
    lowerType === "percentile" &&
    upperValue !== undefined &&
    upperValue !== null &&
    lowerValue !== undefined &&
    lowerValue !== null &&
    upperValue > 0 &&
    upperValue < 1 &&
    lowerValue > 0 &&
    lowerValue < 1 &&
    lowerValue >= upperValue
  ) {
    throw new Error("Lower percentile must be less than upper percentile.");
  }
}

/**
 * `ignoreZeros` only applies to percentile capping, so consistency is
 * enforced only when both tails use percentile capping.
 */
export function validateCappingSettingsIgnoreZerosConsistency(
  upper: CappingSettingsTailInput | null | undefined,
  lower?: CappingSettingsTailInput | null | undefined,
): void {
  const tails = getCappingTailState(upper, lower);
  if (!tails.upperPercentileCapped || !tails.lowerPercentileCapped) return;

  // Normalize null/undefined/false to false so only an explicit true differs.
  if (!!upper?.ignoreZeros !== !!lower?.ignoreZeros) {
    throw new Error(
      "Ignore zeros must be enabled on both percentile capping tails or on neither.",
    );
  }
}

/**
 * A capping tail with a selected type must have a usable value.
 */
export function validateCappingSettingsValueEntered(
  tail: CappingSettingsTailInput | null | undefined,
  isLower: boolean,
): void {
  const type = normalizeCappingTypeForTails(tail?.type);
  if (type === "") return;

  const value = tail?.value;
  const tailLabel = isLower
    ? "lowerCappingSettings.value"
    : "cappingSettings.value";

  if (type === "percentile") {
    if (!isValidTailValue(value, type, isLower)) {
      throw new Error(
        `${tailLabel} must be greater than 0 and less than 1. Disable the cap explicitly to remove it.`,
      );
    }
    return;
  }

  // Absolute: the lower floor may be 0 or negative, so any finite value is
  // valid; the upper ceiling must be greater than 0.
  if (isLower) {
    if (value === undefined || value === null || !Number.isFinite(value)) {
      throw new Error(`${tailLabel} must be a finite number.`);
    }
    return;
  }
  if (
    value === undefined ||
    value === null ||
    !Number.isFinite(value) ||
    value <= 0
  ) {
    throw new Error(`${tailLabel} must be a finite number greater than 0.`);
  }
}

type CappingPair = Pick<
  z.infer<typeof factMetricValidator>,
  "cappingSettings" | "lowerCappingSettings"
>;

function sameCappingTail(
  a: CappingSettingsTailInput | null | undefined,
  b: CappingSettingsTailInput | null | undefined,
): boolean {
  return (
    normalizeCappingTypeForTails(a?.type) ===
      normalizeCappingTypeForTails(b?.type) &&
    (a?.value ?? null) === (b?.value ?? null) &&
    (a?.ignoreZeros ?? false) === (b?.ignoreZeros ?? false)
  );
}

export function resolveCappingSettingsPatch(
  input: {
    cappingSettings?: CappingSettingsTailInput;
    lowerCappingSettings?: CappingSettingsTailInput | null;
  },
  previous?: Partial<CappingPair> | null,
): Partial<CappingPair> {
  const updates: Partial<CappingPair> = {};
  for (const key of ["cappingSettings", "lowerCappingSettings"] as const) {
    const supplied = input[key];
    if (supplied === undefined) continue;
    const tail =
      supplied === null ? null : cappingSettingsPatchValidator.parse(supplied);
    if (key === "cappingSettings" && tail === null) {
      throw new Error(
        "cappingSettings must be an object. Use type: none to disable it.",
      );
    }
    const isLower = key === "lowerCappingSettings";
    const type = normalizeCappingTypeForTails(tail?.type);
    if (!type) {
      if (isLower) updates.lowerCappingSettings = null;
      else updates.cappingSettings = { type: "", value: 0, ignoreZeros: false };
      continue;
    }
    const old = previous?.[key];
    const sameType = type === old?.type;
    const candidate = {
      type,
      value: tail?.value ?? (sameType ? old?.value : undefined),
      ignoreZeros:
        tail?.ignoreZeros ?? (sameType ? old?.ignoreZeros : false) ?? false,
    };
    // A full form submission may include unchanged legacy settings.
    if (old && sameCappingTail(candidate, old)) {
      updates[key] = old;
      continue;
    }
    validateCappingSettingsValueEntered(candidate, isLower);
    updates[key] = cappingSettingsValidator.parse(candidate);
  }
  return updates;
}

export function validateFactMetricCapping(
  metric: Pick<
    FactMetricInterface,
    | "metricType"
    | "cappingSettings"
    | "lowerCappingSettings"
    | "numerator"
    | "denominator"
  >,
  previous: Pick<
    FactMetricInterface,
    | "metricType"
    | "cappingSettings"
    | "lowerCappingSettings"
    | "numerator"
    | "denominator"
  > | null = null,
): void {
  const changed =
    !previous ||
    metric.metricType !== previous.metricType ||
    !sameCappingTail(metric.cappingSettings, previous.cappingSettings) ||
    !sameCappingTail(
      metric.lowerCappingSettings,
      previous.lowerCappingSettings,
    );
  if (changed) {
    validateCappingSettingsOrdering(
      metric.cappingSettings,
      metric.lowerCappingSettings,
    );
    validateCappingSettingsIgnoreZerosConsistency(
      metric.cappingSettings,
      metric.lowerCappingSettings,
    );
    const enabled =
      !!normalizeCappingTypeForTails(metric.cappingSettings?.type) ||
      !!normalizeCappingTypeForTails(metric.lowerCappingSettings?.type);
    if (enabled && !isCappableFactMetric(metric.metricType)) {
      throw new Error(
        `Capping is not supported for ${metric.metricType} metrics. Disable both tails explicitly.`,
      );
    }
  }
  const filterChanged = (["numerator", "denominator"] as const).some((key) => {
    return (
      metric[key]?.aggregateFilterColumn !==
        previous?.[key]?.aggregateFilterColumn ||
      !isEqual(metric[key]?.aggregateFilter, previous?.[key]?.aggregateFilter)
    );
  });
  if (
    (changed || filterChanged) &&
    getCappingTailState(metric.cappingSettings, metric.lowerCappingSettings)
      .anyCap &&
    (metric.numerator?.aggregateFilterColumn ||
      metric.denominator?.aggregateFilterColumn)
  ) {
    throw new Error(
      "Cannot specify both capping and a user filter. Remove one of them explicitly.",
    );
  }
}

export const legacyWindowSettingsValidator = z.object({
  type: windowTypeValidator.optional(),
  delayHours: z.coerce.number().optional(),
  delayValue: z.coerce.number().optional(),
  delayUnit: conversionWindowUnitValidator.optional(),
  windowValue: z.number().optional(),
  windowUnit: conversionWindowUnitValidator.optional(),
});

export const windowSettingsValidator = z.object({
  type: windowTypeValidator,
  delayValue: z.coerce.number(),
  delayUnit: conversionWindowUnitValidator,
  windowValue: z.number(),
  windowUnit: conversionWindowUnitValidator,
});

export const quantileSettingsValidator = z.object({
  quantile: z.number().gt(0).lt(1),
  type: z.enum(["unit", "event"]),
  ignoreZeros: z.boolean(),
  // Override the source-column name used to recover per-row event counts for
  // 'kll merge' event-quantile metrics. When unset, the SQL pipeline falls
  // back to the convention `<sketch>_n_events` on the same fact table. Only
  // valid when numerator.aggregation === "kll merge"; the validator rejects
  // any other usage.
  quantileEventCountColumn: z.string().optional(),
});

export const priorSettingsValidator = z.object({
  override: z.boolean(),
  proper: z.boolean(),
  mean: z.number(),
  stddev: z.number().gt(0),
});

// ---------------------------------------------------------------------------
// Funnel step / settings validators
// ---------------------------------------------------------------------------
// Defined here (rather than in product-analytics.ts) so factMetricValidator can
// reference funnelStepValidator without a circular import: funnelStepValidator
// needs rowFilterValidator (defined above in this file), and factMetricValidator
// needs funnelStepValidator. product-analytics.ts imports these from here.

export const conversionWindowValidator = z.object({
  unit: conversionWindowUnitValidator,
  value: z.number().positive(),
});
export type ConversionWindow = z.infer<typeof conversionWindowValidator>;

export const funnelStepValidator = z.object({
  // Display name shown in the sidebar / chart / table.
  name: z.string(),
  factTableId: z.string(),
  rowFilters: z.array(rowFilterValidator),
  // When true, the step still resolves for its own conversion but does not
  // anchor later steps' windows (those use the nearest prior required step,
  // or exposure for experiment metrics when every prior step is optional).
  optional: z.boolean(),
  // Bounds how long after the nearest prior required step (or exposure, for
  // step 0 / after only-optional priors in experiment funnel metrics) this
  // step's event can occur.
  conversionWindow: conversionWindowValidator.nullish(),
});
export type FunnelStep = z.infer<typeof funnelStepValidator>;

// Step ordering for funnel metrics. v1 supports "sequential" only; "strict"
// and "unordered" are modeled now (locked in FactMetricModel.customValidation)
// so the fast-follows need no schema migration.
export const funnelOrderingValidator = z.enum([
  "sequential",
  "strict",
  "unordered",
]);
export type FunnelOrdering = z.infer<typeof funnelOrderingValidator>;

// Funnel-as-experiment-metric settings. Mirrors the quantileSettings pattern:
// a nullable sub-object on the fact metric. Statistically a proportion.
export const funnelSettingsValidator = z.object({
  steps: z.array(funnelStepValidator).min(2).max(MAX_FUNNEL_STEPS),
  ordering: funnelOrderingValidator.optional(),
  // Out-of-order tolerance between adjacent steps (seconds). Optional; only
  // meaningful for ordered modes (ignored for "unordered").
  concurrencyWindowSeconds: z.number().int().min(0).optional(),
  // Session-scoped funnels: fast-follow, locked to false by
  // FactMetricModel.customValidation.
  sessionBased: z.boolean().optional(),
});
export type FunnelSettings = z.infer<typeof funnelSettingsValidator>;

export const MAX_COMPOUND_COMPONENTS = 20;
// Incremental refresh joins at most five per-fact-table caches per query.
export const MAX_COMPOUND_FACT_TABLES = 5;

// A unit passes a compound metric when every component has at least one
// matching event in the metric window, in any order.
export const compoundComponentValidator = z.object({
  factTableId: z.string(),
  rowFilters: z.array(rowFilterValidator),
});
export type CompoundComponent = z.infer<typeof compoundComponentValidator>;

export const compoundSettingsValidator = z.object({
  components: z
    .array(compoundComponentValidator)
    .min(2)
    .max(MAX_COMPOUND_COMPONENTS),
});
export type CompoundSettings = z.infer<typeof compoundSettingsValidator>;

export const metricTypeValidator = z.enum([
  "ratio",
  "mean",
  "proportion",
  "retention",
  "quantile",
  "dailyParticipation",
  "funnel",
  "compound",
]);

export function isCappableFactMetric(
  metricType: z.infer<typeof metricTypeValidator>,
): boolean {
  switch (metricType) {
    case "mean":
    case "ratio":
      return true;
    case "proportion":
    case "retention":
    case "funnel":
    case "compound":
    case "dailyParticipation":
    case "quantile":
      return false;
    default:
      return metricType satisfies never;
  }
}

const factMetricObjectValidator = z
  .object({
    id: z.string(),
    organization: z.string(),
    managedBy: factManagedByValidator.optional(),
    owner: ownerField,
    datasource: z.string(),
    dateCreated: z.date(),
    dateUpdated: z.date(),
    name: z.string(),
    description: z.string().max(MAX_DESCRIPTION_LENGTH),
    tags: z.array(z.string()),
    projects: z.array(z.string()),
    inverse: z.boolean(),
    archived: z.boolean().optional(),

    // Older metrics this one supersedes. API-only; existence is not enforced.
    replaces: z.array(z.string()).optional(),

    metricType: metricTypeValidator,
    // Null only for funnel and compound metrics, which describe their events
    // through funnelSettings.steps / compoundSettings.components instead.
    // Cross-field rules live in FactMetricModel.customValidation.
    numerator: columnRefValidator.nullable(),
    denominator: columnRefValidator.nullable(),

    cappingSettings: cappingSettingsValidator,
    // Optional independent lower-tail (negative-value winsorization) capping.
    // Has its own type/value/ignoreZeros so it can differ from the upper tail
    // (e.g. absolute-0 floor + percentile upper cap).
    lowerCappingSettings: cappingSettingsValidator.optional().nullable(),
    windowSettings: windowSettingsValidator,
    priorSettings: priorSettingsValidator,

    maxPercentChange: z.number(),
    minPercentChange: z.number(),
    minSampleSize: z.number(),
    targetMDE: z.number().optional(),
    displayAsPercentage: z.boolean().optional(),

    regressionAdjustmentOverride: z.boolean(),
    regressionAdjustmentEnabled: z.boolean(),
    regressionAdjustmentDays: z.number(),

    metricAutoSlices: z.array(z.string()).optional(),

    quantileSettings: quantileSettingsValidator.nullable(),

    funnelSettings: funnelSettingsValidator.nullable(),

    compoundSettings: compoundSettingsValidator.nullable(),
  })
  .strict();

type FactMetricFields = z.infer<typeof factMetricObjectValidator>;
type FactMetricSharedFields = Omit<
  FactMetricFields,
  "metricType" | "numerator" | "funnelSettings" | "compoundSettings"
>;

/**
 * Every metric type except "funnel" and "compound": describes its events with
 * a ColumnRef.
 */
export type StandardFactMetric = FactMetricSharedFields & {
  metricType: Exclude<FactMetricFields["metricType"], "funnel" | "compound">;
  numerator: z.infer<typeof columnRefValidator>;
  // Required-null (like quantileSettings) rather than optional: this keeps the
  // member a subtype of the flat schema output, which MakeModelClass's
  // BaseSchemaWithPrimaryKey constraint intersects with the union.
  funnelSettings: null;
  compoundSettings: null;
};

/** Describes its events with an ordered list of funnel steps instead. */
export type FunnelFactMetric = FactMetricSharedFields & {
  metricType: "funnel";
  numerator: null;
  funnelSettings: z.infer<typeof funnelSettingsValidator>;
  compoundSettings: null;
};

/** Describes its events with an unordered set of components instead. */
export type CompoundFactMetric = FactMetricSharedFields & {
  metricType: "compound";
  numerator: null;
  funnelSettings: null;
  compoundSettings: z.infer<typeof compoundSettingsValidator>;
};

/**
 * The runtime schema stays a plain ZodObject so MakeModelClass can call
 * `.omit()` / `.partial()` / `.shape` on it, but the declared output is
 * narrowed to a discriminated union. That makes `numerator` non-null wherever
 * the metric type has been narrowed away from "funnel", instead of forcing
 * every reader into optional chaining. The `metricType` / `numerator` /
 * `funnelSettings` combinations are enforced at runtime by
 * FactMetricModel.customValidation.
 *
 * `z.infer` of this intersection is `flatObjectOutput & (Standard | Funnel)`.
 * Both union members are deliberately kept as subtypes of the flat output
 * (see StandardFactMetric.funnelSettings), so the intersection distributes to
 * exactly the union instead of re-widening or over-requiring fields.
 */
export const factMetricValidator =
  factMetricObjectValidator as typeof factMetricObjectValidator &
    z.ZodType<StandardFactMetric | FunnelFactMetric | CompoundFactMetric>;

export const createFactFilterPropsValidator = z
  .object({
    id: z.string().optional(),
    name: z.string(),
    description: z.string().max(MAX_DESCRIPTION_LENGTH),
    value: z.string(),
    managedBy: z.enum(["", "api", "terraform"]).optional(),
  })
  .strict();

export const updateFactFilterPropsValidator = z
  .object({
    name: z.string().optional(),
    description: z.string().max(MAX_DESCRIPTION_LENGTH).optional(),
    value: z.string().optional(),
    managedBy: z.enum(["", "api", "terraform"]).optional(),
  })
  .strict();

export const testFactFilterPropsValidator = z
  .object({
    value: z.string(),
  })
  .strict();

export const testRowFiltersPropsValidator = z
  .object({
    rowFilters: z.array(rowFilterValidator),
  })
  .strict();

// ---- API Validators (migrated from openapi.ts) ----

// Corresponds to schemas/FactTableColumn.yaml
export const apiFactTableColumnValidator = namedSchema(
  "FactTableColumn",
  z
    .object({
      column: z
        .string()
        .describe("The actual column name in the database/SQL query"),
      datatype: factTableColumnTypeValidator.describe(
        "The column's data type (can be an override of the warehouse-reported datatype, for JSON string columns for example).",
      ),
      dataTypeFromWarehouse: factTableColumnTypeValidator
        .describe("The warehouse-reported datatype.")
        .readonly()
        .optional(),
      numberFormat: z
        .enum([
          "",
          "currency",
          "time:seconds",
          "time:milliseconds",
          "memory:bytes",
          "memory:kilobytes",
        ])
        .optional(),
      jsonFields: z
        .record(
          z.string(),
          z.object({
            datatype: z
              .enum([
                "number",
                "string",
                "date",
                "boolean",
                "json",
                "binary",
                "other",
                "",
              ])
              .optional(),
          }),
        )
        .describe("For JSON columns, defines the structure of nested fields")
        .optional(),
      name: z
        .string()
        .describe(
          "Display name for the column (can be different from the actual column name)",
        )
        .optional(),
      description: z
        .string()
        .max(MAX_DESCRIPTION_LENGTH)
        .describe("What the column contains.")
        .optional(),
      alwaysInlineFilter: z
        .boolean()
        .describe(
          "Whether this column should always be included as an inline filter in queries",
        )
        .optional()
        .meta({ default: false }),
      conditionalInlineFilters: conditionalInlineFiltersValidator
        .describe(
          'Value -> additional column to prompt for when a metric filters this column to that value, e.g. {"Page View": "path", "Modal Open": "properties.modalType"}. Requires alwaysInlineFilter.',
        )
        .optional(),
      disableTopValues: z
        .boolean()
        .describe(
          "Never query or store top values for this column, for example for a primary key or personal data. Turning it on deletes the stored top values. When unset, the default applies: off for the event id and IP columns of a managed warehouse, on otherwise. Set to false to keep them on.",
        )
        .optional()
        .meta({ default: false }),
      deleted: z.boolean().optional().meta({ default: false }),
      isAutoSliceColumn: z
        .boolean()
        .describe(
          "Whether this column can be used for auto slice analysis. This is an enterprise feature.",
        )
        .optional()
        .meta({ default: false }),
      autoSlices: z
        .array(z.string())
        .describe("Specific slices to automatically analyze for this column.")
        .optional(),
      lockedAutoSlices: z
        .array(z.string())
        .describe(
          "Locked slices that are protected from automatic updates. These will always be included in the slice levels even if they're not in the top values query results.",
        )
        .optional(),
      isVirtual: z
        .boolean()
        .describe(
          "Whether this is a virtual (computed) column defined by a SQL expression rather than detected from the fact table SQL. Can be set when creating a column, but a column's origin cannot be changed afterwards — sending a value that contradicts an existing column is rejected.",
        )
        .optional()
        .meta({ default: false }),
      sql: z
        .string()
        .describe(
          "For virtual columns, the SQL expression that computes the column value. Only valid on a virtual column; when omitted from an update, the existing expression is preserved.",
        )
        .optional(),
      topValues: z
        .array(z.string())
        .describe(
          "The most common values for this column, sampled from the warehouse to populate filter pickers and auto slices. Read-only.",
        )
        .readonly()
        .optional(),
      topValuesDate: z
        .string()
        .meta({ format: "date-time" })
        .describe("When topValues was last refreshed for this column.")
        .readonly()
        .optional(),
      dateCreated: z
        .string()
        .meta({ format: "date-time" })
        .readonly()
        .optional(),
      dateUpdated: z
        .string()
        .meta({ format: "date-time" })
        .readonly()
        .optional(),
    })
    .strict(),
);

const readOnlyColumnKeys = {
  dataTypeFromWarehouse: true,
  dateCreated: true,
  dateUpdated: true,
  topValues: true,
  topValuesDate: true,
} as const;

export const apiFactTableColumnInputValidator = componentSchema(
  "FactTableColumnInput",
  // Drop the read-only keys a GET returns, so a column can be sent back as-is.
  z.preprocess(
    (raw) =>
      raw && typeof raw === "object" && !Array.isArray(raw)
        ? omit(raw, Object.keys(readOnlyColumnKeys))
        : raw,
    apiFactTableColumnValidator
      .omit(readOnlyColumnKeys)
      .extend({
        datatype: apiFactTableColumnValidator.shape.datatype
          .describe(
            'The column\'s data type. Omit (or send "") to have it auto-detected from the SQL.',
          )
          .optional(),
      })
      .strict(),
  ),
);

// Corresponds to schemas/FactTable.yaml
export const apiFactTableValidator = namedSchema(
  "FactTable",
  z
    .object({
      id: z.string(),
      name: z.string(),
      description: z.string().max(MAX_DESCRIPTION_LENGTH),
      owner: ownerField,
      ownerEmail: ownerEmailField,
      projects: z.array(z.string()),
      tags: z.array(z.string()),
      datasource: z.string(),
      userIdTypes: z.array(z.string()),
      userIdColumns: userIdColumnsField.optional(),
      aggregatedFactTableSettings: aggregatedFactTableSettingsValidator
        .describe(
          "Settings for maintaining shared daily aggregated tables (a subset of userIdTypes plus the daily update time and restate lookback window) used to speed up CUPED. Requires the data pipeline (pipeline-mode) feature.",
        )
        .optional(),
      sql: z.string(),
      timestampColumn: timestampColumnField.optional(),
      eventName: z
        .string()
        .describe("The event name used in SQL template variables")
        .optional(),
      columns: z
        .array(apiFactTableColumnValidator)
        .describe("Array of column definitions for this fact table")
        .optional(),
      columnsError: z
        .string()
        .nullable()
        .describe("Error message if there was an issue parsing the SQL schema")
        .readonly()
        .optional(),
      columnRefreshPending: z
        .boolean()
        .describe(
          "True while the fact table's column schema is being detected in the background. While true, `columns` may be empty or incomplete and metrics referencing not-yet-detected columns cannot be created.",
        )
        .optional(),
      archived: z.boolean().optional(),
      autoSliceUpdatesEnabled: z
        .boolean()
        .describe(
          "Whether Auto Slice values for this fact table's columns are refreshed automatically in the background.",
        )
        .optional(),
      managedBy: factManagedByValidator.describe(
        "Where this fact table must be managed from. If not set (empty string), it can be managed from anywhere.",
      ),
      dateCreated: z.string().meta({ format: "date-time" }),
      dateUpdated: z.string().meta({ format: "date-time" }),
    })
    .strict(),
);

export type ApiFactTable = z.infer<typeof apiFactTableValidator>;

export type ApiFactTableColumn = z.infer<typeof apiFactTableColumnValidator>;

// Corresponds to schemas/FactTableFilter.yaml
export const apiFactTableFilterValidator = namedSchema(
  "FactTableFilter",
  z
    .object({
      id: z.string(),
      name: z.string(),
      description: z.string().max(MAX_DESCRIPTION_LENGTH),
      value: z.string(),
      managedBy: z
        .enum(["", "api", "terraform"])
        .describe(
          "Where this fact table filter must be managed from. If not set (empty string), it can be managed from anywhere.",
        ),
      dateCreated: z.string().meta({ format: "date-time" }),
      dateUpdated: z.string().meta({ format: "date-time" }),
    })
    .strict(),
);

export type ApiFactTableFilter = z.infer<typeof apiFactTableFilterValidator>;

// Materialization status of one shared daily aggregated table (one per id type).
export const apiAggregatedFactTableValidator = namedSchema(
  "AggregatedFactTable",
  z
    .object({
      idType: z
        .string()
        .describe("The id type this aggregated table is keyed by"),
      status: z
        .enum(["running", "error", "pending", "active"])
        .describe(
          "Materialization status: `pending` (not yet built), `running` (a refresh is in progress), `active` (materialized and queryable), or `error` (the last run failed).",
        ),
      tableFullName: z
        .string()
        .nullable()
        .describe(
          "Fully-qualified warehouse table name, or null if it has not been created yet",
        ),
      firstEventDate: z
        .string()
        .meta({ format: "date-time" })
        .nullable()
        .describe("Earliest event date covered by the materialized data"),
      lastEventDate: z
        .string()
        .meta({ format: "date-time" })
        .nullable()
        .describe("Latest event date covered by the materialized data"),
      lastMaxTimestamp: z
        .string()
        .meta({ format: "date-time" })
        .nullable()
        .describe(
          "Event-time high-water mark; the next incremental refresh appends events after this timestamp",
        ),
      lastError: z
        .string()
        .nullable()
        .describe("Error message from the last failed run, if any"),
      dateUpdated: z
        .string()
        .meta({ format: "date-time" })
        .nullable()
        .describe("When the aggregation metadata was last updated"),
      pendingRestate: z
        .boolean()
        .describe(
          "Whether the next run will be forced to drop and rebuild the table instead of appending incrementally",
        ),
      pendingRestateReason: z
        .enum(["incomplete-write", "schema-drift"])
        .nullable()
        .describe("Why a restate is pending, if `pendingRestate` is true"),
    })
    .strict(),
);

export type ApiAggregatedFactTable = z.infer<
  typeof apiAggregatedFactTableValidator
>;

// Corresponds to payload-schemas/PostFactTablePayload.yaml
export const postFactTableBody = z
  .object({
    name: z.string().describe(GENERIC_NAME_DESCRIPTION),
    description: z
      .string()
      .max(MAX_DESCRIPTION_LENGTH)
      .describe(MARKDOWN_DESCRIPTION)
      .optional(),
    owner: ownerInputField.optional(),
    projects: z
      .array(z.string())
      .describe("List of associated project ids")
      .optional(),
    tags: z.array(z.string()).describe("List of associated tags").optional(),
    datasource: z.string().describe("The datasource id"),
    userIdTypes: z
      .array(z.string())
      .describe(
        'List of identifier columns in this table. For example, "id" or "anonymous_id"',
      ),
    userIdColumns: userIdColumnsField.optional(),
    aggregatedFactTableSettings: aggregatedFactTableSettingsValidator
      .describe(
        "Settings for maintaining shared daily aggregated tables (a subset of userIdTypes plus the daily update time and restate lookback window) used to speed up CUPED. Requires the data pipeline (pipeline-mode) feature.",
      )
      .optional(),
    sql: z.string().describe("The SQL query for this fact table"),
    timestampColumn: timestampColumnField.optional(),
    eventName: z
      .string()
      .describe("The event name used in SQL template variables")
      .optional(),
    columns: z
      .array(apiFactTableColumnInputValidator)
      .describe(
        'Optional array of column definitions to store for this fact table. Supplied columns are stored as-is. Omit `datatype` (or send "") on a column to have it auto-detected from the SQL.',
      )
      .optional(),
    managedBy: factManagedByValidator
      .describe(
        'Set this to "api" (or "dbt" or "terraform" for resources those tools manage) to disable editing in the GrowthBook UI',
      )
      .optional(),
  })
  .strict();

// Corresponds to payload-schemas/UpdateFactTablePayload.yaml
const updateFactTableBody = z
  .object({
    name: z.string().describe(GENERIC_NAME_DESCRIPTION).optional(),
    description: z
      .string()
      .max(MAX_DESCRIPTION_LENGTH)
      .describe(MARKDOWN_DESCRIPTION)
      .optional(),
    owner: ownerInputField.optional(),
    projects: z
      .array(z.string())
      .describe("List of associated project ids")
      .optional(),
    tags: z.array(z.string()).describe("List of associated tags").optional(),
    userIdTypes: z
      .array(z.string())
      .describe(
        'List of identifier columns in this table. For example, "id" or "anonymous_id"',
      )
      .optional(),
    userIdColumns: userIdColumnsField.optional(),
    aggregatedFactTableSettings: aggregatedFactTableSettingsValidator
      .describe(
        "Settings for maintaining shared daily aggregated tables (a subset of userIdTypes plus the daily update time and restate lookback window) used to speed up CUPED. Requires the data pipeline (pipeline-mode) feature.",
      )
      .optional(),
    sql: z.string().describe("The SQL query for this fact table").optional(),
    timestampColumn: timestampColumnField.optional(),
    eventName: z
      .string()
      .describe("The event name used in SQL template variables")
      .optional(),
    columns: z
      .array(apiFactTableColumnInputValidator)
      .describe(
        'Optional array of columns to upsert by `column`: existing columns are patched, new columns are created, and columns not included are left unchanged. Omit `datatype` to leave an existing column\'s type untouched; send "" to reset it for auto-detection; new columns are auto-detected when `datatype` is omitted or "". Slice-related properties require an enterprise license.',
      )
      .optional(),
    managedBy: factManagedByValidator
      .describe(
        'Set this to "api" (or "dbt" or "terraform" for resources those tools manage) to disable editing in the GrowthBook UI',
      )
      .optional(),
    archived: z.boolean().optional(),
  })
  .strict();

// Corresponds to payload-schemas/PostFactTableFilterPayload.yaml
export const postFactTableFilterBodyFields = z.object({
  name: z.string().describe(GENERIC_NAME_DESCRIPTION),
  description: z
    .string()
    .max(MAX_DESCRIPTION_LENGTH)
    .describe("Description of the fact table filter")
    .optional(),
  value: z
    .string()
    .describe("The SQL expression for this filter.")
    .meta({ example: "country = 'US'" }),
  managedBy: z
    .enum(["", "api", "terraform"])
    .describe(
      'Set this to "api" (or "terraform" for filters Terraform manages) to disable editing in the GrowthBook UI. Before you do this, the Fact Table itself must also be externally managed',
    )
    .optional(),
});

export const postFactTableFilterBody = postFactTableFilterBodyFields.strict();

// Corresponds to payload-schemas/UpdateFactTableFilterPayload.yaml
const updateFactTableFilterBody = postFactTableFilterBodyFields
  .partial()
  .strict();

const idParams = z
  .object({
    id: z.string().describe("The id of the requested resource"),
  })
  .strict();

const factTableIdParams = z
  .object({
    factTableId: z.string().describe("Specify a specific fact table"),
  })
  .strict();

const factTableIdAndIdParams = z
  .object({
    factTableId: z.string().describe("Specify a specific fact table"),
    id: z.string().describe("The id of the requested resource"),
  })
  .strict();

export const listFactTablesValidator = {
  bodySchema: z.never(),
  querySchema: z
    .object({
      ...paginationQueryFields,
      datasourceId: z.string().describe("Filter by Data Source").optional(),
      projectId: z.string().describe("Filter by project id").optional(),
    })
    .strict(),
  paramsSchema: z.never(),
  responseSchema: z.intersection(
    z.object({
      factTables: z.array(apiFactTableValidator),
    }),
    apiPaginationFieldsValidator,
  ),
  summary: "Get all fact tables",
  operationId: "listFactTables",
  tags: ["fact-tables"],
  method: "get" as const,
  path: "/fact-tables",
};

export const postFactTableValidator = {
  bodySchema: postFactTableBody,
  querySchema: z.never(),
  paramsSchema: z.never(),
  responseSchema: z
    .object({
      factTable: apiFactTableValidator,
    })
    .strict(),
  summary: "Create a single fact table",
  confirmation: ["factTable.create"] as const,
  operationId: "postFactTable",
  tags: ["fact-tables"],
  method: "post" as const,
  path: "/fact-tables",
  exampleRequest: {
    body: {
      name: "Orders",
      datasource: "ds_abc123",
      userIdTypes: ["id"],
      sql: "SELECT * FROM orders",
    },
  },
};

export const getFactTableValidator = {
  bodySchema: z.never(),
  querySchema: z.never(),
  paramsSchema: idParams,
  responseSchema: z
    .object({
      factTable: apiFactTableValidator,
    })
    .strict(),
  summary: "Get a single fact table",
  operationId: "getFactTable",
  tags: ["fact-tables"],
  method: "get" as const,
  path: "/fact-tables/:id",
  exampleRequest: { params: { id: "abc123" } },
};

export const updateFactTableValidator = {
  bodySchema: updateFactTableBody,
  querySchema: z.never(),
  paramsSchema: idParams,
  responseSchema: z
    .object({
      factTable: apiFactTableValidator,
    })
    .strict(),
  summary: "Update a single fact table",
  confirmation: ["factTable.edit"] as const,
  operationId: "updateFactTable",
  tags: ["fact-tables"],
  method: "post" as const,
  path: "/fact-tables/:id",
  exampleRequest: {
    params: { id: "abc123" },
    body: { name: "New Fact Table Name" },
  },
};

export const deleteFactTableValidator = {
  bodySchema: z.never(),
  querySchema: z.never(),
  paramsSchema: idParams,
  responseSchema: z
    .object({
      deletedId: z
        .string()
        .describe("The ID of the deleted fact table")
        .meta({ example: "ftb_123abc" }),
    })
    .strict(),
  summary: "Deletes a single fact table",
  confirmation: ["factTable.delete"] as const,
  operationId: "deleteFactTable",
  tags: ["fact-tables"],
  method: "delete" as const,
  path: "/fact-tables/:id",
  exampleRequest: { params: { id: "abc123" } },
};

export const listFactTableFiltersValidator = {
  bodySchema: z.never(),
  querySchema: z
    .object({
      ...paginationQueryFields,
    })
    .strict(),
  paramsSchema: factTableIdParams,
  responseSchema: z.intersection(
    z.object({
      factTableFilters: z.array(apiFactTableFilterValidator),
    }),
    apiPaginationFieldsValidator,
  ),
  summary: "Get all filters for a fact table",
  operationId: "listFactTableFilters",
  tags: ["fact-tables"],
  method: "get" as const,
  path: "/fact-tables/:factTableId/filters",
  exampleRequest: { params: { factTableId: "abc123" } },
};

export const postFactTableFilterValidator = {
  bodySchema: postFactTableFilterBody,
  querySchema: z.never(),
  paramsSchema: factTableIdParams,
  responseSchema: z
    .object({
      factTableFilter: apiFactTableFilterValidator,
    })
    .strict(),
  summary: "Create a single fact table filter",
  confirmation: ["factTable.create"] as const,
  operationId: "postFactTableFilter",
  tags: ["fact-tables"],
  method: "post" as const,
  path: "/fact-tables/:factTableId/filters",
  exampleRequest: {
    params: { factTableId: "abc123" },
    body: { name: "High Value Order", value: "amount>100" },
  },
};

export const getFactTableFilterValidator = {
  bodySchema: z.never(),
  querySchema: z.never(),
  paramsSchema: factTableIdAndIdParams,
  responseSchema: z
    .object({
      factTableFilter: apiFactTableFilterValidator,
    })
    .strict(),
  summary: "Get a single fact filter",
  operationId: "getFactTableFilter",
  tags: ["fact-tables"],
  method: "get" as const,
  path: "/fact-tables/:factTableId/filters/:id",
  exampleRequest: { params: { factTableId: "abc123", id: "abc123" } },
};

export const updateFactTableFilterValidator = {
  bodySchema: updateFactTableFilterBody,
  querySchema: z.never(),
  paramsSchema: factTableIdAndIdParams,
  responseSchema: z
    .object({
      factTableFilter: apiFactTableFilterValidator,
    })
    .strict(),
  summary: "Update a single fact table filter",
  confirmation: ["factTable.edit"] as const,
  operationId: "updateFactTableFilter",
  tags: ["fact-tables"],
  method: "post" as const,
  path: "/fact-tables/:factTableId/filters/:id",
  exampleRequest: {
    params: { factTableId: "abc123", id: "abc123" },
    body: { value: "amount > 50" },
  },
};

export const deleteFactTableFilterValidator = {
  bodySchema: z.never(),
  querySchema: z.never(),
  paramsSchema: factTableIdAndIdParams,
  responseSchema: z
    .object({
      deletedId: z
        .string()
        .describe("The ID of the deleted fact filter")
        .meta({ example: "flt_123abc" }),
    })
    .strict(),
  summary: "Deletes a single fact table filter",
  confirmation: ["factTable.edit"] as const,
  operationId: "deleteFactTableFilter",
  tags: ["fact-tables"],
  method: "delete" as const,
  path: "/fact-tables/:factTableId/filters/:id",
  exampleRequest: { params: { factTableId: "abc123", id: "abc123" } },
};

// The public API can only create/update/delete virtual (computed) columns.
// SQL-detected columns are managed by column auto-detection, so a real
// datatype (never "") and a SQL expression are required.
const virtualColumnDatatype = z.enum([
  "number",
  "string",
  "date",
  "boolean",
  "json",
  "binary",
  "other",
]);

const postFactTableVirtualColumnBody = z
  .object({
    column: z
      .string()
      .describe(
        "The column identifier used in generated SQL. Must contain only letters, numbers, and underscores and end with `_vc`.",
      )
      .meta({ example: "revenue_vc" }),
    name: z.string().describe("Display name for the column").optional(),
    description: z
      .string()
      .max(MAX_DESCRIPTION_LENGTH)
      .describe(PLAIN_DESCRIPTION)
      .optional(),
    numberFormat: numberFormatValidator.optional(),
    datatype: virtualColumnDatatype.describe(
      "The data type of the computed column",
    ),
    sql: z
      .string()
      .describe("The SQL expression that computes the column value")
      .meta({ example: "price * quantity" }),
  })
  .strict();

const updateFactTableVirtualColumnBody = z
  .object({
    name: z.string().describe("Display name for the column").optional(),
    description: z
      .string()
      .max(MAX_DESCRIPTION_LENGTH)
      .describe(PLAIN_DESCRIPTION)
      .optional(),
    numberFormat: numberFormatValidator.optional(),
    datatype: virtualColumnDatatype
      .describe("The data type of the computed column")
      .optional(),
    sql: z
      .string()
      .describe("The SQL expression that computes the column value")
      .optional(),
  })
  .strict();

export const postFactTableVirtualColumnValidator = {
  bodySchema: postFactTableVirtualColumnBody,
  querySchema: z.never(),
  paramsSchema: factTableIdParams,
  responseSchema: z
    .object({
      factTableColumn: apiFactTableColumnValidator,
    })
    .strict(),
  summary: "Create a virtual (computed) column on a fact table",
  confirmation: ["factTable.create"] as const,
  operationId: "postFactTableVirtualColumn",
  tags: ["fact-tables"],
  method: "post" as const,
  path: "/fact-tables/:factTableId/virtual-columns",
  exampleRequest: {
    params: { factTableId: "abc123" },
    body: {
      column: "revenue_vc",
      datatype: "number" as const,
      sql: "price * quantity",
    },
  },
};

export const updateFactTableVirtualColumnValidator = {
  bodySchema: updateFactTableVirtualColumnBody,
  querySchema: z.never(),
  paramsSchema: factTableIdAndIdParams,
  responseSchema: z
    .object({
      factTableColumn: apiFactTableColumnValidator,
    })
    .strict(),
  summary: "Update a virtual (computed) column on a fact table",
  confirmation: ["factTable.edit"] as const,
  operationId: "updateFactTableVirtualColumn",
  tags: ["fact-tables"],
  method: "post" as const,
  path: "/fact-tables/:factTableId/virtual-columns/:id",
  exampleRequest: {
    params: { factTableId: "abc123", id: "revenue_vc" },
    body: { sql: "price * quantity * 1.1" },
  },
};

export const deleteFactTableVirtualColumnValidator = {
  bodySchema: z.never(),
  querySchema: z.never(),
  paramsSchema: factTableIdAndIdParams,
  responseSchema: z
    .object({
      deletedId: z
        .string()
        .describe("The id of the deleted virtual column")
        .meta({ example: "revenue_vc" }),
    })
    .strict(),
  summary: "Delete a virtual (computed) column from a fact table",
  confirmation: ["factTable.edit"] as const,
  operationId: "deleteFactTableVirtualColumn",
  tags: ["fact-tables"],
  method: "delete" as const,
  path: "/fact-tables/:factTableId/virtual-columns/:id",
  exampleRequest: { params: { factTableId: "abc123", id: "revenue_vc" } },
};

export const getAggregatedFactTablesValidator = {
  bodySchema: z.never(),
  querySchema: z.never(),
  paramsSchema: idParams,
  responseSchema: z
    .object({
      aggregatedFactTables: z.array(apiAggregatedFactTableValidator),
      nextScheduledUpdate: z
        .string()
        .meta({ format: "date-time" })
        .nullable()
        .describe(
          "When the next scheduled nightly refresh will run, or null if no schedule is configured",
        ),
    })
    .strict(),
  summary:
    "Get the materialization status of a fact table's shared daily aggregated tables",
  operationId: "getAggregatedFactTables",
  tags: ["fact-tables"],
  method: "get" as const,
  path: "/fact-tables/:id/aggregated-tables",
  exampleRequest: { params: { id: "abc123" } },
};

export const refreshAggregatedFactTableBody = z
  .object({
    idType: z
      .string()
      .optional()
      .describe(
        "Limit the refresh to a single id type. If omitted, all of the fact table's aggregatedFactTableSettings.idTypes are refreshed.",
      ),
    fullRestate: z
      .boolean()
      .optional()
      .describe(
        "Drop and recreate the table, re-scanning the retained window. This is significantly more expensive than the default incremental append (it scans ~2-3 months of history).",
      ),
  })
  .strict();

export const refreshAggregatedFactTableValidator = {
  bodySchema: refreshAggregatedFactTableBody,
  querySchema: z.never(),
  paramsSchema: idParams,
  responseSchema: z
    .object({
      runs: z
        .array(apiAggregatedTableRefreshTriggerValidator)
        .describe("One entry per id type refreshed"),
    })
    .strict(),
  summary:
    "Force a refresh or full restate of a fact table's shared daily aggregated tables",
  confirmation: [],
  operationId: "refreshAggregatedFactTable",
  tags: ["fact-tables"],
  method: "post" as const,
  path: "/fact-tables/:id/aggregated-tables/refresh",
  exampleRequest: {
    params: { id: "abc123" },
    body: { fullRestate: false },
  },
};

const aggregatedTableRunParams = z
  .object({
    id: z.string().describe("The id of the fact table"),
    runId: z
      .string()
      .describe("The id of the aggregated table run (e.g. aftr_...)"),
  })
  .strict();

export const getAggregatedTableRunValidator = {
  bodySchema: z.never(),
  querySchema: z.never(),
  paramsSchema: aggregatedTableRunParams,
  responseSchema: z
    .object({
      run: apiAggregatedTableRunValidator,
    })
    .strict(),
  summary: "Get a single aggregated table run",
  operationId: "getAggregatedTableRun",
  tags: ["fact-tables"],
  method: "get" as const,
  path: "/fact-tables/:id/aggregated-tables/runs/:runId",
  exampleRequest: { params: { id: "abc123", runId: "aftr_abc123" } },
};

export const listAggregatedTableRunsValidator = {
  bodySchema: z.never(),
  querySchema: z
    .object({
      idType: z
        .string()
        .describe(
          "Only return runs for this id type. When omitted, runs for all id types are returned.",
        )
        .optional(),
      ...paginationQueryFields,
    })
    .strict(),
  paramsSchema: idParams,
  responseSchema: z.intersection(
    z.object({
      runs: z
        .array(apiAggregatedTableRunSummaryValidator)
        .describe("A list of the aggregated table runs for the fact table"),
    }),
    apiPaginationFieldsValidator,
  ),
  summary: "List aggregated table runs",
  operationId: "listAggregatedTableRuns",
  tags: ["fact-tables"],
  method: "get" as const,
  path: "/fact-tables/:id/aggregated-tables/runs",
  exampleRequest: {
    params: { id: "ftb_123" },
    query: { idType: "user_id" },
  },
};
