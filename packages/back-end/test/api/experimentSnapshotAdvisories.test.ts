import { ExperimentMetricInterface } from "shared/experiments";
import { SnapshotMetric } from "shared/types/experiment-snapshot";
import { MetricDefaults } from "shared/types/organization";
import { MAX_API_ADVISORIES } from "shared/validators";
import { computeSnapshotAdvisories } from "back-end/src/api/experiments/snapshotAdvisories";

const SIGNIFICANT = 0.01;

function stats(lift: number, standardError: number, pValue: number) {
  return {
    value: 1000,
    cr: 1,
    users: 1000,
    expected: lift,
    pValue,
    ci: [lift - 2 * standardError, lift + 2 * standardError],
    uplift: { dist: "normal", mean: lift, stddev: standardError },
  };
}

// The primary result is the adjusted one; `cupedUnadjusted` is what the
// estimate would be without CUPED.
function variationWithCuped(
  primary: ReturnType<typeof stats>,
  unadjusted: ReturnType<typeof stats>,
): SnapshotMetric {
  return {
    ...primary,
    supplementalResults: { cupedUnadjusted: unadjusted },
  } as SnapshotMetric;
}

const baseline = { value: 1000, cr: 1, users: 1000 } as SnapshotMetric;

const signFlip = variationWithCuped(
  stats(0.05, 0.018, SIGNIFICANT),
  stats(-0.04, 0.02, SIGNIFICANT),
);
const smallShift = variationWithCuped(
  stats(0.05, 0.018, SIGNIFICANT),
  stats(0.052, 0.02, SIGNIFICANT),
);

const metricMap = new Map(
  ["met_revenue", "met_orders", "met_clicks"].map((id) => [
    id,
    {
      id,
      name: id === "met_revenue" ? "Revenue per user" : id,
      metricType: "mean",
    } as unknown as ExperimentMetricInterface,
  ]),
);

const variations = [
  { id: "var_0", name: "Control" },
  { id: "var_1", name: "Variation 1" },
  { id: "var_2", name: "Variation 2" },
];

const args = {
  isDimensionBreakdown: false,
  metricMap,
  metricRoles: { goalMetrics: [], guardrailMetrics: [] },
  variations,
  metricDefaults: { minimumSampleSize: 150 } as MetricDefaults,
  statsEngine: "frequentist" as const,
  differenceType: "relative" as const,
  ciUpper: 0.95,
  ciLower: 0.05,
  pValueThreshold: 0.05,
};

// One entry per variation, each mapping metric id to its stats.
function result(name: string, metrics: Record<string, SnapshotMetric>[]) {
  return {
    name,
    variations: metrics.map((m) => ({ metrics: m })) as never,
  };
}

