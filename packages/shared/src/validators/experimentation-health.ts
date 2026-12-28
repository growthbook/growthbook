import { z } from "zod";
import { baseSchema } from "./base-model";
import { experimentQualityConfigBodyValidator } from "./experiment-quality-score";

// The organization default's `project` value
export const ORG_DEFAULT_SCOPE = "";

// Experimentation Health settings for one scope: the organization default
// or a single Project. A field left unset on a Project record inherits the
// organization default's value.
export const experimentationHealthQualitySettingsValidator = z
  .object({
    enabled: z.boolean().optional(),
    // Unset uses the built-in defaults; a Project holds only what it overrides
    config: experimentQualityConfigBodyValidator.optional(),
    // Scores at or above this count as good quality; organization default only
    threshold: z.number().int().min(0).max(100).optional(),
  })
  .strict();
export type ExperimentationHealthQualitySettings = z.infer<
  typeof experimentationHealthQualitySettingsValidator
>;

export const experimentationHealthSettingsValidator = baseSchema
  .extend({
    project: z.string(),
    quality: experimentationHealthQualitySettingsValidator.optional(),
  })
  .strict();
export type ExperimentationHealthSettingsInterface = z.infer<
  typeof experimentationHealthSettingsValidator
>;
