import { ExperimentSnapshotTraffic } from "shared/types/experiment-snapshot";
import {
  estimateDaysToUnits,
  getDailyExposure,
  getPoweredDaysNeeded,
  getScheduledEndStatus,
  scheduledEndShouldStop,
  snapshotMatchesExperimentPlan,
  snapshotMatchesExperimentWindow,
} from "../src/enterprise/scheduled-end";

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

describe("scheduled end helpers", () => {
  it("averages exposure over a full week once the phase has run one", () => {
    expect(getDailyExposure(traffic, phaseStart, now)).toBeCloseTo(220 / 7);
  });

  it("averages over only the days the phase has fully run", () => {
    // Started on the 7th: the 8th and 9th are its only full days.
    expect(
      getDailyExposure(traffic, new Date("2026-01-07T09:00:00Z"), now),
    ).toEqual(110);
  });

  it("keeps a low rate instead of rounding it to no traffic", () => {
    const trickle = {
      ...traffic,
      dimension: {
        dim_exposure_date: [
          { name: "2026-01-08", srm: 1, variationUnits: [1, 0] },
        ],
      },
    };
    expect(getDailyExposure(trickle, phaseStart, now)).toBeCloseTo(1 / 7);
  });

  it("is unknown before the phase has run a full day, or without traffic data", () => {
    expect(
      getDailyExposure(traffic, new Date("2026-01-09T09:00:00Z"), now),
    ).toBeNull();
    expect(getDailyExposure(undefined, phaseStart, now)).toBeNull();
    expect(
      getDailyExposure({ ...traffic, error: "TOO_MANY_ROWS" }, phaseStart, now),
    ).toBeNull();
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

describe("getScheduledEndStatus", () => {
  const experiment = (
    schedule: Record<string, unknown>,
    measurement: {
      phase?: number;
      collected: number | null;
      dailyExposure: number | null;
    } | null = { collected: 1200, dailyExposure: 100 },
  ) => ({
    phases: [{ dateStarted: phaseStart }],
    statusUpdateSchedule: {
      endCondition: { type: "sample-size" as const, units: 2000 },
      ...schedule,
    },
    analysisSummary: measurement
      ? { scheduledEndMeasurement: { phase: 0, ...measurement } }
      : {},
  });

  it("is null without an end condition", () => {
    expect(
      getScheduledEndStatus(
        { ...experiment({}), statusUpdateSchedule: {} },
        now,
      ),
    ).toBeNull();
  });

  it("tracks a sample-size target against the scheduled stop", () => {
    const status = getScheduledEndStatus(
      experiment({ stopAt: new Date("2026-01-13T12:00:00Z") }),
      now,
    );
    expect(status).toEqual({
      type: "sample-size",
      target: 2000,
      collected: 1200,
      estimatedDaysRemaining: 8,
      unreachable: false,
      met: false,
      minRuntimeMet: true,
      minRuntimeDaysRemaining: null,
      daysToMax: 3,
      exceedsMax: true,
    });
    expect(scheduledEndShouldStop(status)).toBe(false);
  });

  it("follows a schedule edited since the results were measured", () => {
    const measured = { collected: 1200, dailyExposure: 100 };
    expect(
      getScheduledEndStatus(
        experiment(
          { endCondition: { type: "sample-size", units: 1000 } },
          measured,
        ),
        now,
      ),
    ).toMatchObject({ target: 1000, met: true });
    expect(
      getScheduledEndStatus(
        experiment({ stopAt: new Date("2026-01-30T12:00:00Z") }, measured),
        now,
      ),
    ).toMatchObject({ daysToMax: 20, exceedsMax: false });
  });

  it("ignores a measurement of an earlier phase", () => {
    const restarted = {
      ...experiment({}, { phase: 0, collected: 5000, dailyExposure: 100 }),
      phases: [{ dateStarted: phaseStart }, { dateStarted: now }],
    };
    expect(getScheduledEndStatus(restarted, now)).toMatchObject({
      collected: null,
      estimatedDaysRemaining: null,
      met: false,
    });
  });

  it("is met once the units are collected, but waits for the minimum runtime", () => {
    const collected = { collected: 2000, dailyExposure: 0 };
    const early = getScheduledEndStatus(
      experiment({ minRuntime: { value: 14, unit: "days" } }, collected),
      now,
    );
    expect(early).toMatchObject({
      met: true,
      minRuntimeMet: false,
      minRuntimeDaysRemaining: 5,
    });
    expect(scheduledEndShouldStop(early)).toBe(false);

    const ready = getScheduledEndStatus(
      experiment({ minRuntime: { value: 7, unit: "days" } }, collected),
      now,
    );
    expect(ready).toMatchObject({
      met: true,
      minRuntimeMet: true,
      minRuntimeDaysRemaining: 0,
    });
    expect(scheduledEndShouldStop(ready)).toBe(true);

    expect(
      getScheduledEndStatus(
        {
          ...experiment({ minRuntime: { value: 7, unit: "days" } }, collected),
          phases: [],
        },
        now,
      ),
    ).toMatchObject({ minRuntimeMet: false, minRuntimeDaysRemaining: null });
  });

  it("cannot reach its target when full days of traffic measured nothing", () => {
    expect(
      getScheduledEndStatus(
        experiment(
          { stopAt: new Date("2026-01-20T00:00:00Z") },
          { collected: 10, dailyExposure: 0 },
        ),
        now,
      ),
    ).toMatchObject({
      estimatedDaysRemaining: null,
      unreachable: true,
      exceedsMax: true,
    });
  });

  it("leaves the estimate unknown without exposure data or results", () => {
    expect(
      getScheduledEndStatus(
        experiment(
          { stopAt: new Date("2026-01-20T00:00:00Z") },
          { collected: 10, dailyExposure: null },
        ),
        now,
      ),
    ).toMatchObject({
      estimatedDaysRemaining: null,
      unreachable: false,
      exceedsMax: false,
    });
    expect(getScheduledEndStatus(experiment({}, null), now)).toMatchObject({
      collected: null,
      met: false,
    });
  });
});

describe("a powered end", () => {
  const experiment = (
    measurement: Record<string, unknown> | null,
    schedule: Record<string, unknown> = {},
    targetMDE = 0.05,
  ) => ({
    phases: [{ dateStarted: phaseStart }],
    statusUpdateSchedule: {
      endCondition: { type: "powered" as const },
      ...schedule,
    },
    decisionFrameworkSettings: {
      decisionFrameworkMetricOverrides: [{ id: "m1", targetMDE }],
    },
    analysisSummary: measurement
      ? {
          scheduledEndMeasurement: {
            phase: 0,
            collected: 1200,
            dailyExposure: 100,
            targetMDEs: { m1: 0.05 },
            targetMDEOverrides: { m1: 0.05 },
            ...measurement,
          },
        }
      : {},
  });

  it("counts down the measured days to power, with no unit target", () => {
    expect(
      getScheduledEndStatus(experiment({ daysToPower: 3.2 }), now),
    ).toMatchObject({
      type: "powered",
      target: null,
      collected: null,
      estimatedDaysRemaining: 4,
      unreachable: false,
      met: false,
    });
    expect(
      getScheduledEndStatus(experiment({ daysToPower: 0 }), now),
    ).toMatchObject({ met: true });
  });

  it("is unlikely to be met when traffic never reaches power", () => {
    expect(
      getScheduledEndStatus(
        experiment(
          { daysToPower: null },
          { stopAt: new Date("2026-01-20T12:00:00Z") },
        ),
        now,
      ),
    ).toMatchObject({ unreachable: true, exceedsMax: true, met: false });
  });

  it("is unknown without a power result, or once a target MDE has changed", () => {
    const unknown = {
      estimatedDaysRemaining: null,
      unreachable: false,
      met: false,
    };
    expect(getScheduledEndStatus(experiment({}), now)).toMatchObject(unknown);
    expect(
      getScheduledEndStatus(experiment({ daysToPower: 0 }, {}, 0.1), now),
    ).toMatchObject(unknown);
    expect(
      getScheduledEndStatus(
        { ...experiment({ daysToPower: 0 }), decisionFrameworkSettings: {} },
        now,
      ),
    ).toMatchObject(unknown);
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
});

describe("snapshotMatchesExperimentPlan", () => {
  const snapshot = {
    settings: {
      segment: "",
      queryFilter: "",
      activationMetric: null,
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
  const metrics = new Map([
    ["m1", { targetMDE: 0.2 }],
    ["m2", {}],
    ["m3", { targetMDE: 0.1 }],
  ]);

  it("accepts the plan the snapshot was computed for", () => {
    expect(
      snapshotMatchesExperimentPlan(
        experiment,
        snapshot,
        metricGroups,
        metrics,
      ),
    ).toBe(true);
  });

  it("rejects a snapshot from before the segment, filter or activation metric changed", () => {
    [
      { segment: "seg_1" },
      { queryFilter: "country = 'US'" },
      { activationMetric: "met_act" },
    ].forEach((change) => {
      expect(
        snapshotMatchesExperimentPlan(
          { ...experiment, ...change },
          snapshot,
          metricGroups,
          metrics,
        ),
      ).toBe(false);
    });
  });

  it("rejects a snapshot measured against an override that has been removed", () => {
    expect(
      snapshotMatchesExperimentPlan(
        { ...experiment, decisionFrameworkSettings: {} },
        snapshot,
        metricGroups,
        metrics,
      ),
    ).toBe(false);
  });

  it("rejects a snapshot from before the plan changed", () => {
    expect(
      snapshotMatchesExperimentPlan(
        { ...experiment, goalMetrics: ["mg_1", "m1", "m4"] },
        snapshot,
        metricGroups,
        metrics,
      ),
    ).toBe(false);
    expect(
      snapshotMatchesExperimentPlan(
        experiment,
        snapshot,
        [
          { id: "mg_1", metrics: ["m2", "m3", "m4"] },
        ] as unknown as typeof metricGroups,
        metrics,
      ),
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
        metrics,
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
        metrics,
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
