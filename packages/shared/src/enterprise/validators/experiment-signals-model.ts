import { z } from "zod";
import { baseSchema } from "../../validators/base-model";

export const experimentSignalsValidator = baseSchema
  .extend({
    experiment: z.string(),
    phase: z.number(),
    // The Overall Results snapshot of the update these signals are for
    snapshotId: z.string(),
    status: z.enum(["queued", "success", "error"]),
    error: z.string().optional(),
  })
  .strict();

export type ExperimentSignalsInterface = z.infer<
  typeof experimentSignalsValidator
>;
