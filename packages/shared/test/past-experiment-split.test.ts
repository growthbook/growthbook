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

  it("flags one off arm among three", () => {
    expect(observedSplitDiffers([0.34, 0.33, 0.33], [0.34, 0.38, 0.28])).toBe(
      true,
    );
  });

  it("skips guesses that don't add up to 100%", () => {
    // [28k, 28k, 44k] snaps to 30 / 30 / 45.
    expect(observedSplitDiffers([0.3, 0.3, 0.45], [0.28, 0.28, 0.44])).toBe(
      false,
    );
  });

  it("skips rows without a matching observed split", () => {
    expect(observedSplitDiffers([0.99, 0.01], undefined)).toBe(false);
    expect(observedSplitDiffers([0.99, 0.01], [])).toBe(false);
  });
});

describe("formatObservedSplit", () => {
  it("shows one decimal and drops trailing zeros", () => {
    expect(formatObservedSplit([0.988, 0.012])).toBe("98.8 / 1.2");
    expect(formatObservedSplit([0.5, 0.5])).toBe("50 / 50");
  });
});
