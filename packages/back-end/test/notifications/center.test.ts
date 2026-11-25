import { withOpenAsks } from "back-end/src/notifications/center";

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
