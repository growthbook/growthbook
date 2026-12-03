import { SafeRolloutInterface } from "shared/types/safe-rollout";
import { OrganizationInterface } from "shared/types/organization";
import {
  SafeRolloutSnapshotInterface,
  SafeRolloutInterface as SafeRollout,
} from "shared/validators";
import { FeatureInterface } from "shared/types/feature";
import { FeatureRevisionInterface } from "shared/types/feature-revision";
import { ReqContext } from "back-end/types/request";
import {
  checkAndRollbackSafeRollout,
  determineNextSafeRolloutSnapshotAttempt,
  updateRampUpSchedule,
} from "back-end/src/enterprise/saferollouts/safeRolloutUtils";
import {
  editFeatureRule,
  publishRevision,
} from "back-end/src/models/FeatureModel";
import {
  createRevision,
  getRevision,
} from "back-end/src/models/FeatureRevisionModel";

const ORG_SCHEDULE_NEXT = new Date("2026-07-14T20:45:55.000Z");
const NOW = new Date("2026-07-14T15:00:00.000Z");

jest.mock("back-end/src/services/experiments", () => ({
  determineNextDate: jest.fn(() => new Date("2026-07-14T20:45:55.000Z")),
}));

jest.mock("back-end/src/models/FeatureModel", () => ({
  editFeatureRule: jest.fn(),
  publishRevision: jest.fn(),
}));

jest.mock("back-end/src/models/FeatureRevisionModel", () => ({
  createRevision: jest.fn(),
  getRevision: jest.fn(),
}));

jest.mock("shared/enterprise", () => ({
  ...jest.requireActual("shared/enterprise"),
  getSafeRolloutDaysLeft: jest.fn(() => 0),
  getSafeRolloutResultStatus: jest.fn(() => ({ status: "rollback-now" })),
}));

jest.mock("shared/util", () => ({
  ...jest.requireActual("shared/util"),
  autoMerge: jest.fn(() => ({ success: true, result: {} })),
}));

jest.mock("back-end/src/enterprise/licenseUtil", () => ({
  orgHasPremiumFeature: jest.fn(),
}));

function makeSafeRollout(
  overrides: Partial<SafeRolloutInterface> = {},
): SafeRolloutInterface {
  return {
    id: "sr_1",
    organization: "org_1",
    featureId: "feat_1",
    status: "running",
    ...overrides,
  } as SafeRolloutInterface;
}

const org = {
  id: "org_1",
  settings: { updateSchedule: { type: "stale", hours: 24 } },
} as OrganizationInterface;

describe("determineNextSafeRolloutSnapshotAttempt", () => {
  beforeEach(() => {
    jest.useFakeTimers().setSystemTime(NOW);
  });
  afterEach(() => {
    jest.useRealTimers();
  });

  it("honors the ramp's updateScheduleMinutes cadence over the org schedule", () => {
    const safeRollout = makeSafeRollout({ updateScheduleMinutes: 360 });

    const { nextSnapshot, nextRampUp } =
      determineNextSafeRolloutSnapshotAttempt(safeRollout, org);

    expect(nextSnapshot.getTime()).toBe(NOW.getTime() + 360 * 60 * 1000);
    expect(nextSnapshot.getTime()).not.toBe(ORG_SCHEDULE_NEXT.getTime());
    expect(nextRampUp.getTime()).toBe(NOW.getTime() + 360 * 60 * 1000);
  });

  it("respects a sub-hour cadence", () => {
    const safeRollout = makeSafeRollout({ updateScheduleMinutes: 10 });

    const { nextSnapshot } = determineNextSafeRolloutSnapshotAttempt(
      safeRollout,
      org,
    );

    expect(nextSnapshot.getTime()).toBe(NOW.getTime() + 10 * 60 * 1000);
  });

  it("falls back to the org update schedule when updateScheduleMinutes is unset", () => {
    const safeRollout = makeSafeRollout();

    const { nextSnapshot } = determineNextSafeRolloutSnapshotAttempt(
      safeRollout,
      org,
    );

    expect(nextSnapshot.getTime()).toBe(ORG_SCHEDULE_NEXT.getTime());
  });

  describe("with an active ramp-up schedule", () => {
    // 5 days max duration -> 25% ramp time split over 5 steps = 6 hours per step
    const STEP_MS = 6 * 60 * 60 * 1000;
    const rampSafeRollout = (nextUpdate: Date, lastUpdate?: Date, days = 5) =>
      makeSafeRollout({
        maxDuration: { amount: days, unit: "days" },
        rampUpSchedule: {
          enabled: true,
          step: 0,
          steps: [
            { percent: 0.1 },
            { percent: 0.25 },
            { percent: 0.5 },
            { percent: 0.75 },
            { percent: 1 },
          ],
          nextUpdate,
          lastUpdate,
          rampUpCompleted: false,
        },
      });

    it("snapshots at an upcoming ramp-up step", () => {
      const nextUpdate = new Date(NOW.getTime() + 60 * 60 * 1000);

      const { nextSnapshot } = determineNextSafeRolloutSnapshotAttempt(
        rampSafeRollout(nextUpdate),
        org,
      );

      expect(nextSnapshot.getTime()).toBe(nextUpdate.getTime());
    });

    it("does not schedule into the past when the ramp-up has stalled", () => {
      const { nextSnapshot } = determineNextSafeRolloutSnapshotAttempt(
        rampSafeRollout(new Date("2026-03-25T00:04:48.223Z"), undefined, 1),
        org,
      );

      // 1 day max duration -> 1.2 hours per step, sooner than the org schedule
      expect(nextSnapshot.getTime()).toBe(NOW.getTime() + STEP_MS / 5);
    });

    it("does not schedule into the past when a ramp stalls after advancing a step", () => {
      const { nextSnapshot } = determineNextSafeRolloutSnapshotAttempt(
        rampSafeRollout(
          new Date("2026-03-25T06:04:48.223Z"),
          new Date("2026-03-25T00:04:48.223Z"),
        ),
        org,
      );

      // A 6 hour step is later than the org schedule, so that wins
      expect(nextSnapshot.getTime()).toBe(ORG_SCHEDULE_NEXT.getTime());
    });
  });
});

