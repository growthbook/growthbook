import { planCommentRemoval } from "back-end/src/reviews/commentRemoval";

const reply = (id: string, parent: string, deleted?: boolean) => ({
  id,
  anchor: { type: "comment" as const, id: parent },
  deleted,
});

const reaction = (id: string, parent: string) => ({
  id,
  anchor: { type: "comment" as const, id: parent, reaction: true as const },
});

describe("planCommentRemoval", () => {
  it("takes a comment's reactions with it", () => {
    expect(planCommentRemoval([{ id: "a" }, reaction("x1", "a")], "a")).toEqual(
      { placeholder: false, remove: ["a", "x1"] },
    );
  });

  it("drops reactions from a comment left as a placeholder", () => {
    expect(
      planCommentRemoval(
        [{ id: "a" }, reply("r1", "a"), reaction("x1", "a")],
        "a",
      ),
    ).toEqual({ placeholder: true, remove: ["x1"] });
  });

  it("removes a placeholder once only reactions are left", () => {
    const entries = [
      { id: "a", deleted: true },
      reply("r1", "a"),
      reaction("x1", "r1"),
    ];
    expect(planCommentRemoval(entries, "r1")).toEqual({
      placeholder: false,
      remove: ["r1", "x1", "a"],
    });
  });

  it("removes just a reaction", () => {
    expect(
      planCommentRemoval([{ id: "a" }, reaction("x1", "a")], "x1"),
    ).toEqual({ placeholder: false, remove: ["x1"] });
  });

  it("removes a comment nobody replied to", () => {
    expect(planCommentRemoval([{ id: "a" }, { id: "b" }], "a")).toEqual({
      placeholder: false,
      remove: ["a"],
    });
  });

  it("leaves a placeholder for a comment with replies", () => {
    expect(planCommentRemoval([{ id: "a" }, reply("r1", "a")], "a")).toEqual({
      placeholder: true,
      remove: [],
    });
  });

  it("keeps a placeholder while other replies remain", () => {
    const entries = [
      { id: "a", deleted: true },
      reply("r1", "a"),
      reply("r2", "a"),
    ];
    expect(planCommentRemoval(entries, "r1")).toEqual({
      placeholder: false,
      remove: ["r1"],
    });
  });

  it("removes the placeholder with its last reply", () => {
    const entries = [{ id: "a", deleted: true }, reply("r1", "a")];
    expect(planCommentRemoval(entries, "r1")).toEqual({
      placeholder: false,
      remove: ["r1", "a"],
    });
  });

  it("removes a chain of emptied placeholders", () => {
    const entries = [
      { id: "a", deleted: true },
      reply("b", "a", true),
      reply("c", "b"),
    ];
    expect(planCommentRemoval(entries, "c").remove).toEqual(["c", "b", "a"]);
  });

  it("keeps a live parent when its last reply goes", () => {
    const entries = [{ id: "a" }, reply("r1", "a")];
    expect(planCommentRemoval(entries, "r1").remove).toEqual(["r1"]);
  });
});
