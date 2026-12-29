import {
  buildScheduleEnd,
  getScheduleEndError,
  getScheduleEndNotes,
  getStoredScheduleEnd,
  ScheduleEnd,
} from "@/components/Experiment/scheduleForm";

const start = new Date("2026-11-20T09:00:00");
const noEnd: ScheduleEnd = {
  mode: "manual",
  after: { value: null, unit: "days" },
  sampleSize: null,
  minDays: 14,
  maxDays: 28,
};

describe("getStoredScheduleEnd", () => {
  it("suggests a min and max run time when no data-driven end is stored", () => {
    expect(getStoredScheduleEnd(null, start)).toEqual(noEnd);
    expect(
      getStoredScheduleEnd({ stopAfter: { value: 21, unit: "days" } }, start),
    ).toEqual({ ...noEnd, mode: "after", after: { value: 21, unit: "days" } });
  });

  // Once running, the max run time is stored as the date it resolved to.
  it("opens a data-driven end with a date as that end, the date as its max", () => {
    expect(
      getStoredScheduleEnd(
        {
          endCondition: { type: "sample-size", units: 123600 },
          minRuntime: { value: 14, unit: "days" },
          stopAt: "2026-12-18T09:00:00",
        },
        start,
      ),
    ).toEqual({
      mode: "sample-size",
      after: { value: null, unit: "days" },
      sampleSize: 123600,
      minDays: 14,
      maxDays: 28,
    });
  });

  it("leaves limits a stored data-driven end doesn't have empty", () => {
    expect(
      getStoredScheduleEnd({ endCondition: { type: "powered" } }, start),
    ).toMatchObject({ mode: "powered", minDays: null, maxDays: null });
  });
});

describe("buildScheduleEnd", () => {
  const build = (
    end: ScheduleEnd,
    stored: Parameters<typeof getStoredScheduleEnd>[0] = null,
    stopAt = "",
  ) =>
    buildScheduleEnd({
      end,
      stopAt,
      stored,
      storedEnd: getStoredScheduleEnd(stored, start),
    });

  it("sends a sample size with its limits as offsets", () => {
    expect(build({ ...noEnd, mode: "sample-size", sampleSize: 5000 })).toEqual({
      endCondition: { type: "sample-size", units: 5000 },
      minRuntime: { value: 14, unit: "days" },
      stopAfter: { value: 28, unit: "days" },
    });
  });

  it("sends no limit for an emptied min or max run time", () => {
    expect(
      build({ ...noEnd, mode: "powered", minDays: null, maxDays: null }),
    ).toEqual({ endCondition: { type: "powered" } });
  });

  it("drops a stored data-driven end when another option is chosen", () => {
    const stored = {
      endCondition: { type: "sample-size" as const, units: 5000 },
      minRuntime: { value: 7, unit: "days" as const },
      stopAt: "2026-12-18T09:00:00",
    };
    const opened = getStoredScheduleEnd(stored, start);
    expect(build({ ...opened, mode: "manual" }, stored)).toEqual({});
    expect(
      build(
        { ...opened, mode: "after", after: { value: 21, unit: "days" } },
        stored,
      ),
    ).toEqual({ stopAfter: { value: 21, unit: "days" } });
  });

  // A cap set as a date need not be a whole number of days from the start.
  it("sends an untouched max run time back as the stored date", () => {
    const stored = {
      endCondition: { type: "powered" as const },
      stopAt: "2026-12-18T17:30:00",
    };
    const opened = getStoredScheduleEnd(stored, start);
    expect(build(opened, stored)).toEqual({
      endCondition: { type: "powered" },
      stopAt: "2026-12-18T17:30:00",
    });
    expect(build({ ...opened, maxDays: 35 }, stored)).toEqual({
      endCondition: { type: "powered" },
      stopAfter: { value: 35, unit: "days" },
    });
  });
});

