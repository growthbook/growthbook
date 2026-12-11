import { apiRampMonitoringConfigInput } from "shared/validators";
import {
  apiMonitoringConfigToInternal,
  monitoringConfigToApi,
  resolveTemplateMonitoringConfig,
} from "shared/util";

describe("monitoring config round trip", () => {
  const stored = {
    datasourceId: "ds_1",
    exposureQueryId: "eq_1",
    guardrailMetricIds: ["met_1"],
  };
  const queries = [
    { id: "eq_1", userIdType: "anonymous_id", userIdTypes: ["anonymous_id"] },
  ];

  it("accepts a response's config sent back unchanged", () => {
    const returned = monitoringConfigToApi(
      { ...stored, exposureQueryIdentifierType: "anonymous_id" },
      queries,
    );
    const input = apiRampMonitoringConfigInput.parse(returned);
    expect(apiMonitoringConfigToInternal(input, null)).toMatchObject({
      exposureQueryId: "eq_1",
      exposureQueryIdentifierType: "anonymous_id",
    });
  });

  it("keeps the stored identifier when a null one is sent back", () => {
    const returned = monitoringConfigToApi(stored, []);
    expect(returned.exposureQuery.identifierType).toBeNull();
    const input = apiRampMonitoringConfigInput.parse(returned);
    expect(
      apiMonitoringConfigToInternal(input, {
        ...stored,
        exposureQueryIdentifierType: "anonymous_id",
      }).exposureQueryIdentifierType,
    ).toBe("anonymous_id");
  });
});

describe("resolveTemplateMonitoringConfig", () => {
  const datasource = {
    id: "ds_1",
    type: "postgres" as const,
    projects: [],
    settings: {
      userIdTypes: [
        { userIdType: "anonymous_id", attributes: ["id"] },
        { userIdType: "user_id", attributes: ["user_id"] },
      ],
      queries: {
        exposure: [
          {
            id: "eq_users",
            name: "Users",
            query: "SELECT 1",
            dimensions: [],
            userIdType: "user_id",
            userIdTypes: ["user_id"],
          },
          {
            id: "eq_visitors",
            name: "Visitors",
            query: "SELECT 1",
            dimensions: [],
            userIdType: "anonymous_id",
            userIdTypes: ["anonymous_id"],
          },
        ],
      },
    },
  };
  const template = {
    datasourceId: "ds_1",
    exposureQueryId: "eq_users",
    exposureQueryIdentifierType: "user_id",
    guardrailMetricIds: ["met_1"],
    identifierFromHashAttribute: true,
  };

  it("analyzes a rule by the identifier its hash attribute links to", () => {
    expect(
      resolveTemplateMonitoringConfig(template, {
        datasource,
        project: undefined,
        hashAttribute: "id",
      }),
    ).toEqual({
      datasourceId: "ds_1",
      exposureQueryId: "eq_visitors",
      exposureQueryIdentifierType: "anonymous_id",
      guardrailMetricIds: ["met_1"],
    });
  });

  it("keeps the stored pair when the hash attribute has no link", () => {
    expect(
      resolveTemplateMonitoringConfig(template, {
        datasource,
        project: undefined,
        hashAttribute: "company",
      }),
    ).toEqual({
      datasourceId: "ds_1",
      exposureQueryId: "eq_users",
      exposureQueryIdentifierType: "user_id",
      guardrailMetricIds: ["met_1"],
    });
  });
});
