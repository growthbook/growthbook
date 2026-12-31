import { render } from "@testing-library/react";
import { Theme } from "@radix-ui/themes";
import type {
  FeatureInterface,
  FeatureRule,
  FeatureValueType,
} from "shared/types/feature";
import {
  GeneralValue,
  HoldoutCard,
  RuleConflictSide,
  RuleOrderSide,
} from "@/components/ReviewRequests/ChangeCards";

vi.mock("@/services/DefinitionsContext", async (original) => ({
  ...(await original<object>()),
  useDefinitions: () => ({
    configs: [],
    constants: [],
    projects: [],
    savedGroups: [],
    getProjectById: () => null,
    getSavedGroupById: () => null,
  }),
}));
vi.mock("@/hooks/useApi", () => ({
  default: () => ({ data: resolvables, error: undefined, mutate: vi.fn() }),
}));
vi.mock("@/hooks/useHoldouts", () => ({
  useHoldouts: () => ({ holdoutsMap: new Map() }),
}));

let resolvables: { constants: [] } | undefined;

const force = (value: string, over: object = {}) =>
  ({
    type: "force",
    id: "fr_1",
    description: "",
    enabled: true,
    allEnvironments: true,
    value,
    ...over,
  }) as unknown as FeatureRule;
const split = (a: string, b: string) =>
  ({
    type: "experiment-ref",
    id: "fr_1",
    description: "",
    enabled: true,
    allEnvironments: true,
    experimentId: "exp_1",
    variations: [
      { variationId: "0", value: a },
      { variationId: "1", value: b },
    ],
  }) as unknown as FeatureRule;

const shown = (
  valueType: FeatureValueType,
  before: FeatureRule | null,
  after: FeatureRule,
  baseConfig?: string,
) =>
  render(
    <Theme>
      <RuleConflictSide
        base={before}
        rule={after}
        feature={
          {
            id: "f",
            valueType,
            defaultValue: "{}",
            baseConfig,
          } as FeatureInterface
        }
        experiments={new Map()}
      />
    </Theme>,
  ).container.textContent ?? "";

describe("a rule's change", () => {
  it.each<[string, FeatureValueType, FeatureRule, FeatureRule, string[]]>([
    [
      "a list to an object",
      "json",
      force('["wasList"]'),
      force('{"nowKey":1}'),
      ["wasList", "nowKey"],
    ],
    [
      "a list to an empty object",
      "json",
      force('["wasList"]'),
      force("{}"),
      ["wasList", "{}"],
    ],
    [
      "an object to a list",
      "json",
      force('{"wasKey":1}'),
      force('["nowList"]'),
      ["wasKey", "nowList"],
    ],
    [
      "an object to an empty object",
      "json",
      force('{"wasKey":1}'),
      force("{}"),
      ["wasKey"],
    ],
    [
      "one setting of an object",
      "json",
      force('{"k":"wasSetting"}'),
      force('{"k":"nowSetting"}'),
      ["wasSetting", "nowSetting"],
    ],
    [
      "a string flag's JSON text, reformatted",
      "string",
      force('{"a":1}'),
      force('{"a": 1}'),
      ['{"a":1}', '{"a": 1}'],
    ],
    [
      "a variation of a string flag, reformatted",
      "string",
      split('{"a":1}', "same"),
      split('{"a": 1}', "same"),
      ['{"a":1}', '{"a": 1}'],
    ],
    [
      "a variation's list to an object",
      "json",
      split('["wasList"]', "{}"),
      split('{"nowKey":1}', "{}"),
      ["wasList", "nowKey"],
    ],
    [
      "a setting no row is written for",
      "boolean",
      force("true", { someNewSetting: "wasOther" }),
      force("true", { someNewSetting: "nowOther" }),
      ["wasOther", "nowOther"],
    ],
    [
      "a list of values that differs past the first few",
      "boolean",
      force("true", { condition: '{"id":{"$in":["a1","b1","c1","wasId"]}}' }),
      force("true", { condition: '{"id":{"$in":["a1","b1","c1","nowId"]}}' }),
      ["wasId", "nowId"],
    ],
    [
      "traffic finer than a tenth of a percent",
      "boolean",
      force("true", { type: "rollout", coverage: 0.0001, hashAttribute: "id" }),
      force("true", { type: "rollout", coverage: 0.0004, hashAttribute: "id" }),
      ["0.01%", "0.04%"],
    ],
    [
      "a kind of rule with two values, to one value",
      "string",
      {
        ...force(""),
        type: "safe-rollout",
        controlValue: "wasControl",
        variationValue: "wasVariation",
      } as unknown as FeatureRule,
      force("nowValue"),
      ["wasControl", "wasVariation", "nowValue"],
    ],
  ])("shows both sides of %s", (_, valueType, before, after, texts) => {
    const text = shown(valueType, before, after);
    for (const t of texts) expect(text).toContain(t);
  });

  it("says where it ran and where it runs now, even if that's nowhere", () => {
    const at = (...environments: string[]) =>
      force("x", { allEnvironments: false, environments });
    const everywhere = force("x");
    const row = (before: FeatureRule, after: FeatureRule) =>
      shown("string", before, after);
    expect(row(everywhere, at())).toContain("All EnvironmentsNo environments");
    expect(row(everywhere, at("dev", "qa"))).toContain(
      "All Environmentsdev, qa",
    );
    expect(row(at("dev"), at())).toContain("devNo environments");
    expect(
      row(at("dev"), force("x", { allEnvironments: undefined })),
    ).toContain("devAll Environments");
    expect(row(at("dev", "qa"), at("qa", "prod"))).toContain("devqaprod");
  });

  it("shows a new rule's settings that no row is written for", () => {
    const text = shown("boolean", null, {
      ...force("true"),
      type: "contextual-bandit-ref",
      contextualBanditId: "cb_new",
      scheduleType: "none",
      variations: [],
      namespace: { enabled: false, name: "unused", range: [0, 1] },
    } as unknown as FeatureRule);
    expect(text).toContain("Contextual Banditcb_new");
    expect(text).not.toMatch(/schedule type/i);
    expect(text).not.toContain("unused");
  });

  it("names the value mode only where a rule can choose it", () => {
    const full = force('{"a":1}');
    const sparse = force('{"a":1}', { sparse: true });
    expect(shown("json", null, sparse)).toContain("Value mode");
    expect(shown("json", full, sparse)).toContain("Value mode");
    // A Config flag merges every rule's value.
    expect(shown("json", null, sparse, "base")).not.toContain("Value mode");
    expect(shown("json", full, sparse, "base")).not.toContain("Value mode");
  });

  it("says when a new Safe Rollout is already decided", () => {
    const rollout = (status: string) =>
      shown("string", null, {
        ...force(""),
        type: "safe-rollout",
        controlValue: "a",
        variationValue: "b",
        safeRolloutId: "sr_internal",
        status,
      } as unknown as FeatureRule);
    expect(rollout("rolled-back")).toContain("Rollout statusrolled-back");
    expect(rollout("running")).not.toContain("Rollout status");
    expect(rollout("running")).not.toContain("sr_internal");
  });

  it("tells two orders of rules with one name apart", () => {
    const text =
      render(
        <Theme>
          <RuleOrderSide
            base={["a", "b", "gone"]}
            order={["added", "b", "a", "gone"]}
            rules={["a", "b"].map((id) => force("true", { id }))}
            experiments={new Map()}
          />
        </Theme>,
      ).container.textContent ?? "";
    expect(text).toMatch(/New2Force ruleMoved up, was 23Force ruleMoved down/);
    expect(text).toContain("no longer on this Feature Flag");
    expect(text).not.toContain("gone");
  });

  it("leaves out a JSON variation that was only reformatted", () => {
    const text = shown(
      "json",
      split('{"kept":1}', '{"k":"was"}'),
      split('{ "kept": 1 }', '{"k":"now"}'),
    );
    expect(text).toContain("was");
    expect(text).not.toContain("kept");
  });
});

