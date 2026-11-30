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
  reconcileMergeBaselines: jest.fn((_f, live, base) => ({ live, base })),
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
