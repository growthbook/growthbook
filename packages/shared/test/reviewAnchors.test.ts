import {
  encodeAnchor,
  isAnchorAllowedFor,
  parseAnchor,
  reactionError,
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

  it("allows paths on any target", () => {
    expect(isAnchorAllowedFor(anchors[3], "constant")).toBe(true);
    expect(isAnchorAllowedFor(anchors[3], "feature")).toBe(true);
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

  it("round-trips a comment on one of a rule's settings", () => {
    const anchor: ReviewAnchor = {
      type: "rule",
      env: "production",
      ruleId: "fr_abc",
      field: "coverage",
    };
    expect(encodeAnchor(anchor)).toBe("rule:production:fr_abc:coverage");
    expect(parseAnchor(encodeAnchor(anchor))).toEqual(anchor);
    expect(parseAnchor("rule:production:fr_abc:")).toBeNull();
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

describe("reactionError", () => {
  const on = { type: "comment" as const, id: "c1", reaction: true as const };

  it("passes single emoji, joined sequences, skin tones and flags", () => {
    ["👍", "❤️", "👍🏽", "👩‍💻", "🇺🇸", "1️⃣"].forEach((emoji) =>
      expect(reactionError(on, true, emoji)).toBeNull(),
    );
  });

  it("passes an icon name", () => {
    expect(reactionError(on, true, ":gb:")).toBeNull();
    expect(reactionError(on, true, ":ship_it-2:")).toBeNull();
  });

  it("refuses text, digits and verdicts", () => {
    expect(reactionError(on, true, ":gb")).not.toBeNull();
    expect(reactionError(on, true, ":two words:")).not.toBeNull();
    expect(reactionError(on, false, ":gb:")).not.toBeNull();
    expect(reactionError(on, true, "lgtm")).not.toBeNull();
    expect(reactionError(on, true, "👍 nice")).not.toBeNull();
    expect(reactionError(on, true, "1")).not.toBeNull();
    expect(reactionError(on, true, "")).not.toBeNull();
    expect(reactionError(on, false, "👍")).not.toBeNull();
  });

  it("ignores comments that aren't reactions", () => {
    expect(
      reactionError({ type: "comment", id: "c1" }, true, "lgtm"),
    ).toBeNull();
    expect(reactionError(null, false, "")).toBeNull();
  });
});
