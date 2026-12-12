import { describe, expect, it } from "vitest";
import { placeChartAnnotations } from "@/enterprise/components/ProductAnalytics/chartAnnotations";

const days = ["2026-09-01", "2026-09-02", "2026-09-03"];
const weeks = ["2026-09-07", "2026-09-14", "2026-09-21"];
const note = (date: string) => ({ date, text: date });
const at = (date: string) => ({
  at: Date.parse(date),
  text: expect.anything(),
});

describe("placeChartAnnotations", () => {
  it("puts a note on the bucket for its day", () => {
    expect(placeChartAnnotations([note("2026-09-02")], days, "day")).toEqual([
      at("2026-09-02"),
    ]);
  });

  it("puts a mid-week note on the week that contains it", () => {
    expect(placeChartAnnotations([note("2026-09-17")], weeks, "week")).toEqual([
      at("2026-09-14"),
    ]);
    expect(placeChartAnnotations([note("2026-09-27")], weeks, "week")).toEqual([
      at("2026-09-21"),
    ]);
  });

  it("keeps a note on its own day when that day has no data", () => {
    expect(
      placeChartAnnotations(
        [note("2026-09-04")],
        ["2026-09-01", "2026-09-08"],
        "day",
      ),
    ).toEqual([at("2026-09-04")]);
  });

  it("places a range's end on its bucket, stopping at the chart's last one", () => {
    const range = (endDate: string) => ({ ...note("2026-09-01"), endDate });
    expect(
      placeChartAnnotations([range("2026-09-02")], days, "day")[0].end,
    ).toBe(Date.parse("2026-09-02"));
    expect(
      placeChartAnnotations([range("2026-12-01")], days, "day")[0].end,
    ).toBe(Date.parse("2026-09-03"));
  });

  it("keeps a note that overlaps the chart's start, and shades an hourly range through its last day", () => {
    expect(
      placeChartAnnotations(
        [{ ...note("2026-08-20"), endDate: "2026-09-02" }],
        days,
        "day",
      ),
    ).toEqual([{ ...at("2026-09-01"), end: Date.parse("2026-09-02") }]);
    const hours = ["2026-09-01T14:00:00Z", "2026-09-03T05:00:00Z"];
    expect(
      placeChartAnnotations(
        [{ ...note("2026-09-01"), endDate: "2026-09-02" }],
        hours,
        "hour",
      ),
    ).toEqual([
      {
        ...at("2026-09-01T14:00:00Z"),
        end: Date.parse("2026-09-02T23:00:00Z"),
      },
    ]);
  });

  it("reaches the end of a last or only month", () => {
    expect(
      placeChartAnnotations(
        [note("2026-03-30")],
        ["2026-02-01", "2026-03-01"],
        "month",
      ),
    ).toEqual([at("2026-03-01")]);
    expect(
      placeChartAnnotations([note("2026-03-30")], ["2026-03-01"], "month"),
    ).toEqual([at("2026-03-01")]);
  });

  it("drops notes before or after the chart's range", () => {
    expect(placeChartAnnotations([note("2026-08-31")], days, "day")).toEqual(
      [],
    );
    expect(placeChartAnnotations([note("2026-09-04")], days, "day")).toEqual(
      [],
    );
    expect(placeChartAnnotations([note("2026-09-28")], weeks, "week")).toEqual(
      [],
    );
  });

  it("handles an empty chart and an unreadable date", () => {
    expect(placeChartAnnotations([note("2026-09-01")], [], "day")).toEqual([]);
    expect(placeChartAnnotations([note("soon")], days, "day")).toEqual([]);
  });
});
