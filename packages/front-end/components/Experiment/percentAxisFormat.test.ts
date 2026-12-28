import { scaleLinear } from "@visx/scale";
import {
  getPercentFormatter,
  getPercentTickFractionDigits,
} from "./percentAxisFormat";

function tickLabels(domain: [number, number], numTicks: number) {
  const ticks = scaleLinear({ domain }).ticks(numTicks);
  const formatter = getPercentFormatter(getPercentTickFractionDigits(ticks));
  return ticks.map((t) => formatter.format(t));
}

describe("getPercentTickFractionDigits", () => {
  it("gives every tick a distinct label on a wide axis", () => {
    // ~1000px graph: 0.5% steps, which a whole-percent formatter collapses
    // into "-2%, -2%" and "2%, 2%".
    const labels = tickLabels([-0.03, 0.03], 1000 / 75);
    expect(labels).toContain(getPercentFormatter(1).format(-0.025));
    expect(new Set(labels).size).toBe(labels.length);
  });

  it("keeps whole percents when the step allows it", () => {
    expect(getPercentTickFractionDigits([0, 0.01, 0.02])).toBe(0);
    expect(getPercentTickFractionDigits([0, 0.2, 0.4])).toBe(0);
  });

  it("matches the precision of the step", () => {
    expect(getPercentTickFractionDigits([0, 0.005])).toBe(1);
    expect(getPercentTickFractionDigits([0.01, 0.015])).toBe(1);
    expect(getPercentTickFractionDigits([0, 0.0005])).toBe(2);
    expect(getPercentTickFractionDigits([0, 0.0002])).toBe(2);
  });

  it("respects the minimum and maximum digits", () => {
    expect(getPercentTickFractionDigits([0, 0.01], 1)).toBe(1);
    expect(getPercentTickFractionDigits([0, 1e-9])).toBe(4);
    expect(getPercentTickFractionDigits([0], 1)).toBe(1);
  });
});
