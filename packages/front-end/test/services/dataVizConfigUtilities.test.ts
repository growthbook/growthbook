import { pickDimensionValues } from "@/services/dataVizConfigUtilities";

const sizes = (entries: Record<string, number>) =>
  Object.entries(entries).map(([dimensionValue, value]) => ({
    dimensionValue,
    value,
  }));

describe("pickDimensionValues", () => {
  it("orders values the same way whatever their sizes, so colors match across charts", () => {
    const first = pickDimensionValues(sizes({ A: 300, B: 200, C: 100 }), 5);
    const second = pickDimensionValues(sizes({ C: 300, A: 200, B: 100 }), 5);

    expect(first).toEqual({ values: ["A", "B", "C"], hasOther: false });
    expect(second).toEqual(first);
  });

  it("still keeps the largest values when the rest go to (other)", () => {
    const picked = pickDimensionValues(
      sizes({ a: 1, b: 7, c: 3, d: 5, e: 2, f: 6 }),
      3,
    );

    expect(picked).toEqual({ values: ["b", "d", "f"], hasOther: true });
  });

  it("keeps every value when only one would be left out", () => {
    const picked = pickDimensionValues(sizes({ x: 1, y: 2, z: 3 }), 2);

    expect(picked).toEqual({ values: ["x", "y", "z"], hasOther: false });
  });

  it("sorts numbers by value, not as text", () => {
    const picked = pickDimensionValues(sizes({ "10": 3, "2": 2, "1": 1 }), 5);

    expect(picked.values).toEqual(["1", "2", "10"]);
  });
});
