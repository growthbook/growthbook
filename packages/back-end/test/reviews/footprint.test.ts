import type { FeatureInterface } from "shared/types/feature";
import { featureDraftEnvironments } from "back-end/src/reviews/footprint";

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
