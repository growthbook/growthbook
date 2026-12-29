import { z } from "zod";
import { statsEngines, MAX_DESCRIPTION_LENGTH } from "shared/constants";
import { MAX_HOLDOUT_SIZE, holdoutStage } from "../util/holdouts";
import {
  apiAssignmentQueryInputFields,
  apiAssignmentQueryResponseFields,
} from "./assignment-query-field";
import { apiBaseSchema } from "./base-model";
import { featureEnvironment } from "./features";
import { namedSchema } from "./openapi-helpers";
import {
  optionalOwnerInputField,
  ownerEmailField,
  ownerField,
  ownerInputField,
} from "./owner-field";
import { booleanQueryField, savedGroupTargeting } from "./shared";
import {
  GENERIC_NAME_DESCRIPTION,
  MARKDOWN_DESCRIPTION,
  TAGS_DESCRIPTION,
} from "./api-field-descriptions";

export const holdoutLinkedItemValidator = z.object({
  dateAdded: z.date(),
  id: z.string(),
});

const statusUpdateScheduleValidator = z.object({
  startAt: z.date().optional(),
  startAnalysisPeriodAt: z.date().optional(),
  stopAt: z.date().optional(),
});

const nextScheduledStatusUpdateValidator = z.object({
  type: z.enum(["start", "startAnalysisPeriod", "stop"]),
  date: z.date(),
});

export type HoldoutNextScheduledStatusUpdate = z.infer<
  typeof nextScheduledStatusUpdateValidator
>;

// An entry the holdout lists whose experiment or Feature Flag doesn't point
// back: deleted, or moved off it without the holdout's side catching up.
export const holdoutMissingLinkValidator = z.object({
  id: z.string(),
  // Null once it's deleted.
  name: z.string().nullable(),
  problem: z.enum(["deleted", "unlinked"]),
});
export type HoldoutMissingLink = z.infer<typeof holdoutMissingLinkValidator>;
export type HoldoutMissingLinkage = {
  experiments: HoldoutMissingLink[];
  features: HoldoutMissingLink[];
};

export const holdoutValidator = z
  .object({
    id: z.string(),
    organization: z.string(),
    dateCreated: z.date(),
    dateUpdated: z.date(),
    projects: z.array(z.string()),
    name: z.string(),
    skipAsDefaultHoldout: z.boolean().optional(),
    experimentId: z.string(),
    linkedExperiments: z.record(z.string(), holdoutLinkedItemValidator),
    linkedFeatures: z.record(z.string(), holdoutLinkedItemValidator),
    environmentSettings: z.record(z.string(), featureEnvironment),
    analysisStartDate: z.date().optional(),
    // May be undefined for holdouts created before scheduling was added
    // Set to null when the schedule is deleted
    statusUpdateSchedule: statusUpdateScheduleValidator.optional().nullable(),
    // Set to null when the schedule is complete or deleted
    nextScheduledStatusUpdate: nextScheduledStatusUpdateValidator
      .optional()
      .nullable(),
  })
  .strict();

const _holdoutStringDatesValidator = holdoutValidator
  .omit({
    dateCreated: true,
    dateUpdated: true,
    analysisStartDate: true,
    statusUpdateSchedule: true,
    nextScheduledStatusUpdate: true,
    linkedExperiments: true,
    linkedFeatures: true,
  })
  .extend({
    dateCreated: z.string(),
    dateUpdated: z.string(),
    analysisStartDate: z.string().optional(),
    statusUpdateSchedule: z
      .object({
        startAt: z.string().optional(),
        startAnalysisPeriodAt: z.string().optional(),
        stopAt: z.string().optional(),
      })
      .optional(),
    nextScheduledStatusUpdate: z
      .object({
        type: z.enum(["start", "startAnalysisPeriod", "stop"]),
        date: z.string(),
      })
      .optional()
      .nullable(),
    linkedExperiments: z.record(
      z.string(),
      holdoutLinkedItemValidator
        .omit({ dateAdded: true })
        .extend({ dateAdded: z.string() }),
    ),
    linkedFeatures: z.record(
      z.string(),
      holdoutLinkedItemValidator
        .omit({ dateAdded: true })
        .extend({ dateAdded: z.string() }),
    ),
  })
  .strict();

export type HoldoutInterface = z.infer<typeof holdoutValidator>;
export type HoldoutInterfaceStringDates = z.infer<
  typeof _holdoutStringDatesValidator
>;

