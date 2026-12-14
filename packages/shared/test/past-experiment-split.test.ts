import {
  formatObservedSplit,
  observedSplitDiffers,
} from "../src/experiments/past-experiment-split";

describe("observedSplitDiffers", () => {
  it("flags a split the rounded guess can't represent", () => {
    expect(observedSplitDiffers([0.99, 0.01], [0.988, 0.012])).toBe(true);
  });

  it("ignores small drift however large the counts", () => {
    // 50.8 / 49.2 over summed daily counts would fail a chi-square test.
    expect(observedSplitDiffers([0.5, 0.5], [0.508, 0.492])).toBe(false);
  });

  it("treats a gap of exactly 10% the same on both sides", () => {
    expect(observedSplitDiffers([0.99, 0.01], [0.991, 0.009])).toBe(false);
    expect(observedSplitDiffers([0.99, 0.01], [0.989, 0.011])).toBe(false);
    expect(observedSplitDiffers([0.99, 0.01], [0.9911, 0.0089])).toBe(true);
    expect(observedSplitDiffers([0.99, 0.01], [0.9889, 0.0111])).toBe(true);
  });

  it("checks every arm, not just the first two", () => {
    // [95k, 3.8k, 1.2k] snaps to 95 / 4 / 1; only the last arm is off.
    expect(observedSplitDiffers([0.95, 0.04, 0.01], [0.95, 0.038, 0.012])).toBe(
      true,
    );
  });

  it("skips guesses that don't add up to 100%", () => {
    // [49.4k, 49.4k, 1.2k] snaps to 50 / 50 / 1; the last arm is 20% off.
    expect(observedSplitDiffers([0.5, 0.5, 0.01], [0.494, 0.494, 0.012])).toBe(
      false,
    );
  });

  it("flags traffic on a 0% arm", () => {
    expect(observedSplitDiffers([1, 0], [0.95, 0.05])).toBe(true);
    expect(observedSplitDiffers([1, 0], [1, 0])).toBe(false);
  });

  it("skips rows without a matching observed split", () => {
    expect(observedSplitDiffers([0.99, 0.01], undefined)).toBe(false);
    expect(observedSplitDiffers([0.99, 0.01], [0.75])).toBe(false);
  });
});

describe("formatObservedSplit", () => {
  it("rounds to one decimal and drops trailing zeros", () => {
    expect(formatObservedSplit([0.9876, 0.0124])).toBe("98.8 / 1.2");
    expect(formatObservedSplit([0.5, 0.5])).toBe("50 / 50");
  });

  it("never shows a small arm as 0 or a large one as 100", () => {
    expect(formatObservedSplit([0.9996, 0.0004])).toBe(">99.9 / <0.1");
    expect(formatObservedSplit([1, 0])).toBe("100 / 0");
  });
});
