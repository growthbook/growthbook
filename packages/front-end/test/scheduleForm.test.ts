import {
  buildScheduleEnd,
  getScheduleEndError,
  getStoredScheduleEnd,
  ScheduleEnd,
} from "@/components/Experiment/scheduleForm";

const start = new Date("2026-11-20T09:00:00");
const noEnd: ScheduleEnd = {
  mode: "manual",
  after: { value: 30, unit: "days" },
  sampleSize: null,
  minDays: 14,
  maxDays: 28,
};
const sampleSize: ScheduleEnd = {
  ...noEnd,
  mode: "sample-size",
  sampleSize: 5000,
};

describe("getStoredScheduleEnd", () => {
  it("suggests an end, and a min and max run time, when none is stored", () => {
    expect(getStoredScheduleEnd(null)).toEqual(noEnd);
    expect(
      getStoredScheduleEnd({ stopAfter: { value: 21, unit: "days" } }),
    ).toEqual({ ...noEnd, mode: "after", after: { value: 21, unit: "days" } });
  });

  it("reads a data-driven end's limits from its run times, not from the stop date", () => {
    expect(
      getStoredScheduleEnd({
        endCondition: { type: "sample-size", units: 123600 },
        minRuntime: { value: 14, unit: "days" },
        maxRuntime: { value: 28, unit: "days" },
        stopAt: "2026-12-18T11:42:00",
      }),
    ).toMatchObject({
      mode: "sample-size",
      sampleSize: 123600,
      minDays: 14,
      maxDays: 28,
    });
  });

  it("leaves limits a stored data-driven end doesn't have empty", () => {
    expect(
      getStoredScheduleEnd({
        endCondition: { type: "sample-size", units: 100 },
      }),
    ).toMatchObject({ minDays: null, maxDays: null });
  });
});

describe("buildScheduleEnd", () => {
  const build = (
    end: ScheduleEnd,
    stored: Parameters<typeof getStoredScheduleEnd>[0] = null,
    stopAt = "",
  ) => buildScheduleEnd({ end, stopAt, stored });

  it("sends a sample size with its limits as run times", () => {
    expect(build(sampleSize)).toEqual({
      endCondition: { type: "sample-size", units: 5000 },
      minRuntime: { value: 14, unit: "days" },
      maxRuntime: { value: 28, unit: "days" },
    });
  });

  it("sends no limit for an emptied min or max run time", () => {
    expect(build({ ...sampleSize, minDays: null, maxDays: null })).toEqual({
      endCondition: { type: "sample-size", units: 5000 },
    });
  });

  it("drops a stored data-driven end when another option is chosen", () => {
    const stored = {
      endCondition: { type: "sample-size" as const, units: 5000 },
      minRuntime: { value: 7, unit: "days" as const },
      maxRuntime: { value: 28, unit: "days" as const },
      stopAt: "2026-12-18T09:00:00",
    };
    const opened = getStoredScheduleEnd(stored);
    expect(build({ ...opened, mode: "manual" }, stored)).toEqual({});
    expect(
      build(
        { ...opened, mode: "after", after: { value: 21, unit: "days" } },
        stored,
      ),
    ).toEqual({ stopAfter: { value: 21, unit: "days" } });
  });

  it("never sends the server's stop date back, and keeps run times it did not change", () => {
    const stored = {
      endCondition: { type: "sample-size" as const, units: 5000 },
      minRuntime: { value: 36, unit: "hours" as const },
      maxRuntime: { value: 28, unit: "days" as const },
      stopAt: "2026-12-18T17:30:00",
    };
    const opened = getStoredScheduleEnd(stored);
    expect(build(opened, stored)).toEqual({
      endCondition: stored.endCondition,
      minRuntime: stored.minRuntime,
      maxRuntime: stored.maxRuntime,
    });
    expect(build({ ...opened, minDays: 3, maxDays: 35 }, stored)).toEqual({
      endCondition: stored.endCondition,
      minRuntime: { value: 3, unit: "days" },
      maxRuntime: { value: 35, unit: "days" },
    });
  });
});

describe("getScheduleEndError", () => {
  const now = new Date("2026-12-01T09:00:00");
  const error = (end: ScheduleEnd, runStart: Date | null = null) =>
    getScheduleEndError({ end, runStart, now });

  it("asks for the number an option needs", () => {
    expect(
      error({ ...noEnd, mode: "after", after: { value: null, unit: "days" } }),
    ).toBe("Enter a number of days");
    expect(error({ ...sampleSize, sampleSize: null })).toBe(
      "Enter a sample size",
    );
    expect(error(sampleSize)).toBeNull();
  });

  it("rejects a min run time longer than the max", () => {
    expect(error({ ...sampleSize, minDays: 30, maxDays: 28 })).toMatch(
      /can't be longer/,
    );
    expect(error({ ...sampleSize, minDays: 30, maxDays: null })).toBeNull();
  });

  it("rejects a max run time that has passed for a running experiment", () => {
    const end = { ...sampleSize, minDays: null, maxDays: 7 };
    expect(error(end, start)).toMatch(/already passed/);
    expect(error(end)).toBeNull();
  });
});
