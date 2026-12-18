import {
  rampScheduleValidator,
  rampStep,
  rampStepAction,
} from "../src/validators/ramp-schedule";
import type { RampScheduleInterface } from "../src/validators/ramp-schedule";
import type { RevisionRampUpdateAction } from "../src/validators/features";
import { unanchoredRampTargets } from "../src/util/features";
import {
  previewRampUpdate,
  rampDetachResult,
  rampUpdatePatch,
} from "../src/util/ramp-update";

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const VALID_INTERVAL_STEP = {
  interval: 300,
  actions: [],
};

const VALID_APPROVAL_STEP = {
  interval: null,
  holdConditions: { requiresApproval: true },
  actions: [],
};

function makeSchedule(overrides: Record<string, unknown> = {}) {
  return {
    id: "rs_test",
    name: "Test Ramp",
    organization: "org_1",
    dateCreated: new Date("2025-01-01T00:00:00Z"),
    dateUpdated: new Date("2025-01-01T00:00:00Z"),
    entityType: "feature",
    entityId: "feat_1",
    targets: [],
    steps: [VALID_INTERVAL_STEP],
    status: "pending",
    currentStepIndex: -1,
    nextStepAt: null,
    ...overrides,
  };
}

// ---------------------------------------------------------------------------
// rampStepAction
// ---------------------------------------------------------------------------

