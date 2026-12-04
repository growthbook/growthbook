import { z } from "zod";
import { baseSchema, eventUser, reviewAnchorSchema } from "shared/validators";

export const featureRevisionLog = z
  .object({
    featureId: z.string(),
    version: z.number(),
    user: eventUser,
    action: z.string(),
    subject: z.string(),
    value: z.string(),
    // Places a comment on a rule card (or a snapshot path).
    anchor: reviewAnchorSchema.optional(),
  })
  .strict();

export const featureRevisionLogValidator = baseSchema
  .extend(featureRevisionLog.shape)
  .strict();

export type FeatureRevisionLogInterface = z.infer<
  typeof featureRevisionLogValidator
>;
