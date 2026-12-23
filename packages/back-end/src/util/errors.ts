import {
  ApiErrorCode,
  ApiErrorDetails,
  apiErrorRegistry,
} from "shared/validators";
import { experimentFieldLabels } from "shared/experiments";
import { capitalizeFirstCharacter } from "shared/util";
import type { PublishGate } from "back-end/src/revisions/publishGates";
import { IS_CLOUD } from "back-end/src/util/secrets";

// Self-hosted suspensions come from the instance's own admin, not GrowthBook
export function suspendedMessage(
  subject: "Your account" | "This organization",
) {
  return `${subject} has been suspended. Please contact ${
    IS_CLOUD ? "support@growthbook.io" : "your GrowthBook administrator"
  } for assistance.`;
}

export abstract class ApiError<C extends ApiErrorCode> extends Error {
  readonly code: C;
  readonly status: number;
  readonly details: ApiErrorDetails<C>;

  constructor(code: C, message: string, details: ApiErrorDetails<C>) {
    super(message);
    this.code = code;
    this.status = apiErrorRegistry[code].status;
    this.details = details;
    this.name = "ApiError";
  }
}

export class ChecklistIncompleteError extends ApiError<"checklist_incomplete"> {
  constructor(
    message: string,
    remainingChecklistItems: ApiErrorDetails<"checklist_incomplete">["remainingChecklistItems"],
    readonly gates: PublishGate[],
  ) {
    super("checklist_incomplete", message, { remainingChecklistItems });
    this.name = "ChecklistIncompleteError";
  }
}

export class CustomHookError extends ApiError<"custom_hook_error"> {
  constructor(
    message: string,
    hooks: ApiErrorDetails<"custom_hook_error">["hooks"],
  ) {
    super("custom_hook_error", message, { hooks });
    this.name = "CustomHookError";
  }
}

export class InvalidDimensionChangesError extends ApiError<"invalid_dimension_changes"> {
  constructor(
    errors: ApiErrorDetails<"invalid_dimension_changes">["errors"],
    intro = "These dimension changes can't be made, so nothing was saved:",
  ) {
    super(
      "invalid_dimension_changes",
      [intro, ...errors.map((e) => `- ${e.path}: ${e.message}`)].join("\n"),
      { errors },
    );
    this.name = "InvalidDimensionChangesError";
  }
}

// Message is supplied by the caller (typically via formatPendingDraftFailureMessage
// in services/experiment-feature) to keep this module free of back-end imports
// — errors.ts is loaded by licenseUtil and other low-level modules.
export class PendingDraftPublishFailedError extends ApiError<"pending_draft_publish_failed"> {
  constructor(
    message: string,
    failedFeatureDrafts: ApiErrorDetails<"pending_draft_publish_failed">["failedFeatureDrafts"],
  ) {
    super("pending_draft_publish_failed", message, { failedFeatureDrafts });
    this.name = "PendingDraftPublishFailedError";
  }
}

export class InvalidStatusError extends ApiError<"invalid_status"> {
  constructor(
    message: string,
    currentStatus: string,
    expectedStatuses: string[],
  ) {
    super("invalid_status", message, {
      currentStatus,
      expectedStatuses,
    });
    this.name = "InvalidStatusError";
  }
}

export class InvalidTrackingKeyError extends ApiError<"invalid_tracking_key"> {
  constructor(message: string, pattern: string, example: string) {
    super("invalid_tracking_key", message, { pattern, example });
    this.name = "InvalidTrackingKeyError";
  }
}

// "A", "A and B", "A, B, and C", as Intl.ListFormat joins them.
export const joinList = (names: string[]) =>
  names.length < 3
    ? names.join(" and ")
    : `${names.slice(0, -1).join(", ")}, and ${names[names.length - 1]}`;

