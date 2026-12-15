import { ExperimentSnapshotTraffic } from "shared/types/experiment-snapshot";
import {
  estimateDaysToUnits,
  getDailyExposure,
  getPoweredDaysNeeded,
  getScheduleProgress,
  scheduleProgressMatches,
  scheduleProgressShouldStop,
  snapshotMatchesExperimentPlan,
  snapshotMatchesExperimentWindow,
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
    expect(early).toMatchObject({
      met: true,
      minRuntimeMet: false,
      minRuntimeDaysRemaining: 5,
    });
    expect(scheduleProgressShouldStop(early)).toBe(false);

    const ready = getScheduleProgress({
      ...base,
      minRuntime: { value: 7, unit: "days" },
    });
    expect(ready).toMatchObject({
      met: true,
      minRuntimeMet: true,
      minRuntimeDaysRemaining: 0,
    });
    expect(scheduleProgressShouldStop(ready)).toBe(true);

    expect(
      getScheduleProgress({
        ...base,
        phaseStart: null,
        minRuntime: { value: 7, unit: "days" },
      }),
    ).toMatchObject({ minRuntimeMet: false, minRuntimeDaysRemaining: null });
  });

  it("needs a power result for every goal metric on every variation", () => {
    const result = (
      metricId: string,
      variation: number,
      additionalDaysNeeded?: number,
      errorMessage?: string,
    ) => ({ metricId, variation, additionalDaysNeeded, errorMessage });
    const success = (
      metricVariationPowerResults: ReturnType<typeof result>[],
      additionalDaysNeeded = 1,
    ) => ({
      type: "success" as const,
      power: 0.5,
      isLowPowered: false,
      additionalDaysNeeded,
      metricVariationPowerResults,
    });

    // Worst metric on the worst variation, not the headline's best variation.
    expect(
      getPoweredDaysNeeded(
        success(
          [
            result("m1", 1, 2),
            result("m2", 1, 9),
            result("m1", 2, 4),
            result("m2", 2, 0),
          ],
          2,
        ),
        ["m1", "m2"],
        3,
      ),
    ).toEqual(9);
    // A goal metric that never produced a result is unknown, even though the
    // headline passed its failure threshold.
    expect(
      getPoweredDaysNeeded(success([result("m1", 1, 2)]), ["m1", "m2"], 2),
    ).toBeUndefined();
    expect(
      getPoweredDaysNeeded(
        success([result("m1", 1, 2), result("m2", 1, undefined, "no data")]),
        ["m1", "m2"],
        2,
      ),
    ).toBeUndefined();
    expect(
      getPoweredDaysNeeded(
        { type: "error", isLowPowered: false, metricVariationPowerResults: [] },
        ["m1"],
        2,
      ),
    ).toBeUndefined();
    expect(getPoweredDaysNeeded(undefined, ["m1"], 2)).toBeUndefined();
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

describe("scheduleProgressMatches", () => {
  const progress = { type: "sample-size" as const, target: 5000 };

  it("only trusts a stored progress for the condition it was computed for", () => {
    expect(
      scheduleProgressMatches(progress, { type: "sample-size", units: 5000 }),
    ).toBe(true);
    expect(
      scheduleProgressMatches(progress, { type: "sample-size", units: 8000 }),
    ).toBe(false);
    expect(scheduleProgressMatches(progress, { type: "powered" })).toBe(false);
    expect(
      scheduleProgressMatches(
        { type: "powered", target: null },
        {
          type: "powered",
        },
      ),
    ).toBe(true);
    expect(scheduleProgressMatches(progress, null)).toBe(false);
    expect(scheduleProgressMatches(null, { type: "powered" })).toBe(false);
  });
});

describe("snapshotMatchesExperimentPlan", () => {
  // Shaped the way getSnapshotSettings stores them: goal metrics with the
  // group expanded, variations by key.
  const snapshot = {
    settings: {
      goalMetrics: ["m1", "m2", "m3"],
      variations: [{ id: "0" }, { id: "1" }],
      metricSettings: [
        { id: "m1", computedSettings: { targetMDE: 0.05 } },
        { id: "m2", computedSettings: { targetMDE: 0.1 } },
        { id: "m3", computedSettings: { targetMDE: 0.1 } },
      ],
    },
  };
  const metricGroups = [
    { id: "mg_1", metrics: ["m2", "m3"] },
  ] as unknown as Parameters<typeof snapshotMatchesExperimentPlan>[2];
  const variations = [
    { id: "var_a", key: "0", name: "Control" },
    { id: "var_b", key: "1", name: "Variation" },
  ];
  const experiment = {
    goalMetrics: ["mg_1", "m1"],
    variations,
    phases: [{ variations: [] }],
    decisionFrameworkSettings: {
      decisionFrameworkMetricOverrides: [{ id: "m1", targetMDE: 0.05 }],
    },
  } as unknown as Parameters<typeof snapshotMatchesExperimentPlan>[0];

  it("accepts the plan the snapshot was computed for", () => {
    expect(
      snapshotMatchesExperimentPlan(experiment, snapshot, metricGroups),
    ).toBe(true);
    // A metric with no override on the experiment is not compared.
    expect(
      snapshotMatchesExperimentPlan(
        { ...experiment, decisionFrameworkSettings: {} },
        snapshot,
        metricGroups,
      ),
    ).toBe(true);
  });

  it("rejects a snapshot from before the plan changed", () => {
    expect(
      snapshotMatchesExperimentPlan(
        { ...experiment, goalMetrics: ["mg_1", "m1", "m4"] },
        snapshot,
        metricGroups,
      ),
    ).toBe(false);
    // The group gained a metric since the snapshot.
    expect(
      snapshotMatchesExperimentPlan(experiment, snapshot, [
        { id: "mg_1", metrics: ["m2", "m3", "m4"] },
      ] as unknown as typeof metricGroups),
    ).toBe(false);
    expect(
      snapshotMatchesExperimentPlan(
        {
          ...experiment,
          variations: [
            ...variations,
            { id: "var_c", key: "2", name: "Variation 2" },
          ],
        },
        snapshot,
        metricGroups,
      ),
    ).toBe(false);
    expect(
      snapshotMatchesExperimentPlan(
        {
          ...experiment,
          decisionFrameworkSettings: {
            decisionFrameworkMetricOverrides: [{ id: "m1", targetMDE: 0.02 }],
          },
        },
        snapshot,
        metricGroups,
      ),
    ).toBe(false);
  });
});

describe("snapshotMatchesExperimentWindow", () => {
  const snapshot = { settings: { startDate: phaseStart } };

  it("accepts a snapshot collected from the latest phase's start", () => {
    expect(
      snapshotMatchesExperimentWindow(
        { phases: [{ dateStarted: phaseStart }] },
        snapshot,
      ),
    ).toBe(true);
    // Dates arrive as strings from the API.
    expect(
      snapshotMatchesExperimentWindow(
        { phases: [{ dateStarted: phaseStart.toISOString() }] },
        { settings: { startDate: phaseStart.toISOString() } },
      ),
    ).toBe(true);
  });

  it("rejects a snapshot once the phase start was edited in place", () => {
    expect(
      snapshotMatchesExperimentWindow(
        { phases: [{ dateStarted: new Date("2026-01-03T00:00:00Z") }] },
        snapshot,
      ),
    ).toBe(false);
  });

  it("rejects a snapshot of an earlier phase", () => {
    expect(
      snapshotMatchesExperimentWindow(
        {
          phases: [
            { dateStarted: phaseStart },
            { dateStarted: new Date("2026-01-05T00:00:00Z") },
          ],
        },
        snapshot,
      ),
    ).toBe(false);
  });

  it("rejects when the experiment has no phase", () => {
    expect(snapshotMatchesExperimentWindow({ phases: [] }, snapshot)).toBe(
      false,
    );
  });
});