describe("updateRampUpSchedule", () => {
  beforeEach(() => {
    jest.useFakeTimers().setSystemTime(NOW);
  });
  afterEach(() => {
    jest.useRealTimers();
  });

  it("schedules the next step one interval after this advance, not the previous one", async () => {
    // 5 days max duration -> 25% ramp time split over 5 steps = 6 hours per step
    const STEP_MS = 6 * 60 * 60 * 1000;
    const update = jest.fn();
    const context = {
      org,
      models: { safeRollout: { update } },
    } as unknown as ReqContext;
    const lastUpdate = new Date(NOW.getTime() - STEP_MS);

    await updateRampUpSchedule({
      context,
      safeRollout: makeSafeRollout({
        maxDuration: { amount: 5, unit: "days" },
        rampUpSchedule: {
          enabled: true,
          step: 1,
          steps: [0.1, 0.25, 0.5, 0.75, 1].map((percent) => ({ percent })),
          lastUpdate,
          nextUpdate: new Date(NOW.getTime() - 60 * 1000),
          rampUpCompleted: false,
        },
      }),
    });

    const { rampUpSchedule } = update.mock.calls[0][1];
    expect(rampUpSchedule.step).toBe(2);
    expect(rampUpSchedule.lastUpdate.getTime()).toBe(NOW.getTime());
    expect(rampUpSchedule.nextUpdate.getTime()).toBe(NOW.getTime() + STEP_MS);
  });
});

describe("checkAndRollbackSafeRollout", () => {
  it("publishes the draft as edited, not the copy from before the edit", async () => {
    const created = { version: 3, baseVersion: 2 } as FeatureRevisionInterface;
    const edited = { ...created, dateUpdated: new Date() };
    jest.mocked(createRevision).mockResolvedValue(created);
    jest.mocked(editFeatureRule).mockResolvedValue(edited);
    jest
      .mocked(getRevision)
      .mockResolvedValue({ version: 2 } as FeatureRevisionInterface);

    const status = await checkAndRollbackSafeRollout({
      context: { org } as unknown as ReqContext,
      updatedSafeRollout: makeSafeRollout({
        autoRollback: true,
        environment: "production",
      }) as SafeRollout,
      safeRolloutSnapshot: {} as SafeRolloutSnapshotInterface,
      ruleId: "fr_1",
      feature: {
        id: "feat_1",
        version: 2,
        rules: [],
        environmentSettings: {},
      } as unknown as FeatureInterface,
    });

    expect(status).toBe("rolled-back");
    expect(jest.mocked(publishRevision).mock.calls[0][0].revision).toBe(edited);
  });
});
