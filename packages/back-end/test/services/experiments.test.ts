import { resolveScheduleStopAfter } from "shared/dates";
import { z } from "zod";
import {
  postExperimentValidator,
  postMetricValidator,
  putMetricValidator,
  updateExperimentValidator,
} from "shared/validators";
import { DataSourceInterface } from "shared/types/datasource";
import { FactMetricInterface } from "shared/types/fact-table";
import { ExperimentMetricInterface, isFactMetric } from "shared/experiments";
import { ExperimentInterface } from "shared/types/experiment";
import type { ExperimentSnapshotInterface } from "shared/types/experiment-snapshot";
import {
  ExperimentUpdateSchedule,
  OrganizationInterface,
} from "shared/types/organization";
import { addTags } from "back-end/src/models/TagModel";
import { Context } from "back-end/src/models/BaseModel";
import {
  ScheduleUpdateInput,
  assertPoweredEndPrerequisites,
  normalizeStatusUpdateScheduleChanges,
  validateScheduleUpdate,
} from "back-end/src/services/experimentScheduling";
import { FactTableMap } from "back-end/src/models/FactTableModel";
import {
  assertClusterExperimentMetricsSupported,
  assertValidBucketVersions,
  assertValidReleasedVariationId,
  createMetric,
  getAnalyzedGoalMetrics,
  getExperimentMetricById,
  getScheduledEndMeasurement,
  postExperimentApiPayloadToInterface,
  postMetricApiPayloadIsValid,
  postMetricApiPayloadToMetricInterface,
  putMetricApiPayloadIsValid,
  putMetricApiPayloadToMetricInterface,
  updateExperimentBanditSettings,
  updateExperimentApiPayloadToInterface,
  validateVariationIds,
} from "back-end/src/services/experiments";
import {
  getAnalysisEndDateSettingsError,
  getScheduledAnalysisEndDate,
} from "back-end/src/services/scheduledAnalysisEndDate";

jest.mock("back-end/src/models/TagModel", () => ({ addTags: jest.fn() }));

describe("createMetric", () => {
  it("does not register tags when metric creation is denied", async () => {
    const context = {
      org: { id: "org_metric_create_order" },
      permissions: {
        canCreateMetric: () => false,
        throwPermissionError: () => {
          throw new Error("Permission denied");
        },
      },
    } as unknown as Context;

    await expect(
      createMetric(context, {
        name: "Denied metric",
        tags: ["must-not-persist"],
      }),
    ).rejects.toThrow("Permission denied");

    expect(addTags).not.toHaveBeenCalled();
  });
});

