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
