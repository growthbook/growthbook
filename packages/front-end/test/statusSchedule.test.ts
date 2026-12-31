import {
  allDates,
  dataDrivenEnd,
  fixedEndCountdown,
  hasStatusSchedule,
  headerDates,
  headerDetails,
  runLength,
  scheduleTimes,
} from "@/components/Experiment/TabbedPage/statusSchedule";

const stopPlan = { enabled: true };

describe("hasStatusSchedule", () => {
  it.each([
    ["nothing", null, false],
    ["cleared dates", { startAt: null, stopAt: null, stopAfter: null }, false],
    [
      "only a stop plan",
      { stopAfter: null, scheduledStopPlan: stopPlan },
      false,
    ],
    ["a start", { startAt: "2026-10-30T09:00:00Z" }, true],
    [
      "an end with its stop plan",
      { stopAfter: { value: 2, unit: "weeks" }, scheduledStopPlan: stopPlan },
      true,
    ],
  ])("%s", (_, statusUpdateSchedule, expected) => {
    expect(hasStatusSchedule({ statusUpdateSchedule })).toBe(expected);
  });
});

describe("scheduleTimes", () => {
  const draft = { status: "draft" as const, phases: [] };
  const upcoming = { started: false, ended: false };
  it.each([
    [draft, { ...upcoming, starts: null, ends: null }],
    [
      {
        ...draft,
        statusUpdateSchedule: {
          stopAfter: { value: 1, unit: "hours" as const },
        },
      },
      { ...upcoming, starts: null, ends: "After 1 hour" },
    ],
    [
      {
        ...draft,
        statusUpdateSchedule: {
          stopAfter: { value: 14, unit: "days" as const },
        },
      },
      { ...upcoming, starts: null, ends: "After 14 days" },
    ],
    [
      {
        ...draft,
        statusUpdateSchedule: {
          startAt: "2026-10-28T00:00:00",
          stopAt: "2026-11-11T09:30:00",
        },
      },
      {
        ...upcoming,
        starts: "Oct 28, 2026 12:00 AM",
        ends: "Nov 11, 2026 9:30 AM",
      },
    ],
    // Running past its scheduled end hasn't ended it.
    [
      {
        status: "running" as const,
        phases: [{ dateStarted: "2026-10-01T08:00:00" }],
        statusUpdateSchedule: {
          startAt: "2026-09-30T00:00:00",
          stopAt: "2026-10-10T00:00:00",
        },
      },
      {
        started: true,
        ended: false,
        starts: "Oct 1, 2026 8:00 AM",
        ends: "Oct 10, 2026 12:00 AM",
      },
    ],
    // Once it's stopped, when it actually did.
    [
      {
        status: "stopped" as const,
        phases: [
          {
            dateStarted: "2026-10-01T08:00:00",
            dateEnded: "2026-10-15T08:00:00",
          },
        ],
        statusUpdateSchedule: { stopAt: "2026-10-10T00:00:00" },
      },
      {
        started: true,
        ended: true,
        starts: "Oct 1, 2026 8:00 AM",
        ends: "Oct 15, 2026 8:00 AM",
      },
    ],
  ])("%j", (experiment, expected) => {
    expect(scheduleTimes(experiment)).toEqual(expected);
  });
});

const base = {
  type: "standard" as const,
  archived: false,
  dateCreated: "2025-09-19T12:00:00Z",
};
const running = {
  ...base,
  status: "running" as const,
  phases: [{ dateStarted: "2026-01-14T12:00:00Z" }],
};
const created = { label: "Created", value: "Sep 19, 2025" };

describe("runLength", () => {
  it.each([
    ["2026-10-27T06:00:00Z", "under a day"],
    ["2026-10-26T12:00:00Z", "1 day"],
    ["2026-10-20T12:00:00Z", "7 days"],
  ])("from %s", (start, expected) => {
    expect(runLength(start, "2026-10-27T12:00:00Z")).toBe(expected);
  });
});