describe("experiments utils", () => {
  describe("validateVariationIds", () => {
    it("resolves variationId aliases while preferring explicit ids", () => {
      const variations = [
        { id: "control", variationId: "ignored", key: "0" },
        { variationId: "treatment", key: "1" },
        { key: "2" },
      ];

      validateVariationIds(variations);

      expect(variations[0].id).toBe("control");
      expect(variations[1].id).toBe("treatment");
      expect(variations[2].id).toMatch(/^var_/);
    });

    it("keeps the stored ids for an update body that omits them", () => {
      const existing = [
        { id: "var_a", key: "0" },
        { id: "var_b", key: "1" },
      ];
      // Reordered, one id given: the omitted one follows its key.
      const reordered = [{ id: "var_b", key: "1" }, { key: "0" }];
      validateVariationIds(reordered, existing);
      expect(reordered.map((v) => v.id)).toEqual(["var_b", "var_a"]);
      // Keys renamed: fall back to position.
      const renamed = [{ key: "a" }, { key: "b" }];
      validateVariationIds(renamed, existing);
      expect(renamed.map((v) => v.id)).toEqual(["var_a", "var_b"]);
      // A different count is a real change; nothing is inherited.
      const grown = [{ key: "0" }, { key: "1" }, { key: "2" }];
      validateVariationIds(grown, existing);
      expect(grown.map((v) => v.id)).not.toContain("var_a");
    });

    it("rejects duplicate resolved variation ids", () => {
      expect(() =>
        validateVariationIds([
          { id: "duplicate", key: "0" },
          { variationId: "duplicate", key: "1" },
        ]),
      ).toThrow("Variation IDs must be unique.");
    });
  });

  describe("postMetricApiPayloadIsValid", () => {
    it("should return a successful result when providing the minimum number of fields", () => {
      const input: z.infer<typeof postMetricValidator.bodySchema> = {
        datasourceId: "ds_abc123",
        sql: {
          identifierTypes: ["user_id"],
          conversionSQL: "select * from foo",
        },
        name: "My Cool Metric",
        type: "count",
      };
      const datasource: Pick<DataSourceInterface, "type"> = {
        type: "mysql",
      };

      const result = postMetricApiPayloadIsValid(input, datasource) as {
        valid: true;
      };

      expect(result.valid).toBe(true);
    });

    it("should return a failed result when multiple query formats provided", () => {
      const datasource: Pick<DataSourceInterface, "type"> = {
        type: "mixpanel",
      };
      const input: z.infer<typeof postMetricValidator.bodySchema> = {
        datasourceId: "ds_abc123",
        sql: {
          identifierTypes: ["user_id"],
          conversionSQL: "select * from foo",
        },
        mixpanel: {
          eventName: "foo",
          eventValue: "foo",
          userAggregation: "select * from foo",
        },
        name: "My Cool Metric",
        type: "count",
      };

      const result = postMetricApiPayloadIsValid(input, datasource) as {
        valid: false;
        error: string;
      };

      expect(result.valid).toBe(false);
      expect(result.error).toEqual(
        "Can only specify one of: sql, sqlBuilder, mixpanel",
      );
    });

    it("should return a failed result if binomial type specified and has userAggregationSQL", () => {
      const datasource: Pick<DataSourceInterface, "type"> = {
        type: "postgres",
      };
      const input: z.infer<typeof postMetricValidator.bodySchema> = {
        datasourceId: "ds_abc123",
        sql: {
          identifierTypes: ["user_id"],
          conversionSQL: "select * from foo",
          userAggregationSQL: "sum(values)",
        },
        name: "My Cool Metric",
        type: "binomial",
      };

      const result = postMetricApiPayloadIsValid(input, datasource) as {
        valid: false;
        error: string;
      };

      expect(result.valid).toBe(false);
      expect(result.error).toEqual(
        "Binomial metrics cannot have userAggregationSQL",
      );
    });

    it("should return a failed result when conversionWindowEnd provided but not conversionWindowStart", () => {
      const datasource: Pick<DataSourceInterface, "type"> = {
        type: "postgres",
      };
      const input: z.infer<typeof postMetricValidator.bodySchema> = {
        datasourceId: "ds_abc123",
        sql: {
          identifierTypes: ["user_id"],
          conversionSQL: "select * from foo",
          userAggregationSQL: "sum(values)",
        },
        behavior: {
          conversionWindowEnd: 1337,
        },
        name: "My Cool Metric",
        type: "count",
      };

      const result = postMetricApiPayloadIsValid(input, datasource) as {
        valid: false;
        error: string;
      };

      expect(result.valid).toBe(false);
      expect(result.error).toEqual(
        "Must specify both `behavior.conversionWindowStart` and `behavior.conversionWindowEnd` or neither",
      );
    });

    it("should return a failed result when conversionWindowEnd less than conversionWindowStart", () => {
      const datasource: Pick<DataSourceInterface, "type"> = {
        type: "postgres",
      };
      const input: z.infer<typeof postMetricValidator.bodySchema> = {
        datasourceId: "ds_abc123",
        sql: {
          identifierTypes: ["user_id"],
          conversionSQL: "select * from foo",
          userAggregationSQL: "sum(values)",
        },
        behavior: {
          conversionWindowStart: 10,
          conversionWindowEnd: 5,
        },
        name: "My Cool Metric",
        type: "count",
      };

      const result = postMetricApiPayloadIsValid(input, datasource) as {
        valid: false;
        error: string;
      };

      expect(result.valid).toBe(false);
      expect(result.error).toEqual(
        "`behavior.conversionWindowEnd` must be greater than `behavior.conversionWindowStart`",
      );
    });

    it("should return a failed result when conversionWindowStart provided but not conversionWindowEnd", () => {
      const datasource: Pick<DataSourceInterface, "type"> = {
        type: "postgres",
      };
      const input: z.infer<typeof postMetricValidator.bodySchema> = {
        datasourceId: "ds_abc123",
        sql: {
          identifierTypes: ["user_id"],
          conversionSQL: "select * from foo",
          userAggregationSQL: "sum(values)",
        },
        behavior: {
          conversionWindowStart: 0,
        },
        name: "My Cool Metric",
        type: "count",
      };

      const result = postMetricApiPayloadIsValid(input, datasource) as {
        valid: false;
        error: string;
      };

      expect(result.valid).toBe(false);
      expect(result.error).toEqual(
        "Must specify both `behavior.conversionWindowStart` and `behavior.conversionWindowEnd` or neither",
      );
    });

    it("should return a failed result when minPercentageChange provided but not maxPercentageChange", () => {
      const datasource: Pick<DataSourceInterface, "type"> = {
        type: "postgres",
      };
      const input: z.infer<typeof postMetricValidator.bodySchema> = {
        datasourceId: "ds_abc123",
        sql: {
          identifierTypes: ["user_id"],
          conversionSQL: "select * from foo",
          userAggregationSQL: "sum(values)",
        },
        behavior: {
          minPercentChange: 0.05,
        },
        name: "My Cool Metric",
        type: "count",
      };

      const result = postMetricApiPayloadIsValid(input, datasource) as {
        valid: false;
        error: string;
      };

      expect(result.valid).toBe(false);
      expect(result.error).toEqual(
        "Must specify both `behavior.maxPercentChange` and `behavior.minPercentChange` or neither",
      );
    });

    it("should return a failed result when maxPercentageChange provided but not minPercentageChange", () => {
      const datasource: Pick<DataSourceInterface, "type"> = {
        type: "postgres",
      };
      const input: z.infer<typeof postMetricValidator.bodySchema> = {
        datasourceId: "ds_abc123",
        sql: {
          identifierTypes: ["user_id"],
          conversionSQL: "select * from foo",
          userAggregationSQL: "sum(values)",
        },
        behavior: {
          maxPercentChange: 0.5,
        },
        name: "My Cool Metric",
        type: "count",
      };

      const result = postMetricApiPayloadIsValid(input, datasource) as {
        valid: false;
        error: string;
      };

      expect(result.valid).toBe(false);
      expect(result.error).toEqual(
        "Must specify both `behavior.maxPercentChange` and `behavior.minPercentChange` or neither",
      );
    });

    it("should return a failed result when maxPercentageChange is not greater than minPercentageChange", () => {
      const datasource: Pick<DataSourceInterface, "type"> = {
        type: "postgres",
      };
      const input: z.infer<typeof postMetricValidator.bodySchema> = {
        datasourceId: "ds_abc123",
        sql: {
          identifierTypes: ["user_id"],
          conversionSQL: "select * from foo",
          userAggregationSQL: "sum(values)",
        },
        behavior: {
          minPercentChange: 0.5,
          maxPercentChange: 0.005,
        },
        name: "My Cool Metric",
        type: "count",
      };

      const result = postMetricApiPayloadIsValid(input, datasource) as {
        valid: false;
        error: string;
      };

      expect(result.valid).toBe(false);
      expect(result.error).toEqual(
        "`behavior.maxPercentChange` must be greater than `behavior.minPercentChange`",
      );
    });

    it("accepts and ignores retired risk thresholds", () => {
      const datasource: Pick<DataSourceInterface, "type"> = {
        type: "postgres",
      };
      const input: z.infer<typeof postMetricValidator.bodySchema> = {
        datasourceId: "ds_abc123",
        sql: {
          identifierTypes: ["user_id"],
          conversionSQL: "select * from foo",
          userAggregationSQL: "sum(values)",
        },
        behavior: {
          riskThresholdSuccess: 0.5,
          riskThresholdDanger: 0.1,
        },
        name: "My Cool Metric",
        type: "count",
      };

      const result = postMetricApiPayloadIsValid(input, datasource) as {
        valid: false;
        error: string;
      };

      expect(result.valid).toBe(true);
    });

    it("should return a failure result if datasource configuration is omitted", () => {
      const datasource: Pick<DataSourceInterface, "type"> = {
        type: "postgres",
      };
      const input: z.infer<typeof postMetricValidator.bodySchema> = {
        datasourceId: "ds_abc123",
        name: "My Cool Metric",
        type: "count",
      };

      const result = postMetricApiPayloadIsValid(input, datasource) as {
        valid: false;
        error: string;
      };

      expect(result.valid).toBe(false);
      expect(result.error).toBe(
        "Can only specify one of: sql, sqlBuilder, mixpanel",
      );
    });
  });

  describe("putMetricApiPayloadIsValid", () => {
    it("should return a successful result when providing the minimum number of fields", () => {
      const input: z.infer<typeof putMetricValidator.bodySchema> = {
        sql: {
          identifierTypes: ["user_id"],
          conversionSQL: "select * from foo",
        },
        name: "My Cool Metric",
        type: "count",
      };
      const result = putMetricApiPayloadIsValid(input) as {
        valid: true;
      };

      expect(result.valid).toBe(true);
    });

    it("should return a failed result when multiple query formats provided", () => {
      const input: z.infer<typeof putMetricValidator.bodySchema> = {
        sql: {
          identifierTypes: ["user_id"],
          conversionSQL: "select * from foo",
        },
        mixpanel: {
          eventName: "foo",
          eventValue: "foo",
          userAggregation: "select * from foo",
        },
        name: "My Cool Metric",
        type: "count",
      };

      const result = putMetricApiPayloadIsValid(input) as {
        valid: false;
        error: string;
      };

      expect(result.valid).toBe(false);
      expect(result.error).toEqual(
        "Can only specify one of: sql, sqlBuilder, mixpanel",
      );
    });

    it("should return a failed result if binomial type specified and has userAggregationSQL", () => {
      const input: z.infer<typeof putMetricValidator.bodySchema> = {
        sql: {
          identifierTypes: ["user_id"],
          conversionSQL: "select * from foo",
          userAggregationSQL: "sum(values)",
        },
        name: "My Cool Metric",
        type: "binomial",
      };

      const result = putMetricApiPayloadIsValid(input) as {
        valid: false;
        error: string;
      };

      expect(result.valid).toBe(false);
      expect(result.error).toEqual(
        "Binomial metrics cannot have userAggregationSQL",
      );
    });

    it("should return a failed result when conversionWindowEnd provided but not conversionWindowStart", () => {
      const input: z.infer<typeof putMetricValidator.bodySchema> = {
        sql: {
          identifierTypes: ["user_id"],
          conversionSQL: "select * from foo",
          userAggregationSQL: "sum(values)",
        },
        behavior: {
          conversionWindowEnd: 1337,
        },
        name: "My Cool Metric",
        type: "count",
      };

      const result = putMetricApiPayloadIsValid(input) as {
        valid: false;
        error: string;
      };

      expect(result.valid).toBe(false);
      expect(result.error).toEqual(
        "Must specify both `behavior.conversionWindowStart` and `behavior.conversionWindowEnd` or neither",
      );
    });

    it("should return a failed result when conversionWindowEnd less than conversionWindowStart", () => {
      const input: z.infer<typeof putMetricValidator.bodySchema> = {
        sql: {
          identifierTypes: ["user_id"],
          conversionSQL: "select * from foo",
          userAggregationSQL: "sum(values)",
        },
        behavior: {
          conversionWindowStart: 10,
          conversionWindowEnd: 5,
        },
        name: "My Cool Metric",
        type: "count",
      };

      const result = putMetricApiPayloadIsValid(input) as {
        valid: false;
        error: string;
      };

      expect(result.valid).toBe(false);
      expect(result.error).toEqual(
        "`behavior.conversionWindowEnd` must be greater than `behavior.conversionWindowStart`",
      );
    });

    it("should return a failed result when conversionWindowStart provided but not conversionWindowEnd", () => {
      const input: z.infer<typeof putMetricValidator.bodySchema> = {
        sql: {
          identifierTypes: ["user_id"],
          conversionSQL: "select * from foo",
          userAggregationSQL: "sum(values)",
        },
        behavior: {
          conversionWindowStart: 0,
        },
        name: "My Cool Metric",
        type: "count",
      };

      const result = putMetricApiPayloadIsValid(input) as {
        valid: false;
        error: string;
      };

      expect(result.valid).toBe(false);
      expect(result.error).toEqual(
        "Must specify both `behavior.conversionWindowStart` and `behavior.conversionWindowEnd` or neither",
      );
    });

    it("should return a failed result when minPercentageChange provided but not maxPercentageChange", () => {
      const input: z.infer<typeof putMetricValidator.bodySchema> = {
        sql: {
          identifierTypes: ["user_id"],
          conversionSQL: "select * from foo",
          userAggregationSQL: "sum(values)",
        },
        behavior: {
          minPercentChange: 0.05,
        },
        name: "My Cool Metric",
        type: "count",
      };

      const result = putMetricApiPayloadIsValid(input) as {
        valid: false;
        error: string;
      };

      expect(result.valid).toBe(false);
      expect(result.error).toEqual(
        "Must specify both `behavior.maxPercentChange` and `behavior.minPercentChange` or neither",
      );
    });

    it("should return a failed result when maxPercentageChange provided but not minPercentageChange", () => {
      const input: z.infer<typeof putMetricValidator.bodySchema> = {
        sql: {
          identifierTypes: ["user_id"],
          conversionSQL: "select * from foo",
          userAggregationSQL: "sum(values)",
        },
        behavior: {
          maxPercentChange: 0.5,
        },
        name: "My Cool Metric",
        type: "count",
      };

      const result = putMetricApiPayloadIsValid(input) as {
        valid: false;
        error: string;
      };

      expect(result.valid).toBe(false);
      expect(result.error).toEqual(
        "Must specify both `behavior.maxPercentChange` and `behavior.minPercentChange` or neither",
      );
    });

    it("should return a failed result when maxPercentageChange is not greater than minPercentageChange", () => {
      const input: z.infer<typeof putMetricValidator.bodySchema> = {
        sql: {
          identifierTypes: ["user_id"],
          conversionSQL: "select * from foo",
          userAggregationSQL: "sum(values)",
        },
        behavior: {
          minPercentChange: 0.5,
          maxPercentChange: 0.005,
        },
        name: "My Cool Metric",
        type: "count",
      };

      const result = putMetricApiPayloadIsValid(input) as {
        valid: false;
        error: string;
      };

      expect(result.valid).toBe(false);
      expect(result.error).toEqual(
        "`behavior.maxPercentChange` must be greater than `behavior.minPercentChange`",
      );
    });

    it("accepts and ignores retired risk thresholds", () => {
      const input: z.infer<typeof putMetricValidator.bodySchema> = {
        sql: {
          identifierTypes: ["user_id"],
          conversionSQL: "select * from foo",
          userAggregationSQL: "sum(values)",
        },
        behavior: {
          riskThresholdSuccess: 0.5,
          riskThresholdDanger: 0.1,
        },
        name: "My Cool Metric",
        type: "count",
      };

      const result = putMetricApiPayloadIsValid(input) as {
        valid: false;
        error: string;
      };

      expect(result.valid).toBe(true);
    });

    it("should return a successful result if no datasource is provided", () => {
      const input: z.infer<typeof putMetricValidator.bodySchema> = {
        name: "My Updated Metric",
        type: "count",
      };

      const result = putMetricApiPayloadIsValid(input) as {
        valid: false;
        error: string;
      };

      expect(result.valid).toBe(true);
    });
  });

  describe("postMetricApiPayloadToMetricInterface", () => {
    describe("SQL datasource", () => {
      const datasource: Pick<DataSourceInterface, "type"> = {
        type: "postgres",
      };
      const organization: OrganizationInterface = {
        id: "org_abc123",
        url: "",
        dateCreated: new Date(),
        name: "Acme Donuts",
        ownerEmail: "acme@acme-donuts.net",
        members: [],
        invites: [],
      };

      it("with minimum payload, should create a MetricInterface from a postMetric payload", () => {
        const input: z.infer<typeof postMetricValidator.bodySchema> = {
          datasourceId: "ds_abc123",
          sql: {
            identifierTypes: ["user_id"],
            conversionSQL: "select * from foo",
            userAggregationSQL: "sum(values)",
          },
          name: "My Cool Metric",
          type: "binomial",
        };

        const result = postMetricApiPayloadToMetricInterface(
          input,
          organization,
          datasource,
        );

        expect(result.aggregation).toEqual("sum(values)");
        expect(result.conditions).toEqual([]);
        expect(result.datasource).toEqual("ds_abc123");
        expect(result.denominator).toBe(undefined);
        expect(result.description).toEqual("");
        expect(result.ignoreNulls).toEqual(false);
        expect(result.inverse).toEqual(false);
        expect(result.name).toEqual("My Cool Metric");
        expect(result.organization).toEqual("org_abc123");
        expect(result.owner).toEqual("");
        expect(result.projects).toEqual([]);
        expect(result.tags).toEqual([]);
        expect(result.queries).toEqual([]);
        expect(result.queryFormat).toEqual("sql");
        expect(result.runStarted).toEqual(null);
        expect(result.sql).toEqual("select * from foo");
        expect(result.type).toEqual("binomial");
        expect(result.userIdTypes).toEqual(["user_id"]);
      });

      it("with a full payload, should create a MetricInterface from a postMetric payload", () => {
        const input: z.infer<typeof postMetricValidator.bodySchema> = {
          datasourceId: "ds_abc123",
          tags: ["checkout"],
          projects: ["proj_abc987"],
          sqlBuilder: {
            tableName: "users",
            timestampColumnName: "created_at",
            valueColumnName: "signed_up",
            conditions: [
              {
                value: "true",
                operator: "=",
                column: "signed_up",
              },
            ],
            identifierTypeColumns: [
              {
                columnName: "id",
                identifierType: "string",
              },
            ],
          },
          behavior: {
            goal: "decrease",
            windowSettings: {
              type: "lookback",
              windowUnit: "days",
              windowValue: 33,
              delayValue: 5,
              delayUnit: "hours",
            },
            riskThresholdSuccess: 5,
            riskThresholdDanger: 0.5,
            minPercentChange: 1,
            maxPercentChange: 50,
            minSampleSize: 200,
          },
          name: "My Cool Metric",
          description: "This is a metric with lots of fields",
          type: "count",
        };

        const result = postMetricApiPayloadToMetricInterface(
          input,
          organization,
          datasource,
        );

        expect(result.aggregation).toEqual(undefined);
        expect(result.conditions).toEqual([
          {
            column: "signed_up",
            operator: "=",
            value: "true",
          },
        ]);
        expect(result.datasource).toEqual("ds_abc123");
        expect(result.denominator).toBe(undefined);
        expect(result.description).toEqual(
          "This is a metric with lots of fields",
        );
        expect(result.ignoreNulls).toEqual(false);
        expect(result.inverse).toEqual(true);
        expect(result.name).toEqual("My Cool Metric");
        expect(result.organization).toEqual("org_abc123");
        expect(result.owner).toEqual("");
        expect(result.queries).toEqual([]);
        expect(result.queryFormat).toEqual("builder");
        expect(result.runStarted).toEqual(null);
        expect(result.sql).toEqual(undefined);
        expect(result.type).toEqual("count");
        expect(result.userIdTypes).toEqual(undefined);
        // More fields
        expect(result.projects).toEqual(["proj_abc987"]);
        expect(result.tags).toEqual(["checkout"]);
        expect(result).not.toHaveProperty("winRisk");
        expect(result).not.toHaveProperty("loseRisk");
        expect(result.minPercentChange).toEqual(1);
        expect(result.maxPercentChange).toEqual(50);
        expect(result.minSampleSize).toEqual(200);
        expect(result.cappingSettings.type).toEqual("");
        expect(result.cappingSettings.value).toEqual(0);
        expect(result.windowSettings.type).toEqual("lookback");
        expect(result.windowSettings.windowValue).toEqual(33);
        expect(result.windowSettings.windowUnit).toEqual("days");
        expect(result.windowSettings.delayValue).toEqual(5);
        expect(result.windowSettings.delayUnit).toEqual("hours");
        expect(result.column).toEqual("signed_up");
      });

      it("should handle deprecated fields when building a MetricInterface from a postMetric payload", () => {
        const input: z.infer<typeof postMetricValidator.bodySchema> = {
          datasourceId: "ds_abc123",
          tags: ["checkout"],
          projects: ["proj_abc987"],
          sqlBuilder: {
            tableName: "users",
            timestampColumnName: "created_at",
            valueColumnName: "signed_up",
            conditions: [
              {
                value: "true",
                operator: "=",
                column: "signed_up",
              },
            ],
            identifierTypeColumns: [
              {
                columnName: "id",
                identifierType: "string",
              },
            ],
          },
          behavior: {
            goal: "decrease",
            conversionWindowStart: 10,
            conversionWindowEnd: 50,
            cap: 1337,
            minPercentChange: 1,
            maxPercentChange: 50,
            minSampleSize: 200,
          },
          name: "My Cool Metric",
          description: "This is a metric with lots of fields",
          type: "count",
        };

        const result = postMetricApiPayloadToMetricInterface(
          input,
          organization,
          datasource,
        );

        expect(result.cappingSettings.type).toEqual("absolute");
        expect(result.cappingSettings.value).toEqual(1337);
        expect(result.windowSettings.type).toEqual("conversion");
        expect(result.windowSettings.windowValue).toEqual(40);
        expect(result.windowSettings.windowUnit).toEqual("hours");
        expect(result.windowSettings.delayValue).toEqual(10);
        expect(result.windowSettings.delayUnit).toEqual("hours");
      });
      it("upgrades delayHours", () => {
        const input: z.infer<typeof postMetricValidator.bodySchema> = {
          datasourceId: "ds_abc123",
          tags: ["checkout"],
          projects: ["proj_abc987"],
          sqlBuilder: {
            tableName: "users",
            timestampColumnName: "created_at",
            valueColumnName: "signed_up",
            conditions: [
              {
                value: "true",
                operator: "=",
                column: "signed_up",
              },
            ],
            identifierTypeColumns: [
              {
                columnName: "id",
                identifierType: "string",
              },
            ],
          },
          behavior: {
            goal: "decrease",
            windowSettings: {
              type: "lookback",
              windowUnit: "days",
              windowValue: 33,
              delayHours: 5,
            },
            minPercentChange: 1,
            maxPercentChange: 50,
            minSampleSize: 200,
          },
          name: "My Cool Metric",
          description: "This is a metric with lots of fields",
          type: "count",
        };

        const result = postMetricApiPayloadToMetricInterface(
          input,
          organization,
          datasource,
        );

        expect(result.windowSettings.delayValue).toEqual(5);
        expect(result.windowSettings.delayUnit).toEqual("hours");
      });
      it("ignores delayHours if delayValue also set", () => {
        const input: z.infer<typeof postMetricValidator.bodySchema> = {
          datasourceId: "ds_abc123",
          tags: ["checkout"],
          projects: ["proj_abc987"],
          sqlBuilder: {
            tableName: "users",
            timestampColumnName: "created_at",
            valueColumnName: "signed_up",
            conditions: [
              {
                value: "true",
                operator: "=",
                column: "signed_up",
              },
            ],
            identifierTypeColumns: [
              {
                columnName: "id",
                identifierType: "string",
              },
            ],
          },
          behavior: {
            goal: "decrease",
            windowSettings: {
              type: "lookback",
              windowUnit: "days",
              windowValue: 33,
              delayHours: 5,
              delayValue: 10,
            },
            minPercentChange: 1,
            maxPercentChange: 50,
            minSampleSize: 200,
          },
          name: "My Cool Metric",
          description: "This is a metric with lots of fields",
          type: "count",
        };

        const result = postMetricApiPayloadToMetricInterface(
          input,
          organization,
          datasource,
        );

        expect(result.windowSettings.delayValue).toEqual(10);
        expect(result.windowSettings.delayUnit).toEqual("hours");
      });
    });
  });

  describe("mixpanel datasource", () => {
    const datasource: Pick<DataSourceInterface, "type"> = {
      type: "mixpanel",
    };
    const organization: OrganizationInterface = {
      id: "org_abc123",
      url: "",
      dateCreated: new Date(),
      name: "Acme Donuts",
      ownerEmail: "acme@acme-donuts.net",
      members: [],
      invites: [],
    };

    it("with minimum payload, should create a MetricInterface from a postMetric payload", () => {
      const input: z.infer<typeof postMetricValidator.bodySchema> = {
        datasourceId: "ds_abc123",
        mixpanel: {
          eventName: "viewed_signup",
          eventValue: "did_view",
          userAggregation: "sum(values)",
          conditions: [],
        },
        name: "My Cool Metric",
        type: "count",
      };

      const result = postMetricApiPayloadToMetricInterface(
        input,
        organization,
        datasource,
      );

      expect(result.aggregation).toEqual("sum(values)");
      expect(result.conditions).toEqual([]);
      expect(result.datasource).toEqual("ds_abc123");
      expect(result.denominator).toBe(undefined);
      expect(result.description).toEqual("");
      expect(result.ignoreNulls).toEqual(false);
      expect(result.inverse).toEqual(false);
      expect(result.name).toEqual("My Cool Metric");
      expect(result.organization).toEqual("org_abc123");
      expect(result.owner).toEqual("");
      expect(result.projects).toEqual([]);
      expect(result.tags).toEqual([]);
      expect(result.queries).toEqual([]);
      expect(result.queryFormat).toEqual(undefined);
      expect(result.runStarted).toEqual(null);
      expect(result.sql).toEqual(undefined);
      expect(result.type).toEqual("count");
      expect(result.userIdTypes).toEqual(undefined);
    });
  });
});