export class ChangesConflictError extends ApiError<"changes_conflict"> {
  constructor(details: ApiErrorDetails<"changes_conflict">, message?: string) {
    const names = [
      ...experimentFieldLabels(details.fields),
      ...details.featureIds.map((id) => `Feature Flag ${id}`),
      ...details.urlRedirectIds.map((id) => `URL Redirect ${id}`),
      ...details.visualChangesetIds.map(
        (id) => `AI Visual Editor change ${id}`,
      ),
    ];
    super(
      "changes_conflict",
      message ??
        `${capitalizeFirstCharacter(joinList(names))} changed since you loaded ${names.length === 1 ? "it" : "them"}. Reload to see the latest, then make your changes again.`,
      details,
    );
    this.name = "ChangesConflictError";
  }
}

export class UnscopedRuleError extends ApiError<"unscoped_rule"> {
  constructor(count: number, ruleIds: string[]) {
    super(
      "unscoped_rule",
      `${count === 1 ? "This rule applies" : `${count} rules apply`} to All Environments and All Projects. Your organization requires rules to target specific environments or Projects.`,
      { ruleIds },
    );
    this.name = "UnscopedRuleError";
  }
}

export class MissingDatasourceParamsError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "MissingDatasourceParamsError";
  }
}

export class DataSourceNotSupportedError extends Error {
  constructor() {
    super("This data source is not supported yet.");
    this.name = "DataSourceNotSupportedError";
  }
}

export class SQLExecutionError extends Error {
  query: string;
  constructor(message: string, query: string) {
    super(message);
    this.name = "SQLExecutionError";
    this.query = query;
  }
}

export class UnrecoverableApiError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "UnrecoverableApiError";
  }
}

export class LicenseServerError extends Error {
  status: number;

  constructor(message: string, status: number) {
    super(message);
    this.status = status;
    this.name = "LicenseServerError";
  }
}

export class VercelInstallationNotFound extends Error {}

// Thrown before a held request's first write; runApiHandler turns it into a 202.
export class ConfirmationRequiredError extends Error {
  status = 202;
  constructor(
    readonly body: Record<string, unknown>,
    readonly headers: Record<string, string>,
  ) {
    super(String(body.message));
    this.name = "ConfirmationRequiredError";
  }
}

export class BadRequestError extends Error {
  status = 400;
  constructor(message: string) {
    super(message);
    this.name = "BadRequestError";
  }
}

// Refused for values that don't match a schema. A caller with bypass authority
// may re-submit with `skipSchemaValidation`.
export class SchemaValidationError extends BadRequestError {}

export class UnauthorizedError extends Error {
  status = 401;
  constructor(message: string) {
    super(message);
    this.name = "UnauthorizedError";
  }
}

// A plan limit was hit and paying (upgrading) is the way past it.
export class PaymentRequiredError extends Error {
  status = 402;
  constructor(message: string) {
    super(message);
    this.name = "PaymentRequiredError";
  }
}

export class ForbiddenError extends Error {
  status = 403;
  constructor(message: string) {
    super(message);
    this.name = "ForbiddenError";
  }
}

export class PlanDoesNotAllowError extends Error {
  status = 403;
  constructor(message: string) {
    super(message);
    this.name = "PlanDoesNotAllowError";
  }
}

export class NotFoundError extends Error {
  status = 404;
  constructor(message?: string) {
    super(message ?? "Not found");
    this.name = "NotFoundError";
  }
}

// Generic 409. Stays as a plain Error so the response body is just `{ message }`
// — preserving the legacy shape for callers that don't have structured conflict
// details (e.g. namespace endpoints). Use MergeConflictError for callers that
// do have a list of conflicts to surface.
export class ConflictError extends Error {
  status = 409;
  constructor(message: string) {
    super(message);
    this.name = "ConflictError";
  }
}

export class TooManyRequestsError extends Error {
  status = 429;
  constructor(message: string) {
    super(message);
    this.name = "TooManyRequestsError";
  }
}

// The org's soft cap on drafts per feature; `overrideDraftLimit` gets past it.
export class DraftLimitError extends ConflictError {
  constructor(message: string) {
    super(message);
    this.name = "DraftLimitError";
  }
}

