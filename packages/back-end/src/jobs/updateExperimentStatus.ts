import Agenda, { Job } from "agenda";
import { isEqual } from "lodash";
import { isPermissionError } from "shared/util";
import type { ExperimentInterface } from "shared/types/experiment";
import { getContextForAgendaJobByOrgId } from "back-end/src/services/organizations";
import { logger } from "back-end/src/util/logger";
import {
  getExperimentById,
  getExperimentsWithScheduledStatusUpdate,
  updateExperiment,
} from "back-end/src/models/ExperimentModel";
import {
  armedStartBypassStands,
  assertScheduledStartNotHardBlocked,
  executeExperimentStart,
} from "back-end/src/services/experimentChanges/changeExperimentStatus";
import { applyScheduledExperimentStop } from "back-end/src/services/experimentScheduling";
import {
  assertCanRunExperimentInAffectedEnvironments,
  getScheduledStatusContext,
} from "back-end/src/services/experiments";
import {
  isTerminalPublishError,
  TerminalPublishError,
} from "back-end/src/util/errors";
import { auditDetailsUpdate } from "back-end/src/services/audit";
import {
  notifyScheduledEndDecision,
  notifyScheduledStatusUpdateApplied,
  notifyScheduledStatusUpdateFailed,
} from "back-end/src/services/experimentNotifications";

type UpdateSingleExperimentStatusJob = Job<{
  experimentId: string;
  organization: string;
}>;

const QUEUE_EXPERIMENT_STATUS_UPDATES = "queueScheduledExperimentStatusUpdates";

const UPDATE_SINGLE_EXPERIMENT_STATUS = "updateSingleExperimentStatus";

// The QUEUE_* job runs every minute, so without a cap a persistently-failing
// experiment would re-queue forever. Past this many failed attempts, the job
// clears `nextScheduledStatusUpdate` and emits a terminal `experiment.warning`
// instead of retrying.
const SCHEDULED_STATUS_UPDATE_MAX_ATTEMPTS = 5;

// Only the exact update a job processed may be cleared or marked failed, not
// the same action re-staged meanwhile, by someone else or with fresh pins.
type StagedUpdate = NonNullable<
  ExperimentInterface["nextScheduledStatusUpdate"]
>;
const sameStagedUpdate = (
  a: StagedUpdate | null | undefined,
  b: StagedUpdate,
): boolean =>
  !!a &&
  a.type === b.type &&
  a.date.getTime() === b.date.getTime() &&
  (a.scheduledBy ?? null) === (b.scheduledBy ?? null) &&
  (a.scheduledByApiKey ?? null) === (b.scheduledByApiKey ?? null) &&
  !!a.bypassApproval === !!b.bypassApproval &&
  isEqual(a.pinnedDrafts ?? null, b.pinnedDrafts ?? null);

// A stop staged by a met end condition replaced the one for the stop date. If
// it is given up on, the stop date ahead is still the user's hard cap, so it
// is staged again instead of being lost.
export const maxDateStopAfterFailedEnd = (
  experiment: ExperimentInterface,
  failed: StagedUpdate,
): StagedUpdate | null => {
  const schedule = experiment.statusUpdateSchedule;
  if (
    failed.type !== "stop" ||
    !schedule?.endConditionMetAt ||
    !schedule.stopAt ||
    schedule.stopAt <= new Date()
  ) {
    return null;
  }
  return {
    type: "stop",
    date: schedule.stopAt,
    ...(failed.scheduledBy ? { scheduledBy: failed.scheduledBy } : {}),
    ...(failed.scheduledByApiKey
      ? { scheduledByApiKey: failed.scheduledByApiKey }
      : {}),
  };
};

export default async function (agenda: Agenda) {
  agenda.define(QUEUE_EXPERIMENT_STATUS_UPDATES, async () => {
    const experiments = await getExperimentsWithScheduledStatusUpdate();

    for (const experiment of experiments) {
      await queueExperimentStatusUpdate(experiment.id, experiment.organization);
    }
  });

  agenda.define(UPDATE_SINGLE_EXPERIMENT_STATUS, updateSingleExperimentStatus);

  await startUpdateJob();

  async function startUpdateJob() {
    const job = agenda.create(QUEUE_EXPERIMENT_STATUS_UPDATES, {});
    job.unique({});
    job.repeatEvery("1 minute");
    await job.save();
  }

  async function queueExperimentStatusUpdate(
    experimentId: string,
    organization: string,
  ) {
    const job = agenda.create(UPDATE_SINGLE_EXPERIMENT_STATUS, {
      experimentId,
      organization,
    }) as UpdateSingleExperimentStatusJob;

    job.unique({
      experimentId,
      organization,
    });
    job.schedule(new Date());
    await job.save();
  }
}

