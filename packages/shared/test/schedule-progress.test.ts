import { ExperimentSnapshotTraffic } from "shared/types/experiment-snapshot";
import {
  estimateDaysToUnits,
  getDailyExposure,
  getScheduleProgress,
  scheduleProgressShouldStop,
} from "../src/enterprise/schedule-progress";

const now = new Date("2026-01-10T12:00:00Z");
const phaseStart = new Date("2026-01-01T00:00:00Z");

const traffic: ExperimentSnapshotTraffic = {
  overall: { name: "All", srm: 1, variationUnits: [600, 600] },
  dimension: {
    dim_exposure_date: [
      { name: "2026-01-08", srm: 1, variationUnits: [50, 50] },
      { name: "2026-01-09", srm: 1, variationUnits: [60, 60] },
    ],
  },
};

describe("schedule progress helpers", () => {
  it("averages exposure over the lookback, zero without traffic", () => {
    // 220 units over a 7-day window, floored.
    expect(getDailyExposure(traffic, now)).toEqual(31);
    expect(getDailyExposure(undefined, now)).toEqual(0);
    expect(
      getDailyExposure({ ...traffic, error: "TOO_MANY_ROWS" }, now),
    ).toEqual(0);
  });

  it("estimates days to target", () => {
    expect(
      estimateDaysToUnits({ target: 1000, collected: 1000, dailyExposure: 0 }),
    ).toEqual(0);
    expect(
      estimateDaysToUnits({ target: 1000, collected: 100, dailyExposure: 0 }),
    ).toBeNull();
    expect(
      estimateDaysToUnits({ target: 1000, collected: 100, dailyExposure: 200 }),
    ).toEqual(5);
  });
});

describe("getScheduleProgress", () => {
  it("is null without an end condition", () => {
    expect(
      getScheduleProgress({
        endCondition: null,
        phaseStart,
        unitsCollected: 10,
        dailyExposure: 1,
        additionalDaysNeeded: undefined,
        now,
      }),
    ).toBeNull();
  });

  it("tracks a sample-size target against the scheduled stop", () => {
    const progress = getScheduleProgress({
      endCondition: { type: "sample-size", units: 2000 },
      stopAt: new Date("2026-01-13T12:00:00Z"),
      phaseStart,
      unitsCollected: 1200,
      dailyExposure: 100,
      additionalDaysNeeded: undefined,
      now,
    });
    expect(progress).toMatchObject({
      type: "sample-size",
      target: 2000,
      collected: 1200,
      estimatedDaysRemaining: 8,
      met: false,
      minRuntimeMet: true,
      daysToMax: 3,
      exceedsMax: true,
      unreachable: false,
    });
    expect(scheduleProgressShouldStop(progress)).toBe(false);
  });

  it("is met once the units are collected, but waits for the minimum runtime", () => {
    const base = {
      endCondition: { type: "sample-size" as const, units: 1000 },
      phaseStart,
      unitsCollected: 1000,
      dailyExposure: 0,
      additionalDaysNeeded: undefined,
      now,
    };
    const early = getScheduleProgress({
      ...base,
      minRuntime: { value: 14, unit: "days" },
    });
    expect(early).toMatchObject({ met: true, minRuntimeMet: false });
    expect(scheduleProgressShouldStop(early)).toBe(false);

    const ready = getScheduleProgress({
      ...base,
      minRuntime: { value: 7, unit: "days" },
    });
    expect(ready).toMatchObject({ met: true, minRuntimeMet: true });
    expect(scheduleProgressShouldStop(ready)).toBe(true);
  });

  it("leaves the estimate unknown without exposure data", () => {
    const progress = getScheduleProgress({
      endCondition: { type: "sample-size", units: 1000 },
      stopAt: new Date("2026-01-20T00:00:00Z"),
      phaseStart,
      unitsCollected: 10,
      dailyExposure: 0,
      additionalDaysNeeded: undefined,
      now,
    });
    expect(progress).toMatchObject({
      estimatedDaysRemaining: null,
      exceedsMax: false,
      unreachable: false,
    });
  });

  it("reads the powered estimate from mid-experiment power", () => {
    const base = {
      endCondition: { type: "powered" as const },
      stopAt: new Date("2026-01-15T12:00:00Z"),
      phaseStart,
      unitsCollected: 500,
      dailyExposure: 50,
      now,
    };
    expect(
      getScheduleProgress({ ...base, additionalDaysNeeded: 2.2 }),
    ).toMatchObject({
      type: "powered",
      target: null,
      estimatedDaysRemaining: 3,
      met: false,
      daysToMax: 5,
      exceedsMax: false,
    });
    expect(
      getScheduleProgress({
        ...base,
        additionalDaysNeeded: 0,
        targetMDEs: { met_1: 0.05 },
      }),
    ).toMatchObject({
      met: true,
      estimatedDaysRemaining: 0,
      targetMDEs: { met_1: 0.05 },
    });
    expect(
      getScheduleProgress({ ...base, additionalDaysNeeded: Infinity }),
    ).toMatchObject({
      estimatedDaysRemaining: null,
      unreachable: true,
      exceedsMax: true,
    });
    expect(
      getScheduleProgress({ ...base, additionalDaysNeeded: undefined }),
    ).toMatchObject({ estimatedDaysRemaining: null, met: false });
  });
});
