import { z } from "zod";
import { baseSchema } from "./base-model";
import {
  isValidRowFilterRangeLength,
  ROW_FILTER_RANGE_LENGTH_MESSAGE,
  rowFilterOperators,
} from "./fact-table";

// `sql_expr` reaches the warehouse verbatim, and this endpoint only requires `runQueries`.
export const powerCalculationRowFilterValidator = z
  .object({
    operator: z.enum(rowFilterOperators).exclude(["sql_expr"]),
    column: z.string().optional(),
    values: z.array(z.string()).optional(),
  })
  .refine(isValidRowFilterRangeLength, {
    message: ROW_FILTER_RANGE_LENGTH_MESSAGE,
  })
  .refine((f) => f.operator === "saved_filter" || !!f.column, {
    message: "A column is required",
  });

export const powerCalculationStatusValidator = z.enum([
  "running",
  "success",
  "error",
]);

export const powerCalculationPopulationValidator = z.discriminatedUnion(
  "type",
  [
    z.strictObject({ type: z.literal("manual") }),
    z.strictObject({
      type: z.literal("factTable"),
      factTableId: z.string(),
      userIdType: z.string(),
      rowFilters: z.array(powerCalculationRowFilterValidator),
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

export const powerCalculationMeasuredValidator = z.strictObject({
  usersPerWeek: z.number(),
  metrics: z.record(z.string(), powerCalculationMetricValuesValidator),
});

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
    experimentId: z.string().optional(),
    project: z.string().optional(),
    datasourceId: z.string().optional(),

    population: powerCalculationPopulationValidator,
    metrics: z.record(z.string(), powerCalculationMetricValidator),
    variationWeights: z.array(z.number()).min(2),
    coverage: z.number(),
    overrides: powerCalculationOverridesValidator,

    statsEngineSettings: powerCalculationStatsEngineSettingsValidator,
    alpha: z.number(),

    attachedTargetMDEs: z.record(z.string(), z.number()).optional(),

    status: powerCalculationStatusValidator,
    error: z.string().optional(),
    runId: z.string().optional(),
    populationDataId: z.string().optional(),
    measured: powerCalculationMeasuredValidator.optional(),
  })
  .strict();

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
