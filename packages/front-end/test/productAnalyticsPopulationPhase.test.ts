import {
  comparePhaseToDateRange,
  getBucketsAfterPhaseEnd,
  getPhaseDateRange,
  getPopulationPhaseMarkers,
  type PopulationPhaseDates,
} from "@/enterprise/components/ProductAnalytics/populationPhase";

const utc = (iso: string) => new Date(`${iso}Z`);

// Phase 2 of an experiment, Nov 3 to Nov 5.
const ended: PopulationPhaseDates = {
  index: 1,
  startDate: utc("2026-11-03T14:00:00"),
  endDate: utc("2026-11-05T09:00:00"),
};
const running: PopulationPhaseDates = { ...ended, endDate: null };

const DAYS = [
  "2026-11-02 00:00:00",
  "2026-11-03 00:00:00",
  "2026-11-04 00:00:00",
  "2026-11-05 00:00:00",
  "2026-11-06 00:00:00",
];
const range = (start: string, end: string) => ({
  startDate: utc(`${start}T00:00:00`),
  endDate: utc(`${end}T23:59:59.999`),
});

describe("getPopulationPhaseMarkers", () => {
  it("marks the buckets the phase starts and ends in", () => {
    expect(
      getPopulationPhaseMarkers({
        phase: ended,
        bucketIsos: DAYS,
        range: range("2026-11-02", "2026-11-06"),
      }),
    ).toEqual([
      {
        kind: "start",
        time: utc("2026-11-03T00:00:00").getTime(),
        label: "Phase 2 start",
      },
      {
        kind: "end",
        time: utc("2026-11-05T00:00:00").getTime(),
        label: "Phase 2 end",
      },
    ]);
  });

  it("snaps to the week a date falls in", () => {
    expect(
      getPopulationPhaseMarkers({
        phase: running,
        bucketIsos: ["2026-11-02 00:00:00", "2026-11-09 00:00:00"],
        range: range("2026-11-02", "2026-11-15"),
      }).map((marker) => marker.time),
    ).toEqual([utc("2026-11-02T00:00:00").getTime()]);
  });

  it("leaves out a date outside the chart's range", () => {
    expect(
      getPopulationPhaseMarkers({
        phase: ended,
        bucketIsos: DAYS.slice(2, 4),
        range: range("2026-11-04", "2026-11-04"),
      }),
    ).toEqual([]);
  });
});

describe("getBucketsAfterPhaseEnd", () => {
  it("lists the buckets after the one the phase ended in", () => {
    expect(getBucketsAfterPhaseEnd(DAYS, utc("2026-11-05T09:00:00"))).toEqual([
      "2026-11-06 00:00:00",
    ]);
  });

  it("lists every bucket when the phase ended before the first", () => {
    expect(getBucketsAfterPhaseEnd(DAYS, utc("2026-10-01T00:00:00"))).toEqual(
      DAYS,
    );
  });
});

describe("comparePhaseToDateRange", () => {
  it("finds nothing to note when the range covers the phase's days", () => {
    expect(
      comparePhaseToDateRange(ended, range("2026-11-03", "2026-11-05")),
    ).toEqual({ startsAfterPhaseStart: false, runsPastPhaseEnd: false });
  });

  it("notes a range that starts after the phase did", () => {
    expect(
      comparePhaseToDateRange(ended, range("2026-11-04", "2026-11-05"))
        .startsAfterPhaseStart,
    ).toBe(true);
  });

  it("notes a range that runs past the day the phase ended", () => {
    expect(
      comparePhaseToDateRange(ended, range("2026-11-03", "2026-11-06"))
        .runsPastPhaseEnd,
    ).toBe(true);
    expect(
      comparePhaseToDateRange(running, range("2026-11-03", "2026-11-30"))
        .runsPastPhaseEnd,
    ).toBe(false);
  });
});

describe("getPhaseDateRange", () => {
  it("covers the phase's days", () => {
    expect(getPhaseDateRange(ended)).toMatchObject({
      predefined: "customDateRange",
      startDate: "2026-11-03",
      endDate: "2026-11-05",
    });
  });

  it("runs up to today while the phase is running", () => {
    expect(getPhaseDateRange(running, utc("2026-11-20T08:00:00")).endDate).toBe(
      "2026-11-20",
    );
  });
});
