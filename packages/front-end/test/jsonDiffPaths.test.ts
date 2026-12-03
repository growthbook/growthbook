import {
  getDifferingPaths,
  getPatchPaths,
  getRestatedKeys,
} from "@/components/Features/jsonDiffPaths";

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

  it("marks nothing in values nested too deep to walk", () => {
    const nest = (leaf: number) => {
      let value: unknown = leaf;
      for (let i = 0; i < 100_000; i++) value = { a: value };
      return value;
    };
    expect(getDifferingPaths([nest(1), nest(2)])).toEqual([]);
  });
});

describe("getRestatedKeys", () => {
  it("finds the keys a patch sets to what the default has", () => {
    expect(
      getRestatedKeys(
        { a: 1, b: { c: 2 }, d: 3 },
        { a: 1, b: { c: 2 }, d: 4, e: 5 },
      ),
    ).toEqual([["a"], ["b"]]);
  });
});

describe("getPatchPaths", () => {
  it("finds what a patch changes and what it restates", () => {
    const base = { a: 1, retry: { attempts: 3, read: 5000 } };
    const patch = { a: 1, retry: { attempts: 5 }, b: 2 };
    const merged = { a: 1, retry: { attempts: 5, read: 5000 }, b: 2 };
    expect(getPatchPaths(base, merged, patch)).toEqual([
      ["retry", "attempts"],
      ["b"],
      ["a"],
    ]);
  });
});