describe("computeSnapshotAdvisories", () => {
  it("describes a large CUPED effect with ids, text and numbers", () => {
    const advisories = computeSnapshotAdvisories({
      ...args,
      results: [
        result("All", [{ met_revenue: baseline }, { met_revenue: signFlip }]),
      ],
    });
    expect(advisories).toEqual([
      {
        type: "metric-adjustment-impact",
        kind: "caution",
        message:
          'CUPED has a large effect on "Revenue per user" for "Variation 1": +5.0% with it, -4.0% without. Estimate shifted by 4.50 standard errors (sign flip).',
        subject: { metricId: "met_revenue", variationId: "var_1" },
        evidence: {
          adjustment: "cuped",
          displayed: {
            percentChange: 0.05,
            ciLow: 0.05 - 0.036,
            ciHigh: 0.05 + 0.036,
            pValue: SIGNIFICANT,
          },
          withoutAdjustment: {
            percentChange: -0.04,
            ciLow: -0.04 - 0.04,
            ciHigh: -0.04 + 0.04,
            pValue: SIGNIFICANT,
          },
          relativeChange: 0.09 / 0.05,
          standardErrorShift: 0.09 / 0.02,
          signFlipped: true,
          significanceChanged: false,
        },
      },
    ]);
  });

  it("reports the corrected values that significance is judged on", () => {
    // Significant on the raw p-values either way; the correction makes the
    // displayed result lose significance.
    const displayed = {
      ...stats(0.05, 0.018, 0.03),
      pValueAdjusted: 0.08,
      ciAdjusted: [-0.01, 0.11],
    };
    const unadjusted = {
      ...stats(0.09, 0.02, SIGNIFICANT),
      pValueAdjusted: 0.02,
      ciAdjusted: [0.04, 0.14],
    };
    const [advisory] =
      computeSnapshotAdvisories({
        ...args,
        results: [
          result("All", [
            { met_revenue: baseline },
            {
              met_revenue: {
                ...displayed,
                supplementalResults: { uncapped: unadjusted },
              } as SnapshotMetric,
            },
          ]),
        ],
      }) ?? [];
    expect(advisory.message).toContain("(significance change)");
    expect(advisory.evidence).toMatchObject({
      adjustment: "capping",
      significanceChanged: true,
      displayed: {
        pValue: 0.03,
        pValueAdjusted: 0.08,
        ciLowAdjusted: -0.01,
        ciHighAdjusted: 0.11,
      },
      withoutAdjustment: {
        pValue: SIGNIFICANT,
        pValueAdjusted: 0.02,
        ciLowAdjusted: 0.04,
        ciHighAdjusted: 0.14,
      },
    });
  });

  it.each([
    ["unstratified", "post-stratification"],
    ["flatPrior", "bayesian-prior"],
    ["uncapped", "capping"],
  ])("names the %s adjustment %s", (field, adjustment) => {
    const flagged = {
      ...stats(0.05, 0.018, SIGNIFICANT),
      supplementalResults: { [field]: stats(-0.04, 0.02, SIGNIFICANT) },
    } as SnapshotMetric;
    const advisories = computeSnapshotAdvisories({
      ...args,
      results: [
        result("All", [{ met_revenue: baseline }, { met_revenue: flagged }]),
      ],
    });
    expect(advisories?.map((a) => a.evidence?.adjustment)).toEqual([
      adjustment,
    ]);
  });

  it("reports the chance to beat control for a Bayesian result", () => {
    // The prior shrinks the lift enough that the result stops being a winner.
    const displayed = { ...stats(0.02, 0.018, 0.3), chanceToWin: 0.8 };
    const flatPrior = { ...stats(0.06, 0.02, 0.01), chanceToWin: 0.99 };
    const [advisory] =
      computeSnapshotAdvisories({
        ...args,
        statsEngine: "bayesian",
        results: [
          result("All", [
            { met_revenue: baseline },
            {
              met_revenue: {
                ...displayed,
                supplementalResults: { flatPrior },
              } as SnapshotMetric,
            },
          ]),
        ],
      }) ?? [];
    expect(advisory.evidence).toMatchObject({
      adjustment: "bayesian-prior",
      significanceChanged: true,
      displayed: { chanceToBeatControl: 0.8 },
      withoutAdjustment: { chanceToBeatControl: 0.99 },
    });
  });

  it("writes an absolute effect without a percent sign", () => {
    const [advisory] =
      computeSnapshotAdvisories({
        ...args,
        differenceType: "absolute",
        results: [
          result("All", [
            { met_revenue: baseline },
            {
              met_revenue: variationWithCuped(
                stats(2.5, 0.9, SIGNIFICANT),
                stats(-1.5, 1, SIGNIFICANT),
              ),
            },
          ]),
        ],
      }) ?? [];
    expect(advisory.message).toContain(": +2.5 with it, -1.5 without. ");
  });

  it.each([
    [
      "relative" as const,
      [0.0004, -0.0003, 0.0001],
      "+0.04% with it, -0.03% without",
    ],
    [
      "absolute" as const,
      [1.23e-7, -4.5e-8, 1e-8],
      "+0.000000123 with it, -0.000000045 without",
    ],
  ])(
    "writes small %s effects with enough digits to tell them apart",
    (differenceType, [lift, unadjustedLift, standardError], text) => {
      const [advisory] =
        computeSnapshotAdvisories({
          ...args,
          differenceType,
          results: [
            result("All", [
              { met_revenue: baseline },
              {
                met_revenue: variationWithCuped(
                  stats(lift, standardError, SIGNIFICANT),
                  stats(unadjustedLift, standardError, SIGNIFICANT),
                ),
              },
            ]),
          ],
        }) ?? [];
      expect(advisory.message).toContain(`: ${text}. `);
    },
  );

  it("leaves out numbers that are not finite", () => {
    const unadjusted = {
      ...stats(-0.04, 0.02, SIGNIFICANT),
      ci: [-Infinity, 0],
    };
    const [advisory] =
      computeSnapshotAdvisories({
        ...args,
        results: [
          result("All", [
            { met_revenue: baseline },
            {
              met_revenue: variationWithCuped(
                stats(0.05, 0.018, SIGNIFICANT),
                unadjusted,
              ),
            },
          ]),
        ],
      }) ?? [];
    expect(advisory.evidence?.withoutAdjustment).toEqual({
      percentChange: -0.04,
      ciHigh: 0,
      pValue: SIGNIFICANT,
    });
  });

  it("rounds away subnormal numbers that break JSON parsers", () => {
    const [advisory] =
      computeSnapshotAdvisories({
        ...args,
        results: [
          result("All", [
            { met_revenue: baseline },
            {
              met_revenue: variationWithCuped(
                stats(0.05, 0.018, 2.7e-313),
                stats(-0.04, 0.02, SIGNIFICANT),
              ),
            },
          ]),
        ],
      }) ?? [];
    expect(advisory.evidence?.displayed).toMatchObject({ pValue: 0 });
  });

  it("is undefined when there are no results", () => {
    expect(computeSnapshotAdvisories({ ...args, results: [] })).toBeUndefined();
  });

  it("is empty when nothing is large", () => {
    const advisories = computeSnapshotAdvisories({
      ...args,
      results: [
        result("All", [{ met_revenue: baseline }, { met_revenue: smallShift }]),
      ],
    });
    expect(advisories).toEqual([]);
  });

  it("names the dimension value for a breakdown", () => {
    const advisories = computeSnapshotAdvisories({
      ...args,
      isDimensionBreakdown: true,
      results: [
        result("US", [{ met_revenue: baseline }, { met_revenue: signFlip }]),
        result("CA", [{ met_revenue: baseline }, { met_revenue: smallShift }]),
      ],
    });
    expect(advisories).toHaveLength(1);
    expect(advisories?.[0].subject).toEqual({
      metricId: "met_revenue",
      variationId: "var_1",
      dimensionValue: "US",
    });
    expect(advisories?.[0].message).toContain(
      'for "Variation 1" in dimension value "US": ',
    );
  });

  it("does not call the overall result a dimension value", () => {
    const [advisory] =
      computeSnapshotAdvisories({
        ...args,
        results: [
          result("All", [{ met_revenue: baseline }, { met_revenue: signFlip }]),
        ],
      }) ?? [];
    expect(advisory.subject).not.toHaveProperty("dimensionValue");
    expect(advisory.message).not.toContain("dimension value");
  });

  it("gives one entry per flagged variation", () => {
    const advisories = computeSnapshotAdvisories({
      ...args,
      results: [
        result("All", [
          { met_revenue: baseline },
          { met_revenue: signFlip },
          { met_revenue: signFlip },
        ]),
      ],
    });
    expect(advisories?.map((a) => a.subject?.variationId)).toEqual([
      "var_1",
      "var_2",
    ]);
  });

  it("gives no advisory for a variation that was removed", () => {
    const advisories = computeSnapshotAdvisories({
      ...args,
      variations: [variations[0], null, variations[2]],
      results: [
        result("All", [
          { met_revenue: baseline },
          { met_revenue: signFlip },
          { met_revenue: signFlip },
        ]),
      ],
    });
    expect(advisories?.map((a) => a.subject?.variationId)).toEqual(["var_2"]);
  });

  it("skips metric ids that are not in the metric map", () => {
    const advisories = computeSnapshotAdvisories({
      ...args,
      results: [
        result("All", [
          { "met_revenue?dim:country=US": baseline },
          { "met_revenue?dim:country=US": signFlip },
        ]),
      ],
    });
    expect(advisories).toEqual([]);
  });

  it("lists the most severe first and keeps only the top few", () => {
    // Each metric's shift grows with its number, so the severity rises.
    const metricIds = Array.from(
      { length: MAX_API_ADVISORIES + 2 },
      (_, i) => `met_${i}`,
    );
    const map = new Map(
      metricIds.map((id) => [
        id,
        {
          id,
          name: id,
          metricType: "mean",
        } as unknown as ExperimentMetricInterface,
      ]),
    );
    const withShift = (i: number) =>
      variationWithCuped(
        stats(0.05, 0.018, SIGNIFICANT),
        stats(0.05 + 0.07 + i * 0.01, 0.02, SIGNIFICANT),
      );
    const advisories = computeSnapshotAdvisories({
      ...args,
      metricMap: map,
      results: [
        result("All", [
          Object.fromEntries(metricIds.map((id) => [id, baseline])),
          Object.fromEntries(metricIds.map((id, i) => [id, withShift(i)])),
        ]),
      ],
    });
    expect(advisories?.map((a) => a.subject?.metricId)).toEqual(
      metricIds.slice(2).reverse(),
    );
  });

  it("lists goal metrics first, then guardrails, then the rest", () => {
    // The shift, and so the severity, is largest on the secondary metric and
    // smallest on the goal.
    const withShift = (shift: number) =>
      variationWithCuped(
        stats(0.05, 0.018, SIGNIFICANT),
        stats(0.05 + shift, 0.02, SIGNIFICANT),
      );
    const advisories = computeSnapshotAdvisories({
      ...args,
      metricRoles: {
        goalMetrics: ["met_revenue"],
        guardrailMetrics: ["met_orders"],
      },
      results: [
        result("All", [
          {
            met_clicks: baseline,
            met_orders: baseline,
            met_revenue: baseline,
          },
          {
            met_clicks: withShift(0.12),
            met_orders: withShift(0.1),
            met_revenue: withShift(0.08),
          },
        ]),
      ],
    });
    expect(advisories?.map((a) => a.subject?.metricId)).toEqual([
      "met_revenue",
      "met_orders",
      "met_clicks",
    ]);
  });
});
