import { ExperimentSnapshotTraffic } from "shared/types/experiment-snapshot";
import {
  estimateDaysToUnits,
  getDailyExposure,
  getScheduledEndStatus,
  scheduledEndShouldStop,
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
