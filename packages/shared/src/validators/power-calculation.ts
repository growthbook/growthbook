import { z } from "zod";
import { baseSchema } from "./base-model";
import { rowFilterValidator } from "./fact-table";

export const powerCalculationStatusValidator = z.enum([
  "running",
  "success",
  "error",
]);

/**
 * Where a calculation's traffic and metric values come from.
 *
 * - manual: nothing is queried; every value is supplied through `overrides`.
 * - factTable: units in a fact table, optionally narrowed by row filters.
 * - exposureQuery: units from an experiment assignment query, optionally
 *   limited to one past experiment by its tracking key.
 * - population: a saved Population, resolved at query time.
 *
 * Aggregate filters ("at least 3 purchases") are not supported yet.
 */
export const powerCalculationPopulationValidator = z.discriminatedUnion(
  "type",
  [
    z.strictObject({ type: z.literal("manual") }),
    z.strictObject({
      type: z.literal("factTable"),
      factTableId: z.string(),
      userIdType: z.string(),
      rowFilters: z.array(rowFilterValidator),
    }),
    z.strictObject({
      type: z.literal("exposureQuery"),
      exposureQueryId: z.string(),
      userIdType: z.string(),
      trackingKey: z.string().optional(),
    }),
    z.strictObject({
      type: z.literal("population"),
      populationId: z.string(),
      userIdType: z.string(),
    }),
  ],
);

// Mirrors MetricParamsBase in shared/power, minus the measured values.
export const powerCalculationMetricValidator = z.strictObject({
  name: z.string(),
  type: z.enum(["mean", "binomial"]),
  effectSize: z.number(),
  overrideMetricLevelSettings: z.boolean(),
  overridePriorLiftMean: z.number(),
  overridePriorLiftStandardDeviation: z.number(),
  overrideProper: z.boolean(),
  metricPriorLiftMean: z.number(),
  metricPriorLiftStandardDeviation: z.number(),
  metricProper: z.boolean(),
});

export const powerCalculationMetricValuesValidator = z.strictObject({
  mean: z.number().optional(),
  standardDeviation: z.number().optional(),
  conversionRate: z.number().optional(),
});

// What the population query measured. Never edited by the user.
export const powerCalculationMeasuredValidator = z.strictObject({
  usersPerWeek: z.number(),
  metrics: z.record(z.string(), powerCalculationMetricValuesValidator),
});

// User-entered values that take precedence over the measured ones.
export const powerCalculationOverridesValidator = z.strictObject({
  usersPerWeek: z.number().optional(),
  metrics: z
    .record(z.string(), powerCalculationMetricValuesValidator)
    .optional(),
});

export const powerCalculationStatsEngineSettingsValidator = z.strictObject({
  type: z.enum(["frequentist", "bayesian"]),
  sequentialTesting: z.union([z.literal(false), z.number()]),
});

export const powerCalculationValidator = baseSchema
  .extend({
    // Set when the calculation belongs to an experiment (at most one each).
    experimentId: z.string().optional(),
    project: z.string().optional(),
    datasourceId: z.string().optional(),

    population: powerCalculationPopulationValidator,
    metrics: z.record(z.string(), powerCalculationMetricValidator),
    variationWeights: z.array(z.number()).min(2),
    coverage: z.number(),
    overrides: powerCalculationOverridesValidator,

    // Resolved by the server from org / project / experiment settings.
    statsEngineSettings: powerCalculationStatsEngineSettingsValidator,
    alpha: z.number(),

    status: powerCalculationStatusValidator,
    error: z.string().optional(),
    // The popdat_ document holding the query results. Not a saved Population.
    populationDataId: z.string().optional(),
    measured: powerCalculationMeasuredValidator.optional(),
  })
  .strict();

/* ----------------------------------------------------------- request bodies */

export const powerCalculationMetricInputValidator =
  powerCalculationMetricValidator
    .pick({
      effectSize: true,
      overrideMetricLevelSettings: true,
      overridePriorLiftMean: true,
      overridePriorLiftStandardDeviation: true,
      overrideProper: true,
    })
    .partial();

// In a request, null clears an override.
const metricValuesInputValidator = z.strictObject({
  mean: z.number().nullable().optional(),
  standardDeviation: z.number().nullable().optional(),
  conversionRate: z.number().nullable().optional(),
});

export const powerCalculationOverridesInputValidator = z.strictObject({
  usersPerWeek: z.number().nullable().optional(),
  metrics: z
    .record(z.string(), metricValuesInputValidator.nullable())
    .optional(),
});

export const createPowerCalculationBodyValidator = z.strictObject({
  experimentId: z.string().optional(),
  project: z.string().optional(),
  datasourceId: z.string().optional(),
  population: powerCalculationPopulationValidator,
  // Keyed by metric id. With an experimentId the experiment's goal metrics are
  // used and this may only adjust them.
  metrics: z
    .record(z.string(), powerCalculationMetricInputValidator)
    .optional(),
  variationWeights: z.array(z.number().positive()).min(2).optional(),
  coverage: z.number().positive().max(1).optional(),
  overrides: powerCalculationOverridesInputValidator.optional(),
});

export const updatePowerCalculationBodyValidator =
  createPowerCalculationBodyValidator
    .omit({ experimentId: true, project: true })
    .partial();
