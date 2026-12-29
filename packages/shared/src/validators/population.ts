import { z } from "zod";
import { MAX_POPULATION_STEPS } from "shared/populations";
import { DELETED_PHASE } from "../experiments/phases";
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

export const factTablePopulationStepValidator = z.strictObject({
  source: factTablePopulationSourceValidator,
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

export const experimentExposurePopulationSourceValidator = z.strictObject({
  type: z.literal("experimentExposure"),
  experimentId: z.string(),
});

const phaseIndexValidator = z.number().int().min(0);

// Members are the units exposed to the experiment during one phase.
export const experimentExposurePopulationStepValidator = z.strictObject({
  source: experimentExposurePopulationSourceValidator,
  phase: phaseIndexValidator
    .optional()
    .describe("Index of the experiment phase. Omit to follow the latest phase"),
  variationIds: z
    .array(z.string())
    .optional()
    .describe("Limit members to these variations. Omit to include all"),
});

// Only a saved Population's pin is marked when its phase is deleted.
const savedExperimentExposurePopulationStepValidator =
  experimentExposurePopulationStepValidator.extend({
    phase: z
      .union([phaseIndexValidator, z.literal(DELETED_PHASE)])
      .optional()
      .describe(
        `Index of the experiment phase, or "${DELETED_PHASE}" if that phase was deleted. Omit to follow the latest phase`,
      ),
  });

export const populationStepValidator = z.union([
  factTablePopulationStepValidator,
  savedExperimentExposurePopulationStepValidator,
]);

// A copy of a step that still names the same members later. An experiment
// step pins its phase by position, which moves when phases change.
const experimentExposurePopulationStepSnapshotValidator =
  savedExperimentExposurePopulationStepValidator.extend({
    phaseStartDate: z.string(),
  });

export const populationStepSnapshotValidator = z.union([
  factTablePopulationStepValidator,
  experimentExposurePopulationStepSnapshotValidator,
]);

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
export type FactTablePopulationStep = z.infer<
  typeof factTablePopulationStepValidator
>;
export type ExperimentExposurePopulationStep = z.infer<
  typeof experimentExposurePopulationStepValidator
>;
export type SavedExperimentExposurePopulationStep = z.infer<
  typeof savedExperimentExposurePopulationStepValidator
>;
export type PopulationStep = z.infer<typeof populationStepValidator>;
export type PopulationStepSnapshot = z.infer<
  typeof populationStepSnapshotValidator
>;
/** Where a step's members come from. */
export type PopulationSource = PopulationStep["source"];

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

const apiPopulationStepInput = z.union([
  factTablePopulationStepValidator.extend({
    rowFilters: z.array(rowFilterValidator).optional(),
  }),
  experimentExposurePopulationStepValidator,
]);

export type ApiPopulationStepInput = z.infer<typeof apiPopulationStepInput>;

export const apiCreatePopulationBody = z
  .strictObject({
    name: z.string().trim().min(1, "Name cannot be empty"),
    description: z.string().optional(),
    owner: requiredUnlessPersonOwnerInputField,
    projects: z
      .array(z.string())
      .optional()
      .describe(
        "Ids of the Projects the Population is in. An empty list means all Projects, which is the default for a new Population. The Data Source, every fact table and every experiment must be in each of these Projects, or in all Projects",
      ),
    datasource: z.string().describe("Id of the Data Source"),
    userIdTypes: z
      .array(z.string())
      .min(1)
      .describe(
        "Identifier types the Population can be joined on. Every step's fact table or experiment assignment query must support all of them",
      ),
    steps: z
      .array(apiPopulationStepInput)
      .min(1)
      .max(MAX_POPULATION_STEPS)
      .describe(
        `Steps a unit must complete, in order, to be included. A fact table step's members are the units with matching rows in each date bucket. An experiment exposure step's members are the units exposed to a standard experiment during one phase, from their first exposure on. Currently limited to ${MAX_POPULATION_STEPS} step with support for multiple steps coming soon.`,
      ),
  })
  .describe("Create a Population");

export const apiUpdatePopulationBody = apiCreatePopulationBody
  .omit({ datasource: true, owner: true })
  .partial()
  .extend({ owner: ownerInputField.optional() })
  .describe("Update a Population");
