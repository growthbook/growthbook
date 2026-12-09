import {
  rampRuleEnvKey,
  stemRuleId,
  suffixRuleId,
  isMigrationSuffixedRuleId,
  parseRuleId,
  RULE_ID_ENV_SUFFIX_DELIMITER,
  findStoredRuleCounterpart,
  rampTargetsDetachedBy,
} from "shared/util";

describe("ruleId helpers", () => {
  describe("stemRuleId", () => {
    it("returns the id unchanged when no suffix is present", () => {
      expect(stemRuleId("fr_abc")).toBe("fr_abc");
      expect(stemRuleId("custom-id-with-dashes")).toBe("custom-id-with-dashes");
      expect(stemRuleId("")).toBe("");
    });

    it("strips a single env suffix", () => {
      expect(stemRuleId("fr_abc__production")).toBe("fr_abc");
      expect(stemRuleId("fr_abc__dev")).toBe("fr_abc");
    });

    it("strips a counter suffix (in-env duplicate)", () => {
      expect(stemRuleId("fr_abc__dev__2")).toBe("fr_abc");
      expect(stemRuleId("fr_abc__dev__17")).toBe("fr_abc");
    });

    it("is idempotent (stem of stem is stem)", () => {
      expect(stemRuleId(stemRuleId("fr_abc__production"))).toBe("fr_abc");
      expect(stemRuleId(stemRuleId(stemRuleId("fr_abc__prod__3")))).toBe(
        "fr_abc",
      );
    });

    it("preserves the standard `fr_<uniqid>` prefix (single underscore, not affected)", () => {
      // generateRuleId() output is `fr_<uniqid>`. The single underscore is
      // NOT a delimiter; `__` is. A generated id stems to itself.
      expect(stemRuleId("fr_lgw3b5x9k")).toBe("fr_lgw3b5x9k");
    });
  });

  describe("suffixRuleId", () => {
    it("appends an env suffix", () => {
      expect(suffixRuleId("fr_abc", "production")).toBe("fr_abc__production");
      expect(suffixRuleId("fr_abc", "dev")).toBe("fr_abc__dev");
    });

    it("omits the counter for occurrence <= 1", () => {
      expect(suffixRuleId("fr_abc", "dev")).toBe("fr_abc__dev");
      expect(suffixRuleId("fr_abc", "dev", 1)).toBe("fr_abc__dev");
      expect(suffixRuleId("fr_abc", "dev", 0)).toBe("fr_abc__dev");
    });

    it("appends a counter for occurrence >= 2", () => {
      expect(suffixRuleId("fr_abc", "dev", 2)).toBe("fr_abc__dev__2");
      expect(suffixRuleId("fr_abc", "dev", 17)).toBe("fr_abc__dev__17");
    });

    it("stem-round-trips: stemRuleId(suffixRuleId(stem, env)) === stem", () => {
      expect(stemRuleId(suffixRuleId("fr_abc", "production"))).toBe("fr_abc");
      expect(stemRuleId(suffixRuleId("fr_abc", "dev", 3))).toBe("fr_abc");
    });
  });

  describe("isMigrationSuffixedRuleId", () => {
    it("returns false for bare ids", () => {
      expect(isMigrationSuffixedRuleId("fr_abc")).toBe(false);
      expect(isMigrationSuffixedRuleId("")).toBe(false);
      expect(isMigrationSuffixedRuleId("single_underscore_ok")).toBe(false);
    });

    it("returns true for any id containing the delimiter", () => {
      expect(isMigrationSuffixedRuleId("fr_abc__dev")).toBe(true);
      expect(isMigrationSuffixedRuleId("fr_abc__dev__2")).toBe(true);
    });
  });

  describe("parseRuleId", () => {
    it("returns just the stem for bare ids", () => {
      expect(parseRuleId("fr_abc")).toEqual({ stem: "fr_abc" });
      expect(parseRuleId("fr_lgw3b5x9k")).toEqual({ stem: "fr_lgw3b5x9k" });
    });

    it("extracts stem and env for `stem__env` form", () => {
      expect(parseRuleId("fr_abc__production")).toEqual({
        stem: "fr_abc",
        env: "production",
      });
      expect(parseRuleId("fr_abc__dev")).toEqual({
        stem: "fr_abc",
        env: "dev",
      });
    });

    it("extracts stem, env, and occurrence for `stem__env__n` form", () => {
      expect(parseRuleId("fr_abc__dev__2")).toEqual({
        stem: "fr_abc",
        env: "dev",
        occurrence: 2,
      });
      expect(parseRuleId("fr_abc__production__17")).toEqual({
        stem: "fr_abc",
        env: "production",
        occurrence: 17,
      });
    });

    it("round-trips with suffixRuleId", () => {
      expect(parseRuleId(suffixRuleId("fr_abc", "dev"))).toEqual({
        stem: "fr_abc",
        env: "dev",
      });
      expect(parseRuleId(suffixRuleId("fr_abc", "prod", 3))).toEqual({
        stem: "fr_abc",
        env: "prod",
        occurrence: 3,
      });
    });
  });

  it("delimiter constant matches the two-underscore pattern the flattener emits", () => {
    // Lock-test: nothing else in the codebase should split on `__`. If we
    // ever change the delimiter, it happens here and the test moves with it.
    expect(RULE_ID_ENV_SUFFIX_DELIMITER).toBe("__");
  });
});

