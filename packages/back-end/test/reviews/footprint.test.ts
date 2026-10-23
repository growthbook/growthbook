import type { FeatureInterface } from "shared/types/feature";
import {
  featureDraftEnvironments,
  genericDraftEnvironments,
  liveEnvironments,
  liveTargetSummary,
  ruleSummary,
} from "back-end/src/reviews/footprint";
import { reviewSchedule } from "back-end/src/reviews/view";

const rule = (
  id: string,
  type: "force" | "rollout",
  environments: string[],
  enabled = true,
) => ({
  id,
  type,
  description: "",
  condition: "",
  enabled,
  value: "true",
  coverage: 1,
  hashAttribute: "id",
  environments,
  allEnvironments: false,
});

const feature = {
  id: "feat_x",
  organization: "org_1",
  version: 3,
  defaultValue: "false",
  valueType: "boolean",
  owner: "",
  project: "",
  tags: [],
  description: "",
  dateCreated: new Date("2026-10-01T00:00:00Z"),
  dateUpdated: new Date("2026-10-01T00:00:00Z"),
  archived: false,
  environmentSettings: {
    dev: { enabled: true, rules: [] },
    production: { enabled: false, rules: [] },
  },
  rules: [rule("r1", "force", ["production"])],
} as unknown as FeatureInterface;

describe("featureDraftEnvironments", () => {
  const envs = ["dev", "production"];

  it("lands only where a rule or toggle changed", () => {
    expect(
      featureDraftEnvironments(
        feature,
        {
          defaultValue: "false",
          rules: [
            rule("r1", "force", ["production"]),
            rule("r2", "rollout", ["dev"]),
          ],
        },
        envs,
      ),
    ).toEqual(["dev"]);
    expect(
      featureDraftEnvironments(
        feature,
        {
          defaultValue: "false",
          rules: feature.rules,
          environmentsEnabled: { dev: true, production: true },
        },
        envs,
      ),
    ).toEqual(["production"]);
  });

  it("lands everywhere when the default value changes", () => {
    expect(
      featureDraftEnvironments(
        feature,
        { defaultValue: "true", rules: feature.rules },
        envs,
      ),
    ).toEqual(envs);
  });
});

describe("genericDraftEnvironments", () => {
  it("binds a Saved Group to no environment", () => {
    expect(
      genericDraftEnvironments("saved-group", {}, [], ["dev", "production"]),
    ).toEqual([]);
  });
});

describe("live summaries", () => {
  it("summarises the enabled rules in one line", () => {
    expect(ruleSummary([])).toBe("No rules");
    expect(ruleSummary([{ type: "force" }])).toBe("1 rule · force");
    expect(
      ruleSummary([
        { type: "force" },
        { type: "rollout" },
        { type: "force" },
        { type: "rollout", enabled: false },
      ]),
    ).toBe("3 rules · force, rollout");
  });

  it("lists each environment's state", () => {
    expect(liveEnvironments(feature, ["dev", "production"])).toEqual([
      { id: "dev", enabled: true, rules: "No rules" },
      { id: "production", enabled: false, rules: "1 rule · force" },
    ]);
  });

  it("describes a generic entity", () => {
    expect(liveTargetSummary(null)).toBeNull();
    expect(liveTargetSummary({ values: ["a", "b"], attributeKey: "id" })).toBe(
      "2 values on id",
    );
    expect(liveTargetSummary({ condition: '{"country":"US"}' })).toBe(
      'Condition {"country":"US"}',
    );
    expect(liveTargetSummary({ value: { a: 1 } })).toBe('Value {"a":1}');
  });

  it("normalises schedule fields", () => {
    expect(reviewSchedule({ scheduledPublishLastError: "" })).toEqual({
      autoPublishOnApproval: false,
      scheduledPublishAt: null,
      scheduledPublishLockEdits: false,
      scheduledPublishLockOthers: false,
      scheduledPublishBypassApproval: false,
      scheduledPublishLastError: null,
      scheduledPublishGaveUpAt: null,
    });
  });
});
