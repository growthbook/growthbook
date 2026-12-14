import { z } from "zod";
import { componentSchema } from "./openapi-helpers";

const date = z.string().date();
const maxPriorVersions = 120;
const versionLimit = `A metric can have up to ${maxPriorVersions} published versions, plus one final withdrawal.`;
const populationIds = z.array(z.string().max(128)).min(1).max(32);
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
    label: z.string().max(200).optional(),
    appliesTo: z
      .object({
        exposureQueryIds: populationIds.optional(),
        identifierTypes: populationIds.optional(),
        experimentTypes: z
          .array(z.enum(["standard", "holdout"]))
          .min(1)
          .max(2)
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
        .min(1)
        .max(maxPriorVersions + 1)
        .refine((versions) => {
          if (versions.length !== maxPriorVersions + 1) return true;
          const latest = versions.reduce((a, b) =>
            a.effectiveFrom > b.effectiveFrom ? a : b,
          );
          return "withdrawn" in latest;
        }, versionLimit)
        .describe(versionLimit),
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