describe("putMetricApiPayloadToMetricInterface", () => {
  describe("SQL datasource", () => {
    it("with minimum payload, should create a MetricInterface from a putMetric payload", () => {
      const input: z.infer<typeof putMetricValidator.bodySchema> = {
        sql: {
          identifierTypes: ["user_id"],
          conversionSQL: "select * from foo",
          userAggregationSQL: "sum(values)",
        },
        name: "My Updated Metric",
        type: "binomial",
      };

      const result = putMetricApiPayloadToMetricInterface(input);

      expect(result.aggregation).toEqual("sum(values)");
      expect(result.conditions).toBe(undefined);
      expect(result.datasource).toBe(undefined);
      expect(result.denominator).toBe(undefined);
      expect(result.description).toBe(undefined);
      expect(result.ignoreNulls).toBe(undefined);
      expect(result.inverse).toBe(undefined);
      expect(result.name).toEqual("My Updated Metric");
      expect(result.organization).toBe(undefined);
      expect(result.owner).toBe(undefined);
      expect(result.projects).toBe(undefined);
      expect(result.tags).toBe(undefined);
      expect(result.queries).toBe(undefined);
      expect(result.queryFormat).toEqual("sql");
      expect(result.runStarted).toBe(undefined);
      expect(result.sql).toEqual("select * from foo");
      expect(result.type).toEqual("binomial");
      expect(result.userIdTypes).toEqual(["user_id"]);
    });

    it("with a full payload, should create a MetricInterface from a putMetric payload", () => {
      const input: z.infer<typeof putMetricValidator.bodySchema> = {
        tags: ["checkout"],
        projects: ["proj_abc987"],
        sqlBuilder: {
          tableName: "users",
          timestampColumnName: "created_at",
          valueColumnName: "signed_up",
          conditions: [
            {
              value: "true",
              operator: "=",
              column: "signed_up",
            },
          ],
          identifierTypeColumns: [
            {
              columnName: "id",
              identifierType: "string",
            },
          ],
        },
        behavior: {
          goal: "decrease",
          conversionWindowStart: 10,
          conversionWindowEnd: 50,
          capping: "absolute",
          capValue: 1337,
          riskThresholdSuccess: 5,
          riskThresholdDanger: 0.5,
          minPercentChange: 1,
          maxPercentChange: 50,
          minSampleSize: 200,
        },
        name: "My Updated Metric",
        description: "This is a metric with lots of fields",
        type: "count",
      };

      const result = putMetricApiPayloadToMetricInterface(input);

      expect(result.aggregation).toEqual(undefined);
      expect(result.conditions).toEqual([
        {
          column: "signed_up",
          operator: "=",
          value: "true",
        },
      ]);
      expect(result.datasource).toBe(undefined);
      expect(result.denominator).toBe(undefined);
      expect(result.description).toEqual(
        "This is a metric with lots of fields",
      );
      expect(result.ignoreNulls).toBe(undefined);
      expect(result.inverse).toEqual(true);
      expect(result.name).toEqual("My Updated Metric");
      expect(result.organization).toBe(undefined);
      expect(result.owner).toBe(undefined);
      expect(result.queries).toBe(undefined);
      expect(result.queryFormat).toEqual("builder");
      expect(result.runStarted).toBe(undefined);
      expect(result.sql).toEqual(undefined);
      expect(result.type).toEqual("count");
      expect(result.userIdTypes).toEqual(undefined);
      // More fields
      expect(result.projects).toEqual(["proj_abc987"]);
      expect(result.tags).toEqual(["checkout"]);
      expect(result).not.toHaveProperty("winRisk");
      expect(result).not.toHaveProperty("loseRisk");
      expect(result.minPercentChange).toEqual(1);
      expect(result.maxPercentChange).toEqual(50);
      expect(result.minSampleSize).toEqual(200);
      expect(result.cappingSettings?.type).toEqual("absolute");
      expect(result.cappingSettings?.value).toEqual(1337);
      expect(result.windowSettings?.windowValue).toEqual(40);
      expect(result.windowSettings?.windowUnit).toEqual("hours");
      expect(result.windowSettings?.delayValue).toEqual(10);
      expect(result.windowSettings?.delayUnit).toEqual("hours");
      expect(result.column).toEqual("signed_up");
    });
  });

  describe("mixpanel datasource", () => {
    it("with minimum payload, should create a MetricInterface from a putMetric payload", () => {
      const input: z.infer<typeof putMetricValidator.bodySchema> = {
        mixpanel: {
          eventName: "viewed_signup",
          eventValue: "did_view",
          userAggregation: "sum(values)",
          conditions: [],
        },
        name: "My Cool Metric",
        type: "count",
      };

      const result = putMetricApiPayloadToMetricInterface(input);

      expect(result.aggregation).toEqual("sum(values)");
      expect(result.conditions).toEqual([]);
      expect(result.datasource).toBe(undefined);
      expect(result.denominator).toBe(undefined);
      expect(result.description).toBe(undefined);
      expect(result.ignoreNulls).toBe(undefined);
      expect(result.inverse).toBe(undefined);
      expect(result.name).toEqual("My Cool Metric");
      expect(result.organization).toBe(undefined);
      expect(result.owner).toBe(undefined);
      expect(result.projects).toBe(undefined);
      expect(result.tags).toBe(undefined);
      expect(result.queries).toBe(undefined);
      expect(result.queryFormat).toBe(undefined);
      expect(result.runStarted).toBe(undefined);
      expect(result.sql).toBe(undefined);
      expect(result.type).toEqual("count");
      expect(result.userIdTypes).toEqual(undefined);
    });
  });

  describe("no specified datasource", () => {
    it("with minimum payload, should create a MetricInterface from a putMetric payload", () => {
      const input: z.infer<typeof putMetricValidator.bodySchema> = {
        name: "My Cool Metric",
        type: "count",
      };

      const result = putMetricApiPayloadToMetricInterface(input);

      expect(result.aggregation).toBe(undefined);
      expect(result.conditions).toBe(undefined);
      expect(result.datasource).toBe(undefined);
      expect(result.denominator).toBe(undefined);
      expect(result.description).toBe(undefined);
      expect(result.ignoreNulls).toBe(undefined);
      expect(result.inverse).toBe(undefined);
      expect(result.name).toEqual("My Cool Metric");
      expect(result.organization).toBe(undefined);
      expect(result.owner).toBe(undefined);
      expect(result.projects).toBe(undefined);
      expect(result.tags).toBe(undefined);
      expect(result.queries).toBe(undefined);
      expect(result.queryFormat).toBe(undefined);
      expect(result.runStarted).toBe(undefined);
      expect(result.sql).toBe(undefined);
      expect(result.type).toEqual("count");
      expect(result.userIdTypes).toEqual(undefined);
    });
  });

  describe("updateExperimentApiPayloadToInterface", () => {
    const organization = {
      id: "org_123",
      settings: {},
    } as unknown as OrganizationInterface;

    function makeExperiment(): ExperimentInterface {
      return {
        id: "exp_123",
        organization: "org_123",
        trackingKey: "exp_123",
        name: "Test Experiment",
        type: "standard",
        project: "proj_1",
        hypothesis: "",
        description: "",
        tags: [],
        owner: "",
        dateCreated: new Date("2026-01-01T00:00:00.000Z"),
        dateUpdated: new Date("2026-01-01T00:00:00.000Z"),
        archived: false,
        status: "running",
        autoSnapshots: false,
        hashAttribute: "id",
        hashVersion: 2,
        disableStickyBucketing: false,
        variations: [
          {
            id: "v0",
            key: "control",
            name: "Control",
            description: "",
            screenshots: [],
          },
          {
            id: "v1",
            key: "treatment",
            name: "Treatment",
            description: "",
            screenshots: [],
          },
        ],
        phases: [
          {
            name: "Main",
            dateStarted: new Date("2026-01-01T00:00:00.000Z"),
            dateEnded: undefined,
            reason: "",
            seed: "seed_123",
            coverage: 1,
            variationWeights: [0.5, 0.5],
            condition: "{}",
            savedGroups: [],
            prerequisites: [],
            namespace: {
              enabled: false,
              name: "",
              range: [0, 1],
            },
            variations: [
              { id: "v1", status: "stopped" },
              { id: "v0", status: "active" },
            ],
          },
        ],
        goalMetrics: [],
        secondaryMetrics: [],
        guardrailMetrics: [],
        regressionAdjustmentEnabled: false,
        sequentialTestingEnabled: false,
        shareLevel: "organization",
        linkedFeatures: [],
        hasVisualChangesets: false,
        hasURLRedirects: false,
      } as unknown as ExperimentInterface;
    }

    it.each([
      { payload: { precomputedUnitDimensionIds: ["dim_a"] }, expected: true },
      {
        payload: {
          precomputedUnitDimensionIds: ["dim_a"],
          overridePrecomputedUnitDimensions: false,
        },
        expected: false,
      },
      { payload: { overridePrecomputedUnitDimensions: true }, expected: true },
      { payload: { precomputedUnitDimensionIds: [] }, expected: undefined },
      { payload: {}, expected: undefined },
    ])(
      "overrides the data source's unit dimensions when sent a list of its own: %o",
      ({ payload, expected }) => {
        expect(
          updateExperimentApiPayloadToInterface(
            payload,
            makeExperiment(),
            new Map(),
            organization,
          ).overridePrecomputedUnitDimensions,
        ).toBe(expected);
      },
    );

    it("does not overwrite phase variations on phases-only updates", () => {
      const experiment = makeExperiment();
      const changes = updateExperimentApiPayloadToInterface(
        {
          phases: [
            {
              name: "Main",
              dateStarted: "2026-02-01T00:00:00.000Z",
              variations: [{ id: "v0" }, { id: "v1" }],
            },
          ],
        },
        experiment,
        new Map(),
        organization,
      );

      expect(changes.variations).toBe(undefined);
      expect(changes.phases?.[0].variations).toEqual([
        { id: "v1", status: "stopped" },
        { id: "v0", status: "active" },
      ]);
    });

    it("synchronizes existing phases when only top-level variations are updated", () => {
      const experiment = makeExperiment();
      const changes = updateExperimentApiPayloadToInterface(
        {
          variations: [
            { id: "v0", key: "control", name: "Control" },
            { id: "v1", key: "treatment", name: "Treatment" },
            { id: "v2", key: "new", name: "New" },
          ],
        },
        experiment,
        new Map(),
        organization,
      );

      expect(changes.phases?.[0].variations).toEqual([
        { id: "v0", status: "active" },
        { id: "v1", status: "active" },
        { id: "v2", status: "active" },
      ]);
    });

    it("uses top-level variation order and preserves phase statuses by id in mixed updates", () => {
      const experiment = makeExperiment();
      const changes = updateExperimentApiPayloadToInterface(
        {
          variations: [
            { id: "v1", key: "treatment", name: "Treatment" },
            { id: "v0", key: "control", name: "Control" },
          ],
          phases: [
            {
              name: "Main",
              dateStarted: "2026-02-01T00:00:00.000Z",
              variations: [{ id: "v0" }, { id: "v1" }],
            },
          ],
        },
        experiment,
        new Map(),
        organization,
      );

      expect(changes.phases?.[0].variations).toEqual([
        { id: "v1", status: "active" },
        { id: "v0", status: "active" },
      ]);
    });

    it("does not overwrite phase variations when top-level variations are not provided", () => {
      const experiment = makeExperiment();
      const changes = updateExperimentApiPayloadToInterface(
        {
          phases: [
            {
              name: "Main",
              dateStarted: "2026-02-01T00:00:00.000Z",
            },
          ],
        },
        experiment,
        new Map(),
        organization,
      );

      expect(changes.phases?.[0].variations).toEqual([
        { id: "v1", status: "stopped" },
        { id: "v0", status: "active" },
      ]);
    });

    it("clears the segment when segmentId is an empty string", () => {
      const experiment = { ...makeExperiment(), segment: "seg_1" };
      const changes = updateExperimentApiPayloadToInterface(
        { segmentId: "" },
        experiment,
        new Map(),
        organization,
      );

      expect(changes.segment).toBe("");
    });

    it("leaves the segment untouched when segmentId is omitted", () => {
      const experiment = { ...makeExperiment(), segment: "seg_1" };
      const changes = updateExperimentApiPayloadToInterface(
        { name: "Renamed" },
        experiment,
        new Map(),
        organization,
      );

      expect(changes.segment).toBe(undefined);
      expect("segment" in changes).toBe(false);
    });

    it("clears the activation metric when activationMetric is an empty string", () => {
      const experiment = { ...makeExperiment(), activationMetric: "met_1" };
      const changes = updateExperimentApiPayloadToInterface(
        { activationMetric: "" },
        experiment,
        new Map(),
        organization,
      );

      expect(changes.activationMetric).toBe("");
    });

    it("leaves the activation metric untouched when it is omitted", () => {
      const experiment = { ...makeExperiment(), activationMetric: "met_1" };
      const changes = updateExperimentApiPayloadToInterface(
        { name: "Renamed" },
        experiment,
        new Map(),
        organization,
      );

      expect("activationMetric" in changes).toBe(false);
    });
  });

  describe("experiment API payload mappers", () => {
    const org = { id: "org_test" } as OrganizationInterface;
    const datasource = {
      id: "ds_test",
      settings: { queries: { exposure: [{ id: "exp_query_1" }] } },
    } as DataSourceInterface;

    it("postExperimentApiPayloadToInterface maps metricOverrides and decisionFrameworkSettings", () => {
      const payload: z.infer<typeof postExperimentValidator.bodySchema> = {
        trackingKey: "track_b",
        name: "Experiment B",
        assignmentQueryId: "exp_query_1",
        variations: [
          { key: "0", name: "Control" },
          { key: "1", name: "Treatment" },
        ],
        metricOverrides: [
          {
            id: "met_1",
            delayHours: 12,
          },
        ],
        decisionFrameworkSettings: {
          decisionCriteriaId: "crit_1",
          decisionFrameworkMetricOverrides: [{ id: "met_1", targetMDE: 0.1 }],
        },
        postStratificationEnabled: false,
      };

      const out = postExperimentApiPayloadToInterface(payload, org, datasource);
      expect(out.metricOverrides).toEqual([{ id: "met_1", delayHours: 12 }]);
      expect(out.decisionFrameworkSettings).toEqual({
        decisionCriteriaId: "crit_1",
        decisionFrameworkMetricOverrides: [{ id: "met_1", targetMDE: 0.1 }],
      });
      expect(out.postStratificationEnabled).toBe(false);
    });

    it("postExperimentApiPayloadToInterface preserves variation ids and traffic splits", () => {
      const payload: z.infer<typeof postExperimentValidator.bodySchema> = {
        trackingKey: "track_ids",
        name: "Experiment with custom variation ids",
        assignmentQueryId: "exp_query_1",
        variations: [
          { id: "control", key: "0", name: "Control" },
          { variationId: "treatment", key: "1", name: "Treatment" },
        ],
        phases: [
          {
            name: "Main",
            dateStarted: "2026-07-23T00:00:00.000Z",
            trafficSplit: [
              { variationId: "treatment", weight: 0.25 },
              { variationId: "control", weight: 0.75 },
            ],
          },
        ],
      };

      const out = postExperimentApiPayloadToInterface(payload, org, datasource);

      expect(out.variations.map((variation) => variation.id)).toEqual([
        "control",
        "treatment",
      ]);
      expect(out.phases[0].variations).toEqual([
        { id: "control", status: "active" },
        { id: "treatment", status: "active" },
      ]);
      expect(out.phases[0].variationWeights).toEqual([0.75, 0.25]);
    });

    it("updateExperimentApiPayloadToInterface sets exposureQueryId from assignmentQueryId", () => {
      const experiment = {
        status: "draft",
        type: "standard",
        exposureQueryId: "old_query",
      } as unknown as ExperimentInterface;

      const payload: z.infer<typeof updateExperimentValidator.bodySchema> = {
        assignmentQueryId: "new_query",
      };

      const changes = updateExperimentApiPayloadToInterface(
        payload,
        experiment,
        new Map(),
        org,
      );
      expect(changes.exposureQueryId).toBe("new_query");
      expect(
        (changes as { assignmentQueryId?: string }).assignmentQueryId,
      ).toBe(undefined);
    });
  });
});

