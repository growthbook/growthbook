import { ExperimentInterface } from "shared/types/experiment";
import {
  scheduleProgressMatches,
  scheduleProgressShouldStop,
} from "shared/enterprise";
import { CasConflictError, Context } from "back-end/src/models/BaseModel";
import { updateExperiment } from "back-end/src/models/ExperimentModel";
import { logger } from "back-end/src/util/logger";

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
    (schedule.stopAt && schedule.stopAt <= now) ||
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
        nextScheduledStatusUpdate: {
          type: "stop",
          date: now,
          ...(scheduledBy ? { scheduledBy } : {}),
          ...(scheduledByApiKey ? { scheduledByApiKey } : {}),
        },
      },
      // A changed `dateUpdated` means the experiment was written since the summary.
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