export const updateSingleExperimentStatus = async (
  job: UpdateSingleExperimentStatusJob,
) => {
  const experimentId = job.attrs.data?.experimentId;
  const organization = job.attrs.data?.organization;

  if (!experimentId || !organization) return;

  const context = await getContextForAgendaJobByOrgId(organization);

  const experiment = await getExperimentById(context, experimentId);
  if (!experiment) return;

  if (experiment.archived || experiment.status === "stopped") {
    logger.info(
      `Skipping status update: Experiment ${experiment.id} is ${experiment.archived ? "archived" : experiment.status}`,
    );
    await updateExperiment({
      context,
      experiment,
      changes: { nextScheduledStatusUpdate: null },
    });
    return;
  }

  const scheduled = experiment.nextScheduledStatusUpdate;
  if (!scheduled?.date) {
    logger.info(
      `Skipping status update: Experiment ${experiment.id} has no scheduled update`,
    );
    return;
  }

  const now = new Date();
  if (scheduled.date > now) {
    logger.info(
      `Skipping status update: Experiment ${experiment.id} scheduled update is in the future (possibly rescheduled).`,
    );
    return;
  }

  try {
    logger.info("Start updating status for experiment " + experiment.id);

    // The fire runs as the armer, so the draft publish is judged as it stands
    // now; nobody to run as, or no run permission left, and the job lends nothing.
    const armer = await getScheduledStatusContext(context, experiment);
    if (!armer) {
      throw new Error(
        "the user or API key that armed this change could not be resolved",
      );
    }
    try {
      await assertCanRunExperimentInAffectedEnvironments(armer, experiment);
    } catch (e) {
      if (isPermissionError(e)) {
        throw new TerminalPublishError(
          `Whoever armed this ${scheduled.type} may not run the experiment in its environments`,
        );
      }
      throw e;
    }

    switch (scheduled.type) {
      case "start": {
        if (experiment.status !== "draft") {
          logger.info(
            `Skipping start: Experiment ${experiment.id} is not in a schedulable state (status=${experiment.status}).`,
          );
          await updateExperiment({
            context,
            experiment,
            changes: { nextScheduledStatusUpdate: null },
          });
          return;
        }

        const bypass = await armedStartBypassStands(armer, experiment);
        // Transient, not terminal: retried to the cap, then given up with a notice.
        await assertScheduledStartNotHardBlocked(armer, experiment, bypass);

        const { updated } = await executeExperimentStart(
          armer,
          experiment,
          bypass,
        );
        await armer.auditLog({
          event: "experiment.status",
          entity: { object: "experiment", id: experiment.id },
          details: auditDetailsUpdate(
            experiment,
            updated,
            bypass ? { bypassLockdown: true } : {},
          ),
        });
        await notifyScheduledStatusUpdateApplied({
          context,
          experiment,
          action: "started",
        });
        break;
      }
      case "stop": {
        if (experiment.status !== "running") {
          logger.info(
            `Skipping stop: Experiment ${experiment.id} is not running (status=${experiment.status}).`,
          );
          await updateExperiment({
            context,
            experiment,
            changes: { nextScheduledStatusUpdate: null },
          });
          return;
        }

        const metricGroups = await context.models.metricGroups.getAll();

        // A stop refreshes the SDK payload as a side effect.
        const outcome = await applyScheduledExperimentStop({
          context: armer,
          experiment,
          metricGroups,
        });

        // The scheduled end passing can flip the EDF status to decisive
        // without a snapshot update. Compute the decision from the PRE-stop
        // experiment (post-stop it's no longer "running", so scheduledEndPassed
        // would be false) and fire the decision.* event for every outcome,
        // ordered before the scheduled-status-update event.
        await notifyScheduledEndDecision({ context, experiment, metricGroups });

        // Re-load: stopExperiment may have already mutated the experiment, and
        // the notification below needs fresh state either way.
        const latest =
          (await getExperimentById(context, experiment.id)) ?? experiment;
        if (sameStagedUpdate(latest.nextScheduledStatusUpdate, scheduled)) {
          await updateExperiment({
            context,
            experiment: latest,
            changes: { nextScheduledStatusUpdate: null },
          });
        }

        if (outcome.kind === "kept-running") {
          await notifyScheduledStatusUpdateApplied({
            context,
            experiment: latest,
            action: "kept-running",
            recommendedVariationId: outcome.recommendedVariationId ?? undefined,
          });
        } else {
          // Kept-running changes nothing; a stop flips status, results and
          // the released variation.
          await armer.auditLog({
            event: "experiment.status",
            entity: { object: "experiment", id: experiment.id },
            details: auditDetailsUpdate(experiment, latest),
          });
          await notifyScheduledStatusUpdateApplied({
            context,
            experiment: latest,
            action: "stopped",
            shipped: outcome.kind === "shipped",
            shippedVariationId:
              outcome.kind === "shipped" ? outcome.variationId : undefined,
            forced: outcome.kind === "shipped" ? outcome.forced : undefined,
          });
        }
        break;
      }
      default:
        logger.info(
          `Skipping status update: Experiment ${experiment.id} has unsupported scheduled type ${scheduled.type}`,
        );
        await updateExperiment({
          context,
          experiment,
          changes: { nextScheduledStatusUpdate: null },
        });
        return;
    }

    logger.info("Successfully updated status for experiment " + experiment.id);
  } catch (e) {
    const attempts = (scheduled.failedAttempts ?? 0) + 1;
    // Same classification as a scheduled publish: a marked-terminal failure
    // (no authority) gives up at once, anything else retries to the cap.
    const willRetry =
      !isTerminalPublishError(e) &&
      attempts < SCHEDULED_STATUS_UPDATE_MAX_ATTEMPTS;
    const reason = e instanceof Error ? e.message : String(e);

    logger.error(
      e,
      `Failed to update experiment status ${experiment.id} (attempt ${attempts}/${SCHEDULED_STATUS_UPDATE_MAX_ATTEMPTS})`,
    );

    if (!willRetry) {
      logger.warn(
        `Giving up on scheduled status update for experiment ${experiment.id} after ${attempts} failed attempts; clearing nextScheduledStatusUpdate.`,
      );
    }

    // A replacement staged meanwhile is not this attempt's outcome; a failed
    // reload keeps the snapshot so the attempt still counts toward the cap.
    const latest =
      (await getExperimentById(context, experiment.id).catch(() => null)) ??
      experiment;
    if (!sameStagedUpdate(latest.nextScheduledStatusUpdate, scheduled)) {
      return;
    }

    // Wrapped: executeExperimentStart may have already written to the
    // experiment, so this can hit a stale-revision error that must not mask
    // the original failure being logged above.
    try {
      await updateExperiment({
        context,
        experiment: latest,
        changes: willRetry
          ? {
              nextScheduledStatusUpdate: {
                ...scheduled,
                failedAttempts: attempts,
                lastError: reason,
              },
            }
          : {
              nextScheduledStatusUpdate: maxDateStopAfterFailedEnd(
                latest,
                scheduled,
              ),
              scheduledStatusUpdateFailure: {
                type: scheduled.type,
                date: new Date(),
                reason,
              },
            },
      });
    } catch (inner) {
      logger.error(
        inner,
        `Failed to persist nextScheduledStatusUpdate after status update failure for experiment ${experiment.id}`,
      );
    }

    try {
      await notifyScheduledStatusUpdateFailed({
        context,
        experiment,
        scheduledStatusUpdateType: scheduled.type,
        attempts,
        maxAttempts: SCHEDULED_STATUS_UPDATE_MAX_ATTEMPTS,
        willRetry,
        reason,
      });
    } catch (inner) {
      logger.error(
        inner,
        `Failed to dispatch experiment.warning for scheduled status update failure on ${experiment.id}`,
      );
    }
  }
};