export class MergeConflictError extends ApiError<"conflict"> {
  constructor(message: string, conflicts: unknown[]) {
    super("conflict", message, { conflicts });
    this.name = "MergeConflictError";
  }
}

/**
 * A bulk publish failed after claims and compensated; `items` carries the
 * honest per-item outcome, serialized top-level in the 500 body. The endpoint
 * remaps item identifiers to the caller's vocabulary before rethrowing. Lives
 * here (the leaf error module) so the response serializer can match on it
 * without importing the orchestrator's model graph.
 */
export class BulkPublishCommitError extends Error {
  status = 500;
  items: unknown[];
  constructor(message: string, items: unknown[]) {
    super(message);
    this.name = "BulkPublishCommitError";
    this.items = items;
  }
}

export class BulkImportPartialFailureError extends Error {
  status: number;
  counts: Record<string, number>;
  errors: unknown[];
  constructor(
    message: string,
    counts: Record<string, number>,
    errors: unknown[],
    status = 400,
  ) {
    super(message);
    this.name = "BulkImportPartialFailureError";
    this.status = status;
    this.counts = counts;
    this.errors = errors;
  }
}

export class SoftWarningError extends Error {
  status = 422;
  warnings: string[];
  constructor(message: string, warnings: string[]) {
    super(message);
    this.name = "SoftWarningError";
    this.warnings = warnings;
  }
}

// A publish failure that should not be retried on a later tick: a stale guard
// fingerprint (the acknowledged conflict set no longer matches), a missing
// arming user, or a deterministic validation rejection of the staged state
// (block-mode schema/invariant violations, the descendant schema-safety gate)
// — retrying produces the identical failure, so the poller gives up on the
// FIRST occurrence, parks the draft, and fires `revision.publishFailed`.
// Failures a later tick plausibly resolves on its own (merge claim races,
// sibling publish locks, an incomplete pre-launch checklist, transient infra)
// stay ordinary errors and retry to the attempt cap. The
// `terminalPublishFailure` flag lets the classifier recognize it even across
// module/re-throw boundaries where `instanceof` can be unreliable. Still a 400
// for synchronous (manual) callers.
export class TerminalPublishError extends Error {
  status = 400;
  readonly terminalPublishFailure = true;
  constructor(message: string) {
    super(message);
    this.name = "TerminalPublishError";
  }
}

export function isTerminalPublishError(error: unknown): boolean {
  if (error instanceof TerminalPublishError) return true;
  return (
    !!error &&
    typeof error === "object" &&
    (error as { terminalPublishFailure?: unknown }).terminalPublishFailure ===
      true
  );
}

export class InternalServerError extends Error {
  status = 500;
  constructor(message: string) {
    super(message);
    this.name = "InternalServerError";
  }
}

// A queued snapshot whose source is not the run that built the current tables,
// so it belongs to a cycle that a later update replaced.
export class QueuedSnapshotSupersededError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "QueuedSnapshotSupersededError";
  }
}

// Another advance holds a ramp schedule's advance lock. Transient: callers
// either retry briefly (user-initiated actions) or defer to the scheduler.
export class RampAdvanceLockBusyError extends Error {
  status = 409;
  constructor(message: string) {
    super(message);
    this.name = "RampAdvanceLockBusyError";
  }
}

export class ExperimentIncrementalPipelineRequiresFullRefreshError extends ApiError<"requires_full_refresh"> {
  constructor(reason: string) {
    super("requires_full_refresh", reason, {
      reason,
    });
    this.name = "ExperimentIncrementalPipelineRequiresFullRefreshError";
  }
}

export class DimensionAlreadyUpToDateError extends ApiError<"dimension_already_up_to_date"> {
  constructor(message: string, overallResultsAsOf: string) {
    super("dimension_already_up_to_date", message, {
      overallResultsAsOf,
    });
    this.name = "DimensionAlreadyUpToDateError";
  }
}