describe("rampStepAction", () => {
  it("accepts a coverage patch", () => {
    const result = rampStepAction.safeParse({
      targetType: "feature-rule",
      targetId: "t1",
      patch: { ruleId: "rule_1", coverage: 0.5 },
    });
    expect(result.success).toBe(true);
  });

  it("rejects coverage outside 0–1", () => {
    const result = rampStepAction.safeParse({
      targetType: "feature-rule",
      targetId: "t1",
      patch: { ruleId: "rule_1", coverage: 1.5 },
    });
    expect(result.success).toBe(false);
  });

  it("accepts a boolean enabled patch", () => {
    const result = rampStepAction.safeParse({
      targetType: "feature-rule",
      targetId: "t1",
      patch: { ruleId: "rule_1", enabled: false },
    });
    expect(result.success).toBe(true);
  });

  it("requires ruleId in patch", () => {
    const result = rampStepAction.safeParse({
      targetType: "feature-rule",
      targetId: "t1",
      patch: { coverage: 0.5 },
    });
    expect(result.success).toBe(false);
  });

  it("requires type field", () => {
    const result = rampStepAction.safeParse({
      targetId: "t1",
      patch: { ruleId: "rule_1", coverage: 0.5 },
    });
    expect(result.success).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// rampStep
// ---------------------------------------------------------------------------

describe("rampStep", () => {
  it("accepts a valid interval step", () => {
    const result = rampStep.safeParse(VALID_INTERVAL_STEP);
    expect(result.success).toBe(true);
  });

  it("accepts a valid approval step", () => {
    const result = rampStep.safeParse(VALID_APPROVAL_STEP);
    expect(result.success).toBe(true);
  });

  it("accepts approvalNotes on an approval step", () => {
    const result = rampStep.safeParse({
      ...VALID_APPROVAL_STEP,
      approvalNotes: "Please review carefully",
    });
    expect(result.success).toBe(true);
  });

  it("rejects a non-numeric interval", () => {
    const result = rampStep.safeParse({
      interval: "not-a-number",
      actions: [],
    });
    expect(result.success).toBe(false);
  });

  it("rejects a zero-or-negative interval (positive nullable)", () => {
    const zero = rampStep.safeParse({ interval: 0, actions: [] });
    expect(zero.success).toBe(false);
    const negative = rampStep.safeParse({ interval: -1, actions: [] });
    expect(negative.success).toBe(false);
  });

  it("no longer accepts defaultEffects (removed field is silently ignored)", () => {
    // Zod ignores extra fields in nested objects by default — old docs parse fine.
    const result = rampStep.safeParse({
      ...VALID_INTERVAL_STEP,
      defaultEffects: { coverage: 0.5 },
    });
    expect(result.success).toBe(true);
    // But the parsed output should NOT contain defaultEffects.
    if (result.success) {
      expect(
        (result.data as Record<string, unknown>).defaultEffects,
      ).toBeUndefined();
    }
  });
});

// ---------------------------------------------------------------------------
// rampScheduleValidator — valid documents
// ---------------------------------------------------------------------------

describe("rampScheduleValidator — valid documents", () => {
  it("accepts a minimal valid schedule with one step", () => {
    const result = rampScheduleValidator.safeParse(makeSchedule());
    expect(result.success).toBe(true);
  });

  it("accepts a schedule with zero steps when startDate is set", () => {
    const at = new Date(Date.now() + 86400_000);
    const result = rampScheduleValidator.safeParse(
      makeSchedule({ steps: [], startDate: at }),
    );
    expect(result.success).toBe(true);
  });

  it("accepts a startDate", () => {
    const at = new Date(Date.now() + 86400_000);
    const result = rampScheduleValidator.safeParse(
      makeSchedule({ startDate: at }),
    );
    expect(result.success).toBe(true);
  });

  it("accepts a cutoffDate", () => {
    const at = new Date(Date.now() + 86400_000 * 7);
    const result = rampScheduleValidator.safeParse(
      makeSchedule({ cutoffDate: at }),
    );
    expect(result.success).toBe(true);
  });

  it("accepts a schedule with multiple steps including an approval gate", () => {
    const result = rampScheduleValidator.safeParse(
      makeSchedule({
        steps: [VALID_INTERVAL_STEP, VALID_APPROVAL_STEP, VALID_INTERVAL_STEP],
      }),
    );
    expect(result.success).toBe(true);
  });

  it("accepts all valid status values", () => {
    // `pending-approval` is no longer a stored status; awaiting-approval is
    // derived from `running` + `holdConditions.requiresApproval`.
    const statuses = [
      "pending",
      "ready",
      "running",
      "paused",
      "completed",
      "rolled-back",
    ];
    for (const status of statuses) {
      const result = rampScheduleValidator.safeParse(makeSchedule({ status }));
      expect(result.success).toBe(true);
    }
  });

  it("rejects the legacy 'pending-approval' status", () => {
    const result = rampScheduleValidator.safeParse(
      makeSchedule({ status: "pending-approval" }),
    );
    expect(result.success).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// rampScheduleValidator — invalid documents
// ---------------------------------------------------------------------------

describe("rampScheduleValidator — invalid documents", () => {
  it("rejects a schedule missing required fields", () => {
    const result = rampScheduleValidator.safeParse({ name: "Missing fields" });
    expect(result.success).toBe(false);
  });

  it("rejects an invalid status", () => {
    const result = rampScheduleValidator.safeParse(
      makeSchedule({ status: "unknown-status" }),
    );
    expect(result.success).toBe(false);
  });

  it("rejects a step with a negative interval", () => {
    const result = rampScheduleValidator.safeParse(
      makeSchedule({
        steps: [{ interval: -1, actions: [] }],
      }),
    );
    expect(result.success).toBe(false);
  });

  it("rejects a zero-step schedule with no startDate and no cutoffDate", () => {
    const result = rampScheduleValidator.safeParse(makeSchedule({ steps: [] }));
    expect(result.success).toBe(false);
  });

  it("rejects a coverage action with value outside [0,1]", () => {
    const result = rampScheduleValidator.safeParse(
      makeSchedule({
        steps: [
          {
            interval: 60,
            actions: [
              {
                targetType: "feature-rule",
                targetId: "t1",
                patch: { ruleId: "r1", coverage: 2.0 },
              },
            ],
          },
        ],
      }),
    );
    expect(result.success).toBe(false);
  });

  it("rejects a monitored step with coverage > 0.5", () => {
    const result = rampScheduleValidator.safeParse(
      makeSchedule({
        steps: [
          {
            interval: 60,
            monitored: true,
            actions: [
              {
                targetType: "feature-rule",
                targetId: "t1",
                patch: { ruleId: "r1", coverage: 0.6 },
              },
            ],
          },
        ],
      }),
    );
    expect(result.success).toBe(false);
  });

  it("rejects a monitored step with coverage = 0.51", () => {
    const result = rampScheduleValidator.safeParse(
      makeSchedule({
        steps: [
          {
            interval: 60,
            monitored: true,
            actions: [
              {
                targetType: "feature-rule",
                targetId: "t1",
                patch: { ruleId: "r1", coverage: 0.51 },
              },
            ],
          },
        ],
      }),
    );
    expect(result.success).toBe(false);
  });

  it("accepts a monitored step with coverage exactly 0.5", () => {
    const result = rampScheduleValidator.safeParse(
      makeSchedule({
        steps: [
          {
            interval: 60,
            monitored: true,
            actions: [
              {
                targetType: "feature-rule",
                targetId: "t1",
                patch: { ruleId: "r1", coverage: 0.5 },
              },
            ],
          },
        ],
      }),
    );
    expect(result.success).toBe(true);
  });

  it("accepts an unmonitored step with coverage > 0.5", () => {
    // The cap only applies to monitored steps
    const result = rampScheduleValidator.safeParse(
      makeSchedule({
        steps: [
          {
            interval: 60,
            monitored: false,
            actions: [
              {
                targetType: "feature-rule",
                targetId: "t1",
                patch: { ruleId: "r1", coverage: 0.8 },
              },
            ],
          },
        ],
      }),
    );
    expect(result.success).toBe(true);
  });
});

describe("unanchoredRampTargets", () => {
  const target = (
    id: string,
    overrides: { status?: "pending-join"; ruleId?: null } = {},
  ) => ({
    id,
    entityType: "feature" as const,
    entityId: "feat_1",
    ruleId: `rule_${id}`,
    status: "active" as const,
    ...overrides,
  });
  const anchor = (targetId: string) => ({
    targetType: "feature-rule" as const,
    targetId,
    patch: { ruleId: `rule_${targetId}`, coverage: 0 },
  });

  it("returns the active rule targets no start action points at", () => {
    expect(
      unanchoredRampTargets({
        targets: [
          target("t1"),
          target("t2"),
          target("t3", { status: "pending-join" }),
          target("t4", { ruleId: null }),
        ],
        startActions: [anchor("t1")],
      }).map((t) => t.id),
    ).toEqual(["t2"]);
  });

  it("returns every active target when there are no start actions", () => {
    expect(
      unanchoredRampTargets({ targets: [target("t1")] }).map((t) => t.id),
    ).toEqual(["t1"]);
  });
});

// ---------------------------------------------------------------------------
// What publishing a draft's ramp change does to the stored schedule
// ---------------------------------------------------------------------------

const traffic = (coverage: number, targetId = "tg_1") => ({
  interval: 3600,
  actions: [
    {
      targetType: "feature-rule" as const,
      targetId,
      patch: { ruleId: "fr_1", coverage },
    },
  ],
});
const start = (environments: string[], targetId = "tg_1") => [
  {
    targetType: "feature-rule" as const,
    targetId,
    patch: {
      ruleId: "fr_1",
      coverage: 0,
      allEnvironments: false,
      environments,
    },
  },
];

function stored(
  overrides: Partial<RampScheduleInterface> = {},
): RampScheduleInterface {
  return {
    id: "rs_1",
    organization: "org_1",
    dateCreated: new Date("2025-01-01T00:00:00Z"),
    dateUpdated: new Date("2025-01-01T00:00:00Z"),
    name: "Ramp",
    entityType: "feature",
    entityId: "feat_1",
    targets: [
      {
        id: "tg_1",
        entityType: "feature",
        entityId: "feat_1",
        ruleId: "fr_1",
        status: "active",
      },
    ],
    startActions: start(["production"]),
    steps: [traffic(0.1), traffic(0.5), traffic(1)],
    status: "ready",
    currentStepIndex: -1,
    nextStepAt: null,
    ...overrides,
  };
}

function update(
  overrides: Partial<RevisionRampUpdateAction> = {},
): RevisionRampUpdateAction {
  return {
    mode: "update",
    rampScheduleId: "rs_1",
    ruleId: "fr_1",
    steps: [],
    ...overrides,
  };
}

describe("previewRampUpdate", () => {
  it("keeps the schedule's steps and starting state when the update gives none", () => {
    const { schedule, ignored } = previewRampUpdate(
      stored(),
      update({ name: "Renamed", steps: [], startActions: [] }),
    );
    expect(schedule.name).toBe("Renamed");
    expect(schedule.steps).toEqual(stored().steps);
    expect(schedule.startActions).toEqual(stored().startActions);
    expect(ignored).toEqual([]);
  });

  it("points the draft's single-target placeholder at the schedule's target", () => {
    const { schedule } = previewRampUpdate(
      stored(),
      update({ steps: [traffic(0.2, "t1")], startActions: start([], "t1") }),
    );
    expect(schedule.steps).toEqual([traffic(0.2)]);
    expect(schedule.startActions).toEqual(start([]));
  });

  it("leaves a running ramp's starting state, start approval and taken steps alone", () => {
    const running = stored({ status: "running", currentStepIndex: 1 });
    const { schedule, ignored } = previewRampUpdate(
      running,
      update({
        startActions: start([]),
        requiresStartApproval: true,
        steps: [
          traffic(0.05),
          { ...traffic(0.4), approvalNotes: "check errors" },
          traffic(0.8),
          traffic(1),
        ],
        endActions: traffic(1).actions,
      }),
    );
    expect(schedule.startActions).toEqual(running.startActions);
    expect(schedule.requiresStartApproval).toBeUndefined();
    expect(schedule.steps).toEqual([
      traffic(0.1),
      {
        ...traffic(0.5),
        approvalNotes: "check errors",
        holdConditions: undefined,
      },
      traffic(0.8),
      traffic(1),
    ]);
    expect(schedule.endActions).toEqual(traffic(1).actions);
    expect(ignored).toEqual(["requiresStartApproval", "startActions"]);
  });

  it("doesn't count a setting the draft re-sends unchanged as ignored", () => {
    const { ignored } = previewRampUpdate(
      stored({ status: "paused", currentStepIndex: 0 }),
      update({
        requiresStartApproval: null,
        startActions: start(["production"]),
      }),
    );
    expect(ignored).toEqual([]);
  });

  it("reports an update that would cut a running ramp's taken steps", () => {
    const running = stored({ status: "running", currentStepIndex: 2 });
    const { schedule, error } = previewRampUpdate(
      running,
      update({ steps: [traffic(0.3)] }),
    );
    expect(error).toMatch(/already on step 3/);
    expect(schedule).toBe(running);
  });

  it("re-arms start approval only when the draft turns it on or off", () => {
    const approved = stored({
      requiresStartApproval: true,
      startApprovedAt: new Date("2025-02-01T00:00:00Z"),
    });
    expect(
      previewRampUpdate(approved, update({ requiresStartApproval: true }))
        .schedule.startApprovedAt,
    ).toEqual(approved.startApprovedAt);
    expect(
      previewRampUpdate(approved, update({ requiresStartApproval: null }))
        .schedule.startApprovedAt,
    ).toBeNull();
  });
});

describe("rampUpdatePatch", () => {
  it("moves a paused ramp back to its last step when steps are removed under it", () => {
    const { patch } = rampUpdatePatch(
      stored({ status: "paused", currentStepIndex: 2 }),
      { steps: [traffic(0.5)] },
    );
    expect(patch).toMatchObject({ currentStepIndex: 0, nextStepAt: null });
  });
});

describe("rampDetachResult", () => {
  it("deletes the flag's own schedule once no rule uses it", () => {
    expect(
      rampDetachResult(stored(), "feat_1", {
        mode: "detach",
        rampScheduleId: "rs_1",
        ruleId: "fr_1",
        deleteScheduleWhenEmpty: true,
      }),
    ).toEqual({ kind: "deleted" });
  });

  it("keeps another flag's schedule, without this flag's rule", () => {
    expect(
      rampDetachResult(stored({ entityId: "feat_2" }), "feat_1", {
        mode: "detach",
        rampScheduleId: "rs_1",
        ruleId: "fr_1",
        deleteScheduleWhenEmpty: true,
      }),
    ).toEqual({ kind: "detached", targets: [] });
  });
});
