import {
  collapseRepeats,
  getCachedBadge,
  invalidateOrgBadges,
  setCachedBadge,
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

describe("badge cache", () => {
  it("drops every badge of one org on a pipeline write, and no other org's", () => {
    setCachedBadge("org_a", "u_guy", 1);
    setCachedBadge("org_a", "u_sam", 2);
    setCachedBadge("org_b", "u_guy", 3);
    invalidateOrgBadges("org_a");
    expect([
      getCachedBadge("org_a", "u_guy"),
      getCachedBadge("org_a", "u_sam"),
      getCachedBadge("org_b", "u_guy"),
    ]).toEqual([null, null, 3]);
  });
});
