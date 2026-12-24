import { Job } from "agenda";
import { getAgendaInstance } from "back-end/src/services/queueing";

// Kept apart from the jobs themselves so the experiment model can queue
// updates without a circular import
export const UPDATE_SINGLE_EXPERIMENT_QUALITY =
  "updateSingleExperimentQualityScore";
export const RECHECK_EXPERIMENT_QUALITY = "recheckExperimentQuality";

type SingleData = {
  experimentId: string;
  organization: string;
  // Re-run even when the cached verdicts are fresh
  force?: boolean;
  // Re-queues so far, after failed AI calls or the AI usage limit
  attempt?: number;
  // Re-run for inputs that changed while the previous run was calling the AI
  followUp?: boolean;
};
export type UpdateSingleExperimentQualityJob = Job<SingleData>;

type RecheckData = {
  organization: string;
  // Re-run fresh verdicts too, as "Recalculate AI verdicts" does
  force?: boolean;
  // Only this Project's experiments; unset is the whole organization
  project?: string;
  // Skip Projects that override the AI checks, which an org default change misses
  inheritingOnly?: boolean;
  // Only experiments scored by an older release of the checks
  outdatedOnly?: boolean;
  // The last experiment id handled; the next page starts after it
  after?: string;
};
export type RecheckExperimentQualityJob = Job<RecheckData>;

// Queuing the same experiment again before it runs replaces the pending
// job, so a delay collects a burst of edits into one run. Retries and
// follow-ups get their own key, since a running job swallows a reschedule.
export async function queueExperimentQualityScoreUpdate({
  delayMs = 0,
  ...data
}: SingleData & { delayMs?: number }) {
  const job = getAgendaInstance().create(
    UPDATE_SINGLE_EXPERIMENT_QUALITY,
    data,
  ) as UpdateSingleExperimentQualityJob;
  job.unique({
    experimentId: data.experimentId,
    organization: data.organization,
    // One field for every kind, so no kind's key matches another's job
    qualityJob: data.attempt
      ? `retry-${data.attempt}`
      : data.followUp
        ? "follow-up"
        : "edit",
  });
  job.schedule(new Date(Date.now() + delayMs));
  await job.save();
}

/**
 * Rechecks the quality scores of a scope's experiments, one page per run so
 * a large organization never holds the queue for long. A pending start of
 * the same pass is replaced rather than duplicated; later pages and
 * rate-limit retries (`dedupe: false`) are separate jobs.
 */
export async function queueExperimentQualityRecheck(
  data: RecheckData,
  {
    delayMs = 0,
    dedupe = !data.after,
  }: { delayMs?: number; dedupe?: boolean } = {},
) {
  const job = getAgendaInstance().create(
    RECHECK_EXPERIMENT_QUALITY,
    data,
  ) as RecheckExperimentQualityJob;
  if (dedupe) {
    job.unique({
      organization: data.organization,
      qualityRecheck: [
        data.project ?? "",
        data.force ? "force" : "",
        data.outdatedOnly ? "outdated" : "",
        data.inheritingOnly ? "inheriting" : "",
      ].join(":"),
    });
  }
  job.schedule(new Date(Date.now() + delayMs));
  await job.save();
}

export const UPDATE_PROCESS_SCORES = "updateExperimentProcessScores";

export type UpdateProcessScoresJob = Job<{
  organization: string;
  experimentIds: string[];
  // Recompute even when the cached results are current (e.g. a re-stop)
  force?: boolean;
}>;

export async function queueProcessScoresJob(
  data: UpdateProcessScoresJob["attrs"]["data"],
  // Jobs sharing a key are merged into one; follow-up pages have none
  uniqueKey?: Record<string, unknown>,
  delayMs = 0,
) {
  const job = getAgendaInstance().create(
    UPDATE_PROCESS_SCORES,
    data,
  ) as UpdateProcessScoresJob;
  if (uniqueKey) job.unique(uniqueKey);
  job.schedule(new Date(Date.now() + delayMs));
  await job.save();
}

// Callers audit a stop after it returns, so judging waits for that entry
const AFTER_STOP_DELAY_MS = 2 * 60 * 1000;

// Re-judges one experiment once it has stopped
export function queueExperimentProcessScoreUpdate(
  organization: string,
  experimentId: string,
) {
  return queueProcessScoresJob(
    { organization, experimentIds: [experimentId], force: true },
    { organization, processExperimentId: experimentId },
    AFTER_STOP_DELAY_MS,
  );
}

// Fills in missing or outdated results; one pending backfill per org, and
// experiments already up to date are skipped when it runs
export function queueExperimentProcessScoreBackfill(
  organization: string,
  experimentIds: string[],
) {
  return queueProcessScoresJob(
    { organization, experimentIds },
    { organization, processBackfill: true },
  );
}
