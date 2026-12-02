import { z } from "zod";
import { MAX_POPULATION_STEPS } from "shared/populations";
import { apiBaseSchema, baseSchema } from "./base-model";
import { namedSchema } from "./openapi-helpers";
import { rowFilterValidator } from "./fact-table";
import {
  ownerEmailField,
  ownerField,
  ownerInputField,
  requiredUnlessPersonOwnerInputField,
} from "./owner-field";

export const factTablePopulationSourceValidator = z.strictObject({
  type: z.literal("factTable"),
  factTableId: z.string(),
});

// Members are the units exposed to the experiment during one phase. Only
// usable in an exploration's ad-hoc population for now, not a saved Population.
export const experimentExposurePopulationSourceValidator = z.strictObject({
  type: z.literal("experimentExposure"),
  experimentId: z.string(),
  phase: z
    .number()
    .int()
    .min(0)
    .optional()
    .describe("Index of the experiment phase. Omit to follow the latest phase"),
  variationIds: z
    .array(z.string())
    .optional()
    .describe("Limit members to these variations. Omit to include all"),
});

export const populationStepSourceValidator = z.discriminatedUnion("type", [
  factTablePopulationSourceValidator,
  experimentExposurePopulationSourceValidator,
]);

export const populationStepValidator = z.strictObject({
  source: populationStepSourceValidator,
  rowFilters: z.array(rowFilterValidator),
  aggregateFilter: z
    .string()
    .optional()
    .describe(
      'Conditions on each unit\'s total within the queried date range, such as ">=3" or ">=3,<10". Requires aggregateFilterColumn',
    ),
  aggregateFilterColumn: z
    .string()
    .optional()
    .describe(
      'Numeric column to total, or "$$count" to count rows. Requires aggregateFilter',
    ),
});

export const populationValidator = baseSchema
  .extend({
    projects: z.array(z.string()).optional(),
    owner: ownerField,
    name: z.string().min(1),
    description: z.string(),
    datasource: z.string(),
    userIdTypes: z.array(z.string()).min(1),
    steps: z.array(populationStepValidator).min(1).max(MAX_POPULATION_STEPS),
  })
  .strict();

export type PopulationInterface = z.infer<typeof populationValidator>;
export type PopulationStep = z.infer<typeof populationStepValidator>;
export type FactTablePopulationSource = z.infer<
  typeof factTablePopulationSourceValidator
>;
export type ExperimentExposurePopulationSource = z.infer<
  typeof experimentExposurePopulationSourceValidator
>;
export type FactTablePopulationStep = PopulationStep & {
  source: FactTablePopulationSource;
};
export type ExperimentExposurePopulationStep = PopulationStep & {
  source: ExperimentExposurePopulationSource;
};

/* ------------------------------------------------------------------ the API */

export const apiPopulationValidator = namedSchema(
  "Population",
  apiBaseSchema
    .extend({
      projects: z.array(z.string()),
      owner: ownerField,
      ownerEmail: ownerEmailField,
      name: z.string(),
      description: z.string(),
      datasource: z.string(),
      userIdTypes: z.array(z.string()),
      steps: z.array(populationStepValidator),
    })
    .strict(),
);

export type ApiPopulation = z.infer<typeof apiPopulationValidator>;

const apiPopulationStepInput = populationStepValidator.extend({
  rowFilters: z.array(rowFilterValidator).optional(),
});

export const apiCreatePopulationBody = z
  .strictObject({
    name: z.string().trim().min(1, "Name cannot be empty"),
    description: z.string().optional(),
    owner: requiredUnlessPersonOwnerInputField,
    projects: z.array(z.string()).optional(),
    datasource: z.string().describe("Id of the Data Source"),
    userIdTypes: z
      .array(z.string())
      .min(1)
      .describe(
        "Identifier types the Population can be joined on. Every step's fact table must support all of them",
      ),
    steps: z
      .array(apiPopulationStepInput)
      .min(1)
      .max(MAX_POPULATION_STEPS)
      .describe(
        `Steps a unit must complete, in order, to be included. Currently limited to ${MAX_POPULATION_STEPS} step with support for multiple steps coming soon.`,
      ),
  })
  .describe("Create a Population");

export const apiUpdatePopulationBody = apiCreatePopulationBody
  .omit({ datasource: true, owner: true })
  .partial()
  .extend({ owner: ownerInputField.optional() })
  .describe("Update a Population");