describe("headerDates", () => {
  const now = new Date("2026-10-27T12:00:00Z");
  const draft = { ...base, status: "draft" as const, phases: [] };
  const futureEnd = { stopAt: "2026-11-30T12:00:00Z" };
  const started = { label: "Started", value: "Jan 14, 2026" };
  it.each([
    ["a draft", draft, [created]],
    [
      "a draft that ends a span after it starts",
      {
        ...draft,
        statusUpdateSchedule: {
          stopAfter: { value: 2, unit: "days" as const },
        },
      },
      [created, { label: "Ends", value: "2 days after start" }],
    ],
    [
      "a running experiment with an end ahead",
      { ...running, statusUpdateSchedule: futureEnd },
      [started, { label: "Ends", value: "Nov 30, 2026" }],
    ],
    [
      "a running experiment past its end",
      { ...running, statusUpdateSchedule: { stopAt: "2026-10-01T12:00:00Z" } },
      [started],
    ],
    [
      "a running experiment that met its end condition before its end date",
      {
        ...running,
        statusUpdateSchedule: {
          ...futureEnd,
          endCondition: { type: "sample-size" as const, units: 1000 },
          endConditionMetAt: "2026-10-20T12:00:00Z",
        },
      },
      [started],
    ],
    [
      "an archived experiment, whose end never fires",
      { ...running, archived: true, statusUpdateSchedule: futureEnd },
      [started],
    ],
    [
      "a stopped experiment's latest phase",
      {
        ...base,
        status: "stopped" as const,
        phases: [
          { dateStarted: "2025-12-01T12:00:00Z" },
          {
            dateStarted: "2026-01-14T12:00:00Z",
            dateEnded: "2026-02-03T12:00:00Z",
          },
        ],
        statusUpdateSchedule: futureEnd,
      },
      [
        { label: "Latest phase started", value: "Jan 14, 2026" },
        { label: "Ended", value: "Feb 3, 2026" },
      ],
    ],
    [
      "a holdout, from its first phase",
      {
        ...running,
        type: "holdout" as const,
        phases: [
          { dateStarted: "2025-12-01T12:00:00Z" },
          { dateStarted: "2026-01-14T12:00:00Z" },
        ],
      },
      [{ label: "Started", value: "Dec 1, 2025" }],
    ],
  ])("%s", (_, experiment, expected) => {
    expect(headerDates(experiment, now)).toEqual(expected);
  });
});

describe("allDates", () => {
  const now = new Date("2026-10-27T12:00:00Z");
  const startedRunning = {
    label: "Started",
    value: "Jan 14, 2026 (running 286 days)",
  };
  // Scheduled times read in the viewer's zone.
  const at = (value: string) => expect.stringMatching(new RegExp(`^${value}`));
  it.each([
    ["a draft", { ...base, status: "draft" as const, phases: [] }, [created]],
    [
      "a scheduled draft",
      {
        ...base,
        status: "draft" as const,
        phases: [],
        statusUpdateSchedule: {
          startAt: "2026-10-30T09:00:00",
          stopAfter: { value: 2, unit: "days" as const },
        },
      },
      [
        created,
        { label: "Scheduled start", value: at("Oct 30, 2026 at 9:00 AM") },
        { label: "Scheduled end", value: "2 days after start" },
      ],
    ],
    [
      "a running experiment with an end",
      { ...running, statusUpdateSchedule: { stopAt: "2026-11-30T09:00:00" } },
      [
        created,
        startedRunning,
        { label: "Scheduled end", value: at("Nov 30, 2026 at 9:00 AM") },
      ],
    ],
    [
      "an archived experiment, whose end never fires",
      {
        ...running,
        archived: true,
        statusUpdateSchedule: { stopAt: "2026-11-30T09:00:00" },
      },
      [created, startedRunning],
    ],
    [
      "a stopped experiment",
      {
        ...base,
        status: "stopped" as const,
        phases: [
          {
            dateStarted: "2026-01-14T12:00:00Z",
            dateEnded: "2026-02-03T12:00:00Z",
          },
        ],
      },
      [
        created,
        { label: "Started", value: "Jan 14, 2026" },
        { label: "Ended", value: "Feb 3, 2026 (ran 20 days)" },
      ],
    ],
    // Older stopped experiments may have no end date to measure to.
    [
      "a stopped experiment with no end date",
      { ...running, status: "stopped" as const },
      [created, { label: "Started", value: "Jan 14, 2026" }],
    ],
    [
      "each phase of a running experiment",
      {
        ...running,
        phases: [
          {
            dateStarted: "2025-12-01T12:00:00Z",
            dateEnded: "2026-01-14T12:00:00Z",
          },
          { dateStarted: "2026-01-14T12:00:00Z" },
        ],
      },
      [
        created,
        { label: "Phase 1", value: "Dec 1, 2025 – Jan 14, 2026 (44 days)" },
        { label: "Phase 2", value: "Jan 14, 2026 – now (286 days)" },
      ],
    ],
    [
      "a stopped holdout's periods",
      {
        ...base,
        type: "holdout" as const,
        status: "stopped" as const,
        phases: [
          {
            dateStarted: "2025-12-01T12:00:00Z",
            dateEnded: "2026-01-14T12:00:00Z",
          },
          {
            dateStarted: "2026-01-14T12:00:00Z",
            dateEnded: "2026-02-03T12:00:00Z",
          },
        ],
      },
      [
        created,
        { label: "Holdout", value: "Dec 1, 2025 – Jan 14, 2026 (44 days)" },
        { label: "Analysis", value: "Jan 14, 2026 – Feb 3, 2026 (20 days)" },
      ],
    ],
  ])("%s", (_, experiment, expected) => {
    expect(allDates(experiment, now)).toEqual(expected);
  });
});

