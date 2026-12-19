import isEqual from "lodash/isEqual";
import type {
  RevisionRampDetachAction,
  RevisionRampUpdateAction,
} from "../validators/features";
import {
  resolveStartApproval,
  type LockdownConfig,
  type RampMonitoringConfig,
  type RampScheduleInterface,
  type RampStartAction,
  type RampStepAction,
} from "../validators/ramp-schedule";
import { withKeptMonitoringIdentifier } from "./ramp-monitoring";
import { rampTargetMatchesRule, rampTargetsDetachedBy } from "./ruleId";

type Steps = RampScheduleInterface["steps"];
export type RampSchedulePatch = Partial<
  Omit<
    RampScheduleInterface,
    "id" | "organization" | "dateCreated" | "dateUpdated"
  >
>;

// What a draft's update gives a schedule; an absent field is left as it is.
export type RampUpdateValues = {
  name?: string;
  startDate?: Date | null;
  cutoffDate?: Date | null;
  requiresStartApproval?: boolean | null;
  startActions?: RampStartAction[];
  steps?: Steps;
  endActions?: RampStepAction[];
  monitoringConfig?: RampMonitoringConfig | null;
  lockdownConfig?: LockdownConfig;
};
export type RampUpdateField = keyof RampUpdateValues;

const toDate = (v: string | null | undefined) =>
  v === undefined ? undefined : v ? new Date(v) : null;

// The update's values, with its lists as they'll be stored. An empty list of
// steps or start actions gives nothing: it never clears them.
export function rampUpdateValues(
  action: RevisionRampUpdateAction,
  stored: {
    startActions: RampStartAction[];
    // The template's, when the action gives no steps of its own.
    steps: Steps;
    endActions: RampStepAction[];
    fromTemplate: boolean;
  },
): RampUpdateValues {
  return {
    name: action.name,
    startDate: action.startDate === "" ? undefined : toDate(action.startDate),
    cutoffDate: toDate(action.cutoffDate),
    requiresStartApproval: action.requiresStartApproval,
    startActions: action.startActions?.length ? stored.startActions : undefined,
    steps:
      action.steps?.length || stored.fromTemplate ? stored.steps : undefined,
    endActions: action.endActions !== undefined ? stored.endActions : undefined,
    monitoringConfig: action.monitoringConfig,
    lockdownConfig: action.lockdownConfig,
  };
}

// A running schedule keeps the steps it has taken. Of its current step only
// the hold conditions and approval notes change; later steps are replaced.
function mergeStepsForRunningSchedule(
  schedule: RampScheduleInterface,
  incoming: Steps,
): Steps {
  const current = schedule.currentStepIndex;
  const minRequired = Math.max(0, current + 1);
  if (incoming.length < minRequired) {
    throw new Error(
      `The ramp is already on step ${current + 1} and can't drop the steps it has reached`,
    );
  }
  const past = schedule.steps.slice(0, Math.max(0, current));
  const existing = schedule.steps[current];
  const next = incoming[current];
  const kept =
    existing && next
      ? [
          {
            ...existing,
            holdConditions: next.holdConditions,
            approvalNotes: next.approvalNotes,
          },
        ]
      : existing
        ? [existing]
        : [];
  return [...past, ...kept, ...incoming.slice(current + 1)];
}

// The writes an update makes to a schedule in its current state, and the
// fields they change. Once a ramp runs, its starting state and start settings
// are fixed and its past steps stay as they ran.
export function rampUpdatePatch(
  schedule: RampScheduleInterface,
  values: RampUpdateValues,
): { patch: RampSchedulePatch; edited: RampUpdateField[] } {
  const patch: RampSchedulePatch = {};
  const edited: RampUpdateField[] = [];
  const set = <K extends RampUpdateField & keyof RampScheduleInterface>(
    key: K,
    value: RampScheduleInterface[K],
  ) => {
    patch[key] = value;
    edited.push(key);
  };
  if (values.name !== undefined) set("name", values.name);
  if (values.cutoffDate !== undefined) set("cutoffDate", values.cutoffDate);
  if (values.monitoringConfig !== undefined) {
    set(
      "monitoringConfig",
      values.monitoringConfig &&
        withKeptMonitoringIdentifier(
          schedule.monitoringConfig,
          values.monitoringConfig,
        ),
    );
  }
  if (values.lockdownConfig !== undefined) {
    set("lockdownConfig", values.lockdownConfig);
  }
  // End actions only apply at completion, so a running ramp takes them too.
  if (values.endActions !== undefined) {
    set("endActions", values.endActions.length ? values.endActions : undefined);
  }
  if (schedule.status === "running") {
    if (values.steps !== undefined) {
      set("steps", mergeStepsForRunningSchedule(schedule, values.steps));
    }
    return { patch, edited };
  }
  if (values.steps !== undefined) set("steps", values.steps);
  if (schedule.status === "pending" || schedule.status === "ready") {
    if (values.startActions !== undefined) {
      set("startActions", values.startActions);
    }
    if (values.requiresStartApproval !== undefined) {
      const next = resolveStartApproval(
        values.requiresStartApproval,
        schedule.requiresStartApproval,
      );
      set("requiresStartApproval", next);
      // Turning the gate on or off re-arms it; an unrelated edit keeps a
      // granted approval.
      if (next !== !!schedule.requiresStartApproval) {
        patch.startApprovedAt = null;
      }
    }
  }
  if (values.startDate !== undefined) set("startDate", values.startDate);
  const steps = patch.steps ?? schedule.steps;
  if (
    schedule.status === "paused" &&
    schedule.currentStepIndex >= steps.length
  ) {
    patch.currentStepIndex = Math.max(steps.length - 1, -1);
    patch.nextStepAt = null;
  }
  return { patch, edited };
}

