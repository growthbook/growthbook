import { describe, expect, it } from "vitest";
import {
  anchorCovers,
  homeSpot,
  jsonLinePaths,
  lineAnchor,
  lineSpots,
  pathAncestors,
  sectionTarget,
} from "@/components/ReviewRequests/diffAnchors";

const pretty = (v: unknown) => JSON.stringify(v, null, 2);

describe("jsonLinePaths", () => {
  it("gives each line of pretty JSON its pointer", () => {
    const text = pretty({
      a: 1,
      "b/c": { d: [10, { e: true }] },
      f: [],
    });
    expect(text.split("\n")).toEqual([
      "{",
      '  "a": 1,',
      '  "b/c": {',
      '    "d": [',
      "      10,",
      "      {",
      '        "e": true',
      "      }",
      "    ]",
      "  },",
      '  "f": []',
      "}",
    ]);
    expect(jsonLinePaths(text)).toEqual([
      "",
      "/a",
      "/b~1c",
      "/b~1c/d",
      "/b~1c/d/0",
      "/b~1c/d/1",
      "/b~1c/d/1/e",
      "/b~1c/d/1",
      "/b~1c/d",
      "/b~1c",
      "/f",
      "",
    ]);
  });

  it("isn't fooled by braces and colons inside strings", () => {
    expect(jsonLinePaths(pretty({ "k: {": "{", z: ["[", "]"] }))).toEqual([
      "",
      "/k: {",
      "/z",
      "/z/0",
      "/z/1",
      "/z",
      "",
    ]);
  });

  it("gives a scalar, or nothing, the root", () => {
    expect(jsonLinePaths(pretty("text"))).toEqual([""]);
    expect(jsonLinePaths("")).toEqual([]);
  });
});

describe("pathAncestors", () => {
  it("lists a path, then each container up to the top", () => {
    expect(pathAncestors("/a/b/c")).toEqual(["/a/b/c", "/a/b", "/a"]);
    expect(pathAncestors("/a")).toEqual(["/a"]);
  });
});

describe("anchorCovers", () => {
  it("covers a Feature Flag field's paths, and a path its field", () => {
    const field = { type: "field", field: "metadata" } as const;
    expect(anchorCovers(field, { type: "path", path: "/metadata/tags" })).toBe(
      true,
    );
    expect(anchorCovers(field, { type: "path", path: "/metadataX" })).toBe(
      false,
    );
    expect(anchorCovers({ type: "path", path: "/metadata" }, field)).toBe(true);
    expect(anchorCovers({ type: "path", path: "/metadata/tags" }, field)).toBe(
      false,
    );
  });

  it("covers paths inside a path, not beside it", () => {
    const spot = { type: "path", path: "/value" } as const;
    expect(anchorCovers(spot, { type: "path", path: "/value" })).toBe(true);
    expect(anchorCovers(spot, { type: "path", path: "/value/a/0" })).toBe(true);
    expect(anchorCovers(spot, { type: "path", path: "/values" })).toBe(false);
  });

  it("matches a rule's setting exactly", () => {
    const rule = { type: "rule", env: "dev", ruleId: "r1" } as const;
    expect(anchorCovers(rule, { ...rule, env: "prod" })).toBe(true);
    expect(anchorCovers(rule, { ...rule, field: "condition" })).toBe(false);
    expect(
      anchorCovers(
        { ...rule, field: "condition" },
        { ...rule, field: "condition" },
      ),
    ).toBe(true);
  });

  it("covers a rule's settings nested in a setting", () => {
    const rule = { type: "rule", env: "dev", ruleId: "r1" } as const;
    const variations = { ...rule, field: "variations" };
    expect(anchorCovers(variations, { ...rule, field: "variations/0" })).toBe(
      true,
    );
    expect(anchorCovers(variations, { ...rule, field: "variationsX" })).toBe(
      false,
    );
    expect(anchorCovers({ ...rule, field: "variations/0" }, variations)).toBe(
      false,
    );
  });
});

describe("lineAnchor", () => {
  it("is the rule's setting on the line, else the rule", () => {
    const scope = { kind: "rule", ruleId: "r1", env: "dev" } as const;
    const rule = { type: "rule", env: "dev", ruleId: "r1" };
    expect(lineAnchor(scope, "/variations/1/value")).toEqual({
      ...rule,
      field: "variations/1/value",
    });
    expect(lineAnchor(scope, "/id")).toEqual(rule);
    expect(lineAnchor(scope, "")).toEqual(rule);
  });

  it("is the line's own path in a field", () => {
    expect(
      lineAnchor({ kind: "path", field: "value" }, "/large/1/relativeChange"),
    ).toEqual({ type: "path", path: "/value/large/1/relativeChange" });
    expect(lineAnchor({ kind: "path", field: "value" }, "")).toEqual({
      type: "path",
      path: "/value",
    });
    expect(lineAnchor({ kind: "list", field: "webhooks" }, "/0/url")).toEqual({
      type: "path",
      path: "/webhooks",
    });
  });
});

