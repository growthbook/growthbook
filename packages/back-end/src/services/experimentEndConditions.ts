import { ExperimentInterface } from "shared/types/experiment";
import {
  scheduleProgressMatches,
  scheduleProgressShouldStop,
} from "shared/enterprise";
import { CasConflictError, Context } from "back-end/src/models/BaseModel";
import {
  getExperimentById,
  updateExperiment,
} from "back-end/src/models/ExperimentModel";
import { logger } from "back-end/src/util/logger";

// Reads the experiment itself: the copy a caller holds after writing the summary still has the schedule it read before.
export async function markScheduledEndConditionMet({
  context,
  experiment: { id },
  now = new Date(),
}: {
  context: Context;
  experiment: Pick<ExperimentInterface, "id">;
  now?: Date;
}): Promise<boolean> {
  const experiment = await getExperimentById(context, id);
  const schedule = experiment?.statusUpdateSchedule;
  if (
    !experiment ||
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
  experiment: Pick<ExperimentInterface, "id">;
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
