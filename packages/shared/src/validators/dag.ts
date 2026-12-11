import { z } from "zod";
import { baseSchema } from "./base-model";

export const dagNodeValidator = z
  .object({
    id: z.string(),
    dependsOn: z.array(z.string()),
    // Whether a failed dependency still lets this node start. Absent means
    // "succeeded".
    startsWhenDependencies: z.enum(["succeeded", "finished"]).optional(),
    // What targetId refers to
    type: z.enum(["experiment-snapshot", "dimension-findings-cleanup"]),
    // The current attempt
    targetId: z.string(),
    // Set while targetId is a retry that was reserved but may not be stored
    // yet, absent otherwise
    retryPending: z.literal(true).optional(),
    // Earlier failed attempts
    previousTargetIds: z.array(z.string()),
    maxAttempts: z.number().int().min(1),
  })
  .strict();

export const dagValidator = baseSchema
  .extend({
    status: z.enum(["active", "done"]),
    nodes: z.array(dagNodeValidator),
  })
  .strict();

export type DagNode = z.infer<typeof dagNodeValidator>;
export type DagInterface = z.infer<typeof dagValidator>;