export const createHoldoutInputValidator = z.object({
  name: z.string(),
  description: z.string().max(MAX_DESCRIPTION_LENGTH).optional(),
  projects: z.array(z.string()).optional(),
  owner: optionalOwnerInputField,
  tags: z.array(z.string()).optional(),
  skipAsDefaultHoldout: z.boolean().optional(),

  hashAttribute: z.string().optional(),
  holdoutSize: z.number().positive().max(MAX_HOLDOUT_SIZE).optional(),
  measurementSize: z.number().positive().max(1).optional(),
  targetingCondition: z.string().optional(),
  savedGroups: z.array(savedGroupTargeting).optional(),

  datasourceId: z.string().optional(),
  assignmentQueryId: z.string().optional(),
  assignmentQueryIdentifierType: z.string().optional(),
  goalMetrics: z.array(z.string()).optional(),
  secondaryMetrics: z.array(z.string()).optional(),

  environmentSettings: z.record(z.string(), featureEnvironment).optional(),
  statsEngine: z.enum(statsEngines).optional(),
  customFields: z.record(z.string(), z.any()).optional(),
});

export type CreateHoldoutInput = z.infer<typeof createHoldoutInputValidator>;

// ---------------------------------------------------------------------------
// API validators
// ---------------------------------------------------------------------------

const apiHoldoutVariation = z.object({
  variationId: z.string(),
  key: z.string(),
  name: z.string(),
  description: z.string().max(MAX_DESCRIPTION_LENGTH).optional(),
});

const apiHoldoutEnvironment = z.object({
  enabled: z
    .boolean()
    .describe("Whether the Holdout is active in this environment."),
});

const apiHoldoutLinkedItem = z.object({
  id: z.string(),
  dateAdded: z.iso.datetime(),
});

/**
 * The share of traffic held out, as a proportion. Stored internally, together
 * with `measurementSize`, as the experiment phase's `coverage` and
 * `variationWeights`.
 */
const holdoutSizeField = z
  .number()
  .positive("Holdout size must be greater than 0")
  .max(MAX_HOLDOUT_SIZE)
  .describe(
    "Proportion of traffic placed in the holdout group (e.g. 0.05 for 5%). Must be greater than 0 and at most 0.5.",
  );

const measurementSizeField = z
  .number()
  .positive("Measurement group size must be greater than 0")
  .max(1)
  .describe(
    "Proportion of traffic sampled from outside the holdout group to compare against it (e.g. 0.05 for 5%). Together with `holdoutSize`, at most 1.",
  );

const apiHoldoutStatusUpdateSchedule = z
  .object({
    startAt: z.iso
      .datetime()
      .describe(
        "ISO datetime to move the Holdout from `draft` to `running`. Must be in the future while the Holdout is still a draft.",
      )
      .optional(),
    startAnalysisPeriodAt: z.iso
      .datetime()
      .describe(
        "ISO datetime to move the Holdout from `running` to `analysis-period`. Requires `startAt` while the Holdout is still a draft.",
      )
      .optional(),
    stopAt: z.iso
      .datetime()
      .describe(
        "ISO datetime to stop the Holdout. Requires `startAnalysisPeriodAt` unless the analysis period has already begun.",
      )
      .optional(),
  })
  .describe(
    "Automatic stage transitions for the Holdout. Dates must be consecutive: `startAt` before `startAnalysisPeriodAt` before `stopAt`. Send `null` to delete the schedule.",
  );

/**
 * Read shape for a Holdout. A Holdout is stored as two documents — the holdout
 * itself and a companion experiment of type `holdout` — and this schema merges
 * both so callers never have to know which half a field lives on.
 */
