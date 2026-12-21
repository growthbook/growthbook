import {
  deepMergePatch,
  diffMergePatch,
  getRestatedPaths,
} from "../src/util/deep-merge";

describe("deepMergePatch", () => {
  it("merges plain objects recursively, leaving unrestated leaves intact", () => {
    expect(
      deepMergePatch(
        { retry: { timeouts: { connect: 1000, read: 5000, write: 3000 } } },
        { retry: { timeouts: { read: 8000 } } },
      ),
    ).toEqual({
      retry: { timeouts: { connect: 1000, read: 8000, write: 3000 } },
    });
  });

  it("replaces arrays wholesale (atomic, no element merge)", () => {
    expect(deepMergePatch({ a: [1, 2, 3] }, { a: [9] })).toEqual({ a: [9] });
  });

  it("treats null as a value, not a deletion", () => {
    expect(deepMergePatch({ a: 1, b: 2 }, { a: null })).toEqual({
      a: null,
      b: 2,
    });
  });

  it("replaces when a scalar patches an object (and vice versa)", () => {
    expect(deepMergePatch({ a: { x: 1 } }, { a: "flat" })).toEqual({
      a: "flat",
    });
    expect(deepMergePatch({ a: "flat" }, { a: { x: 1 } })).toEqual({
      a: { x: 1 },
    });
  });

  it("ignores prototype-polluting keys from JSON values", () => {
    // JSON.parse makes `__proto__` a real own key; assigning it would set the
    // prototype rather than a data key.
    const patch = JSON.parse('{"__proto__": {"polluted": true}, "b": 2}');
    const out = deepMergePatch({ a: 1 }, patch) as Record<string, unknown>;
    expect(out).toEqual({ a: 1, b: 2 });
    expect(Object.getPrototypeOf(out)).toBe(Object.prototype);
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
  });

  it("applies a $extends chunk wholesale on either side (never merges into it)", () => {
    // patch is a chunk → replace
    expect(deepMergePatch({ a: 1 }, { $extends: ["@const:x"], b: 2 })).toEqual({
      $extends: ["@const:x"],
      b: 2,
    });
    // base is a chunk → replace
    expect(deepMergePatch({ $extends: ["@const:x"], a: 1 }, { b: 2 })).toEqual({
      b: 2,
    });
  });
});

describe("diffMergePatch", () => {
  const base = {
    moderate: [{ relativeChange: 0.1 }],
    large: [{ relativeChange: 0.5, requires: "statusChange" }],
    retry: { timeouts: { connect: 1000, read: 5000 }, attempts: 3 },
  };

  it("keeps only what differs, and merges back to the value", () => {
    const value = {
      ...base,
      large: [{ relativeChange: 0.2, requires: "statusChange" }],
      retry: { timeouts: { connect: 1000, read: 8000 }, attempts: 3 },
      extra: true,
    };
    const { patch, removed } = diffMergePatch(base, value);
    expect(patch).toEqual({
      large: [{ relativeChange: 0.2, requires: "statusChange" }],
      retry: { timeouts: { read: 8000 } },
      extra: true,
    });
    expect(removed).toEqual([]);
    expect(deepMergePatch(base, patch)).toEqual(value);
  });

  it("is empty when nothing differs", () => {
    expect(diffMergePatch(base, { ...base })).toEqual({
      patch: {},
      removed: [],
    });
  });

  it("keeps what an earlier patch set, even where it restates the base", () => {
    const pinned = { retry: { timeouts: { connect: 1000 } }, moderate: [] };
    const merged = deepMergePatch(base, pinned);
    expect(diffMergePatch(base, merged, pinned).patch).toEqual(pinned);
    // A pinned key takes the new value; an unpinned one that matches is left out.
    expect(
      diffMergePatch(
        base,
        { ...base, retry: { ...base.retry, attempts: 3 } },
        { retry: { attempts: 9 } },
      ).patch,
    ).toEqual({ retry: { attempts: 3 } });
  });

  it("keeps a key pinned to a non-object once it's an object again", () => {
    expect(
      diffMergePatch(
        base,
        { ...base, large: [{ relativeChange: 2 }] },
        { retry: null },
      ).patch,
    ).toEqual({ retry: base.retry, large: [{ relativeChange: 2 }] });
  });

  it("reports what a pinned key leaves out once it's an object again", () => {
    expect(
      diffMergePatch(
        base,
        { ...base, retry: { attempts: 5 } },
        { retry: null },
      ),
    ).toEqual({
      patch: { retry: { attempts: 5 } },
      removed: [["retry", "timeouts"]],
    });
  });

  it("finds the paths a patch restates", () => {
    expect(
      getRestatedPaths(base, {
        moderate: [{ relativeChange: 0.1 }],
        large: [],
        retry: { timeouts: { connect: 1000, read: 1 }, attempts: 3 },
        extra: true,
      }),
    ).toEqual([
      ["moderate"],
      ["retry", "timeouts", "connect"],
      ["retry", "attempts"],
    ]);
    expect(getRestatedPaths(base, {})).toEqual([]);
  });

  it("reports the keys a merge can't drop", () => {
    const { patch, removed } = diffMergePatch(base, {
      large: base.large,
      retry: { timeouts: { connect: 1000 }, attempts: 5 },
    });
    expect(patch).toEqual({ retry: { attempts: 5 } });
    expect(removed).toEqual([["moderate"], ["retry", "timeouts", "read"]]);
  });

  it("keeps null, and a value that replaces rather than merges", () => {
    expect(diffMergePatch(base, { ...base, retry: null }).patch).toEqual({
      retry: null,
    });
    expect(diffMergePatch(base, { ...base, retry: {} }).patch).toEqual({});
    expect(diffMergePatch({ a: 5 }, { a: {} }).patch).toEqual({ a: {} });
    expect(diffMergePatch(base, [1]).patch).toEqual([1]);
    expect(diffMergePatch("flat", { a: 1 }).patch).toEqual({ a: 1 });
  });

  it("leaves a composed chunk whole", () => {
    const chunk = { $extends: ["@const:x"], a: 1 };
    expect(diffMergePatch({ a: 1, b: 2 }, chunk).patch).toEqual(chunk);
    expect(diffMergePatch({ k: { a: 1, b: 2 } }, { k: chunk }).patch).toEqual({
      k: chunk,
    });
  });
});