describe("normalizeStatusUpdateScheduleChanges", () => {
  function makeExperiment(
    overrides: Partial<ExperimentInterface> = {},
  ): ExperimentInterface {
    return {
      id: "exp_123",
      organization: "org_123",
      trackingKey: "exp_123",
      name: "Test",
      type: "standard",
      status: "draft",
      owner: "",
      tags: [],
      dateCreated: new Date(),
      dateUpdated: new Date(),
      archived: false,
      autoSnapshots: false,
      hashAttribute: "id",
      hashVersion: 2,
      disableStickyBucketing: false,
      variations: [],
      phases: [],
      goalMetrics: [],
      secondaryMetrics: [],
      guardrailMetrics: [],
      regressionAdjustmentEnabled: false,
      sequentialTestingEnabled: false,
      shareLevel: "organization",
      linkedFeatures: [],
      hasVisualChangesets: false,
      hasURLRedirects: false,
      nextScheduledStatusUpdate: null,
      statusUpdateSchedule: null,
      ...overrides,
    } as unknown as ExperimentInterface;
  }

  it("null clears both schedule and staged start", () => {
    const experiment = makeExperiment({
      statusUpdateSchedule: { startAt: new Date("2099-01-01") },
      nextScheduledStatusUpdate: {
        type: "start",
        date: new Date("2099-01-01"),
      },
    });
    const changes: Partial<ExperimentInterface> = {
      statusUpdateSchedule: null,
    };

    normalizeStatusUpdateScheduleChanges(experiment, changes);

    expect(changes.statusUpdateSchedule).toBeNull();
    expect(changes.nextScheduledStatusUpdate).toBeNull();
  });

  it("valid future startAt sets schedule and clears any staged start", () => {
    const future = new Date("2099-06-01T12:00:00Z");
    const experiment = makeExperiment({
      nextScheduledStatusUpdate: {
        type: "start",
        date: new Date("2099-01-01"),
      },
    });
    const changes: Partial<ExperimentInterface> = {
      statusUpdateSchedule: { startAt: future },
    };

    normalizeStatusUpdateScheduleChanges(experiment, changes);

    expect((changes.statusUpdateSchedule as { startAt: Date }).startAt).toEqual(
      future,
    );
    expect(changes.nextScheduledStatusUpdate).toBeNull();
  });

  it("leaves an armed start armed when the schedule is echoed back", () => {
    const startAt = new Date("2099-06-01T12:00:00Z");
    const experiment = makeExperiment({
      statusUpdateSchedule: { startAt },
      nextScheduledStatusUpdate: { type: "start", date: startAt },
    });
    // As a REST GET returns it.
    const changes = {
      statusUpdateSchedule: { startAt: startAt.toISOString() },
    } as unknown as Partial<ExperimentInterface>;

    normalizeStatusUpdateScheduleChanges(experiment, changes);

    expect(changes).toEqual({});
  });

  it("object with no startAt clears both schedule and staged start", () => {
    const experiment = makeExperiment({
      statusUpdateSchedule: { startAt: new Date("2099-01-01") },
      nextScheduledStatusUpdate: {
        type: "start",
        date: new Date("2099-01-01"),
      },
    });
    const changes: Partial<ExperimentInterface> = {
      statusUpdateSchedule: {} as { startAt: Date },
    };

    normalizeStatusUpdateScheduleChanges(experiment, changes);

    expect(changes.statusUpdateSchedule).toBeNull();
    expect(changes.nextScheduledStatusUpdate).toBeNull();
  });

  it("status moving out of draft clears a pending staged start when no schedule key is present", () => {
    const experiment = makeExperiment({
      status: "draft",
      nextScheduledStatusUpdate: {
        type: "start",
        date: new Date("2099-01-01"),
      },
    });
    const changes: Partial<ExperimentInterface> = { status: "running" };

    normalizeStatusUpdateScheduleChanges(experiment, changes);

    expect(changes.nextScheduledStatusUpdate).toBeNull();
  });

  it("status staying draft does not clear a pending staged start", () => {
    const experiment = makeExperiment({
      status: "draft",
      nextScheduledStatusUpdate: {
        type: "start",
        date: new Date("2099-01-01"),
      },
    });
    const changes: Partial<ExperimentInterface> = { status: "draft" };

    normalizeStatusUpdateScheduleChanges(experiment, changes);

    expect(changes.nextScheduledStatusUpdate).toBeUndefined();
  });

  it("no schedule key and no status change leaves changes untouched", () => {
    const experiment = makeExperiment({
      nextScheduledStatusUpdate: {
        type: "start",
        date: new Date("2099-01-01"),
      },
    });
    const changes: Partial<ExperimentInterface> = { name: "renamed" };

    normalizeStatusUpdateScheduleChanges(experiment, changes);

    expect(changes.nextScheduledStatusUpdate).toBeUndefined();
  });

  it("draft defers a relative stopAfter (no resolution, no staged stop)", () => {
    const experiment = makeExperiment({ status: "draft" });
    const changes: Partial<ExperimentInterface> = {
      statusUpdateSchedule: { stopAfter: { value: 7, unit: "days" } },
    };

    normalizeStatusUpdateScheduleChanges(experiment, changes);

    const sched = changes.statusUpdateSchedule as {
      stopAt?: Date;
      stopAfter?: { value: number; unit: string };
    };
    expect(sched.stopAfter).toEqual({ value: 7, unit: "days" });
    expect(sched.stopAt).toBeUndefined();
    expect(changes.nextScheduledStatusUpdate).toBeNull();
  });

  it("running stopAt in the future stages a stop", () => {
    const future = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000);
    const experiment = makeExperiment({ status: "running" });
    const changes: Partial<ExperimentInterface> = {
      statusUpdateSchedule: { stopAt: future },
    };

    normalizeStatusUpdateScheduleChanges(experiment, changes);

    expect(changes.nextScheduledStatusUpdate).toEqual({
      type: "stop",
      date: future,
    });
  });

  it("running stopAt already in the past does not stage a stop", () => {
    const experiment = makeExperiment({ status: "running" });
    const changes: Partial<ExperimentInterface> = {
      statusUpdateSchedule: { stopAt: new Date("2000-01-01") },
    };

    normalizeStatusUpdateScheduleChanges(experiment, changes);

    expect(changes.nextScheduledStatusUpdate).toBeNull();
  });

  it("running resolves a relative stopAfter off the phase start and stages a stop", () => {
    const start = new Date();
    const experiment = makeExperiment({
      status: "running",
      phases: [{ dateStarted: start }],
    } as Partial<ExperimentInterface>);
    const changes: Partial<ExperimentInterface> = {
      statusUpdateSchedule: { stopAfter: { value: 7, unit: "days" } },
    };

    normalizeStatusUpdateScheduleChanges(experiment, changes);

    const sched = changes.statusUpdateSchedule as {
      stopAt?: Date;
      stopAfter?: unknown;
    };
    expect(sched.stopAt).toBeInstanceOf(Date);
    expect(sched.stopAfter).toBeUndefined();
    expect(changes.nextScheduledStatusUpdate?.type).toBe("stop");
  });

  it("running does not stage a stop when a relative stopAfter resolves to the past", () => {
    const start = new Date(Date.now() - 60 * 24 * 60 * 60 * 1000);
    const experiment = makeExperiment({
      status: "running",
      phases: [{ dateStarted: start }],
    } as Partial<ExperimentInterface>);
    const changes: Partial<ExperimentInterface> = {
      statusUpdateSchedule: { stopAfter: { value: 30, unit: "days" } },
    };

    normalizeStatusUpdateScheduleChanges(experiment, changes);

    expect(changes.nextScheduledStatusUpdate).toBeNull();
  });

  it("carries the nested scheduledStopPlan through when the schedule has dates", () => {
    const future = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000);
    const experiment = makeExperiment({ status: "running" });
    const changes: Partial<ExperimentInterface> = {
      statusUpdateSchedule: {
        stopAt: future,
        scheduledStopPlan: { mode: "stop", fallback: "notify" },
      },
    };

    normalizeStatusUpdateScheduleChanges(experiment, changes);

    const sched = changes.statusUpdateSchedule as {
      scheduledStopPlan?: { mode: string; fallback: string };
    };
    expect(sched.scheduledStopPlan).toEqual({
      mode: "stop",
      fallback: "notify",
    });
  });

  it("keeps an end condition with its plan and stamps the armer", () => {
    const experiment = makeExperiment({ status: "running" });
    const changes: Partial<ExperimentInterface> = {
      statusUpdateSchedule: {
        endCondition: {
          type: "sample-size",
          units: 5000,
          scheduledBy: "u_spoofed",
        },
        minRuntime: { value: 7, unit: "days" },
        scheduledStopPlan: { mode: "stop" },
      },
    };

    normalizeStatusUpdateScheduleChanges(experiment, changes, {
      userId: "u_armer",
    });

    expect(changes.statusUpdateSchedule).toEqual({
      endCondition: {
        type: "sample-size",
        units: 5000,
        scheduledBy: "u_armer",
      },
      minRuntime: { value: 7, unit: "days" },
      scheduledStopPlan: { mode: "stop" },
    });
    expect(changes.nextScheduledStatusUpdate ?? null).toBeNull();
  });

  it("keeps who armed an unchanged end condition when someone else saves the schedule", () => {
    const endCondition = { type: "sample-size" as const, units: 5000 };
    const stored = {
      endCondition: { ...endCondition, scheduledBy: "u_armer" },
      scheduledStopPlan: { mode: "stop" as const },
    };
    const staged = { type: "start" as const, date: new Date("2099-01-01") };
    const changes: Partial<ExperimentInterface> = {
      statusUpdateSchedule: {
        endCondition,
        scheduledStopPlan: { mode: "stop" },
      },
    };

    normalizeStatusUpdateScheduleChanges(
      makeExperiment({
        status: "draft",
        statusUpdateSchedule: stored,
        nextScheduledStatusUpdate: staged,
      }),
      changes,
      { userId: "u_other" },
    );

    expect("statusUpdateSchedule" in changes).toBe(false);
    expect("nextScheduledStatusUpdate" in changes).toBe(false);
  });

  describe("a met end condition", () => {
    const phaseStart = new Date(Date.now() - 24 * 60 * 60 * 1000);
    const metAt = new Date(phaseStart.getTime() + 60 * 60 * 1000);
    const maxDate = resolveScheduleStopAfter(phaseStart, {
      value: 8,
      unit: "days",
    });
    const stored = {
      stopAt: maxDate,
      endCondition: { type: "sample-size" as const, units: 5000 },
      endConditionMetAt: metAt,
      scheduledStopPlan: { mode: "notify" as const },
    };
    const running = (fields: Partial<ExperimentInterface> = {}) =>
      makeExperiment({
        status: "running",
        statusUpdateSchedule: stored,
        phases: [{ dateStarted: phaseStart }] as ExperimentInterface["phases"],
        ...fields,
      });

    it("stays met, and does not re-stage the stop date, when the target is unchanged", () => {
      const changes: Partial<ExperimentInterface> = {
        statusUpdateSchedule: {
          stopAt: maxDate,
          endCondition: { type: "sample-size", units: 5000 },
          endConditionMetAt: new Date("2020-01-01T00:00:00Z"),
          scheduledStopPlan: { mode: "stop" },
        },
      };

      normalizeStatusUpdateScheduleChanges(running(), changes);

      expect(changes.statusUpdateSchedule?.endConditionMetAt).toEqual(metAt);
      expect(changes.nextScheduledStatusUpdate ?? null).toBeNull();
    });

    it("does not count a condition met in an earlier phase", () => {
      const changes: Partial<ExperimentInterface> = {
        statusUpdateSchedule: {
          stopAt: maxDate,
          endCondition: { type: "sample-size", units: 5000 },
          scheduledStopPlan: { mode: "stop" },
        },
      };

      normalizeStatusUpdateScheduleChanges(
        running({
          statusUpdateSchedule: {
            ...stored,
            endConditionMetAt: new Date(phaseStart.getTime() - 60_000),
          },
        }),
        changes,
      );

      expect(
        changes.statusUpdateSchedule?.endConditionMetAt ?? null,
      ).toBeNull();
      expect(changes.nextScheduledStatusUpdate).toMatchObject({
        type: "stop",
        date: maxDate,
      });
    });

    it("keeps the stop the met condition staged while the job has not fired it", () => {
      const staged = { type: "stop" as const, date: metAt, scheduledBy: "u_1" };
      const changes: Partial<ExperimentInterface> = {
        statusUpdateSchedule: {
          stopAt: maxDate,
          endCondition: { type: "sample-size", units: 5000 },
          scheduledStopPlan: { mode: "stop" },
        },
      };

      normalizeStatusUpdateScheduleChanges(
        running({ nextScheduledStatusUpdate: staged }),
        changes,
      );

      expect(changes.nextScheduledStatusUpdate).toEqual(staged);
    });

    it("starts fresh when a new minimum run time has not passed yet", () => {
      const staged = { type: "stop" as const, date: metAt, scheduledBy: "u_1" };
      const changes: Partial<ExperimentInterface> = {
        statusUpdateSchedule: {
          minRuntime: { value: 3, unit: "days" },
          stopAt: maxDate,
          endCondition: { type: "sample-size", units: 5000 },
          scheduledStopPlan: { mode: "stop" },
        },
      };

      normalizeStatusUpdateScheduleChanges(
        running({ nextScheduledStatusUpdate: staged }),
        changes,
      );

      expect(
        changes.statusUpdateSchedule?.endConditionMetAt ?? null,
      ).toBeNull();
      expect(changes.nextScheduledStatusUpdate).toMatchObject({
        type: "stop",
        date: maxDate,
      });
    });

    it("starts fresh when the target changes, staging the stop date again", () => {
      const changes: Partial<ExperimentInterface> = {
        statusUpdateSchedule: {
          stopAt: maxDate,
          endCondition: { type: "sample-size", units: 20000 },
          scheduledStopPlan: { mode: "notify" },
        },
      };

      normalizeStatusUpdateScheduleChanges(running(), changes);

      expect(
        changes.statusUpdateSchedule?.endConditionMetAt ?? null,
      ).toBeNull();
      expect(changes.statusUpdateSchedule?.stopAt).toEqual(maxDate);
      expect(changes.nextScheduledStatusUpdate).toMatchObject({
        type: "stop",
        date: maxDate,
      });
    });

    it("keeps a draft's relative end until the experiment starts", () => {
      const stopAfter = { value: 8, unit: "days" as const };
      const changes: Partial<ExperimentInterface> = {
        statusUpdateSchedule: {
          stopAfter,
          endCondition: { type: "sample-size", units: 5000 },
          scheduledStopPlan: { mode: "notify" },
        },
      };

      normalizeStatusUpdateScheduleChanges(
        makeExperiment({ status: "draft" }),
        changes,
      );

      expect(changes.statusUpdateSchedule).toEqual({
        stopAfter,
        endCondition: { type: "sample-size", units: 5000 },
        scheduledStopPlan: { mode: "notify" },
      });
    });
  });

  it("drops the nested scheduledStopPlan when there are no schedule dates", () => {
    const experiment = makeExperiment({ status: "running" });
    const changes: Partial<ExperimentInterface> = {
      statusUpdateSchedule: {
        scheduledStopPlan: { mode: "notify", fallback: "notify" },
      } as ExperimentInterface["statusUpdateSchedule"],
    };

    normalizeStatusUpdateScheduleChanges(experiment, changes);

    expect(changes.statusUpdateSchedule ?? null).toBeNull();
  });

  it("drops the nested scheduledStopPlan on a start-only schedule (no end)", () => {
    const future = new Date("2099-06-01T12:00:00Z");
    const experiment = makeExperiment({ status: "draft" });
    const changes: Partial<ExperimentInterface> = {
      statusUpdateSchedule: {
        startAt: future,
        scheduledStopPlan: { mode: "notify", fallback: "notify" },
      } as ExperimentInterface["statusUpdateSchedule"],
    };

    normalizeStatusUpdateScheduleChanges(experiment, changes);

    const sched = changes.statusUpdateSchedule as {
      startAt?: Date;
      scheduledStopPlan?: unknown;
    };
    expect(sched.startAt).toEqual(future);
    expect(sched.scheduledStopPlan).toBeUndefined();
  });
});

