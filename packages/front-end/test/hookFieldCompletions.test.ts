import { hookFieldCompletions } from "@/components/CustomHooks/hookFieldCompletions";
import { matchingCompletions } from "@/components/Forms/CodeTextArea";

describe("hook code completions", () => {
  const completions = hookFieldCompletions(
    {
      feature: JSON.stringify({
        id: "f",
        rules: [{ id: "r1", condition: "{}" }, { coverage: 1 }],
        environmentSettings: { "my-env": { enabled: true } },
      }),
      prerequisites: JSON.stringify([{ id: "p" }]),
      revision: "{ not json yet",
    },
    ["addWarning"],
  );
  const offered = (code: string, prefix = "") =>
    matchingCompletions(completions, prefix, code).map(
      (c) => `${c.caption}: ${c.meta}`,
    );

  it("offers arguments and globals where no object is being read", () => {
    expect(offered("if (")).toEqual([
      "feature: argument",
      "prerequisites: argument",
      "revision: argument",
      "addWarning: function",
    ]);
    expect(offered("if (", "fea")).toEqual(["feature: argument"]);
  });

  it("offers nothing after an array itself", () => {
    expect(offered("feature.rules.")).toEqual([]);
  });

  it("offers only the fields of the object being read, through arrays and optional chaining", () => {
    expect(offered("feature.")).toEqual([
      "id: string",
      "rules: array",
      "environmentSettings: object",
    ]);
    expect(offered("x = feature?.rules[0].")).toEqual([
      "id: string",
      "condition: string",
      "coverage: number",
    ]);
    expect(offered("prerequisites[i].")).toEqual(["id: string"]);
  });

  it("borrows the fields of a like-named path when the one being read is empty", () => {
    expect(offered("prerequisites[0].rules[0].")).toEqual([
      "id: string",
      "condition: string",
      "coverage: number",
    ]);
  });

  it("falls back to every known key for a variable it can't trace", () => {
    expect(offered("rule.", "co")).toEqual([
      "condition: feature.rules[]",
      "coverage: feature.rules[]",
    ]);
    expect(offered("rule.", "i")).toEqual(["id: feature, feature.rules[], …"]);
  });
});
