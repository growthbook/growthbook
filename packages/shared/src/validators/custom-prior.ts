import { z } from "zod";
import { componentSchema } from "./openapi-helpers";

const date = z.string().date();
const component = z
  .object({
    mean: z.number().finite(),
    stddev: z.number().finite().positive(),
    weight: z.number().finite().min(0).max(1),
  })
  .strict();

const fitted = z
  .object({
    effectiveFrom: date,
    fitCutoff: date,
    label: z.string().optional(),
    appliesTo: z
      .object({
        exposureQueryIds: z.array(z.string()).min(1).optional(),
        identifierTypes: z.array(z.string()).min(1).optional(),
        experimentTypes: z
          .array(z.enum(["standard", "holdout"]))
          .min(1)
          .optional(),
        minUsersPerVariation: z.number().int().nonnegative().optional(),
      })
      .strict()
      .optional(),
    maxStandardError: z.number().finite().positive().optional(),
    components: z.array(component).min(1).max(64),
  })
  .strict()
  .refine(
    (v) => v.fitCutoff < v.effectiveFrom,
    "Fit cutoff must precede the effective date",
  )
  .refine(
    (v) =>
      Math.abs(v.components.reduce((sum, c) => sum + c.weight, 0) - 1) <= 1e-6,
    "Component weights must sum to one",
  );

export const customPriorValidator = componentSchema(
  "MetricCustomPrior",
  z
    .object({
      type: z.literal("normalMixture"),
      versions: z
        .array(
          z.union([
            fitted,
            z
              .object({ effectiveFrom: date, withdrawn: z.literal(true) })
              .strict(),
          ]),
        )
        .min(1),
    })
    .strict()
    .refine(
      (p) =>
        new Set(p.versions.map((v) => v.effectiveFrom)).size ===
        p.versions.length,
      "Each prior version must have a different effective date",
    ),
);

export type MetricCustomPrior = z.infer<typeof customPriorValidator>;
export type SelectedMetricPrior = {
  type: "normalMixture";
  version: string;
  components: z.infer<typeof component>[];
  minUsersPerVariation?: number;
  maxStandardError?: number;
};

export type PriorDecision =
  | { version: string }
  | {
      skipped:
        | "noVersion"
        | "withdrawn"
        | "population"
        | "experimentOverride"
        | "previouslyUnadjusted";
    };

export type SnapshotPriorSelection =
  | { prior: SelectedMetricPrior; label?: string }
  | (Extract<PriorDecision, { skipped: string }> & { version?: string });
