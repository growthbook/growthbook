import { describe, expect, it } from "vitest";
import { keyChanges, valueKeys } from "@/components/ReviewRequests/valueKeys";

describe("valueKeys", () => {
  it("lists each top-level setting of a JSON object", () => {
    expect(
      valueKeys(JSON.stringify({ a: 1, "b/c": { d: [true] }, f: [] }), null),
    ).toEqual({
      configKey: null,
      keys: [
        { path: "/a", label: "a", value: 1 },
        { path: "/b~1c", label: "b/c", value: { d: [true] } },
        { path: "/f", label: "f", value: [] },
      ],
    });
  });

  it("gives a config-backed value its config and its overrides", () => {
    const value = JSON.stringify({
      $extends: ["@config:impact"],
      flatPrior: { large: [{ relativeChange: 2 }] },
    });
    expect(valueKeys(value, "base")).toEqual({
      configKey: "impact",
      keys: [
        {
          path: "/flatPrior",
          label: "flatPrior",
          value: { large: [{ relativeChange: 2 }] },
        },
      ],
    });
    expect(valueKeys(JSON.stringify({ a: 1 }), "base")).toEqual({
      configKey: "base",
      keys: [{ path: "/a", label: "a", value: 1 }],
    });
    expect(valueKeys("", "base")).toEqual({ configKey: "base", keys: [] });
  });

  it("ignores a config reference on a feature without a config", () => {
    expect(
      valueKeys(JSON.stringify({ $extends: ["@config:impact"] }), null)
        ?.configKey,
    ).toBe(null);
  });

  it("is null for anything but a JSON object", () => {
    expect(valueKeys("true", "base")).toBe(null);
    expect(valueKeys("[1]", null)).toBe(null);
    expect(valueKeys("not json", null)).toBe(null);
  });
});

describe("keyChanges", () => {
  it("lists what's new, changed and removed", () => {
    const before = valueKeys(JSON.stringify({ a: 1, b: 2, gone: true }), null);
    const after = valueKeys(JSON.stringify({ a: 1, b: 3, added: "x" }), null);
    if (!before || !after) throw new Error("not JSON");
    expect(keyChanges(before, after)).toEqual([
      { path: "/b", label: "b", before: 2, after: 3, status: "changed" },
      {
        path: "/added",
        label: "added",
        before: undefined,
        after: "x",
        status: "new",
      },
      {
        path: "/gone",
        label: "gone",
        before: true,
        after: undefined,
        status: "removed",
      },
    ]);
  });
});

it("keeps the Constants layered on a value's Config", () => {
  const value = (key: string) =>
    JSON.stringify({ $extends: ["@config:a", `@const:${key}`], own: 1 });
  const [was, now] = ["x", "y"].map((k) => valueKeys(value(k), "a"));
  if (!was || !now) throw new Error("not JSON");
  expect(keyChanges(was, now)).toMatchObject([
    { label: "$extends", before: ["@const:x"], after: ["@const:y"] },
  ]);
});
