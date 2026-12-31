import { formatUtcDayAxisLabel, formatUtcWeekday } from "./activityChart";

describe("formatUtcWeekday", () => {
  it("reads warehouse timestamps as UTC days", () => {
    // 2026-09-21 is a Monday.
    expect(formatUtcWeekday("2026-09-21 00:00:00", "short")).toBe("Mon");
    expect(formatUtcWeekday("2026-09-21T00:00:00.000Z", "narrow")).toBe("M");
    expect(formatUtcWeekday("2026-09-21", "short")).toBe("Mon");
    expect(formatUtcWeekday("not a date", "short")).toBe("not a date");
  });
});

describe("formatUtcDayAxisLabel", () => {
  it("labels a week or less by weekday", () => {
    expect(formatUtcDayAxisLabel("2026-09-21", 7)).toBe("Mon");
  });

  it("labels more than a week by date, since weekdays repeat", () => {
    expect(formatUtcDayAxisLabel("2026-09-21", 30)).toBe("Sep 21");
  });
});
