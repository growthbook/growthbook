import { OrganizationInterface } from "shared/types/organization";
import {
  postBulkImportFactsValidator,
  postFactMetricValidator,
  updateFactMetricValidator,
} from "shared/validators";
import { getCreateMetricPropsFromBody } from "back-end/src/api/fact-metrics/postFactMetric";
import { getUpdateFactMetricPropsFromBody } from "back-end/src/api/fact-metrics/updateFactMetric";
import { factTableFactory } from "back-end/test/factories/FactTable.factory";
import { factMetricFactory } from "back-end/test/factories/FactMetric.factory";

describe("Fact Metric API payload normalization", () => {
  const factTable = factTableFactory.build({ id: "ft_events" });
  const organization = { settings: {} } as OrganizationInterface;
  const getFactTable = async () => factTable;
  const numerator = { factTableId: factTable.id, column: "value" };
  const metric = factMetricFactory.build({
    metricType: "mean",
    numerator,
    cappingSettings: { type: "percentile", value: 0.99 },
    lowerCappingSettings: { type: "absolute", value: -10 },
  });

  it("creates a lower-only cap from a top-level field", async () => {
    const body = postFactMetricValidator.bodySchema.parse({
      name: "Revenue",
      metricType: "mean",
      numerator,
      lowerCappingSettings: { type: "absolute", value: 0 },
    });
    const result = await getCreateMetricPropsFromBody(
      body,
      organization,
      getFactTable,
    );
    expect(result.cappingSettings).toEqual({ type: "", value: 0 });
    expect(result.lowerCappingSettings).toEqual({
      type: "absolute",
      value: 0,
      ignoreZeros: false,
    });
  });

  it.each(["cappingSettings", "lowerCappingSettings"] as const)(
    "preserves an absolute %s on ratio create",
    async (tail) => {
      const body = postFactMetricValidator.bodySchema.parse({
        name: "Revenue per order",
        metricType: "ratio",
        numerator,
        denominator: numerator,
        [tail]: { type: "absolute", value: 100 },
      });
      const result = await getCreateMetricPropsFromBody(
        body,
        organization,
        getFactTable,
      );
      expect(result[tail]).toEqual({
        type: "absolute",
        value: 100,
        ignoreZeros: false,
      });
    },
  );

  it("updates the lower cap without changing the upper cap", async () => {
    const result = await getUpdateFactMetricPropsFromBody(
      updateFactMetricValidator.bodySchema.parse({
        lowerCappingSettings: { type: "absolute", value: -5 },
      }),
      metric,
      getFactTable,
    );
    expect(result).not.toHaveProperty("cappingSettings");
    expect(result.lowerCappingSettings).toEqual({
      type: "absolute",
      value: -5,
      ignoreZeros: false,
    });
  });

  it("preserves the lower cap when it is omitted", async () => {
    const result = await getUpdateFactMetricPropsFromBody(
      updateFactMetricValidator.bodySchema.parse({
        cappingSettings: { type: "percentile", value: 0.95 },
      }),
      metric,
      getFactTable,
    );
    expect(result).not.toHaveProperty("lowerCappingSettings");
  });

  it.each([null, { type: "none" }])(
    "clears the lower cap with %j without changing the upper cap",
    async (lowerCappingSettings) => {
      const result = await getUpdateFactMetricPropsFromBody(
        updateFactMetricValidator.bodySchema.parse({ lowerCappingSettings }),
        metric,
        getFactTable,
      );
      expect(result.lowerCappingSettings).toBeNull();
      expect(result).not.toHaveProperty("cappingSettings");
    },
  );

  it("rejects an invalid percentile instead of clearing it", async () => {
    await expect(
      getUpdateFactMetricPropsFromBody(
        updateFactMetricValidator.bodySchema.parse({
          lowerCappingSettings: { type: "percentile", value: 5 },
        }),
        metric,
        getFactTable,
      ),
    ).rejects.toThrow("lowerCappingSettings.value");
    expect(metric.lowerCappingSettings?.value).toBe(-10);
  });

  it("uses the funnel step Fact Table and stores a null numerator", async () => {
    const factTable = factTableFactory.build({
      id: "ft_events",
      datasource: "ds_events",
    });
    const getFactTable = jest.fn().mockResolvedValue(factTable);
    const body = postFactMetricValidator.bodySchema.parse({
      name: "Checkout funnel",
      metricType: "funnel",
      funnelSettings: {
        steps: [
          {
            name: "Viewed product",
            factTableId: factTable.id,
            rowFilters: [],
            optional: false,
          },
          {
            name: "Purchased",
            factTableId: factTable.id,
            rowFilters: [],
            optional: false,
          },
        ],
      },
    });

    const result = await getCreateMetricPropsFromBody(
      body,
      { settings: {} } as OrganizationInterface,
      getFactTable,
    );

    expect(getFactTable).toHaveBeenCalledWith(factTable.id);
    expect(result.datasource).toEqual(factTable.datasource);
    expect(result.numerator).toBeNull();
  });

  it.each(["cappingSettings", "lowerCappingSettings"] as const)(
    "rejects missing values and out-of-range percentiles on %s create and update",
    async (key) => {
      for (const type of ["absolute", "percentile"] as const) {
        const body = postFactMetricValidator.bodySchema.parse({
          name: "Revenue",
          metricType: "mean",
          numerator,
          [key]: { type },
        });
        await expect(
          getCreateMetricPropsFromBody(body, organization, getFactTable),
        ).rejects.toThrow(`${key}.value`);
      }
      for (const value of [0, 1, 5, -1]) {
        const body = updateFactMetricValidator.bodySchema.parse({
          [key]: { type: "percentile", value },
        });
        await expect(
          getUpdateFactMetricPropsFromBody(body, metric, getFactTable),
        ).rejects.toThrow(`${key}.value`);
      }
    },
  );

  it("preserves the same-type value but rejects reuse across different types", async () => {
    const result = await getUpdateFactMetricPropsFromBody(
      { lowerCappingSettings: { type: "absolute" } },
      metric,
      getFactTable,
    );
    expect(result.lowerCappingSettings?.value).toBe(-10);
    await expect(
      getUpdateFactMetricPropsFromBody(
        { lowerCappingSettings: { type: "percentile" } },
        metric,
        getFactTable,
      ),
    ).rejects.toThrow("lowerCappingSettings.value");
  });

  it("leaves legacy caps untouched on unrelated edits", async () => {
    const legacy = {
      ...metric,
      metricType: "ratio" as const,
      denominator: numerator,
      cappingSettings: { type: "absolute" as const, value: 100 },
      lowerCappingSettings: { type: "percentile" as const, value: 0 },
    };
    const result = await getUpdateFactMetricPropsFromBody(
      { name: "Renamed" },
      legacy,
      getFactTable,
    );
    expect(result).not.toHaveProperty("cappingSettings");
    expect(result).not.toHaveProperty("lowerCappingSettings");
  });

  const funnelSettings = {
    steps: [
      {
        name: "View",
        factTableId: factTable.id,
        rowFilters: [],
        optional: false,
      },
      {
        name: "Purchase",
        factTableId: factTable.id,
        rowFilters: [],
        optional: false,
      },
    ],
  };

  it("requires explicit disabling when changing to a funnel", async () => {
    const body = updateFactMetricValidator.bodySchema.parse({
      metricType: "funnel",
      funnelSettings,
    });
    await expect(
      getUpdateFactMetricPropsFromBody(body, metric, getFactTable),
    ).rejects.toThrow(/Disable both tails explicitly/);
    const result = await getUpdateFactMetricPropsFromBody(
      {
        ...body,
        cappingSettings: { type: "none" },
        lowerCappingSettings: null,
      },
      metric,
      getFactTable,
    );
    expect(result.cappingSettings?.type).toBe("");
    expect(result.lowerCappingSettings).toBeNull();
  });

  it.each(["cappingSettings", "lowerCappingSettings"] as const)(
    "rejects %s on existing and new funnels",
    async (key) => {
      const body = postFactMetricValidator.bodySchema.parse({
        name: "Funnel",
        metricType: "funnel",
        funnelSettings,
        [key]: { type: "percentile", value: 0.5 },
      });
      await expect(
        getCreateMetricPropsFromBody(body, organization, getFactTable),
      ).rejects.toThrow(/not supported/);
      const existing = factMetricFactory.build({
        metricType: "funnel",
        numerator: null,
        funnelSettings,
        cappingSettings: { type: "", value: 0 },
        lowerCappingSettings: null,
      });
      await expect(
        getUpdateFactMetricPropsFromBody(
          { [key]: { type: "percentile", value: 0.5 } },
          existing,
          getFactTable,
        ),
      ).rejects.toThrow(/not supported/);
    },
  );

  describe("legacy metric names", () => {
    const create = (input: Record<string, unknown>) =>
      getCreateMetricPropsFromBody(
        postFactMetricValidator.bodySchema.parse({ name: "Legacy", ...input }),
        organization,
        getFactTable,
      );
    const bare = { factTableId: factTable.id };

    it("creates a proportion metric from type binomial", async () => {
      const result = await create({ type: "binomial", numerator: bare });
      expect(result.metricType).toBe("proportion");
    });

    it("creates a mean metric on $$count from type count", async () => {
      const result = await create({ type: "count", numerator: bare });
      expect(result.metricType).toBe("mean");
      expect(result.numerator).toMatchObject({
        column: "$$count",
        aggregation: "sum",
      });
    });

    it("keeps the column sent with type count", async () => {
      const result = await create({ type: "count", numerator });
      expect(result.numerator?.column).toBe("value");
    });

    it("creates a mean metric from type duration with a column", async () => {
      const result = await create({ type: "duration", numerator });
      expect(result.metricType).toBe("mean");
      expect(result.numerator).toMatchObject({
        column: "value",
        aggregation: "sum",
      });
    });

    it("rejects type duration without a column", () => {
      const result = postFactMetricValidator.bodySchema.safeParse({
        name: "Legacy",
        type: "duration",
        numerator: bare,
      });
      expect(result.error?.issues).toMatchObject([
        {
          path: ["type"],
          message:
            'type "duration" is a legacy metric type. Use metricType "mean" and set numerator.column to the column that holds the duration.',
        },
      ]);
    });

    it("stores a conversion window from legacy hours", async () => {
      const result = await create({
        metricType: "mean",
        numerator,
        conversionWindowHours: 72,
        conversionDelayHours: 24,
      });
      expect(result.windowSettings).toEqual({
        type: "conversion",
        windowValue: 72,
        windowUnit: "hours",
        delayValue: 24,
        delayUnit: "hours",
      });
    });

    it("stores a conversion window from behavior start and end", async () => {
      const result = await create({
        metricType: "mean",
        numerator,
        behavior: { conversionWindowStart: 24, conversionWindowEnd: 72 },
      });
      expect(result.windowSettings).toEqual({
        type: "conversion",
        windowValue: 48,
        windowUnit: "hours",
        delayValue: 24,
        delayUnit: "hours",
      });
    });

    it("stores percentile capping and inverse from behavior", async () => {
      const result = await create({
        metricType: "mean",
        numerator,
        behavior: { capping: "percentile", capValue: 0.99, goal: "decrease" },
      });
      expect(result.cappingSettings).toMatchObject({
        type: "percentile",
        value: 0.99,
      });
      expect(result.inverse).toBe(true);
    });

    it("applies legacy names on update", async () => {
      const result = await getUpdateFactMetricPropsFromBody(
        updateFactMetricValidator.bodySchema.parse({
          goal: "decrease",
          behavior: { cap: 50 },
        }),
        metric,
        getFactTable,
      );
      expect(result.inverse).toBe(true);
      expect(result.cappingSettings).toMatchObject({
        type: "absolute",
        value: 50,
      });
    });

    it("rejects windowSettings sent with a legacy window name", () => {
      const result = updateFactMetricValidator.bodySchema.safeParse({
        windowSettings: { type: "conversion" },
        conversionWindowHours: 72,
      });
      expect(result.error?.issues).toMatchObject([
        {
          path: ["conversionWindowHours"],
          message:
            "Send either windowSettings or conversionWindowHours, not both. conversionWindowHours is a legacy name; use windowSettings.",
        },
      ]);
    });
  });

  it("rejects invalid bulk input through the conversion shared by dry runs and writes", async () => {
    const parsed = postBulkImportFactsValidator.bodySchema.parse({
      factMetrics: [
        {
          id: "revenue",
          data: {
            name: "Revenue",
            metricType: "mean",
            numerator,
            lowerCappingSettings: { type: "percentile", value: 5 },
          },
        },
      ],
    });
    const body = parsed.factMetrics![0].data;
    await expect(
      getCreateMetricPropsFromBody(body, organization, getFactTable),
    ).rejects.toThrow("lowerCappingSettings.value");
    await expect(
      getUpdateFactMetricPropsFromBody(body, metric, getFactTable),
    ).rejects.toThrow("lowerCappingSettings.value");
  });
});
