import {
  alignRules,
  changedRuleFields,
  groupUnchanged,
  ruleNumbers,
} from "@/components/ReviewRequests/ruleDiff";

const r = (id: string, value = "true") => ({
  id,
  allEnvironments: true,
  value,
});

describe("alignRules", () => {
  it("keeps removed rules at their live position", () => {
    const rows = alignRules(
      [r("a"), r("b"), r("c")],
      [r("a"), r("c", "false"), r("d")],
    );
    expect(rows.map((x) => [x.id, x.status])).toEqual([
      ["a", "same"],
      ["b", "removed"],
      ["c", "changed"],
      ["d", "new"],
    ]);
    expect(rows[2].beforeNo).toBe(3);
    expect(rows[2].afterNo).toBe(2);
  });

  it("marks reordered rules as moved", () => {
    const rows = alignRules([r("a"), r("b")], [r("b"), r("a")]);
    expect(rows.map((x) => x.status)).toEqual(["moved", "moved"]);
  });

  it("ignores environment scope when comparing bodies", () => {
    const rows = alignRules(
      [{ id: "a", allEnvironments: true }],
      [{ id: "a", allEnvironments: false, environments: ["production"] }],
    );
    expect(rows[0].status).toBe("same");
  });
});

describe("groupUnchanged", () => {
  it("folds runs of unchanged rows", () => {
    const groups = groupUnchanged([
      { status: "same" as const },
      { status: "same" as const },
      { status: "changed" as const },
      { status: "same" as const },
    ]);
    expect(groups.map((g) => g.kind)).toEqual(["hunk", "row", "hunk"]);
  });
});

describe("changedRuleFields", () => {
  it("names what differs by the card's labels, in the card's order", () => {
    expect(
      changedRuleFields(
        { id: "a", type: "rollout", value: "a", coverage: 0.3, condition: "" },
        {
          id: "a",
          type: "rollout",
          value: "b",
          coverage: 0.5,
          condition: '{"country":"US"}',
          savedGroups: [{ match: "any", ids: ["g"] }],
        },
      ),
    ).toEqual(["Targeting", "Rollout", "Serve"]);
  });

  it("ignores environment scope and calls an experiment's hash Split by", () => {
    expect(
      changedRuleFields(
        { id: "a", type: "experiment", hashAttribute: "id" },
        {
          id: "a",
          type: "experiment",
          hashAttribute: "deviceId",
          allEnvironments: true,
        },
      ),
    ).toEqual(["Split by"]);
  });

  it("calls a description the Title only where it heads the card", () => {
    const changed = (type: string) =>
      changedRuleFields(
        { id: "a", type, description: "Old", condition: "" },
        { id: "a", type, description: "New", condition: '{"country":"US"}' },
      );
    expect(changed("force")).toEqual(["Title", "Targeting"]);
    expect(changed("safe-rollout")).toEqual(["Description", "Targeting"]);
    expect(changed("experiment-ref")).toEqual(["Description", "Targeting"]);
  });

  it("names a field it has no label for", () => {
    expect(
      changedRuleFields({ id: "a", seed: "x" }, { id: "a", seed: "y" }),
    ).toEqual(["Seed"]);
  });
});

describe("ruleNumbers", () => {
  it("says one rule, a run, or a list", () => {
    expect(ruleNumbers([2])).toBe("Rule 2");
    expect(ruleNumbers([2, 3, 4])).toBe("Rules 2–4");
    expect(ruleNumbers([2, 5, null])).toBe("Rules 2, 5");
  });
});