describe("validateScheduleUpdate", () => {
  // The stop-plan branch (which dereferences context) is never hit by these
  // date-focused cases, so a bare context is safe.
  const context = {} as Context;

  const run = (opts: {
    experimentType?: ExperimentInterface["type"];
    status?: ExperimentInterface["status"];
    archived?: boolean;
    phaseStart?: Date;
    existingSchedule?: { startAt?: string; stopAt?: string } | null;
    incoming: ScheduleUpdateInput;
  }): string[] =>
    validateScheduleUpdate({
      context,
      experimentType: opts.experimentType ?? "standard",
      status: opts.status ?? "draft",
      archived: opts.archived ?? false,
      phaseStart: opts.phaseStart,
      existingSchedule: opts.existingSchedule
        ? {
            ...(opts.existingSchedule.startAt
              ? { startAt: new Date(opts.existingSchedule.startAt) }
              : {}),
            ...(opts.existingSchedule.stopAt
              ? { stopAt: new Date(opts.existingSchedule.stopAt) }
              : {}),
          }
        : null,
      variations: [],
      goalMetrics: [],
      incoming: opts.incoming,
    });

  it("throws when experiment type is bandit", () => {
    expect(() =>
      run({
        experimentType: "multi-armed-bandit",
        incoming: { startAt: "2099-01-01T00:00:00Z" },
      }),
    ).toThrow("Scheduling is not supported for Bandit experiments.");
  });

  it("throws when the experiment is archived", () => {
    expect(() =>
      run({ archived: true, incoming: { startAt: "2099-01-01T00:00:00Z" } }),
    ).toThrow(
      "Cannot change the schedule of a stopped or archived experiment.",
    );
  });

  it("throws when the experiment is stopped", () => {
    expect(() =>
      run({
        status: "stopped",
        incoming: { startAt: "2099-01-01T00:00:00Z" },
      }),
    ).toThrow(
      "Cannot change the schedule of a stopped or archived experiment.",
    );
  });

  it("throws when startAt is in the past", () => {
    expect(() =>
      run({ incoming: { startAt: "2000-01-01T00:00:00Z" } }),
    ).toThrow("startAt must be in the future.");
  });

  it("does not throw for a valid future startAt on a standard experiment", () => {
    expect(() =>
      run({ incoming: { startAt: "2099-01-01T00:00:00Z" } }),
    ).not.toThrow();
  });

  it("throws when stopAt is not after startAt", () => {
    expect(() =>
      run({
        incoming: {
          startAt: "2099-06-01T00:00:00Z",
          stopAt: "2099-05-01T00:00:00Z",
        },
      }),
    ).toThrow("stopAt must be after startAt.");
  });

  it("does not re-check a past startAt that is unchanged from the stored value", () => {
    // An end-date/shipping edit on an already-scheduled experiment re-submits the
    // stored (now-past) startAt; it should not trip the future-start check.
    expect(() =>
      run({
        incoming: { startAt: "2000-01-01T00:00:00Z" },
        existingSchedule: { startAt: "2000-01-01T00:00:00Z" },
      }),
    ).not.toThrow();
  });

  it("throws when a new stopAt is in the past", () => {
    expect(() => run({ incoming: { stopAt: "2000-01-01T00:00:00Z" } })).toThrow(
      "stopAt must be in the future",
    );
  });

  it("throws when stopAt is changed to a different past date", () => {
    expect(() =>
      run({
        incoming: { stopAt: "2000-02-01T00:00:00Z" },
        existingSchedule: { stopAt: "2000-01-01T00:00:00Z" },
      }),
    ).toThrow("stopAt must be in the future");
  });

  it("does not re-check a past stopAt that is unchanged from the stored value", () => {
    // e.g. a notify-mode end already fired and kept the experiment running; an
    // unrelated edit re-submits the stored (now-past) stopAt.
    expect(() =>
      run({
        incoming: { stopAt: "2000-01-01T00:00:00Z" },
        existingSchedule: { stopAt: "2000-01-01T00:00:00Z" },
      }),
    ).not.toThrow();
  });

  it("does not throw for a future stopAt", () => {
    expect(() =>
      run({ incoming: { stopAt: "2099-01-01T00:00:00Z" } }),
    ).not.toThrow();
  });

  it("throws when a running stopAfter resolves to the past", () => {
    const start = new Date(Date.now() - 60 * 24 * 60 * 60 * 1000);
    expect(() =>
      run({
        status: "running",
        phaseStart: start,
        incoming: { stopAfter: { value: 30, unit: "days" } },
      }),
    ).toThrow("which has already passed");
  });

  it("does not throw when a running stopAfter resolves to the future", () => {
    expect(() =>
      run({
        status: "running",
        phaseStart: new Date(),
        incoming: { stopAfter: { value: 30, unit: "days" } },
      }),
    ).not.toThrow();
  });

  it("does not check stopAfter for a non-running experiment", () => {
    // A draft's relative end is resolved off the real start time later; it must
    // not be evaluated against the (absent) phase start here.
    const start = new Date(Date.now() - 60 * 24 * 60 * 60 * 1000);
    expect(() =>
      run({
        status: "draft",
        phaseStart: start,
        incoming: { stopAfter: { value: 30, unit: "days" } },
      }),
    ).not.toThrow();
  });

  it("requires an end condition for a minimum runtime", () => {
    expect(() =>
      run({ incoming: { minRuntime: { value: 7, unit: "days" } } }),
    ).toThrow("minRuntime requires an endCondition.");
  });

  it("rejects a minimum runtime that ends after the end date, on a draft too", () => {
    expect(() =>
      run({
        incoming: {
          minRuntime: { value: 7, unit: "days" },
          stopAfter: { value: 72, unit: "hours" },
          endCondition: { type: "sample-size", units: 1000 },
        },
      }),
    ).toThrow("minRuntime must not end after the experiment's end date.");
  });

  it("caps an end condition with a stop date or a relative end", () => {
    expect(() =>
      run({
        incoming: {
          stopAt: "2099-01-01T00:00:00Z",
          endCondition: { type: "sample-size", units: 1000 },
        },
      }),
    ).not.toThrow();
    expect(() =>
      run({
        incoming: {
          minRuntime: { value: 7, unit: "days" },
          stopAfter: { value: 28, unit: "days" },
          endCondition: { type: "sample-size", units: 1000 },
        },
      }),
    ).not.toThrow();
  });

  it("accepts a running experiment's schedule sent back unchanged", () => {
    const phaseStart = new Date(Date.now() - 2 * 24 * 60 * 60 * 1000);
    const stopAt = new Date(Date.now() + 26 * 24 * 60 * 60 * 1000);
    const endCondition = { type: "sample-size" as const, units: 1000 };
    expect(() =>
      validateScheduleUpdate({
        context,
        experimentType: "standard",
        status: "running",
        archived: false,
        phaseStart,
        existingSchedule: { endCondition, stopAt },
        variations: [],
        goalMetrics: [],
        incoming: { endCondition, stopAt: stopAt.toISOString() },
      }),
    ).not.toThrow();
  });
});

