import {
  encodeAnchor,
  isAnchorAllowedFor,
  parseAnchor,
} from "shared/enterprise";
import { reviewAnchorSchema, type ReviewAnchor } from "shared/validators";

const anchors: ReviewAnchor[] = [
  { type: "comment", id: "frl_123" },
  { type: "rule", env: "production", ruleId: "fr_abc" },
  { type: "field", field: "defaultValue" },
  { type: "path", path: "/values/0" },
];

describe("isAnchorAllowedFor", () => {
  it("allows rules and fields only on Feature Flags", () => {
    expect(isAnchorAllowedFor(anchors[1], "feature")).toBe(true);
    expect(isAnchorAllowedFor(anchors[2], "feature")).toBe(true);
    expect(isAnchorAllowedFor(anchors[1], "saved-group")).toBe(false);
    expect(isAnchorAllowedFor(anchors[2], "config")).toBe(false);
  });

  it("allows paths only on generic targets", () => {
    expect(isAnchorAllowedFor(anchors[3], "constant")).toBe(true);
    expect(isAnchorAllowedFor(anchors[3], "feature")).toBe(false);
  });

  it("allows a comment anchor on any target", () => {
    for (const type of ["feature", "saved-group", "constant", "config"]) {
      expect(isAnchorAllowedFor(anchors[0], type)).toBe(true);
    }
  });
});

describe("encodeAnchor / parseAnchor", () => {
  it("round-trips every variant", () => {
    for (const anchor of anchors) {
      expect(parseAnchor(encodeAnchor(anchor))).toEqual(anchor);
    }
  });

  it("uses the readable URL forms", () => {
    expect(encodeAnchor(anchors[1])).toBe("rule:production:fr_abc");
    expect(encodeAnchor(anchors[0])).toBe("comment:frl_123");
  });

  it("escapes separators inside parts", () => {
    const anchor: ReviewAnchor = { type: "rule", env: "a:b", ruleId: "r/1" };
    expect(parseAnchor(encodeAnchor(anchor))).toEqual(anchor);
  });

  it("rejects malformed input", () => {
    for (const raw of [
      null,
      "",
      "rule:production",
      "rule::r1",
      "comment:",
      "bogus:x",
      "fr_abc",
      "field:%E0%A4%A",
    ]) {
      expect(parseAnchor(raw)).toBeNull();
    }
  });
});

describe("reviewAnchorSchema", () => {
  it("accepts each variant and rejects the old loose shape", () => {
    for (const anchor of anchors) {
      expect(reviewAnchorSchema.safeParse(anchor).success).toBe(true);
    }
    expect(
      reviewAnchorSchema.safeParse({ env: "production", ruleId: "r1" }).success,
    ).toBe(false);
    expect(
      reviewAnchorSchema.safeParse({ type: "rule", ruleId: "r1" }).success,
    ).toBe(false);
  });
});
