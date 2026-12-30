import { getJsonValueLabels } from "@/components/Features/jsonValueLabels";

const harness = {
  model: "Sonnet",
  version: "5.5",
  temperature: 0.7,
  maxTokens: 8000,
};
const json = (v: unknown) => JSON.stringify(v);
const labelsOf = (
  values: unknown[],
  base: unknown,
  sources = values.map((_, i) => `Rule #${i + 1}`),
) =>
  getJsonValueLabels(values.map(json), json(base), sources)?.map(
    (l) => l.label,
  );

describe("getJsonValueLabels", () => {
  it("names what each value changes from the default value", () => {
    expect(
      labelsOf(
        [
          harness,
          { ...harness, version: "5.6" },
          { ...harness, model: "Haiku", temperature: 0.4 },
        ],
        harness,
      ),
    ).toEqual([
      "Default value",
      "version: 5.6",
      "model: Haiku, temperature: 0.4",
    ]);
  });

  it("shows one field and a count when two don't fit", () => {
    expect(
      labelsOf(
        [{ ...harness, temperature: 0.2, maxTokens: 32000, version: "5.6" }],
        harness,
      ),
    ).toEqual(["version: 5.6 +2"]);
  });

  it("shows only the field name when its value is long", () => {
    const base = { systemPrompt: "Answer briefly.", guidelines: "Run tests." };
    expect(
      labelsOf(
        [
          {
            ...base,
            systemPrompt:
              "You are a careful coding assistant. Explain each change.",
          },
          { ...base, guidelines: "Ask before large refactors. Run tests." },
        ],
        base,
      ),
    ).toEqual(["systemPrompt", "guidelines"]);
  });

  it("names a field the value removes", () => {
    const { model, version, temperature } = harness;
    expect(labelsOf([{ model, version, temperature }], harness)).toEqual([
      "maxTokens removed",
    ]);
  });

  it("labels only a value that changes more than three fields by source", () => {
    expect(
      labelsOf(
        [
          { ...harness, version: "5.6" },
          { model: "Opus", version: "4.1", temperature: 0.2, maxTokens: 1 },
        ],
        harness,
        ["Rule #1", "Rule #2"],
      ),
    ).toEqual(["version: 5.6", "Rule #2"]);
  });

  it("labels by source when two labels would match", () => {
    const base = { a: 1, b: 1, c: 0 };
    expect(
      labelsOf(
        [
          { a: 2, b: 2, c: 1 },
          { a: 2, b: 2, c: 2 },
        ],
        base,
        ["Rule #1", "Experiment"],
      ),
    ).toEqual(["Rule #1", "Experiment"]);
  });

  it("gives up when the values aren't JSON", () => {
    expect(getJsonValueLabels(["{"], "{}", ["Rule #1"])).toBeNull();
  });

  it("leaves a label out when its source is shared too", () => {
    expect(
      labelsOf(
        [
          { ...harness, version: "5.6" },
          { model: "Opus", version: "4.1", temperature: 0.2, maxTokens: 1 },
          { model: "Haiku", version: "4.5", temperature: 0.4, maxTokens: 2 },
        ],
        harness,
        ["Rule #1", "Experiment", "Experiment"],
      ),
    ).toEqual(["version: 5.6", null, null]);
  });

  it("names the field when its value makes the label too long", () => {
    const store = { banner: { text: "Free shipping over $50" } };
    expect(
      labelsOf([store, { banner: { text: "Free shipping over $75" } }], store, [
        "Default value",
        "Default value",
      ]),
    ).toEqual(["Default value", "banner.text"]);
  });

  it("keeps the changed fields for highlighting", () => {
    expect(
      getJsonValueLabels(
        [json({ ...harness, version: "5.6" })],
        json(harness),
        ["Rule #1"],
      )?.[0].changedPaths,
    ).toEqual([["version"]]);
  });
});
