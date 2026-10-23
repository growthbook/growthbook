import {
  alignRules,
  groupUnchanged,
  markClauses,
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

describe("markClauses", () => {
  const multi = (op: string) => op === "$in";
  it("marks added values on the draft side and removed on the live side", () => {
    const before = [{ field: "country", operator: "$in", value: "US, ES" }];
    const after = [
      { field: "country", operator: "$in", value: "US, SE" },
      { field: "plan", operator: "$eq", value: "pro" },
    ];
    const a = markClauses(after, before, "after", multi);
    expect(a[0].mark).toBe("changed");
    expect(a[0].values).toEqual([
      { value: "US", mark: "same" },
      { value: "SE", mark: "added" },
    ]);
    expect(a[1].mark).toBe("added");
    const b = markClauses(before, after, "before", multi);
    expect(b[0].values[1]).toEqual({ value: "ES", mark: "removed" });
  });
});