export type RampUpdatePreview = {
  schedule: RampScheduleInterface;
  // Given by the draft but not taken, given the schedule's state.
  ignored: RampUpdateField[];
  // Why publishing would skip the update.
  error: string | null;
  // With an error, the schedule as the draft asked for it.
  attempted?: RampScheduleInterface;
};

// The schedule a draft's update leaves once published, from the stored one.
// Steps a template would give aren't known here.
export function previewRampUpdate(
  schedule: RampScheduleInterface,
  action: RevisionRampUpdateAction,
): RampUpdatePreview {
  const target = schedule.targets.find((t) =>
    rampTargetMatchesRule(t, action.ruleId),
  );
  if (!target) {
    return {
      schedule,
      ignored: [],
      error: "The schedule no longer controls this rule",
    };
  }
  const own = <A extends RampStepAction | RampStartAction>(a: A): A => ({
    ...a,
    targetType: "feature-rule",
    targetId: target.id,
    patch: { ...a.patch, ruleId: action.ruleId },
  });
  const values = rampUpdateValues(action, {
    startActions: (action.startActions ?? []).map(own),
    steps: (action.steps ?? []).map((s) => ({
      ...s,
      actions: s.actions.map(own),
    })),
    endActions: (action.endActions ?? []).map(own),
    fromTemplate: false,
  });
  const given = (k: RampUpdateField) =>
    k === "requiresStartApproval"
      ? resolveStartApproval(values[k], schedule[k])
      : (values[k] ?? null);
  try {
    const { patch, edited } = rampUpdatePatch(schedule, values);
    // A draft re-sends settings as they are; only a change it loses counts.
    const stored = (k: RampUpdateField) =>
      k === "requiresStartApproval" ? !!schedule[k] : (schedule[k] ?? null);
    const ignored = (Object.keys(values) as RampUpdateField[]).filter(
      (k) =>
        values[k] !== undefined &&
        !edited.includes(k) &&
        !isEqual(given(k), stored(k)),
    );
    return { schedule: { ...schedule, ...patch }, ignored, error: null };
  } catch (e) {
    const asked = (Object.keys(values) as RampUpdateField[])
      .filter((k) => values[k] !== undefined)
      .map((k) => [k, given(k)]);
    return {
      schedule,
      ignored: [],
      error: (e as Error).message,
      attempted: { ...schedule, ...Object.fromEntries(asked) },
    };
  }
}

export type RampDetachResult =
  | { kind: "unchanged" }
  | { kind: "deleted" }
  | { kind: "detached"; targets: RampScheduleInterface["targets"] };

// What a detach does to a schedule. Only the flag's own schedule is deleted
// once empty; another anchor's keeps its plan.
export function rampDetachResult(
  schedule: RampScheduleInterface,
  featureId: string,
  action: RevisionRampDetachAction,
): RampDetachResult {
  const detached = rampTargetsDetachedBy(
    schedule.targets,
    featureId,
    action.ruleId,
  );
  if (!detached.length && schedule.entityId !== featureId) {
    return { kind: "unchanged" };
  }
  const targets = schedule.targets.filter((t) => !detached.includes(t));
  if (
    action.deleteScheduleWhenEmpty &&
    !targets.length &&
    schedule.entityId === featureId
  ) {
    return { kind: "deleted" };
  }
  return { kind: "detached", targets };
}
