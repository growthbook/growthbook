import type { FeatureInterface, FeatureRule } from "shared/types/feature";
import type { FeatureRevisionInterface } from "shared/types/feature-revision";
import {
  alignRules,
  featureReviewSides,
} from "@/components/ReviewRequests/ruleDiff";

const r = (id: string, value = "true") => ({
  id,
  allEnvironments: true,
  value,
});

describe("alignRules", () => {
  it("keeps removed rules at their live position", () => {
    const rows = alignRules(
      [r("a"), r("b"), r("c")],
      [r("a"), r("c", "false"), r("d")],
    );
    expect(rows.map((x) => [x.id, x.status])).toEqual([
      ["a", "same"],
      ["b", "removed"],
      ["c", "changed"],
      ["d", "new"],
    ]);
    expect(rows[2].beforeNo).toBe(3);
    expect(rows[2].afterNo).toBe(2);
  });

  it("marks reordered rules as moved", () => {
    const rows = alignRules([r("a"), r("b")], [r("b"), r("a")]);
    expect(rows.map((x) => x.status)).toEqual(["moved", "moved"]);
  });

  it("ignores environment scope when comparing bodies", () => {
    const rows = alignRules(
      [{ id: "a", allEnvironments: true }],
      [{ id: "a", allEnvironments: false, environments: ["production"] }],
    );
    expect(rows[0].status).toBe("same");
  });
});

describe("featureReviewSides", () => {
  const rule = (id: string, value: string) =>
    ({
      id,
      type: "force",
      value,
      allEnvironments: true,
      enabled: true,
    }) as unknown as FeatureRule;
  const revision = (
    version: number,
    rules: FeatureRule[],
    extra: Partial<FeatureRevisionInterface> = {},
  ) =>
    ({
      version,
      baseVersion: 1,
      status: "pending-review",
      defaultValue: "a",
      environmentsEnabled: { dev: true, production: false },
      rules,
      ...extra,
    }) as unknown as FeatureRevisionInterface;
  // v1 is the draft's base; v2 changed rule B and the default value since.
  const v1 = revision(1, [rule("A", "1"), rule("B", "1")]);
  const v2 = revision(2, [rule("A", "1"), rule("B", "2")], {
    defaultValue: "b",
  });
  const feature = {
    id: "flag",
    version: 2,
    defaultValue: "b",
    rules: v2.rules,
    environmentSettings: {
      dev: { enabled: true, rules: [] },
      production: { enabled: false, rules: [] },
    },
  } as unknown as FeatureInterface;
  const sides = (draft: FeatureRevisionInterface, closed = false) =>
    featureReviewSides({
      closed,
      feature,
      draft,
      base: v1,
      live: v2,
      environmentIds: ["dev", "production"],
    });

  it("shows an open draft as publishing would write it", () => {
    const draft = revision(3, [rule("A", "9"), rule("B", "1")], {
      environmentsEnabled: { dev: true, production: true },
    });
    const { before, after } = sides(draft);
    expect(before.rules).toEqual(v2.rules);
    expect(before.defaultValue).toBe("b");
    // B keeps live's newer value; only A carries the draft's edit.
    expect(after.rules).toEqual([rule("A", "9"), rule("B", "2")]);
    expect(after.defaultValue).toBe("b");
    expect(after.enabled("production")).toBe(true);
    expect(after.enabled("dev")).toBe(true);
    expect(sides(draft).asDrafted).toBe(false);
  });

  it("shows the draft itself while a conflict is unresolved, and says so", () => {
    const draft = revision(3, [rule("A", "1"), rule("B", "3")]);
    const { after, asDrafted } = sides(draft);
    expect(after.rules).toEqual(draft.rules);
    expect(asDrafted).toBe(true);
  });

  it("says so when live is missing, rather than merging over nothing", () => {
    const draft = revision(3, [rule("A", "9"), rule("B", "1")]);
    const { after, asDrafted } = featureReviewSides({
      closed: false,
      feature,
      draft,
      base: v1,
      live: null,
      environmentIds: ["dev", "production"],
    });
    expect(after.rules).toEqual(draft.rules);
    expect(asDrafted).toBe(true);
  });

  it("compares a closed draft with its base", () => {
    const draft = revision(3, [rule("A", "9"), rule("B", "1")], {
      status: "published",
    });
    const { before, after } = sides(draft, true);
    expect(before.rules).toEqual(v1.rules);
    expect(before.defaultValue).toBe("a");
    expect(after.rules).toEqual(draft.rules);
    expect(sides(draft, true).asDrafted).toBe(false);
  });
});
