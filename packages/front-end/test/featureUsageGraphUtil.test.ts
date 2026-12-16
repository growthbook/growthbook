import {
  getSeries,
  mergeEquivalentJsonValues,
  OTHER,
} from "@/components/Features/featureUsageGraphUtil";
import { getRuleLabels } from "@/components/Features/FeatureUsageGraphContext";

const row = (ruleId: string, value: string, evaluations: number) => ({
  t: "2026-12-15",
  ruleId,
  source: "force",
  value,
  evaluations,
});
const rules = new Map([
  ["fr_a", "Beta users"],
  ["fr_b", "Everyone else"],
]);

describe("getSeries values served", () => {
  it("lists each rule's values, most evaluated first", () => {
    const series = getSeries(
      [
        row("fr_a", "beta", 2),
        row("fr_a", "classic", 6),
        row("fr_b", "classic", 3),
      ],
      "day",
      "rule",
      rules,
      "string",
    );
    expect(series.find((s) => s.value === "fr_a")?.values).toEqual([
      { key: "classic", label: '"classic"', total: 6 },
      { key: "beta", label: '"beta"', total: 2 },
    ]);
  });

  it("combines values past the first five", () => {
    const values = ["a", "b", "c", "d", "e", "f", "g"];
    const series = getSeries(
      values.map((v, i) => row("fr_a", v, 10 - i)),
      "day",
      "rule",
      rules,
      "string",
    );
    const listed = series[0].values;
    expect(listed?.map((v) => v.key)).toEqual(["a", "b", "c", "d", "e", OTHER]);
    expect(listed?.[5]).toMatchObject({ label: "Other values", total: 9 });
  });
});

describe("mergeEquivalentJsonValues", () => {
  it("treats JSON with its keys in another order as the same value", () => {
    const merged = mergeEquivalentJsonValues([
      row("", '{"a":1,"b":{"c":2,"d":3}}', 5),
      row("", '{"b":{"d":3,"c":2},"a":1}', 2),
      row("", '{"a":1,"b":{"c":2,"d":4}}', 1),
    ]);
    expect(merged.map((r) => r.value)).toEqual([
      '{"a":1,"b":{"c":2,"d":3}}',
      '{"a":1,"b":{"c":2,"d":3}}',
      '{"a":1,"b":{"c":2,"d":4}}',
    ]);
  });
});

describe("getSeries by rule", () => {
  it("shows a holdout's evaluations", () => {
    const series = getSeries(
      [row("holdout_0cc175b9c0f1b6a8", "false", 1), row("fr_a", "true", 9)],
      "day",
      "rule",
      getRuleLabels({ rules: [] }, true),
      "boolean",
    );
    expect(series.map((s) => [s.label, s.total])).toEqual([["Holdout", 1]]);
  });
});
