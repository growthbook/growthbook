import { describe, expect, it } from "vitest";
import { changeSetDiffs } from "@/components/ReviewRequests/ReviewChanges";

describe("changeSetDiffs", () => {
  it("shows a new rule order, which no rule's own JSON holds", () => {
    const rule = { id: "fr_a", description: "Staff" };
    const diffs = changeSetDiffs({
      fields: [],
      lists: [],
      rules: [
        {
          ruleId: rule.id,
          change: "moved",
          environments: ["production"],
          before: rule,
          after: rule,
          commentCount: 0,
        },
      ],
      ruleOrder: {
        before: [rule, { id: "fr_b", description: "" }],
        after: [{ id: "fr_b", description: "" }, rule],
      },
    }).filter((d) => d.a !== d.b);

    expect(diffs).toHaveLength(1);
    expect(JSON.parse(diffs[0].a)).toEqual(["Staff (fr_a)", "fr_b"]);
    expect(JSON.parse(diffs[0].b)).toEqual(["fr_b", "Staff (fr_a)"]);
  });
});
