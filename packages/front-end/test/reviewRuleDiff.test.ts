import type { FeatureInterface, FeatureRule } from "shared/types/feature";
import type { FeatureRevisionInterface } from "shared/types/feature-revision";
import {
  alignRules,
  featureReviewSides,
} from "@/components/ReviewRequests/ruleDiff";
import { reviewRows } from "@/components/ReviewRequests/ChangeCards";
import { schemaFieldPath } from "@/components/ReviewRequests/SchemaFields";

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
  });

  it("shows the draft itself while a conflict is unresolved", () => {
    const draft = revision(3, [rule("A", "1"), rule("B", "3")]);
    const { after } = sides(draft);
    expect(after.rules).toEqual(draft.rules);
  });

  it("shows the draft itself when live is missing", () => {
    const draft = revision(3, [rule("A", "9"), rule("B", "1")]);
    const { after } = featureReviewSides({
      closed: false,
      feature,
      draft,
      base: v1,
      live: null,
      environmentIds: ["dev", "production"],
    });
    expect(after.rules).toEqual(draft.rules);
  });

  it("compares a closed draft with its base", () => {
    const draft = revision(3, [rule("A", "9"), rule("B", "1")], {
      status: "published",
    });
    const { before, after } = sides(draft, true);
    expect(before.rules).toEqual(v1.rules);
    expect(before.defaultValue).toBe("a");
    expect(after.rules).toEqual(draft.rules);
  });
});

describe("reviewRows", () => {
  const side = (rules: FeatureRule[]) => ({
    rules,
    defaultValue: "false",
    enabled: () => true,
  });
  const rule = (environments: string[]) =>
    ({
      id: "a",
      type: "force",
      value: "true",
      allEnvironments: false,
      environments,
    }) as FeatureRule;

  it("counts a rule that only changed environments as changed", () => {
    const rows = reviewRows(
      {
        before: side([rule(["staging"])]),
        after: side([rule(["staging", "production"])]),
      },
      { valueType: "boolean" },
    );
    expect(rows[0].status).toBe("changed");
  });

  it("keeps a string flag's reformatted text as a change, not a JSON flag's", () => {
    const valued = (value: string) => ({ ...rule(["production"]), value });
    const sidesOf = {
      before: side([valued('{"x":1}')]),
      after: side([valued('{"x": 1}')]),
    };
    expect(reviewRows(sidesOf, { valueType: "string" })[0].status).toBe(
      "changed",
    );
    expect(reviewRows(sidesOf, { valueType: "json" })[0].status).toBe("same");
  });
});

describe("schemaFieldPath", () => {
  it("points at each field's place in the schema, not at its key", () => {
    const path = schemaFieldPath(
      "/metadata/jsonSchema/simple",
      { fields: [{ key: "owner" }, { key: "gone" }] },
      { fields: [{ key: "added" }, { key: "owner" }] },
    );
    expect(path("owner")).toBe("/metadata/jsonSchema/simple/fields/1");
    expect(path("added")).toBe("/metadata/jsonSchema/simple/fields/0");
    // Its old place now holds owner, so a comment on it can't land there.
    expect(path("gone")).toBe("/metadata/jsonSchema/simple/fields/key:gone");
  });

  it("keeps a removed field's place when nothing took it", () => {
    const path = schemaFieldPath(
      "/schema",
      { fields: [{ key: "a" }, { key: "b" }] },
      { fields: [{ key: "a" }] },
    );
    expect(path("b")).toBe("/schema/fields/1");
  });
});
