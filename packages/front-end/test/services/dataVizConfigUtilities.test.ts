import {
  getDimensionColorIndex,
  pickDimensionValues,
} from "@/services/dataVizConfigUtilities";

const sizes = (entries: Record<string, number>) =>
  Object.entries(entries).map(([dimensionValue, value]) => ({
    dimensionValue,
    value,
  }));

describe("pickDimensionValues", () => {
  it("orders values the same way whatever their sizes, so colors match across charts", () => {
    const first = pickDimensionValues(sizes({ A: 300, B: 200, C: 100 }), 5);
    const second = pickDimensionValues(sizes({ C: 300, A: 200, B: 100 }), 5);

    expect(first).toEqual({
      values: ["A", "B", "C"],
      allValues: ["A", "B", "C"],
      hasOther: false,
    });
    expect(second).toEqual(first);
  });

  it("still keeps the largest values when the rest go to (other)", () => {
    const picked = pickDimensionValues(
      sizes({ a: 1, b: 7, c: 3, d: 5, e: 2, f: 6 }),
      3,
    );

    expect(picked).toMatchObject({ values: ["b", "d", "f"], hasOther: true });
  });

  it("keeps every value when only one would be left out", () => {
    const picked = pickDimensionValues(sizes({ x: 1, y: 2, z: 3 }), 2);

    expect(picked).toMatchObject({ values: ["x", "y", "z"], hasOther: false });
  });

  it("sorts numbers by value, not as text", () => {
    const picked = pickDimensionValues(sizes({ "10": 3, "2": 2, "1": 1 }), 5);

    expect(picked.values).toEqual(["1", "2", "10"]);
  });

  it("orders labels that compare equal as numbers the same way whatever their sizes", () => {
    const first = pickDimensionValues(sizes({ "1": 2, "01": 1 }), 5);
    const second = pickDimensionValues(sizes({ "01": 2, "1": 1 }), 5);

    expect(first.values).toEqual(["01", "1"]);
    expect(second.values).toEqual(first.values);
  });
});

describe("getDimensionColorIndex", () => {
  it("keeps a label's color when another measure keeps a different set", () => {
    const first = pickDimensionValues(sizes({ A: 4, B: 3, C: 2, D: 1 }), 2);
    const second = pickDimensionValues(sizes({ B: 4, C: 3, A: 2, D: 1 }), 2);
    expect(first.values).toEqual(["A", "B"]);
    expect(second.values).toEqual(["B", "C"]);

    expect(getDimensionColorIndex(["B"], [first.allValues])).toBe(
      getDimensionColorIndex(["B"], [second.allValues]),
    );
  });

  it("gives every combination of two dimensions its own slot, (other) last", () => {
    const allValues = [
      ["A", "B"],
      ["x", "y"],
    ];
    const combinations = ["A", "B", "(other)"].flatMap((first) =>
      ["x", "y", "(other)"].map((second) => [first, second]),
    );
    const indexes = combinations.map((combination) =>
      getDimensionColorIndex(combination, allValues),
    );

    expect(new Set(indexes).size).toBe(combinations.length);
    expect(getDimensionColorIndex(["(other)", "(other)"], allValues)).toBe(
      Math.max(...indexes),
    );
  });
});