describe("assertPoweredEndPrerequisites", () => {
  const powered = { endCondition: { type: "powered" as const } };
  const contextWith = (runHealthTrafficQuery: boolean, calculation: unknown) =>
    ({
      org: { settings: { runHealthTrafficQuery } },
      models: {
        powerCalculations: { getByExperimentId: async () => calculation },
      },
    }) as unknown as Parameters<typeof assertPoweredEndPrerequisites>[0];

  it("only applies to a powered end", async () => {
    await expect(
      assertPoweredEndPrerequisites(contextWith(false, null), "exp_1", {
        endCondition: { type: "sample-size" },
      }),
    ).resolves.toBeUndefined();
  });

  it("needs the health traffic query, which mid-experiment power is computed from", async () => {
    await expect(
      assertPoweredEndPrerequisites(contextWith(false, {}), "exp_1", powered),
    ).rejects.toThrow("needs the health traffic query");
  });

  it("needs a power analysis on the experiment", async () => {
    await expect(
      assertPoweredEndPrerequisites(contextWith(true, null), "exp_1", powered),
    ).rejects.toThrow("Add a power analysis to this experiment");
    await expect(
      assertPoweredEndPrerequisites(contextWith(true, {}), "exp_1", powered),
    ).resolves.toBeUndefined();
  });
});

