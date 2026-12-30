import type { FeatureRule } from "shared/types/feature";
import type { RampStep } from "shared/validators";
import {
  holdText,
  scheduleChanges,
  scheduleSummary,
  type RampNames,
  type RampShape,
} from "@/components/Features/RampUpdateBody";

const names: RampNames = {
  savedGroup: (id) => `Group ${id}`,
  metric: (id) => id,
  datasource: (id) => id,
  exposureQuery: (_, id) => id,
};
const action = (patch: object) => ({
  targetType: "feature-rule" as const,
  targetId: "t1",
  patch: { ruleId: "r1", ...patch },
});
const step = (patch: object, over: Partial<RampStep> = {}) =>
  ({
    interval: 3600,
    actions: [action({ coverage: 0.1, ...patch })],
    ...over,
  }) as unknown as RampStep;
const ramp = (over: object) =>
  ({
    name: "Ramp",
    targets: [],
    startActions: [],
    steps: [],
    endActions: [],
    ...over,
  }) as unknown as RampShape;

const shown = (before: object, after: object) =>
  JSON.stringify(scheduleChanges(ramp(before), ramp(after), "r1", names));

// Whatever a draft changes in a ramp, a reviewer sees what it was and what it
// becomes, never only that something changed.
describe("a ramp's change", () => {
  const groups = (id: string) => ({
    savedGroups: [{ match: "all", ids: [id] }],
  });
  it.each<[string, object, object, string[]]>([
    ["value", { force: "was" }, { force: "now" }, ["was", "now"]],
    ["Saved Groups", groups("was"), groups("now"), ["Group was", "Group now"]],
    [
      "prerequisites",
      { prerequisites: [{ id: "was", condition: "{}" }] },
      { prerequisites: [{ id: "now", condition: "{}" }] },
      ["was", "now"],
    ],
    [
      "assignment attribute",
      { hashAttribute: "wasId" },
      { hashAttribute: "nowId" },
      ["wasId", "nowId"],
    ],
    [
      "environments",
      { environments: ["was"] },
      { environments: ["now"] },
      ["was", "now"],
    ],
  ])("shows both sides of its %s, wherever it's set", (_, was, now, texts) => {
    const places: [string, (patch: object) => object][] = [
      ["step", (p) => ({ steps: [step(p)] })],
      ["end", (p) => ({ endActions: [action(p)] })],
      ["start", (p) => ({ startActions: [action(p)] })],
    ];
    for (const [place, at] of places) {
      const text = shown(at(was), at(now));
      for (const t of texts)
        expect([place, text]).toEqual([place, expect.stringContaining(t)]);
    }
  });

  it("tells two close holds apart", () => {
    expect([26, 27].map((h) => holdText(h * 3600))).toEqual(["1d 2h", "1d 3h"]);
    const text = shown(
      { steps: [step({}, { interval: 26 * 3600 })] },
      { steps: [step({}, { interval: 27 * 3600 })] },
    );
    expect(text).toContain("1d 2h");
    expect(text).toContain("1d 3h");
  });

  it("shows a step that clears its targeting, not one that leaves it", () => {
    const step1 = (patch: object) => ({ steps: [step(patch)] });
    expect(shown(step1({}), step1({ condition: null }))).toContain("Everyone");
    expect(shown(step1({}), step1({ savedGroups: null }))).toContain("None");
    // With no enabled state, the SDK skips the rule.
    expect(shown(step1({ enabled: true }), step1({ enabled: null }))).toContain(
      '"before":"Yes","after":"No"',
    );
    // The server ignores a null list of environments.
    expect(shown(step1({}), step1({ environments: null }))).toBe("[]");
  });

  it("shows one side of a setting only one version of the step sets", () => {
    const plain = { steps: [step({})] };
    const valued = { steps: [step({ force: "now" })] };
    const part = (before: object, after: object) =>
      scheduleChanges(ramp(before), ramp(after), "r1", names)
        .flatMap(({ marks }) =>
          marks && typeof marks === "object" && "parts" in marks
            ? marks.parts
            : [],
        )
        .map((p) => [p.before, p.after]);
    expect(part(plain, valued)).toEqual([[null, "now"]]);
    expect(part(valued, plain)).toEqual([["now", null]]);
  });

  it("tells two Saved Groups with one name apart", () => {
    const named = { ...names, savedGroup: () => "Same name" };
    const at = (id: string) => ramp({ steps: [step(groups(id))] });
    expect(scheduleChanges(at("a"), at("b"), "r1", named)).toHaveLength(1);
  });

  it("shows where a new ramp starts from something other than its rule", () => {
    const rule = {
      id: "r1",
      type: "force",
      value: "same",
      allEnvironments: true,
    } as unknown as FeatureRule;
    const rows = (patch: object) =>
      scheduleSummary(
        ramp({ startActions: [action({ allEnvironments: true, ...patch })] }),
        "r1",
        names,
        rule,
      ).map((r) => `${r.label}: ${r.text}`);
    expect(rows({ force: "other", coverage: 0 })).toEqual(
      expect.arrayContaining([
        "Ramp serves: other",
        "Traffic before step 1: 0%",
      ]),
    );
    // As the server and the rule form fill in a start from the rule.
    expect(
      rows({ force: "same", coverage: null, condition: null }).join(),
    ).not.toMatch(/before step 1|targeting|Enabled/);
    const staging = { ...rule, allEnvironments: false, environments: ["s"] };
    expect(
      scheduleSummary(
        ramp({ startActions: [action({ allEnvironments: true })] }),
        "r1",
        names,
        staging,
      ).map((r) => `${r.label}: ${r.text}`),
    ).toContain("Ramp runs in: All Environments");
    expect(rows({ force: "same", coverage: 1 }).join()).not.toMatch(
      /Ramp serves|before step 1|runs in/,
    );
  });
});
