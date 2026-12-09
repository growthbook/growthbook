import {
  collapseRepeats,
  storedBadgeStands,
  withOpenAsks,
} from "back-end/src/notifications/center";

describe("withOpenAsks", () => {
  const row = (id: string) => ({ id });
  const ids = (rows: { id: string }[]) => rows.map((r) => r.id);

  it("leads the first page with every open ask and never repeats one", () => {
    expect(
      ids(
        withOpenAsks(
          [row("a"), row("b")],
          [row("c"), row("b"), row("d")],
          true,
        ),
      ),
    ).toEqual(["a", "b", "c", "d"]);
  });

  it("leaves open asks out of later pages", () => {
    expect(
      ids(withOpenAsks([row("a"), row("b")], [row("b"), row("e")], false)),
    ).toEqual(["e"]);
  });
});

describe("collapseRepeats", () => {
  it("shows one row per kind of news and subject, the first one", () => {
    const row = (id: string, type: string, version: number) => ({
      id,
      type,
      entity: { type: "feature" as const, id: "feat_x", version },
    });
    expect(
      collapseRepeats([
        row("ask", "reviews.requested", 3),
        row("c2", "reviews.commented", 3),
        row("c1", "reviews.commented", 3),
        row("older", "reviews.requested", 3),
        row("v2", "reviews.commented", 2),
      ]).map((r) => r.id),
    ).toEqual(["ask", "c2", "v2"]);
  });
});

describe("storedBadgeStands", () => {
  const now = new Date("2026-12-08T12:00:00Z");
  const stored = {
    versions: { "user:u_guy": 3, "team:t_a": 1 },
    computedAt: new Date("2026-12-08T11:00:00Z"),
  };
  it("stands while me and my teams are at the versions it was counted from", () => {
    expect(
      storedBadgeStands(stored, { "user:u_guy": 3, "team:t_a": 1 }, now),
    ).toBe(true);
  });
  it("is recounted after a write, a team change, a day, or never counted", () => {
    expect([
      storedBadgeStands(stored, { "user:u_guy": 4, "team:t_a": 1 }, now),
      storedBadgeStands(stored, { "user:u_guy": 3 }, now),
      storedBadgeStands(
        stored,
        { "user:u_guy": 3, "team:t_a": 1, "team:t_b": 0 },
        now,
      ),
      storedBadgeStands(
        stored,
        { "user:u_guy": 3, "team:t_a": 1 },
        new Date("2026-12-09T11:00:01Z"),
      ),
      storedBadgeStands(null, { "user:u_guy": 0 }, now),
    ]).toEqual([false, false, false, false, false]);
  });
});