export class MetricsAlreadyUpToDateError extends ApiError<"metrics_already_up_to_date"> {
  constructor(latestSnapshotId: string) {
    super(
      "metrics_already_up_to_date",
      "Every metric of this experiment that an update can compute already has results in the latest update.",
      { latestSnapshotId },
    );
    this.name = "MetricsAlreadyUpToDateError";
  }
}

export class SnapshotInProgressError extends ApiError<"snapshot_in_progress"> {
  constructor(snapshotId: string | null) {
    super(
      "snapshot_in_progress",
      "An update is already running for this experiment. Try again when it finishes.",
      snapshotId ? { snapshotId } : {},
    );
    this.name = "SnapshotInProgressError";
  }
}

export type NewMetricsUpdateUnavailableReason =
  ApiErrorDetails<"new_metrics_update_unavailable">["reason"];

const NEW_METRICS_UPDATE_UNAVAILABLE_MESSAGES: Record<
  NewMetricsUpdateUnavailableReason,
  string
> = {
  no_base_snapshot:
    'This experiment has no results to add metrics to yet. Send "updateScope": "all_metrics" to compute every metric.',
  not_latest_phase:
    "Only the current phase's results can be updated for newly added metrics.",
  phase_ended:
    'This phase has ended, so newly added metrics can\'t be updated on their own. Send "updateScope": "all_metrics" instead.',
  unsupported_experiment_type:
    'Bandits and holdouts can\'t update newly added metrics on their own. Send "updateScope": "all_metrics" instead.',
  unsupported_data_source:
    'This Data Source analyzes every metric in one query, so newly added metrics can\'t be updated on their own. Send "updateScope": "all_metrics" instead.',
  incremental_pipeline:
    'The experiment\'s Incremental Pipeline tables don\'t match its latest results, for example because a later update failed. Send "updateScope": "all_metrics" to fix this.',
  metric_not_supported:
    'The latest results ran on a different pipeline than this experiment\'s metrics need now, so newly added metrics can\'t be updated on their own. Send "updateScope": "all_metrics" instead.',
  settings_changed:
    'The last update\'s results can\'t be reused for newly added metrics. Send "updateScope": "all_metrics" instead.',
  analysis_dates_changed:
    'The analysis dates changed by a day or more since the latest results, so newly added metrics would cover different dates than the other metrics. Send "updateScope": "all_metrics" instead.',
  base_incomplete:
    'The last update\'s results are incomplete, so they can\'t be reused. Send "updateScope": "all_metrics" instead.',
};

export class NewMetricsUpdateUnavailableError extends ApiError<"new_metrics_update_unavailable"> {
  constructor(
    reason: NewMetricsUpdateUnavailableReason,
    message: string = NEW_METRICS_UPDATE_UNAVAILABLE_MESSAGES[reason],
  ) {
    super("new_metrics_update_unavailable", message, { reason });
    this.name = "NewMetricsUpdateUnavailableError";
  }
}

// Snapshot failures that repeat on every retry; auto-updates get disabled, even for bandits
export class UnrecoverableSnapshotError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "UnrecoverableSnapshotError";
  }
}

// Some errors are part of normal operation and shouldn't pollute
// error-level logs or Sentry. Add cases here as we identify them.
export function shouldSkipErrorLog(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;

  // express-jwt wraps the underlying jsonwebtoken error under `inner`.
  // A TokenExpiredError fires every time a logged-in tab makes a request
  // after its JWT lifespan; the front-end silently refreshes and retries.
  const inner = (err as { inner?: { name?: string } }).inner;
  if (inner?.name === "TokenExpiredError") return true;

  return false;
}

export function getErrorMessage(error: unknown, fallback?: string): string {
  if (error instanceof Error) return error.message;
  if (typeof error === "string") return error;
  if (error && typeof error === "object" && "message" in error) {
    const { message } = error as { message: unknown };
    if (typeof message === "string") return message;
    if (message != null) return String(message);
  }
  if (error == null) return fallback ?? "Unknown error";
  return fallback ?? String(error);
}
