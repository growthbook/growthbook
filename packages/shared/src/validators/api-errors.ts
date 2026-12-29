import { z } from "zod";

// Deliberately a standalone definition rather than a reference to
// startChecklistItemStatusValidator: keeping the error contract decoupled from
// the checklist endpoints' response shape prevents unintentional drift in the
// API surface. Keep the fields aligned with StartChecklistItemStatus.
const checklistItemSchema = z.object({
  key: z.string(),
  required: z.boolean(),
  status: z.enum(["complete", "incomplete"]),
  manual: z.boolean(),
  reason: z.string(),
  hardBlock: z.boolean().optional(),
});

export const newMetricsUpdateUnavailableReasons = [
  "no_base_snapshot",
  "not_latest_phase",
  "phase_ended",
  "unsupported_experiment_type",
  "unsupported_data_source",
  "incremental_pipeline",
  "metric_not_supported",
  "settings_changed",
  "analysis_dates_changed",
  "base_incomplete",
] as const;

const pendingDraftFailureSchema = z.object({
  featureId: z.string(),
  revisionVersion: z.number(),
  reason: z.enum([
    "merge-conflict",
    "needs-rebase",
    "needs-approval",
    "publish-error",
  ]),
});

// `rejected`: the hook threw on purpose, so `message` is for end users; else it crashed or never ran.
export const customHookErrorSchema = z.object({
  hookName: z.string(),
  rejected: z.boolean(),
  message: z.string(),
  stack: z.string().optional(),
  log: z.string().optional(),
});
export type CustomHookErrorDetail = z.infer<typeof customHookErrorSchema>;

export const apiErrorRegistry = {
  conflict: {
    status: 409,
    description: "Conflict",
    detailsSchema: z.object({ conflicts: z.array(z.unknown()) }),
  },
  checklist_incomplete: {
    status: 409,
    description:
      "An experiment start is blocked by its launch checklist or a linked Feature Flag",
    detailsSchema: z.object({
      remainingChecklistItems: z.array(checklistItemSchema),
    }),
  },
  pending_draft_publish_failed: {
    status: 409,
    description: "One or more linked feature drafts could not be published",
    detailsSchema: z.object({
      failedFeatureDrafts: z.array(pendingDraftFailureSchema),
    }),
  },
  invalid_status: {
    status: 409,
    description: "Resource is not in a valid status for this operation",
    detailsSchema: z.object({
      currentStatus: z.string(),
      expectedStatuses: z.array(z.string()),
    }),
  },
  requires_full_refresh: {
    status: 409,
    description:
      "The Incremental Pipeline needs a Full Refresh of Overall Results before this request can be served",
    detailsSchema: z.object({
      reason: z.string(),
    }),
  },
  dimension_already_up_to_date: {
    status: 409,
    description:
      "The requested dimension was already computed from the latest Overall Results",
    detailsSchema: z.object({
      overallResultsAsOf: z.string(),
    }),
  },
  metrics_already_up_to_date: {
    status: 409,
    description:
      "Every metric of the experiment that an update can compute already has results in the latest Overall Results",
    detailsSchema: z.object({
      latestSnapshotId: z
        .string()
        .describe("The snapshot of the latest Overall Results"),
    }),
  },
  snapshot_in_progress: {
    status: 409,
    description: "An update of the experiment's results is running",
    detailsSchema: z.object({
      snapshotId: z
        .string()
        .describe(
          "The snapshot of the update. Poll it to know its status. Absent when it isn't known",
        )
        .optional(),
    }),
  },
  new_metrics_update_unavailable: {
    status: 409,
    description:
      'Newly added metrics can\'t be updated on their own; send "updateScope": "all_metrics" instead',
    detailsSchema: z.object({
      reason: z.enum(newMetricsUpdateUnavailableReasons),
    }),
  },
  invalid_tracking_key: {
    status: 400,
    description:
      "The experiment tracking key doesn't match the organization's required format",
    detailsSchema: z.object({
      pattern: z.string(),
      example: z.string(),
    }),
  },
  changes_conflict: {
    status: 409,
    description:
      "Values the changes were made against were saved by someone else since they were loaded",
    detailsSchema: z.object({
      fields: z.array(z.string()),
      featureIds: z.array(z.string()),
      urlRedirectIds: z.array(z.string()),
      visualChangesetIds: z.array(z.string()),
    }),
  },
  unscoped_rule: {
    status: 422,
    description:
      "A rule applies to All Environments and All Projects, which the organization doesn't allow without `allowUnscopedRules`",
    detailsSchema: z.object({ ruleIds: z.array(z.string()) }),
  },
  custom_hook_error: {
    status: 400,
    description:
      "A custom validation hook rejected the change or failed to run",
    detailsSchema: z.object({ hooks: z.array(customHookErrorSchema) }),
  },
  invalid_dimension_changes: {
    status: 400,
    description:
      "One or more of the requested dimension changes or refreshes can't be made. Nothing was saved or started",
    detailsSchema: z.object({
      errors: z.array(
        z.object({
          path: z
            .string()
            .describe(
              "The request field the problem is about, e.g. `dimensions[0].assignmentQueries[1]`",
            ),
          message: z.string(),
        }),
      ),
    }),
  },
} satisfies Record<
  string,
  { status: number; description: string; detailsSchema: z.ZodTypeAny }
>;

export type ApiErrorCode = keyof typeof apiErrorRegistry;

export type ApiErrorDetails<C extends ApiErrorCode> = z.infer<
  (typeof apiErrorRegistry)[C]["detailsSchema"]
>;