describe("getExperimentMetricById funnel steps", () => {
  const funnelMetric = {
    id: "fact__funnel",
    name: "Signup Funnel",
    metricType: "funnel",
    numerator: null,
    denominator: null,
    funnelSettings: {
      steps: [
        { name: "View", factTableId: "ft_views", rowFilters: [] },
        { name: "Signup", factTableId: "ft_events", rowFilters: [] },
      ],
    },
  } as unknown as FactMetricInterface;

  const context = {
    models: {
      factMetrics: {
        getById: async (id: string) =>
          id === funnelMetric.id ? funnelMetric : null,
      },
    },
  } as unknown as Context;

  it("resolves a step id to a proportion metric named after its step", async () => {
    const step = await getExperimentMetricById(context, "fact__funnel?step=1");

    expect(step?.name).toBe("Signup Funnel: Signup");
    expect(step && isFactMetric(step) && step.metricType).toBe("proportion");
  });

  it("returns null for a step the funnel no longer has", async () => {
    expect(
      await getExperimentMetricById(context, "fact__funnel?step=7"),
    ).toBeNull();
  });

  it("returns null when the step's parent is not a funnel", async () => {
    expect(await getExperimentMetricById(context, "fact__other?step=0")).toBe(
      null,
    );
  });
});

describe("updateExperimentBanditSettings", () => {
  it("refuses to reweight when an analysis failed to compute", () => {
    const experiment = {
      phases: [{ variationWeights: [0.5, 0.5] }],
    } as unknown as ExperimentInterface;
    const snapshot = {
      analyses: [
        {
          results: [
            {
              variations: [
                {
                  metrics: {
                    decision: {
                      computeFailed: true,
                      errorMessage: "decision analysis failed",
                    },
                  },
                },
              ],
            },
          ],
        },
      ],
    } as unknown as ExperimentSnapshotInterface;

    expect(() =>
      updateExperimentBanditSettings({
        experiment,
        snapshot,
        reweight: true,
      }),
    ).toThrow("Bandit analysis failed: decision analysis failed");
    expect(experiment.phases[0].variationWeights).toEqual([0.5, 0.5]);
    expect(experiment.phases[0].banditEvents).toBeUndefined();
  });
});

describe("assertValidBucketVersions", () => {
  describe("on create (no existing experiment)", () => {
    it("accepts missing versions and a minimum at or below the current version", () => {
      expect(() => assertValidBucketVersions({})).not.toThrow();
      expect(() =>
        assertValidBucketVersions({ bucketVersion: 2, minBucketVersion: 2 }),
      ).not.toThrow();
      expect(() =>
        assertValidBucketVersions({ bucketVersion: 3, minBucketVersion: 1 }),
      ).not.toThrow();
    });

    it("rejects a minimum above the current version", () => {
      expect(() =>
        assertValidBucketVersions({ bucketVersion: 1, minBucketVersion: 2 }),
      ).toThrow(/minBucketVersion cannot be greater than bucketVersion/);
      expect(() => assertValidBucketVersions({ minBucketVersion: 1 })).toThrow(
        /invalid_bucket_version/,
      );
    });

    it.each([
      [{ bucketVersion: 1.5 }, "bucketVersion"],
      [{ bucketVersion: 2, minBucketVersion: -1 }, "minBucketVersion"],
    ])("rejects a fractional or negative version %p", (fields, name) => {
      expect(() => assertValidBucketVersions(fields)).toThrow(
        new RegExp(`${name} must be a non-negative integer`),
      );
    });
  });

  describe("on update", () => {
    const stored = { bucketVersion: 1, minBucketVersion: 0 };

    it("accepts bumping both versions together", () => {
      expect(() =>
        assertValidBucketVersions(
          { bucketVersion: 2, minBucketVersion: 2 },
          stored,
        ),
      ).not.toThrow();
    });

    it("rejects raising only the minimum above the stored version", () => {
      expect(() =>
        assertValidBucketVersions({ ...stored, minBucketVersion: 3 }, stored),
      ).toThrow(/minBucketVersion cannot be greater than bucketVersion/);
    });

    it("rejects lowering the version below the stored minimum", () => {
      expect(() =>
        assertValidBucketVersions(
          { bucketVersion: 1, minBucketVersion: 2 },
          { bucketVersion: 2, minBucketVersion: 2 },
        ),
      ).toThrow(/invalid_bucket_version/);
    });

    it("leaves an already-inconsistent experiment alone when neither field changes", () => {
      const inconsistent = { bucketVersion: 1, minBucketVersion: 4 };
      expect(() =>
        assertValidBucketVersions({ ...inconsistent }, inconsistent),
      ).not.toThrow();
    });
  });
});

describe("assertValidReleasedVariationId", () => {
  const variation = (id: string) => ({
    id,
    key: id,
    name: id,
    screenshots: [],
  });

  const stored = {
    releasedVariationId: "var_b",
    variations: [variation("var_a"), variation("var_b")],
  };

  const stale = {
    releasedVariationId: "var_gone",
    variations: [variation("var_a"), variation("var_b")],
  };

  describe("on create (no existing experiment)", () => {
    it("accepts a released id that is one of the variations", () => {
      expect(() => assertValidReleasedVariationId(stored)).not.toThrow();
    });

    it("accepts an empty or missing released id", () => {
      expect(() =>
        assertValidReleasedVariationId({ ...stored, releasedVariationId: "" }),
      ).not.toThrow();
      expect(() =>
        assertValidReleasedVariationId({ variations: stored.variations }),
      ).not.toThrow();
    });

    it("rejects a released id that is not one of the variations", () => {
      expect(() =>
        assertValidReleasedVariationId({
          ...stored,
          releasedVariationId: "var_nope",
        }),
      ).toThrow(/invalid_released_variation_id/);
    });

    it("rejects a released id when there are no variations", () => {
      expect(() =>
        assertValidReleasedVariationId({ releasedVariationId: "var_a" }),
      ).toThrow(/invalid_released_variation_id/);
    });
  });

  describe("on update", () => {
    it("accepts changing the released id to another variation", () => {
      expect(() =>
        assertValidReleasedVariationId(
          { ...stored, releasedVariationId: "var_a" },
          stored,
        ),
      ).not.toThrow();
    });

    it("rejects changing the released id to a non-variation", () => {
      expect(() =>
        assertValidReleasedVariationId(
          { ...stored, releasedVariationId: "var_nope" },
          stored,
        ),
      ).toThrow(/invalid_released_variation_id/);
    });

    it("checks a new released id against variations sent in the same write", () => {
      expect(() =>
        assertValidReleasedVariationId(
          {
            releasedVariationId: "var_d",
            variations: [variation("var_c"), variation("var_d")],
          },
          { ...stored, releasedVariationId: "" },
        ),
      ).not.toThrow();
    });

    it("rejects replacing the variations out from under a valid released id", () => {
      expect(() =>
        assertValidReleasedVariationId(
          {
            ...stored,
            variations: [variation("var_c"), variation("var_d")],
          },
          stored,
        ),
      ).toThrow(/invalid_released_variation_id/);
    });

    it("rejects removing just the released variation", () => {
      expect(() =>
        assertValidReleasedVariationId(
          { ...stored, variations: [variation("var_a")] },
          stored,
        ),
      ).toThrow(/invalid_released_variation_id/);
    });

    it("accepts reordering or adding variations while the released id stays valid", () => {
      expect(() =>
        assertValidReleasedVariationId(
          {
            ...stored,
            variations: [
              variation("var_b"),
              variation("var_a"),
              variation("var_c"),
            ],
          },
          stored,
        ),
      ).not.toThrow();
    });

    it("accepts clearing the released id", () => {
      expect(() =>
        assertValidReleasedVariationId(
          { ...stored, releasedVariationId: "" },
          stored,
        ),
      ).not.toThrow();
    });

    describe("when the stored released id is already stale", () => {
      it("accepts an unrelated edit that echoes the stale id", () => {
        expect(() =>
          assertValidReleasedVariationId(stale, stale),
        ).not.toThrow();
      });

      it("accepts adding a variation", () => {
        expect(() =>
          assertValidReleasedVariationId(
            { ...stale, variations: [...stale.variations, variation("var_c")] },
            stale,
          ),
        ).not.toThrow();
      });

      it("accepts removing some other variation", () => {
        expect(() =>
          assertValidReleasedVariationId(
            { ...stale, variations: [variation("var_a")] },
            stale,
          ),
        ).not.toThrow();
      });

      it("accepts replacing every variation", () => {
        expect(() =>
          assertValidReleasedVariationId(
            { ...stale, variations: [variation("var_c")] },
            stale,
          ),
        ).not.toThrow();
      });

      it("still rejects changing the released id to another non-variation", () => {
        expect(() =>
          assertValidReleasedVariationId(
            { ...stale, releasedVariationId: "var_also_gone" },
            stale,
          ),
        ).toThrow(/invalid_released_variation_id/);
      });

      it("accepts fixing the released id to a real variation", () => {
        expect(() =>
          assertValidReleasedVariationId(
            { ...stale, releasedVariationId: "var_a" },
            stale,
          ),
        ).not.toThrow();
      });
    });
  });
});