// The key must be INJECTIVE. A bare `:` join was not: feature ids permit `:` and rule
// ids are an unconstrained client-supplied string, so a decoy target on a feature the
// caller controls could collide with one it does not — the same last-write-wins
// collision the environment component was added to close, through a different door.
describe("rampRuleEnvKey", () => {
  it("cannot be made ambiguous by a `:` in either id", () => {
    expect(rampRuleEnvKey("a:b", "c", "dev")).not.toEqual(
      rampRuleEnvKey("a", "b:c", "dev"),
    );
  });

  it("still distinguishes the environment, which is the identity it carries", () => {
    expect(rampRuleEnvKey("f", "r", "dev")).not.toEqual(
      rampRuleEnvKey("f", "r", "production"),
    );
  });

  it("treats a missing id and a missing environment as empty, not as each other", () => {
    expect(rampRuleEnvKey("f", undefined, "dev")).not.toEqual(
      rampRuleEnvKey("f", "dev", undefined),
    );
  });
});

// `encodeURIComponent` throws on a lone surrogate, and rule ids carry no charset
// constraint — so a crafted id made the gate's key computation a 500 rather than a
// decision. The fallback must stay injective and must not collide with normal keys.
describe("rampRuleEnvKey with characters encodeURIComponent rejects", () => {
  const LONE_SURROGATE = "\uD800";

  it("does not throw", () => {
    expect(() => rampRuleEnvKey("f", LONE_SURROGATE, "dev")).not.toThrow();
  });

  it("stays injective across the fallback", () => {
    expect(rampRuleEnvKey("f", LONE_SURROGATE, "dev")).not.toEqual(
      rampRuleEnvKey("f", LONE_SURROGATE, "production"),
    );
    expect(rampRuleEnvKey("a:b", LONE_SURROGATE, "dev")).not.toEqual(
      rampRuleEnvKey("a", `b:${LONE_SURROGATE}`, "dev"),
    );
  });

  it("cannot collide with a normally-encoded key", () => {
    // The fallback starts with `[`, which encodeURIComponent always escapes.
    expect(rampRuleEnvKey("f", LONE_SURROGATE, "dev")).not.toEqual(
      rampRuleEnvKey("f", "r", "dev"),
    );
    expect(rampRuleEnvKey("f", "r", "dev").startsWith("[")).toBe(false);
  });
});

describe("findStoredRuleCounterpart", () => {
  const stored = [
    { id: "fr_x__production", environments: ["production"] },
    { id: "fr_x__dev", environments: ["dev"] },
    { id: "fr_all", allEnvironments: true },
  ];

  it("prefers an exact id match", () => {
    expect(findStoredRuleCounterpart(stored, { id: "fr_x__dev" })?.id).toBe(
      "fr_x__dev",
    );
  });

  it("matches a stemmed v1 post-back to the sibling in the same environment", () => {
    expect(
      findStoredRuleCounterpart(stored, {
        id: "fr_x",
        environments: ["production"],
      })?.id,
    ).toBe("fr_x__production");
    expect(
      findStoredRuleCounterpart(stored, { id: "fr_x", environments: ["qa"] }),
    ).toBeUndefined();
  });

  it("treats an all-environments rule on either side as overlapping", () => {
    expect(
      findStoredRuleCounterpart(stored, {
        id: "fr_all__production",
        environments: ["production"],
      })?.id,
    ).toBe("fr_all");
  });

  it("never matches an id-less rule", () => {
    expect(
      findStoredRuleCounterpart(stored, { environments: ["production"] }),
    ).toBeUndefined();
  });
});

describe("rampTargetsDetachedBy", () => {
  const ids = (ruleIds: string[]) =>
    ruleIds.map((ruleId) => ({ ruleId, entityId: "f1" }));
  it.each([
    [
      "the literal id, not its migrated sibling",
      ["fr_1__dev", "fr_1__prod"],
      "fr_1__dev",
      ["fr_1__dev"],
    ],
    [
      "a suffixed id to its bare legacy target",
      ["fr_1", "fr_2"],
      "fr_1__prod",
      ["fr_1"],
    ],
    [
      "a bare id to every migrated suffix",
      ["fr_1__dev", "fr_1__prod"],
      "fr_1",
      ["fr_1__dev", "fr_1__prod"],
    ],
    [
      "no migrated sibling once the literal target is gone",
      ["fr_1__prod"],
      "fr_1__dev",
      [],
    ],
  ])("matches %s", (_, targets, ruleId, expected) => {
    expect(rampTargetsDetachedBy(ids(targets), "f1", ruleId)).toEqual(
      ids(expected),
    );
  });

  it.each([
    ["exact", "fr_1", "fr_1"],
    ["suffixed to bare legacy", "fr_1", "fr_1__prod"],
    ["bare to migrated suffix", "fr_1__dev", "fr_1"],
  ])("never matches another flag's target (%s)", (_, targetId, ruleId) => {
    const own = { ruleId: "fr_9", entityId: "f1" };
    const foreign = { ruleId: targetId, entityId: "f2" };
    expect(rampTargetsDetachedBy([own, foreign], "f1", ruleId)).toEqual([]);
  });

  it("keeps the flag's own match when another flag shares the rule id", () => {
    const own = { ruleId: "fr_1", entityId: "f1" };
    const foreign = { ruleId: "fr_1", entityId: "f2" };
    expect(rampTargetsDetachedBy([own, foreign], "f1", "fr_1")).toEqual([own]);
  });
});