describe("a value change", () => {
  const boxes = (before: string, after: string) => {
    const { container } = render(
      <Theme>
        <GeneralValue field="defaultValue" before={before} after={after} />
      </Theme>,
    );
    return container.querySelectorAll("del, ins").length ? "inline" : "boxed";
  };

  it.each([
    ["two short lines of text", "off", "on", "inline"],
    ["a value that gains a line", "off", "on\noff", "boxed"],
    ["a value that loses a line", "on\noff", "off", "boxed"],
    ["a value that becomes JSON", "off", '{"a":1}', "boxed"],
  ])("draws %s", (_, before, after, drawn) => {
    expect(boxes(before, after)).toBe(drawn);
  });

  const list = `[${"1,".repeat(30)}1]`;
  const spaced = list.replaceAll(",", ", ");
  it.each<[string, FeatureValueType, string[], string[]]>([
    ["a JSON scalar without quotes", "json", ["false", "0"], ["false", "0"]],
    [
      "a string that looks like JSON as written",
      "string",
      [list, spaced],
      [`"${list}"`, `"${spaced}"`],
    ],
  ])("shows %s", (_, valueType, [before, after], sides) => {
    const { container } = render(
      <Theme>
        <GeneralValue
          field="defaultValue"
          before={before}
          after={after}
          valueType={valueType}
        />
      </Theme>,
    );
    container
      .querySelectorAll("style, .sr-only, [aria-hidden]")
      .forEach((e) => e.remove());
    expect(container.textContent).toBe(sides.join(""));
  });
});

describe("a holdout's value", () => {
  afterEach(() => {
    resolvables = undefined;
  });

  const value = (over: object) =>
    JSON.stringify({ $extends: ["@config:base"], ...over });
  it.each([
    ["a setting it drops", { extra: 7 }, {}, { extra: 2222 }],
    [
      "a nested setting it adds",
      {},
      { extra: { a: 7 } },
      { extra: { b: 2222 } },
    ],
  ])("never shows the default's part of %s", (_, before, after, byDefault) => {
    resolvables = { constants: [] };
    const { container } = render(
      <Theme>
        <HoldoutCard
          before={{ id: "h", value: value(before) }}
          after={{ id: "h", value: value(after) }}
          ctx={
            {
              view: { comments: [], permissions: {}, versions: {} },
              feature: {
                id: "f",
                valueType: "json",
                baseConfig: "base",
                defaultValue: value(byDefault),
              },
            } as unknown as Parameters<typeof HoldoutCard>[0]["ctx"]
          }
        />
      </Theme>,
    );
    expect(container.textContent).toContain("extra");
    expect(container.textContent).not.toContain("2222");
  });
});
