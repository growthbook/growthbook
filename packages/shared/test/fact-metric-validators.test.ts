import { MAX_FUNNEL_STEPS } from "../src/funnels";
import {
  postFactMetricValidator,
  updateFactMetricValidator,
} from "../src/validators";

const numerator = {
  factTableId: "ft_orders",
  column: "$$distinctUsers",
};

const step = {
  name: "Viewed product",
  factTableId: "ft_events",
  rowFilters: [
    {
      operator: "=" as const,
      column: "event_name",
      values: ["viewed_product"],
    },
  ],
  optional: false,
  conversionWindow: null,
};

const funnelSettings = {
  steps: [
    step,
    {
      ...step,
      name: "Purchased",
      rowFilters: [{ ...step.rowFilters[0], values: ["purchased"] }],
    },
  ],
};

describe("Fact Metric REST validators", () => {
  it("accepts funnel creation without a numerator", () => {
    expect(() =>
      postFactMetricValidator.bodySchema.parse({
        name: "Checkout funnel",
        metricType: "funnel",
        funnelSettings,
      }),
    ).not.toThrow();
  });

  it("rejects a numerator on funnel creation", () => {
    expect(() =>
      postFactMetricValidator.bodySchema.parse({
        name: "Checkout funnel",
        metricType: "funnel",
        numerator,
        funnelSettings,
      }),
    ).toThrow(/numerator is not allowed/);
  });

  it("requires a numerator for standard metric creation", () => {
    expect(() =>
      postFactMetricValidator.bodySchema.parse({
        name: "Purchases",
        metricType: "proportion",
      }),
    ).toThrow(/numerator is required/);
  });

  it("requires funnel settings when changing metric type to funnel", () => {
    expect(() =>
      updateFactMetricValidator.bodySchema.parse({
        metricType: "funnel",
      }),
    ).toThrow(/funnelSettings is required/);
  });

  it("caps the number of funnel steps", () => {
    expect(() =>
      postFactMetricValidator.bodySchema.parse({
        name: "Oversized funnel",
        metricType: "funnel",
        funnelSettings: {
          steps: Array.from({ length: MAX_FUNNEL_STEPS + 1 }, (_, index) => ({
            ...step,
            name: `Step ${index + 1}`,
          })),
        },
      }),
    ).toThrow();
  });
});

describe("fitted metric priors", () => {
  const fit = {
    effectiveFrom: "2026-11-02",
    fitCutoff: "2026-11-01",
    components: [{ mean: 0, stddev: 0.1, weight: 1 }],
  };
  const patch = (versions: unknown[]) =>
    updateFactMetricValidator.bodySchema.safeParse({
      customPrior: { type: "normalMixture", versions },
    });
  it("accepts a fitted version followed by a dated withdrawal", () => {
    expect(
      patch([fit, { effectiveFrom: "2026-12-02", withdrawn: true }]).success,
    ).toBe(true);
  });
  it("reserves a final withdrawal when the history is full", () => {
    const versions = Array.from({ length: 120 }, (_, month) => ({
      ...fit,
      effectiveFrom: new Date(Date.UTC(2027, month, 1))
        .toISOString()
        .slice(0, 10),
    }));
    const withdrawal = { effectiveFrom: "2037-01-01", withdrawn: true };
    const nextFit = { ...fit, effectiveFrom: withdrawal.effectiveFrom };
    expect(patch(versions).success).toBe(true);
    expect(patch([withdrawal, ...versions]).success).toBe(true);
    for (const history of [
      [nextFit, ...versions],
      [{ ...withdrawal, effectiveFrom: "2026-12-01" }, ...versions],
      [...versions, withdrawal, { ...withdrawal, effectiveFrom: "2037-02-01" }],
    ]) {
      expect(patch(history).success).toBe(false);
    }
  });
  it("bounds labels and population rules in each version", () => {
    const label = "x".repeat(200);
    const ids = Array.from({ length: 32 }, (_, i) =>
      String(i).padStart(128, "x"),
    );
    const rules = {
      exposureQueryIds: ids,
      identifierTypes: ids,
      experimentTypes: ["standard", "holdout"],
    };
    expect(patch([{ ...fit, label, appliesTo: rules }]).success).toBe(true);
    const tooMany = [...ids, "extra"];
    const tooLong = [ids[0] + "x"];
    for (const fields of [
      { label: label + "x" },
      { appliesTo: { exposureQueryIds: tooMany } },
      { appliesTo: { identifierTypes: tooMany } },
      { appliesTo: { exposureQueryIds: tooLong } },
      { appliesTo: { identifierTypes: tooLong } },
      {
        appliesTo: { experimentTypes: [...rules.experimentTypes, "standard"] },
      },
    ]) {
      expect(patch([{ ...fit, ...fields }]).success).toBe(false);
    }
  });
  it("rejects overlapping history and invalid fits", () => {
    for (const versions of [
      [fit, fit],
      [{ ...fit, fitCutoff: fit.effectiveFrom }],
      [{ ...fit, components: [{ mean: 0, stddev: 0, weight: 1 }] }],
      [{ ...fit, components: [{ mean: 0, stddev: 1, weight: 0.9 }] }],
    ])
      expect(patch(versions).success).toBe(false);
  });
});
