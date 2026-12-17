import { getSwitchbackScheduleErrors } from "../../src/validators/experiments";

describe("getSwitchbackScheduleErrors", () => {
  it("accepts a valid schedule with burn-in and burn-out", () => {
    expect(
      getSwitchbackScheduleErrors({
        switchbackScheduleValue: 24,
        switchbackScheduleUnit: "hours",
        switchbackBurnInValue: 2,
        switchbackBurnInUnit: "hours",
        switchbackBurnOutValue: 2,
        switchbackBurnOutUnit: "hours",
      }),
    ).toEqual([]);
  });

  it("requires a positive period", () => {
    expect(
      getSwitchbackScheduleErrors({
        switchbackScheduleValue: 0,
        switchbackScheduleUnit: "hours",
      }),
    ).toContain("Switchback period must be a positive duration.");
  });

  // Regression: a burn-in value with an omitted unit was treated as zero here,
  // but getSwitchbackScheduleHours defaults the omitted unit to "hours", so the
  // schedule later discards the entire period. Validation must use the same
  // "hours" default so the value is actually checked.
  it("validates a burn-in value whose unit is omitted (defaults to hours)", () => {
    const errors = getSwitchbackScheduleErrors({
      switchbackScheduleValue: 24,
      switchbackScheduleUnit: "hours",
      switchbackBurnInValue: 48,
    });
    expect(errors).toContain(
      "Switchback burn-in must be <= 25% of the period.",
    );
    expect(errors).toContain(
      "Burn-in plus burn-out must be shorter than the period.",
    );
  });

  it("validates a burn-out value whose unit is omitted (defaults to hours)", () => {
    const errors = getSwitchbackScheduleErrors({
      switchbackScheduleValue: 24,
      switchbackScheduleUnit: "hours",
      switchbackBurnOutValue: 48,
    });
    expect(errors).toContain(
      "Switchback burn-out must be <= 25% of the period.",
    );
    expect(errors).toContain(
      "Burn-in plus burn-out must be shorter than the period.",
    );
  });
});
