import { getDifferingPaths } from "@/components/Features/jsonDiffPaths";

describe("getDifferingPaths", () => {
  const base = {
    moderate: [{ relativeChange: 0.1 }],
    large: [{ relativeChange: 0.5, requires: "statusChange" }],
    retry: { attempts: 3, timeouts: { read: 5000 } },
  };

  it("finds the nested value that differs, through objects and arrays", () => {
    expect(
      getDifferingPaths([
        base,
        {
          ...base,
          large: [{ relativeChange: 0.2, requires: "statusChange" }],
          retry: { attempts: 3, timeouts: { read: 8000 } },
        },
      ]),
    ).toEqual([
      ["large", "0", "relativeChange"],
      ["retry", "timeouts", "read"],
    ]);
  });

  it("stops where the shapes part, or a value is missing", () => {
    expect(
      getDifferingPaths([
        base,
        { ...base, moderate: [], retry: "off", added: true },
      ]),
    ).toEqual([["moderate"], ["retry"], ["added"]]);
  });

  it("compares any number of values", () => {
    expect(
      getDifferingPaths([
        { a: 1, b: 1 },
        { a: 1, b: 1 },
        { a: 2, b: 1 },
      ]),
    ).toEqual([["a"]]);
  });

  it("is empty when nothing differs, or there's nothing to compare", () => {
    expect(getDifferingPaths([base, { ...base }])).toEqual([]);
    expect(getDifferingPaths([base])).toEqual([]);
  });

  it("is the root when the values themselves don't share a shape", () => {
    expect(getDifferingPaths([{ a: 1 }, [1]])).toEqual([[]]);
  });
});