describe("headerDetails", () => {
  const now = new Date("2026-10-27T12:00:00Z");
  const stopped = {
    ...base,
    status: "stopped" as const,
    phases: [
      {
        dateStarted: "2026-01-14T12:00:00Z",
        dateEnded: "2026-02-03T12:00:00Z",
      },
    ],
  };
  // Scheduled times read in the viewer's zone.
  const at = (value: string) => expect.stringMatching(new RegExp(`^${value}`));
  it.each([
    [
      "a running experiment: how long, and the dates the line leaves out",
      { ...running, statusUpdateSchedule: { stopAt: "2026-11-30T09:00:00" } },
      {
        runtime: "Running for 286 days",
        dates: [
          created,
          { label: "Scheduled end", value: at("Nov 30, 2026 at 9:00 AM") },
        ],
      },
    ],
    [
      "a stopped experiment",
      stopped,
      { runtime: "Ran for 20 days", dates: [created] },
    ],
    // Created the day it started is still its own date, not the line's.
    [
      "a stopped experiment created the day it started",
      { ...stopped, dateCreated: "2026-01-14T09:00:00Z" },
      {
        runtime: "Ran for 20 days",
        dates: [{ label: "Created", value: "Jan 14, 2026" }],
      },
    ],
    [
      "a draft",
      { ...base, status: "draft" as const, phases: [] },
      {
        runtime: null,
        dates: [],
      },
    ],
    [
      "a draft that ends a span after it starts",
      {
        ...base,
        status: "draft" as const,
        phases: [],
        statusUpdateSchedule: {
          startAt: "2026-10-30T09:00:00",
          stopAfter: { value: 2, unit: "days" as const },
        },
      },
      {
        runtime: null,
        dates: [
          { label: "Scheduled start", value: at("Oct 30, 2026 at 9:00 AM") },
        ],
      },
    ],
    [
      "each phase, past the latest one's start",
      {
        ...running,
        phases: [
          {
            dateStarted: "2025-12-01T12:00:00Z",
            dateEnded: "2026-01-14T12:00:00Z",
          },
          { dateStarted: "2026-01-14T12:00:00Z" },
        ],
      },
      {
        runtime: null,
        dates: [
          created,
          { label: "Phase 1", value: "Dec 1, 2025 – Jan 14, 2026 (44 days)" },
          { label: "Phase 2", value: "Jan 14, 2026 – now (286 days)" },
        ],
      },
    ],
  ])("%s", (_, experiment, expected) => {
    expect(headerDetails(experiment, now)).toEqual(expected);
  });
});