describe("sectionTarget", () => {
  it("tags a rule's section with the rule, and a list's with its field", () => {
    expect(sectionTarget({ kind: "rule", ruleId: "r1", env: "dev" })).toEqual({
      target: null,
      rule: "r1",
    });
    expect(sectionTarget({ kind: "list", field: "webhooks" })).toEqual({
      target: "path:/webhooks",
      rule: null,
    });
    expect(sectionTarget({ kind: "path", field: "value" })).toEqual({
      target: null,
      rule: null,
    });
  });
});

describe("lineSpots", () => {
  const entries = (m: Map<number, { target: string | null }>) =>
    [...m].map(([line, s]) => [line, s.target]);

  it("puts a removed field's spot on the side it was on", () => {
    const spots = lineSpots({ kind: "path", field: "holdout" }, '"h1"', "");
    expect(entries(spots.L)).toEqual([[1, "path:/holdout"]]);
    expect(spots.R.size).toBe(0);
  });

  it("puts a rule on its first line and each setting on its own", () => {
    const a = pretty({ id: "r1", condition: "{}", value: "a" });
    const b = pretty({
      id: "r1",
      condition: '{"x":1}',
      variations: [{ value: "1" }],
    });
    const spots = lineSpots({ kind: "rule", ruleId: "r1", env: "dev" }, a, b);
    expect(entries(spots.R)).toEqual([
      [1, null],
      [3, "rule-field:condition"],
      [4, "rule-field:variations"],
      [5, "rule-field:variations/0"],
      [6, "rule-field:variations/0/value"],
    ]);
    // Only on the before side: a setting the draft removes.
    expect(entries(spots.L)).toEqual([[4, "rule-field:value"]]);
  });

  it("puts each path on its first line, preferring the after side", () => {
    const a = pretty({ gone: 1, kept: [1] });
    const b = pretty({ kept: [1, 2] });
    const spots = lineSpots({ kind: "path", field: "value" }, a, b);
    expect(entries(spots.R)).toEqual([
      [1, "path:/value"],
      [2, "path:/value/kept"],
      [3, "path:/value/kept/0"],
      [4, "path:/value/kept/1"],
    ]);
    expect(entries(spots.L)).toEqual([[2, "path:/value/gone"]]);
  });

  it("leaves a list's lines to its section", () => {
    const spots = lineSpots({ kind: "list", field: "webhooks" }, "[1]", "[2]");
    expect(spots.L.size + spots.R.size).toBe(0);
  });
});

describe("homeSpot", () => {
  it("finds a path's own spot, else the nearest one above it", () => {
    const spots = [
      ...lineSpots(
        { kind: "path", field: "value" },
        "",
        pretty({ large: [{ x: 1 }] }),
      ).R.values(),
    ];
    const at = (path: string) =>
      homeSpot(spots, { type: "path", path })?.target ?? null;
    expect(at("/value/large/0/x")).toBe("path:/value/large/0/x");
    expect(at("/value/large/3/y")).toBe("path:/value/large");
    expect(at("/other")).toBe(null);
    expect(homeSpot(spots, { type: "field", field: "value" })?.target).toBe(
      "path:/value",
    );
  });

  it("finds a rule's setting, else the rule, and not another rule", () => {
    const spots = [
      ...lineSpots(
        { kind: "rule", ruleId: "r1", env: "dev" },
        "",
        pretty({ id: "r1", condition: "{}" }),
      ).R.values(),
    ];
    const rule = { type: "rule", env: "prod", ruleId: "r1" } as const;
    expect(homeSpot(spots, { ...rule, field: "condition" })?.target).toBe(
      "rule-field:condition",
    );
    expect(homeSpot(spots, { ...rule, field: "coverage" })?.target).toBe(null);
    expect(homeSpot(spots, { ...rule, field: "coverage" })?.anchor).toEqual({
      type: "rule",
      env: "dev",
      ruleId: "r1",
    });
    expect(homeSpot(spots, { ...rule, ruleId: "r2" })).toBe(null);
    expect(homeSpot(spots, { ...rule, field: "condition/x" })?.target).toBe(
      "rule-field:condition",
    );
  });
});
