import type {
  ExperimentInterface,
  ExperimentNotification,
} from "shared/types/experiment";

// They describe the current run, so a stop, start or restart sends them afresh.
const RESET_ON_STATUS_CHANGE: ExperimentNotification[] = [
  "ending-soon",
  "stale",
  "schedule-target-unlikely",
];

export function getExperimentReminderResets(
  previous: ExperimentInterface,
  current: ExperimentInterface,
): ExperimentNotification[] {
  if (previous.status !== current.status) return RESET_ON_STATUS_CHANGE;
  const previousEnd = previous.statusUpdateSchedule?.stopAt;
  const currentEnd = current.statusUpdateSchedule?.stopAt;
  if (
    (previousEnd ? new Date(previousEnd).getTime() : null) !==
    (currentEnd ? new Date(currentEnd).getTime() : null)
  )
    return ["ending-soon"];
  return [];
}