describe("getScheduledAnalysisEndDate", () => {
  const now = new Date("2026-09-30T03:07:00Z");
  const cron = { type: "cron" as const, cron: "0 3 * * *" };

  it("has no cutoff when the update analyzes through its run time", () => {
    expect(getScheduledAnalysisEndDate(null, now)).toBeNull();
    expect(
      getScheduledAnalysisEndDate({ type: "stale", hours: 6 }, now),
    ).toBeNull();
    expect(
      getScheduledAnalysisEndDate(
        { ...cron, analysisEndDateMode: "runTime" },
        now,
      ),
    ).toBeNull();
  });

  it("subtracts the lag hours", () => {
    expect(
      getScheduledAnalysisEndDate(
        {
          type: "stale",
          analysisEndDateMode: "lag",
          analysisEndDateLagHours: 3,
        },
        now,
      ),
    ).toEqual(new Date("2026-09-30T00:07:00Z"));
  });

  it("has no cutoff for a zero lag", () => {
    expect(
      getScheduledAnalysisEndDate(
        {
          type: "stale",
          analysisEndDateMode: "lag",
          analysisEndDateLagHours: 0,
        },
        now,
      ),
    ).toBeNull();
  });

  it("uses today's fixed time when it has passed", () => {
    expect(
      getScheduledAnalysisEndDate(
        {
          ...cron,
          analysisEndDateMode: "fixedTime",
          analysisEndDateTime: "00:00",
        },
        now,
      ),
    ).toEqual(new Date("2026-09-30T00:00:00Z"));
  });

  it("uses yesterday's fixed time when today's has not passed", () => {
    expect(
      getScheduledAnalysisEndDate(
        {
          ...cron,
          analysisEndDateMode: "fixedTime",
          analysisEndDateTime: "23:00",
        },
        now,
      ),
    ).toEqual(new Date("2026-09-29T23:00:00Z"));
  });

  it("has no cutoff for a fixed time without a cron schedule", () => {
    expect(
      getScheduledAnalysisEndDate(
        {
          type: "stale",
          hours: 6,
          analysisEndDateMode: "fixedTime",
          analysisEndDateTime: "00:00",
        },
        now,
      ),
    ).toBeNull();
  });

  it("has no cutoff for a fixed time that is not a string", () => {
    // A config file import can store a YAML number here.
    const schedule = {
      ...cron,
      analysisEndDateMode: "fixedTime",
      analysisEndDateTime: 0,
    } as unknown as ExperimentUpdateSchedule;
    expect(getScheduledAnalysisEndDate(schedule, now)).toBeNull();
  });
});

describe("getAnalysisEndDateSettingsError", () => {
  const cron = { type: "cron" as const, cron: "0 3 * * *" };

  it("accepts schedules that analyze through the run time", () => {
    expect(getAnalysisEndDateSettingsError(null)).toBeNull();
    expect(getAnalysisEndDateSettingsError({ type: "stale" })).toBeNull();
    expect(
      getAnalysisEndDateSettingsError({
        type: "stale",
        analysisEndDateMode: "runTime",
        analysisEndDateLagHours: undefined,
      }),
    ).toBeNull();
  });

  it("requires a whole number of lag hours between 1 and 168", () => {
    const lag = (analysisEndDateLagHours?: number) =>
      getAnalysisEndDateSettingsError({
        type: "stale",
        analysisEndDateMode: "lag",
        analysisEndDateLagHours,
      });
    expect(lag(1)).toBeNull();
    expect(lag(168)).toBeNull();
    for (const hours of [undefined, 0, -1, 1.5, 169, NaN]) {
      expect(lag(hours)).toMatch(/between 1 and 168/);
    }
  });

  it("requires a cron schedule and an HH:MM time for a fixed time", () => {
    expect(
      getAnalysisEndDateSettingsError({
        ...cron,
        analysisEndDateMode: "fixedTime",
        analysisEndDateTime: "00:30",
      }),
    ).toBeNull();
    expect(
      getAnalysisEndDateSettingsError({
        type: "stale",
        analysisEndDateMode: "fixedTime",
        analysisEndDateTime: "00:30",
      }),
    ).toMatch(/cron/);
    for (const analysisEndDateTime of [
      undefined,
      "",
      "24:00",
      "3:30",
      "03:60",
    ]) {
      expect(
        getAnalysisEndDateSettingsError({
          ...cron,
          analysisEndDateMode: "fixedTime",
          analysisEndDateTime,
        }),
      ).toMatch(/HH:MM/);
    }
  });
});

describe("assertClusterExperimentMetricsSupported activation metric", () => {
  // ft_subunit exposes the sub-unit id; ft_cluster_only exposes only the
  // cluster id (fails the units-query sub-unit join for activation metrics).
  const factMetric = (factTableId: string) =>
    ({
      id: `met_${factTableId}`,
      name: `Metric ${factTableId}`,
      metricType: "mean",
      numerator: { factTableId, column: "value", aggregation: "sum" },
      denominator: null,
    }) as unknown as ExperimentMetricInterface;

  const factTableMap = new Map([
    ["ft_subunit", { userIdTypes: ["user_id", "region_id"] }],
    ["ft_cluster_only", { userIdTypes: ["region_id"] }],
  ]) as unknown as FactTableMap;

  const datasource = { settings: {} } as unknown as DataSourceInterface;

  const run = (activationFactTableId: string) =>
    assertClusterExperimentMetricsSupported({
      activationMetric: `met_${activationFactTableId}`,
      metricMap: new Map([
        [`met_${activationFactTableId}`, factMetric(activationFactTableId)],
      ]),
      metricGroups: [],
      clusterIdentifier: "region_id",
      clusterSubUnitIdentifier: "user_id",
      factTableMap,
      datasource,
    });

  // Activation metrics are fully locked for cluster experiments, so both the
  // cluster-level and sub-unit fact tables are rejected.
  it("rejects an activation metric that only exposes the cluster identifier", () => {
    expect(() => run("ft_cluster_only")).toThrow(
      /Activation metrics aren't supported for cluster experiments/,
    );
  });

  it("rejects an activation metric even when it exposes the sub-unit identifier", () => {
    expect(() => run("ft_subunit")).toThrow(
      /Activation metrics aren't supported for cluster experiments/,
    );
  });
});

describe("getAnalyzedGoalMetrics", () => {
  it("leaves out goal metrics the experiment's snapshots cannot analyze", () => {
    const metric = (id: string, userIdTypes: string[]) =>
      ({ id, userIdTypes }) as unknown as ExperimentMetricInterface;
    const datasource = {
      settings: {
        queries: {
          exposure: [{ id: "users", userIdType: "user_id", query: "" }],
        },
      },
    } as unknown as DataSourceInterface;
    expect(
      getAnalyzedGoalMetrics(
        {
          goalMetrics: ["mg_1", "met_anon"],
          exposureQueryId: "users",
        } as unknown as ExperimentInterface,
        {
          metricGroups: [
            { id: "mg_1", metrics: ["met_user"] },
          ] as unknown as Parameters<
            typeof getAnalyzedGoalMetrics
          >[1]["metricGroups"],
          metricMap: new Map([
            ["met_user", metric("met_user", ["user_id"])],
            ["met_anon", metric("met_anon", ["anonymous_id"])],
          ]),
          factTableMap: new Map(),
          datasource,
        },
      ),
    ).toEqual(["met_user"]);
  });
});

describe("getScheduledEndMeasurement", () => {
  const phaseStart = new Date("2026-01-01T00:00:00Z");
  const now = new Date("2026-01-10T12:00:00Z");
  const experiment = (dateStarted: Date) =>
    ({
      goalMetrics: ["m1"],
      variations: [
        { id: "var_a", key: "0", name: "Control" },
        { id: "var_b", key: "1", name: "Variation" },
      ],
      phases: [{ dateStarted, variations: [] }],
      statusUpdateSchedule: {
        endCondition: { type: "sample-size", units: 1000 },
      },
    }) as unknown as ExperimentInterface;
  const snapshot = {
    settings: {
      startDate: phaseStart,
      segment: "",
      queryFilter: "",
      activationMetric: null,
      goalMetrics: ["m1"],
      variations: [{ id: "0" }, { id: "1" }],
      metricSettings: [],
    },
    health: {
      traffic: {
        overall: { name: "All", srm: 1, variationUnits: [600, 600] },
        dimension: { dim_exposure_date: [] },
      },
    },
    analyses: [],
  } as unknown as ExperimentSnapshotInterface;

  it("measures the snapshot's units when it covers the current phase window", () => {
    expect(
      getScheduledEndMeasurement(experiment(phaseStart), snapshot, null, now),
    ).toEqual({ phase: 0, collected: 1200, dailyExposure: 0 });
  });

  it("measures nothing from a snapshot of a window the phase no longer has", () => {
    expect(
      getScheduledEndMeasurement(
        experiment(new Date("2026-01-04T00:00:00Z")),
        snapshot,
        null,
        now,
      ),
    ).toEqual({ phase: 0, collected: null, dailyExposure: null });
  });

  it("measures days to power for a powered end, and none once the plan has changed", () => {
    const powered = {
      ...experiment(phaseStart),
      statusUpdateSchedule: { endCondition: { type: "powered" } },
    } as unknown as ExperimentInterface;
    const plan = { goalMetrics: ["m1"], metrics: new Map() };
    const withPower = {
      ...snapshot,
      settings: {
        ...snapshot.settings,
        metricSettings: [{ id: "m1", computedSettings: { targetMDE: 0.1 } }],
      },
      health: {
        ...snapshot.health,
        power: {
          type: "success",
          isLowPowered: true,
          metricVariationPowerResults: [
            { metricId: "m1", variation: 1, additionalDaysNeeded: 6 },
          ],
        },
      },
    } as unknown as ExperimentSnapshotInterface;
    expect(
      getScheduledEndMeasurement(powered, withPower, plan, now),
    ).toMatchObject({ daysToPower: 6, targetMDEOverrides: {} });
    expect(
      getScheduledEndMeasurement(
        powered,
        withPower,
        { ...plan, goalMetrics: ["m1", "m2"] },
        now,
      ),
    ).not.toHaveProperty("daysToPower");
  });

  it("measures no days to power from results that used a target MDE override since removed", () => {
    const powered = {
      ...experiment(phaseStart),
      statusUpdateSchedule: { endCondition: { type: "powered" } },
    } as unknown as ExperimentInterface;
    const measuredWithOverride = {
      ...snapshot,
      settings: {
        ...snapshot.settings,
        metricSettings: [{ id: "m1", computedSettings: { targetMDE: 0.3 } }],
      },
      health: {
        ...snapshot.health,
        power: {
          type: "success",
          isLowPowered: false,
          metricVariationPowerResults: [
            { metricId: "m1", variation: 1, additionalDaysNeeded: 0 },
          ],
        },
      },
    } as unknown as ExperimentSnapshotInterface;
    expect(
      getScheduledEndMeasurement(
        powered,
        measuredWithOverride,
        { goalMetrics: ["m1"], metrics: new Map() },
        now,
      ),
    ).not.toHaveProperty("daysToPower");
  });
});
