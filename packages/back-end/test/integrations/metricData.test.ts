import { FactMetricInterface } from "shared/types/fact-table";
import { bigQueryDialect } from "shared/dialects";
import { getMetricData } from "back-end/src/integrations/sql/fact-metrics/metric-data";
import { factMetricFactory } from "../factories/FactMetric.factory";
import { factTableFactory } from "../factories/FactTable.factory";

describe("getMetricData uncapped expressions", () => {
  const cases: {
    name: string;
    metricType: "mean" | "ratio";
    upper: FactMetricInterface["cappingSettings"];
    lower: FactMetricInterface["lowerCappingSettings"];
  }[] = [
    {
      name: "zero absolute floor",
      metricType: "mean",
      upper: { type: "", value: 0 },
      lower: { type: "absolute", value: 0 },
    },
    {
      name: "negative absolute floor and absolute ceiling",
      metricType: "mean",
      upper: { type: "absolute", value: 100 },
      lower: { type: "absolute", value: -10 },
    },
    {
      name: "absolute floor and percentile ceiling",
      metricType: "mean",
      upper: { type: "percentile", value: 0.99 },
      lower: { type: "absolute", value: -10 },
    },
    {
      name: "ratio with absolute floor and ceiling",
      metricType: "ratio",
      upper: { type: "absolute", value: 100 },
      lower: { type: "absolute", value: -10 },
    },
    {
      name: "ratio with only a percentile floor",
      metricType: "ratio",
      upper: { type: "", value: 0 },
      lower: { type: "percentile", value: 0.05 },
    },
    {
      name: "ratio with both percentile tails",
      metricType: "ratio",
      upper: { type: "percentile", value: 0.99 },
      lower: { type: "percentile", value: 0.05 },
    },
  ];

  it.each(cases)(
    "removes both caps for $name",
    ({ metricType, upper, lower }) => {
      const numeratorTable = factTableFactory.build({ id: "ft_numerator" });
      const denominatorTable = factTableFactory.build({ id: "ft_denominator" });
      const metric = factMetricFactory.build({
        metricType,
        numerator: { factTableId: numeratorTable.id },
        denominator:
          metricType === "ratio" ? { factTableId: denominatorTable.id } : null,
        cappingSettings: upper,
        lowerCappingSettings: lower,
        regressionAdjustmentEnabled: true,
      });

      const data = getMetricData(
        bigQueryDialect,
        { metric, index: 0 },
        {
          attributionModel: "firstExposure",
          regressionAdjustmentEnabled: true,
          startDate: new Date("2026-01-01"),
          endDate: new Date("2026-02-01"),
        },
        null,
        [
          { factTable: numeratorTable, index: 0 },
          { factTable: denominatorTable, index: 1 },
        ],
        "cov",
        "m0",
      );

      expect(data.computeUncappedMetric).toBe(true);
      expect(data.regressionAdjusted).toBe(true);
      expect(data.uncappedCoalesceMetric).toBe(
        "CAST(COALESCE(m.m0_value, 0) AS FLOAT64)",
      );
      expect(data.uncappedCoalesceCovariate).toBe(
        "CAST(COALESCE(cov.m0_covariate_value, 0) AS FLOAT64)",
      );
      expect(data.capCoalesceMetric).toContain("GREATEST(");
      expect(data.capCoalesceCovariate).toContain("GREATEST(");

      if (metricType === "ratio") {
        expect(data.uncappedCoalesceDenominator).toBe(
          "CAST(COALESCE(m1.m0_denominator, 0) AS FLOAT64)",
        );
        expect(data.uncappedCoalesceDenominatorCovariate).toBe(
          "CAST(COALESCE(cov1.m0_covariate_denominator, 0) AS FLOAT64)",
        );
        expect(data.capCoalesceDenominator).toContain("GREATEST(");
        expect(data.capCoalesceDenominatorCovariate).toContain("GREATEST(");
        if (upper.type === "absolute" && lower?.type === "absolute") {
          expect(data.capCoalesceMetric).toBe(
            "GREATEST(LEAST(CAST(COALESCE(m.m0_value, 0) AS FLOAT64), 100), -10)",
          );
          expect(data.capCoalesceDenominator).toBe(
            "GREATEST(LEAST(CAST(COALESCE(m1.m0_denominator, 0) AS FLOAT64), 100), -10)",
          );
          expect(data.capCoalesceCovariate).toBe(
            "GREATEST(LEAST(CAST(COALESCE(cov.m0_covariate_value, 0) AS FLOAT64), 100), -10)",
          );
          expect(data.capCoalesceDenominatorCovariate).toBe(
            "GREATEST(LEAST(CAST(COALESCE(cov1.m0_covariate_denominator, 0) AS FLOAT64), 100), -10)",
          );
        }
      }

      expect(metric.cappingSettings).toMatchObject(upper);
      expect(metric.lowerCappingSettings).toEqual(lower);
    },
  );
});

describe("getMetricData uncapped supplemental gating", () => {
  const buildCappedMetric = () => {
    const numeratorTable = factTableFactory.build({ id: "ft_numerator" });
    const metric = factMetricFactory.build({
      metricType: "mean",
      numerator: { factTableId: numeratorTable.id },
      denominator: null,
      cappingSettings: { type: "absolute", value: 100 },
      lowerCappingSettings: { type: "absolute", value: -10 },
    });
    return { metric, numeratorTable };
  };

  const getData = (
    metric: FactMetricInterface,
    numeratorTable: ReturnType<typeof factTableFactory.build>,
    extraSettings: Record<string, unknown>,
  ) =>
    getMetricData(
      bigQueryDialect,
      { metric, index: 0 },
      {
        attributionModel: "firstExposure",
        regressionAdjustmentEnabled: false,
        startDate: new Date("2026-01-01"),
        endDate: new Date("2026-02-01"),
        ...extraSettings,
      },
      null,
      [{ factTable: numeratorTable, index: 0 }],
      "cov",
      "m0",
    );

  it("advertises the uncapped result for a capped non-switchback metric", () => {
    const { metric, numeratorTable } = buildCappedMetric();
    const data = getData(metric, numeratorTable, {});
    expect(data.computeUncappedMetric).toBe(true);
  });

  it("advertises the uncapped result for a switchback too, since the switchback CTE now emits a parallel uncapped estimator block", () => {
    const { metric, numeratorTable } = buildCappedMetric();
    const data = getData(metric, numeratorTable, {
      switchbackSettings: {
        periodHours: 24,
        burnInHours: 0,
        burnOutHours: 0,
        randomizationUnit: "cluster",
        periodAnchorDate: new Date("2026-01-01"),
      },
    });
    expect(data.computeUncappedMetric).toBe(true);
  });
});
