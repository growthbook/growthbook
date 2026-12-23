import { getReportPhaseIndex } from "../src/experiments/phases";

describe("getReportPhaseIndex", () => {
  const snapshot = { phase: 2 };

  it("prefers the index stored on the report", () => {
    expect(
      getReportPhaseIndex({ experimentMetadata: { phaseIndex: 0 } }, snapshot),
    ).toBe(0);
  });

  it("falls back to the snapshot for a report saved without one", () => {
    expect(getReportPhaseIndex({ experimentMetadata: {} }, snapshot)).toBe(2);
  });

  it("returns undefined when neither names a phase", () => {
    expect(getReportPhaseIndex({ experimentMetadata: {} })).toBeUndefined();
    expect(getReportPhaseIndex({}, null)).toBeUndefined();
  });

  // phaseIndex 0 is a real phase, not an absent value.
  it("keeps a stored index of zero", () => {
    expect(
      getReportPhaseIndex(
        { experimentMetadata: { phaseIndex: 0 } },
        { phase: 1 },
      ),
    ).toBe(0);
  });
});
