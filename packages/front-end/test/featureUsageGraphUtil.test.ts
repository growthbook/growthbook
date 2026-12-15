import { getSeries, OTHER } from "@/components/Features/featureUsageGraphUtil";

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
