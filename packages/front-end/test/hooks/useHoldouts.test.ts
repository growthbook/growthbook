import { holdoutSizeTip, holdoutStatusLabel } from "@/hooks/useHoldouts";

describe("holdoutStatusLabel", () => {
  it.each([
    ["draft", null, "Draft"],
    ["running", null, "Running"],
    ["running", "2026-01-01", "Running: Analysis Phase"],
    ["stopped", "2026-01-01", "Stopped"],
  ] as const)("%s with analysis start %s reads %s", (status, start, label) => {
    expect(
      holdoutStatusLabel(
        { analysisStartDate: start ? new Date(start) : undefined },
        { status },
      ),
    ).toBe(label);
  });
});

describe("holdoutSizeTip", () => {
  it("splits held out, for measurement and not for measurement", () => {
    expect(holdoutSizeTip({ holdoutSize: 0.05, measurementSize: 0.2 })).toBe(
      "Of users the holdout targets, 5% are held out and never reach this experiment. Another 20% reach it as the holdout's measurement group, and the other 75% reach it but are not for measurement.",
    );
  });

  it("keeps fractional sizes", () => {
    const tip = holdoutSizeTip({ holdoutSize: 0.025, measurementSize: 0.025 });
    expect(tip).toContain(", 2.5% are held out");
    expect(tip).toContain("the other 95% reach it but are not for measurement");
  });
});