describe("getScheduleEndError", () => {
  const now = new Date("2026-12-01T09:00:00");
  const error = (end: ScheduleEnd, runStart: Date | null = null) =>
    getScheduleEndError({ end, runStart, now });

  it("asks for the number an option needs", () => {
    expect(error({ ...noEnd, mode: "after" })).toBe("Enter a number of days");
    expect(error({ ...noEnd, mode: "sample-size" })).toBe(
      "Enter a sample size",
    );
    expect(error({ ...noEnd, mode: "powered" })).toBeNull();
  });

  it("rejects a min run time longer than the max", () => {
    expect(
      error({ ...noEnd, mode: "powered", minDays: 30, maxDays: 28 }),
    ).toMatch(/can't be longer/);
    expect(
      error({ ...noEnd, mode: "powered", minDays: 30, maxDays: null }),
    ).toBeNull();
  });

  it("rejects a max run time that has passed for a running experiment", () => {
    const end = {
      ...noEnd,
      mode: "powered" as const,
      minDays: null,
      maxDays: 7,
    };
    expect(error(end, start)).toMatch(/already passed/);
    expect(error(end)).toBeNull();
  });
});

describe("getScheduleEndNotes", () => {
  const estimate = { days: 21, users: 123600 };
  const notes = (end: ScheduleEnd, stopAt = "") =>
    getScheduleEndNotes({
      end,
      stopAt,
      estimate,
      base: start,
      unitsPerDay: 123600 / 21,
    });

  it("says nothing without a power analysis", () => {
    expect(
      getScheduleEndNotes({
        end: { ...noEnd, mode: "after", after: { value: 1, unit: "days" } },
        stopAt: "",
        estimate: null,
        base: start,
      }),
    ).toEqual({});
    expect(
      getScheduleEndNotes({
        end: { ...noEnd, mode: "sample-size", sampleSize: 200000 },
        stopAt: "",
        estimate: null,
        base: start,
      }),
    ).toEqual({});
  });

  it("notes a fixed end that comes before full power", () => {
    expect(
      notes({ ...noEnd, mode: "after", after: { value: 14, unit: "days" } }),
    ).toEqual({ end: "Ends before full power, estimated at about 21 days." });
    expect(
      notes({ ...noEnd, mode: "after", after: { value: 21, unit: "days" } }),
    ).toEqual({});
    expect(notes({ ...noEnd, mode: "on-date" }, "2026-12-04T09:00:00")).toEqual(
      { end: "Ends before full power, estimated around Dec 11." },
    );
  });

  // A date picked for the estimated day is not short of it by its time of day.
  it("compares a date with the estimate by the day", () => {
    expect(notes({ ...noEnd, mode: "on-date" }, "2026-12-11T00:30:00")).toEqual(
      {},
    );
  });

  it("notes a sample size below the analysis, or out of reach by the max", () => {
    expect(
      notes({ ...noEnd, mode: "sample-size", sampleSize: 100000 }),
    ).toEqual({
      end: "Below the 123,600 units the power analysis estimates.",
    });
    expect(
      notes({ ...noEnd, mode: "sample-size", sampleSize: 200000 }),
    ).toEqual({ max: "Not expected to reach 200,000 units by day 28." });
    expect(
      notes({
        ...noEnd,
        mode: "sample-size",
        sampleSize: 200000,
        maxDays: null,
      }),
    ).toEqual({});
  });

  // Once running, the analysis's planned traffic is not passed in.
  it("says nothing about reach without a traffic rate", () => {
    expect(
      getScheduleEndNotes({
        end: { ...noEnd, mode: "sample-size", sampleSize: 200000 },
        stopAt: "",
        estimate,
        base: start,
      }),
    ).toEqual({});
  });

  it("notes a powered end whose max run time is shorter than the estimate", () => {
    expect(notes({ ...noEnd, mode: "powered", maxDays: 14 })).toEqual({
      max: "Ends before full power, estimated at about 21 days.",
    });
  });
});