export const apiHoldoutValidator = namedSchema(
  "Holdout",
  apiBaseSchema.safeExtend({
    name: z.string(),
    description: z.string().max(MAX_DESCRIPTION_LENGTH),
    projects: z
      .array(z.string())
      .describe(
        "Project IDs this Holdout applies to. An empty array means All Projects.",
      ),
    owner: ownerField,
    ownerEmail: ownerEmailField,
    tags: z.array(z.string()),
    archived: z.boolean(),
    stage: z
      .enum(holdoutStage)
      .describe(
        "Lifecycle stage of the Holdout. Use the start, start-analysis, and stop endpoints to move through the lifecycle.",
      ),
    trackingKey: z.string(),
    experimentId: z
      .string()
      .describe(
        "ID of the companion experiment that stores this Holdout's analysis. Use it with the experiment results endpoints (e.g. GET /experiments/{experimentId}/results). Pass phase=0 for results across the whole Holdout period, or phase=1 for results limited to the analysis period.",
      ),
    skipAsDefaultHoldout: z
      .boolean()
      .describe(
        "When true, this Holdout is not selected automatically when creating Feature Flags or experiments in Projects assigned to the Holdout.",
      ),

    // Targeting and sizing
    holdoutSize: holdoutSizeField,
    measurementSize: measurementSizeField,
    hashAttribute: z
      .string()
      .describe("Attribute used to assign users to the Holdout."),
    seed: z
      .string()
      .describe("Seed for the hash function. Defaults to the tracking key."),
    hashVersion: z
      .union([z.literal(1), z.literal(2)])
      .describe("Hash algorithm version for bucketing."),
    coverage: z
      .number()
      .describe(
        "Proportion of traffic included in the Holdout experiment: `holdoutSize` plus `measurementSize`.",
      ),
    trafficSplit: z
      .array(z.object({ variationId: z.string(), weight: z.number() }))
      .describe(
        "Per-variation weights, in the same order as `variations`. The first variation is the holdout group.",
      ),
    targetingCondition: z
      .string()
      .describe("Targeting condition as a JSON string."),
    savedGroupTargeting: z.array(savedGroupTargeting).optional(),

    // Analysis settings
    datasourceId: z.string(),
    ...apiAssignmentQueryResponseFields("assignmentQuery"),
    goalMetrics: z.array(z.string()),
    secondaryMetrics: z.array(z.string()),
    statsEngine: z
      .enum(statsEngines)
      .describe("Statistics engine used to analyze this Holdout.")
      .optional(),
    variations: z.array(apiHoldoutVariation),

    environments: z
      .record(z.string(), apiHoldoutEnvironment)
      .describe(
        "Per-environment state, keyed by environment ID. Environments not present are disabled.",
      ),

    linkedFeatures: z
      .array(apiHoldoutLinkedItem)
      .describe(
        "Feature Flags held out by this Holdout. Manage these through the Feature Flag endpoints.",
      ),
    linkedExperiments: z
      .array(apiHoldoutLinkedItem)
      .describe(
        "Experiments held out by this Holdout. Manage these through the experiment endpoints.",
      ),

    dateStarted: z.iso.datetime().optional(),
    analysisStartDate: z.iso
      .datetime()
      .describe("When the Holdout entered its analysis period.")
      .optional(),
    dateStopped: z.iso.datetime().optional(),

    statusUpdateSchedule: apiHoldoutStatusUpdateSchedule.nullable().optional(),
    nextScheduledStatusUpdate: z
      .object({
        type: z.enum(["start", "startAnalysisPeriod", "stop"]),
        date: z.iso.datetime(),
      })
      .describe("The next stage transition that will run automatically.")
      .nullable()
      .optional(),
  }),
);

export type ApiHoldoutInterface = z.infer<typeof apiHoldoutValidator>;

export const apiListHoldoutsValidator = {
  bodySchema: z.never(),
  querySchema: z.strictObject({
    projectId: z.string().optional(),
    datasourceId: z.string().optional(),
    stage: z.enum(holdoutStage).optional(),
    archived: booleanQueryField.describe(
      "Filter by archived state. Omit to return both archived and unarchived Holdouts.",
    ),
  }),
  paramsSchema: z.never(),
};

export const apiCreateHoldoutBody = z.strictObject({
  name: z
    .string()
    .min(1, "Holdout name cannot be empty")
    .describe(GENERIC_NAME_DESCRIPTION),
  description: z
    .string()
    .max(MAX_DESCRIPTION_LENGTH)
    .describe(MARKDOWN_DESCRIPTION)
    .optional(),
  projects: z
    .array(z.string())
    .describe(
      "Project IDs this Holdout applies to. Omit or send an empty array for All Projects.",
    )
    .optional(),
  owner: ownerInputField.optional(),
  tags: z.array(z.string()).describe(TAGS_DESCRIPTION).optional(),
  skipAsDefaultHoldout: z
    .boolean()
    .describe(
      "When true, this Holdout is not selected automatically when creating Feature Flags or Experiments in Projects assigned to the Holdout.",
    )
    .optional(),

  holdoutSize: holdoutSizeField
    .describe(
      "Proportion of traffic held out, expressed as a decimal (e.g. 0.05 for 5%). Defaults to 0.05. Maximum 0.5.",
    )
    .optional(),
  measurementSize: measurementSizeField
    .describe(
      "Proportion of traffic sampled from outside the holdout group to compare against it, expressed as a decimal (e.g. 0.05 for 5%). Defaults to `holdoutSize`. Together with `holdoutSize`, at most 1.",
    )
    .optional(),
  hashAttribute: z.string().optional(),
  targetingCondition: z
    .string()
    .describe("Targeting condition as a JSON string.")
    .optional(),
  savedGroupTargeting: z.array(savedGroupTargeting).optional(),

  datasourceId: z.string().optional(),
  ...apiAssignmentQueryInputFields("assignmentQuery"),
  goalMetrics: z.array(z.string()).optional(),
  secondaryMetrics: z.array(z.string()).optional(),
  statsEngine: z
    .enum(statsEngines)
    .describe("Statistics engine used to analyze this Holdout.")
    .optional(),

  environments: z
    .record(z.string(), apiHoldoutEnvironment)
    .describe(
      "Per-environment state, keyed by environment ID. Environments not listed are disabled.",
    )
    .optional(),

  statusUpdateSchedule: apiHoldoutStatusUpdateSchedule.optional(),
});

