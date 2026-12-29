import { ExperimentInterface } from "shared/types/experiment";
import {
  scheduleProgressMatches,
  scheduleProgressShouldStop,
} from "shared/enterprise";
import { CasConflictError, Context } from "back-end/src/models/BaseModel";
import { updateExperiment } from "back-end/src/models/ExperimentModel";
import { logger } from "back-end/src/util/logger";

// Runs after each results refresh, once the analysis summary holds this
// snapshot's schedule progress. A met end condition does not stop anything
// here: it records when it was met and stages the stop for the status job,
// which is the only thing that ever ends an experiment on a schedule.
// Returns true when this call recorded the end.
export async function markScheduledEndConditionMet({
  context,
  experiment,
  now = new Date(),
}: {
  context: Context;
  experiment: ExperimentInterface;
  now?: Date;
}): Promise<boolean> {
  const schedule = experiment.statusUpdateSchedule;
  if (
    experiment.status !== "running" ||
    experiment.archived ||
    !schedule?.endCondition ||
    schedule.endConditionMetAt ||
    // Past its stop date the schedule has already ended.
    (schedule.stopAt && schedule.stopAt <= now) ||
    // The stored progress is only as new as the last refresh; after an edit
    // it may still describe the previous condition.
    !scheduleProgressMatches(
      experiment.analysisSummary?.scheduleProgress,
      schedule.endCondition,
    ) ||
    !scheduleProgressShouldStop(
      experiment.analysisSummary?.scheduleProgress ?? null,
    )
  ) {
    return false;
  }

  const { scheduledBy, scheduledByApiKey } = schedule.endCondition;
  try {
    await updateExperiment({
      context,
      experiment,
      changes: {
        statusUpdateSchedule: { ...schedule, endConditionMetAt: now },
        // Replaces a stop staged for the stop date: the end fires once.
        nextScheduledStatusUpdate: {
          type: "stop",
          date: now,
          ...(scheduledBy ? { scheduledBy } : {}),
          ...(scheduledByApiKey ? { scheduledByApiKey } : {}),
        },
      },
      // Only one of two concurrent refreshes may record the end, and not
      // after the experiment was stopped some other way. `experiment` is the
      // document the summary write returned, and the notifications between
      // that write and this one do not touch the experiment, so a changed
      // `dateUpdated` means the schedule may have been edited meanwhile: the
      // next refresh evaluates the new one instead of writing this copy back.
      guard: {
        status: "running",
        "statusUpdateSchedule.endConditionMetAt": null,
        dateUpdated: experiment.dateUpdated,
      },
    });
  } catch (e) {
    if (e instanceof CasConflictError) return false;
    throw e;
  }
  return true;
}

// Never fails the refresh that triggered it; the next refresh tries again.
export async function evaluateScheduledEndCondition(args: {
  context: Context;
  experiment: ExperimentInterface;
}): Promise<void> {
  try {
    if (await markScheduledEndConditionMet(args)) {
      logger.info(
        `Scheduled end condition met for experiment ${args.experiment.id}; stop staged.`,
      );
    }
  } catch (e) {
    logger.error(
      { err: e, experimentId: args.experiment.id },
      "Failed to record a met scheduled end condition",
    );
  }
}
