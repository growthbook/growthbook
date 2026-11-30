import { z } from "zod";
import { baseSchema } from "./base-model";

export const dagNodeValidator = z
  .object({
    id: z.string(),
    dependsOn: z.array(z.string()),
    // What targetId refers to
    type: z.enum(["experiment-snapshot", "experiment-signals"]),
    // The current attempt
    targetId: z.string(),
    // Earlier failed attempts
    previousTargetIds: z.array(z.string()),
    maxAttempts: z.number().int().min(1),
    // When a queued node starts: once every dependency succeeded (the
    // default), or once every dependency is finished and at least one succeeded
    startWhen: z.enum(["all-succeeded", "any-succeeded"]).optional(),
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