describe("a data-driven end", () => {
  const sampleSize = { type: "sample-size" as const, units: 123600 };
  const now = new Date("2026-11-29T09:00:00");
  const runningSince = {
    status: "running" as const,
    phases: [{ dateStarted: "2026-11-20T09:00:00" }],
  };
  const measured = (collected: number) => ({
    snapshotId: "s",
    scheduledEndMeasurement: { phase: 0, collected, dailyExposure: 5000 },
  });

  it("reads as its condition, not as the date that caps it", () => {
    const statusUpdateSchedule = {
      endCondition: sampleSize,
      stopAt: "2026-12-18T09:00:00",
    };
    expect(scheduleTimes({ ...runningSince, statusUpdateSchedule }).ends).toBe(
      "At 123,600 units",
    );
    expect(
      headerDates({ ...running, statusUpdateSchedule }, now).at(-1),
    ).toEqual({ label: "Ends", value: "At 123,600 units" });
    expect(
      scheduleTimes({
        ...runningSince,
        statusUpdateSchedule: {
          ...statusUpdateSchedule,
          endCondition: { ...sampleSize, units: 1 },
        },
      }).ends,
    ).toBe("At 1 unit");
  });

  it("gives a draft its limits as durations", () => {
    expect(
      dataDrivenEnd({
        status: "draft",
        phases: [],
        statusUpdateSchedule: {
          endCondition: sampleSize,
          minRuntime: { value: 14, unit: "days" },
          stopAfter: { value: 28, unit: "days" },
        },
      }),
    ).toEqual({
      label: "At 123,600 units",
      limits: "Runs for at least 14 days and no more than 28 days.",
      reached: null,
    });
  });

  it("gives a running one its limits as dates, and no forecast", () => {
    expect(
      dataDrivenEnd(
        {
          ...runningSince,
          statusUpdateSchedule: {
            endCondition: sampleSize,
            minRuntime: { value: 14, unit: "days" as const },
            stopAt: "2026-12-18T09:00:00",
          },
          analysisSummary: measured(52400),
        },
        now,
      ),
    ).toEqual({
      label: "At 123,600 units",
      limits: "Runs until at least Dec 4 and no later than Dec 18.",
      reached: null,
    });
  });

  it("says when the target is reached but the min run time holds the end", () => {
    expect(
      dataDrivenEnd(
        {
          ...runningSince,
          statusUpdateSchedule: {
            endCondition: sampleSize,
            minRuntime: { value: 14, unit: "days" as const },
          },
          analysisSummary: measured(123600),
        },
        now,
      )?.reached,
    ).toBe("Reached. Ends after the min run time, Dec 4");
  });

  it("shows the max run time of a staged edit, which has no stop date yet", () => {
    expect(
      dataDrivenEnd(
        {
          ...runningSince,
          statusUpdateSchedule: {
            endCondition: { type: "sample-size", units: 123600 },
            minRuntime: { value: 14, unit: "days" as const },
            stopAfter: { value: 28, unit: "days" as const },
          },
        },
        now,
      )?.limits,
    ).toBe("Runs until at least Dec 4 and no later than Dec 18.");
  });

  it("shows the stop the scheduler will fire on, even after the phase start moved", () => {
    expect(
      dataDrivenEnd(
        {
          status: "running",
          phases: [{ dateStarted: "2026-11-25T09:00:00" }],
          statusUpdateSchedule: {
            endCondition: sampleSize,
            stopAt: "2026-12-18T09:00:00",
          },
        },
        now,
      )?.limits,
    ).toBe("Runs no later than Dec 18.");
  });

  it("does not count a target reached before the running phase started", () => {
    expect(
      dataDrivenEnd({
        ...runningSince,
        statusUpdateSchedule: {
          endCondition: sampleSize,
          endConditionMetAt: "2026-11-01T09:00:00",
        },
      })?.reached ?? null,
    ).toBeNull();
  });

  it("judges the measurement against the target the schedule has now", () => {
    expect(
      dataDrivenEnd(
        {
          ...runningSince,
          statusUpdateSchedule: {
            endCondition: { type: "sample-size", units: 200000 },
            minRuntime: { value: 14, unit: "days" as const },
          },
          analysisSummary: measured(123600),
        },
        now,
      )?.reached,
    ).toBeNull();
  });

  it("says when it was reached", () => {
    expect(
      dataDrivenEnd({
        ...runningSince,
        statusUpdateSchedule: {
          endCondition: sampleSize,
          endConditionMetAt: "2026-11-28T09:00:00",
        },
      })?.reached,
    ).toBe("Reached Nov 28");
  });
});

describe("fixedEndCountdown", () => {
  const now = new Date("2026-11-29T09:00:00");
  const experiment = {
    status: "running" as const,
    phases: [{ dateStarted: "2026-11-20T09:00:00" }],
  };

  it("counts the days to a fixed end still ahead", () => {
    expect(
      fixedEndCountdown(
        {
          ...experiment,
          statusUpdateSchedule: { stopAt: "2026-12-11T09:00:00" },
        },
        now,
      ),
    ).toEqual({ date: "Dec 11, 2026", daysLeft: "12 days" });
  });

  it("leaves a passed end, and a data-driven end's max, to their own rows", () => {
    expect(
      fixedEndCountdown(
        {
          ...experiment,
          statusUpdateSchedule: { stopAt: "2026-11-28T09:00:00" },
        },
        now,
      ),
    ).toBeNull();
    expect(
      fixedEndCountdown(
        {
          ...experiment,
          statusUpdateSchedule: {
            endCondition: { type: "sample-size", units: 100 },
            stopAt: "2026-12-11T09:00:00",
          },
        },
        now,
      ),
    ).toBeNull();
  });
});
