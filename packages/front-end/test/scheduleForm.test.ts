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
  minRuntime: { value: 14, unit: "days" },
  maxRuntime: { value: 28, unit: "days" },
};
const sampleSize: ScheduleEnd = {
  ...noEnd,
  mode: "sample-size",
  sampleSize: 5000,
};
const condition = { type: "sample-size" as const, units: 5000 };

describe("getStoredScheduleEnd", () => {
  it("suggests an end, and a min and max run time, when none is stored", () => {
    expect(getStoredScheduleEnd(null, null)).toEqual(noEnd);
    expect(
      getStoredScheduleEnd({ stopAfter: { value: 21, unit: "days" } }, null),
    ).toEqual({ ...noEnd, mode: "after", after: { value: 21, unit: "days" } });
  });

  it("reads a draft's max run time from its relative end", () => {
    expect(
      getStoredScheduleEnd(
        {
          endCondition: { type: "sample-size", units: 123600 },
          minRuntime: { value: 14, unit: "days" },
          stopAfter: { value: 28, unit: "days" },
        },
        null,
      ),
    ).toMatchObject({
      mode: "sample-size",
      sampleSize: 123600,
      minRuntime: { value: 14, unit: "days" },
      maxRuntime: { value: 28, unit: "days" },
    });
  });

  it("reads a running experiment's max run time from its stop date", () => {
    expect(
      getStoredScheduleEnd(
        { endCondition: condition, stopAt: "2026-12-18T09:00:00" },
        start,
      ).maxRuntime,
    ).toEqual({ value: 28, unit: "days" });
    expect(
      getStoredScheduleEnd(
        { endCondition: condition, stopAt: "2026-11-21T21:00:00" },
        start,
      ).maxRuntime,
    ).toEqual({ value: 36, unit: "hours" });
  });

  it("leaves limits a stored data-driven end doesn't have empty", () => {
    expect(
      getStoredScheduleEnd(
        { endCondition: { type: "sample-size", units: 100 } },
        null,
      ),
    ).toMatchObject({
      minRuntime: { value: null, unit: "days" },
      maxRuntime: { value: null, unit: "days" },
    });
  });
});

describe("buildScheduleEnd", () => {
  const build = (
    end: ScheduleEnd,
    stored: Parameters<typeof getStoredScheduleEnd>[0] = null,
    runStart: Date | null = null,
  ) => buildScheduleEnd({ end, stopAt: "", stored, runStart });

  it("sends a sample size with a minimum run time and a relative end", () => {
    expect(build(sampleSize)).toEqual({
      endCondition: condition,
      minRuntime: { value: 14, unit: "days" },
      stopAfter: { value: 28, unit: "days" },
    });
  });

  it("sends no limit for an emptied min or max run time", () => {
    expect(
      build({
        ...sampleSize,
        minRuntime: { value: null, unit: "days" },
        maxRuntime: { value: null, unit: "days" },
      }),
    ).toEqual({ endCondition: condition });
  });

  it("drops a stored data-driven end when another option is chosen", () => {
    const stored = {
      endCondition: condition,
      minRuntime: { value: 7, unit: "days" as const },
      stopAt: "2026-12-18T09:00:00",
    };
    const opened = getStoredScheduleEnd(stored, start);
    expect(build({ ...opened, mode: "manual" }, stored, start)).toEqual({});
    expect(
      build(
        { ...opened, mode: "after", after: { value: 21, unit: "days" } },
        stored,
        start,
      ),
    ).toEqual({ stopAfter: { value: 21, unit: "days" } });
  });

  it("keeps a running experiment's stop date unless the max run time changes", () => {
    const stored = {
      endCondition: condition,
      minRuntime: { value: 36, unit: "hours" as const },
      stopAt: "2026-12-18T09:00:00",
    };
    const opened = getStoredScheduleEnd(stored, start);
    expect(build(opened, stored, start)).toEqual({
      endCondition: condition,
      minRuntime: stored.minRuntime,
      stopAt: stored.stopAt,
    });
    expect(
      build(
        { ...opened, maxRuntime: { value: 35, unit: "days" } },
        stored,
        start,
      ),
    ).toEqual({
      endCondition: condition,
      minRuntime: stored.minRuntime,
      stopAfter: { value: 35, unit: "days" },
    });
  });
});

describe("getScheduleEndError", () => {
  const now = new Date("2026-12-01T09:00:00");
  const error = (
    end: ScheduleEnd,
    runStart: Date | null = null,
    stored: Parameters<typeof getStoredScheduleEnd>[0] = null,
  ) => getScheduleEndError({ end, runStart, now, stored });

  it("asks for the number an option needs", () => {
    expect(
      error({ ...noEnd, mode: "after", after: { value: null, unit: "days" } }),
    ).toBe("Enter a number of days");
    expect(error({ ...sampleSize, sampleSize: null })).toBe(
      "Enter a sample size",
    );
    expect(error(sampleSize)).toBeNull();
  });

  it("compares a min and max run time by what will be sent, hours included", () => {
    expect(
      error({
        ...sampleSize,
        minRuntime: { value: 2, unit: "days" },
        maxRuntime: { value: 36, unit: "hours" },
      }),
    ).toMatch(/can't be longer/);
    expect(
      error({
        ...sampleSize,
        minRuntime: { value: 1, unit: "days" },
        maxRuntime: { value: 36, unit: "hours" },
      }),
    ).toBeNull();
    expect(
      error({
        ...sampleSize,
        minRuntime: { value: 30, unit: "days" },
        maxRuntime: { value: null, unit: "days" },
      }),
    ).toBeNull();
  });

  it("rejects a new max run time that has passed for a running experiment", () => {
    const end = {
      ...sampleSize,
      minRuntime: { value: null, unit: "days" as const },
      maxRuntime: { value: 7, unit: "days" as const },
    };
    expect(error(end, start)).toMatch(/already passed/);
    expect(error(end)).toBeNull();
  });
});
