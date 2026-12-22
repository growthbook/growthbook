import type { RuleRow } from "@/components/ReviewRequests/ruleDiff";
import {
  listDiff,
  orderChange,
  planRules,
  wordDiff,
} from "@/components/ReviewRequests/changePlan";

type R = { id: string; allEnvironments: boolean };

const row = (
  id: string,
  status: RuleRow<R>["status"],
  beforeNo: number | null,
  afterNo: number | null,
): RuleRow<R> => ({
  id,
  status,
  before: beforeNo === null ? null : { id, allEnvironments: true },
  after: afterNo === null ? null : { id, allEnvironments: true },
  beforeNo,
  afterNo,
});

describe("planRules", () => {
  it("makes each added, removed or edited rule a change, folding the rest between them", () => {
    const plan = planRules([
      row("a", "same", 1, 1),
      row("b", "same", 2, 2),
      row("c", "changed", 3, 3),
      row("d", "removed", 4, null),
      row("e", "same", 5, 4),
      row("f", "new", null, 5),
      row("g", "same", 6, 6),
    ]);
    expect(
      plan.rules.map((p) => [p.row.id, p.unchangedBefore.map((u) => u.id)]),
    ).toEqual([
      ["c", ["a", "b"]],
      ["d", []],
      ["f", ["e"]],
    ]);
    expect(plan.unchangedAfter.map((u) => u.id)).toEqual(["g"]);
  });

  it("leaves a rule that only moved to the rule order change", () => {
    const plan = planRules([row("a", "moved", 2, 1), row("b", "same", 1, 2)]);
    expect(plan.rules).toEqual([]);
    expect(plan.unchangedAfter.map((u) => u.id)).toEqual(["a", "b"]);
  });
});

describe("orderChange", () => {
  it("is null when the kept rules keep their order", () => {
    expect(
      orderChange([
        row("a", "same", 1, 1),
        row("x", "removed", 2, null),
        row("b", "changed", 3, 2),
        row("y", "new", null, 3),
      ]),
    ).toBeNull();
  });

  it("spans only the stretch that moved, each side in its own order", () => {
    const change = orderChange([
      row("a", "same", 1, 1),
      row("c", "moved", 3, 2),
      row("b", "moved", 2, 3),
      row("d", "same", 4, 4),
    ]);
    expect(change?.before.map((e) => e.row.id)).toEqual(["b", "c"]);
    expect(change?.after.map((e) => [e.row.id, e.from])).toEqual([
      ["c", 3],
      ["b", 2],
    ]);
  });

  it("ignores rules added or removed around the move", () => {
    const change = orderChange([
      row("x", "removed", 1, null),
      row("b", "moved", 3, 1),
      row("a", "same", 2, 2),
      row("y", "new", null, 3),
    ]);
    expect(change?.after.map((e) => [e.row.id, e.from])).toEqual([
      ["b", 3],
      ["a", 2],
    ]);
  });
});

describe("wordDiff", () => {
  it("marks only the words that changed", () => {
    expect(
      wordDiff("Show the new banner", "Show the red banner today"),
    ).toEqual([
      { kind: "same", text: "Show the " },
      { kind: "del", text: "new" },
      { kind: "ins", text: "red" },
      { kind: "same", text: " banner" },
      { kind: "ins", text: " today" },
    ]);
  });

  it("handles empty sides", () => {
    expect(wordDiff("", "Added")).toEqual([{ kind: "ins", text: "Added" }]);
    expect(wordDiff("Gone", "")).toEqual([{ kind: "del", text: "Gone" }]);
  });

  it("shows long text replaced rather than diffing it word by word", () => {
    const a = Array.from({ length: 600 }, (_, i) => `a${i}`).join(" ");
    const b = Array.from({ length: 600 }, (_, i) => `b${i}`).join(" ");
    expect(wordDiff(a, b)).toEqual([
      { kind: "del", text: a },
      { kind: "ins", text: b },
    ]);
  });
});

describe("listDiff", () => {
  it("splits a list into what it kept, gained and lost", () => {
    expect(
      listDiff(["beta", "checkout", "old"], ["checkout", "new", "beta"]),
    ).toEqual({
      kept: ["checkout", "beta"],
      added: ["new"],
      removed: ["old"],
    });
  });
});