export type ApiCreateHoldoutBody = z.infer<typeof apiCreateHoldoutBody>;

export const apiUpdateHoldoutBody = z.strictObject({
  name: z
    .string()
    .min(1, "Holdout name cannot be empty")
    .describe(GENERIC_NAME_DESCRIPTION)
    .optional(),
  description: z
    .string()
    .max(MAX_DESCRIPTION_LENGTH)
    .describe(MARKDOWN_DESCRIPTION)
    .optional(),
  projects: z
    .array(z.string())
    .describe(
      "Project IDs this Holdout applies to. Send an empty array for All Projects.",
    )
    .optional(),
  owner: ownerInputField.optional(),
  tags: z.array(z.string()).describe(TAGS_DESCRIPTION).optional(),
  archived: z.boolean().optional(),
  skipAsDefaultHoldout: z
    .boolean()
    .describe(
      "When true, this Holdout is not selected automatically when creating Feature Flags or Experiments in Projects assigned to the Holdout.",
    )
    .optional(),

  holdoutSize: holdoutSizeField
    .describe(
      "Proportion of traffic placed in the holdout group (e.g. 0.05 for 5%). Must be greater than 0 and at most 0.5. To change it, send it together with `measurementSize`.",
    )
    .optional(),
  measurementSize: measurementSizeField
    .describe(
      "Proportion of traffic sampled from outside the holdout group to compare against it (e.g. 0.05 for 5%). Together with `holdoutSize`, at most 1. To change it, send it together with `holdoutSize`.",
    )
    .optional(),
  hashAttribute: z.string().optional(),
  targetingCondition: z.string().optional(),
  savedGroupTargeting: z.array(savedGroupTargeting).optional(),

  datasourceId: z.string().optional(),
  ...apiAssignmentQueryInputFields("assignmentQuery"),
  goalMetrics: z.array(z.string()).optional(),
  secondaryMetrics: z.array(z.string()).optional(),
  statsEngine: z
    .enum(statsEngines)
    .describe("Statistics engine used to analyze this Holdout.")
    .optional(),

  environments: z
    .record(z.string(), apiHoldoutEnvironment)
    .describe(
      "Replaces the entire per-environment state. Environments not listed are disabled.",
    )
    .optional(),

  statusUpdateSchedule: apiHoldoutStatusUpdateSchedule.nullable().optional(),
});

export type ApiUpdateHoldoutBody = z.infer<typeof apiUpdateHoldoutBody>;

/**
 * Update fields stored on the holdout document itself. `name` is deliberately
 * absent — it lives on both documents and is mirrored explicitly.
 */
export const HOLDOUT_API_UPDATE_FIELDS = [
  "projects",
  "skipAsDefaultHoldout",
] as const satisfies readonly (keyof ApiUpdateHoldoutBody)[];

/**
 * Update fields stored on the companion experiment document. `owner` is absent
 * because it must be resolved to a user id first, so it is handled separately.
 */
export const HOLDOUT_API_EXPERIMENT_UPDATE_FIELDS = [
  "description",
  "tags",
  "archived",
  "goalMetrics",
  "secondaryMetrics",
  "statsEngine",
] as const satisfies readonly (keyof ApiUpdateHoldoutBody)[];

/**
 * Update fields applied to the holdout's companion experiment.
 */
export const HOLDOUT_API_TARGETING_UPDATE_FIELDS = [
  "holdoutSize",
  "measurementSize",
  "hashAttribute",
  "targetingCondition",
  "savedGroupTargeting",
] as const satisfies readonly (keyof ApiUpdateHoldoutBody)[];

export const apiHoldoutActionValidator = {
  paramsSchema: z.strictObject({ id: z.string() }),
  bodySchema: z.never(),
  querySchema: z.never(),
};

export const apiHoldoutActionReturn = z.object({
  holdout: apiHoldoutValidator,
});
