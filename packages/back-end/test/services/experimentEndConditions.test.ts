import type { ExperimentInterface } from "shared/types/experiment";
import { markScheduledEndConditionMet } from "back-end/src/services/experimentEndConditions";
import { CasConflictError } from "back-end/src/models/BaseModel";
import { updateExperiment } from "back-end/src/models/ExperimentModel";

jest.mock("back-end/src/models/ExperimentModel", () => ({
  updateExperiment: jest.fn(async ({ experiment, changes }) => ({
    ...experiment,
    ...changes,
  })),
}));

const context = { org: { id: "org_1" } } as unknown as Parameters<
  typeof markScheduledEndConditionMet
>[0]["context"];

const now = new Date("2026-01-10T12:00:00Z");
const maxDate = new Date("2026-01-20T00:00:00Z");

const progress = {
  type: "sample-size" as const,
  target: 1000,
  collected: 1000,
  estimatedDaysRemaining: 0,
  unreachable: false,
  met: true,
  minRuntimeMet: true,
  daysToMax: 10,
  exceedsMax: false,
};

const makeExperiment = (
  overrides: {
    schedule?: Record<string, unknown>;
    scheduleProgress?: Record<string, unknown>;
    status?: string;
  } = {},
) =>
  ({
    id: "exp_1",
    status: overrides.status ?? "running",
    archived: false,
    statusUpdateSchedule: {
      stopAt: maxDate,
      endCondition: { type: "sample-size", units: 1000, scheduledBy: "u_1" },
      scheduledStopPlan: { mode: "notify" },
      ...overrides.schedule,
    },
    nextScheduledStatusUpdate: {
      type: "stop",
      date: maxDate,
      scheduledBy: "u_1",
    },
    analysisSummary: {
      snapshotId: "snap_1",
      scheduleProgress: { ...progress, ...overrides.scheduleProgress },
    },
  }) as unknown as ExperimentInterface;

describe("markScheduledEndConditionMet", () => {
  beforeEach(() => jest.clearAllMocks());

  it("records when the end was met and stages the stop as the armer, leaving the stop date alone", async () => {
    const experiment = makeExperiment();
    expect(
      await markScheduledEndConditionMet({ context, experiment, now }),
    ).toBe(true);

    expect(updateExperiment).toHaveBeenCalledTimes(1);
    const { changes, guard } = (updateExperiment as jest.Mock).mock.calls[0][0];
    expect(changes.statusUpdateSchedule).toMatchObject({
      stopAt: maxDate,
      endConditionMetAt: now,
    });
    expect(changes.nextScheduledStatusUpdate).toEqual({
      type: "stop",
      date: now,
      scheduledBy: "u_1",
    });
    expect(guard).toEqual({
      status: "running",
      "statusUpdateSchedule.endConditionMetAt": null,
    });
  });

  it("holds a met condition until the minimum runtime has passed", async () => {
    const experiment = makeExperiment({
      scheduleProgress: { minRuntimeMet: false },
    });
    expect(
      await markScheduledEndConditionMet({ context, experiment, now }),
    ).toBe(false);
    expect(updateExperiment).not.toHaveBeenCalled();
  });

  it("never records the same end twice", async () => {
    const experiment = makeExperiment({
      schedule: { endConditionMetAt: new Date("2026-01-09T00:00:00Z") },
    });
    expect(
      await markScheduledEndConditionMet({ context, experiment, now }),
    ).toBe(false);
    expect(updateExperiment).not.toHaveBeenCalled();
  });

  it("leaves a schedule whose stop date already passed to that date", async () => {
    const experiment = makeExperiment({
      schedule: { stopAt: new Date("2026-01-09T00:00:00Z") },
    });
    expect(
      await markScheduledEndConditionMet({ context, experiment, now }),
    ).toBe(false);
    expect(updateExperiment).not.toHaveBeenCalled();
  });

  it("yields when another refresh recorded the end first", async () => {
    (updateExperiment as jest.Mock).mockRejectedValueOnce(
      new CasConflictError(),
    );
    expect(
      await markScheduledEndConditionMet({
        context,
        experiment: makeExperiment(),
        now,
      }),
    ).toBe(false);
  });
});
