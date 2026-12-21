import { ExperimentMetricInterface } from "shared/experiments";
import { MetricDefaults } from "shared/types/organization";
import { ApiAdvisory, MAX_API_ADVISORIES } from "shared/validators";
import { DimensionFindingComputedRow } from "shared/enterprise";
import { ExperimentInterface } from "shared/types/experiment";
import {
  ExperimentSnapshotInterface,
  SnapshotMetric,
} from "shared/types/experiment-snapshot";
import { ReqContext } from "back-end/types/request";
import { getDimensionFindingsForSnapshot } from "back-end/src/enterprise/services/dimensionFindingsRead";
import {
  computeSnapshotAdvisories,
  getSnapshotAdvisories,
  mergeAdvisories,
  toDimensionFindingAdvisories,
} from "back-end/src/api/experiments/snapshotAdvisories";

jest.mock("back-end/src/enterprise/services/dimensionFindingsRead", () => ({
  getDimensionFindingsForSnapshot: jest.fn(),
}));

const mockGetFindings = getDimensionFindingsForSnapshot as jest.MockedFunction<
  typeof getDimensionFindingsForSnapshot
>;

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

describe("mergeAdvisories", () => {
  const roles = { goalMetrics: ["met_goal"], guardrailMetrics: ["met_gr"] };

  const advisories = (
    type: string,
    metricId: string,
    count: number,
  ): ApiAdvisory[] =>
    Array.from({ length: count }, (_, i) => ({
      type,
      kind: "insight" as const,
      message: `${type}-${metricId}-${i}`,
      subject: { metricId },
    }));

  const findings = (metricId: string, count: number) =>
    advisories("dimension-finding", metricId, count);
  const adjustments = (metricId: string, count: number) =>
    advisories("metric-adjustment-impact", metricId, count);

  const messages = (merged: ApiAdvisory[]) => merged.map((a) => a.message);

  it("leaves adjustments alone when there are no findings", () => {
    const only = adjustments("met_goal", MAX_API_ADVISORIES);

    expect(mergeAdvisories(only, [], roles)).toEqual(only);
  });

  it("gives findings the whole cap when there are no adjustments", () => {
    expect(mergeAdvisories([], findings("met_goal", 20), roles)).toHaveLength(
      MAX_API_ADVISORIES,
    );
  });

  it("fills from goal findings first, with no floor for either kind", () => {
    const merged = mergeAdvisories(
      adjustments("met_goal", MAX_API_ADVISORIES),
      findings("met_goal", MAX_API_ADVISORIES),
      roles,
    );

    expect(merged).toHaveLength(MAX_API_ADVISORIES);
    // A whole cap of goal findings leaves no room for anything else.
    expect(merged.every((a) => a.type === "dimension-finding")).toBe(true);
  });

  it("takes the next bucket once the one above runs out", () => {
    const merged = mergeAdvisories(
      adjustments("met_goal", 2),
      findings("met_goal", 3),
      roles,
    );

    expect(messages(merged)).toEqual([
      "dimension-finding-met_goal-0",
      "dimension-finding-met_goal-1",
      "dimension-finding-met_goal-2",
      "metric-adjustment-impact-met_goal-0",
      "metric-adjustment-impact-met_goal-1",
    ]);
  });

  it("orders every bucket: by metric role, then findings before adjustments", () => {
    const merged = mergeAdvisories(
      [...adjustments("met_goal", 1), ...adjustments("met_gr", 1)],
      [...findings("met_gr", 1), ...findings("met_other", 1)],
      roles,
    );

    expect(messages(merged)).toEqual([
      "metric-adjustment-impact-met_goal-0",
      "dimension-finding-met_gr-0",
      "metric-adjustment-impact-met_gr-0",
      "dimension-finding-met_other-0",
    ]);
  });

  it("ranks an advisory with no metric last", () => {
    const [orphan] = findings("met_goal", 1);
    const merged = mergeAdvisories(
      adjustments("met_goal", 1),
      [{ ...orphan, subject: undefined }],
      roles,
    );

    expect(merged[0].type).toBe("metric-adjustment-impact");
  });

  it("never exceeds the documented cap", () => {
    expect(
      mergeAdvisories(
        adjustments("met_goal", 50),
        findings("met_goal", 50),
        roles,
      ),
    ).toHaveLength(MAX_API_ADVISORIES);
  });
});

// Takes the slice fields flat, so a case states only the number it varies.
function computedRow({
  z = 5,
  lift = 0.12,
  ciLower = 0.05,
  ciUpper = 0.2,
  pValueAdjusted = 0.004,
  ...overrides
}: Partial<
  Omit<DimensionFindingComputedRow, "sliceVsRest" | "slice"> & {
    z: number | null;
    lift: number | null;
    ciLower: number | null;
    ciUpper: number | null;
    pValueAdjusted: number | null;
  }
> = {}): DimensionFindingComputedRow {
  return {
    metricId: "met_goal",
    // The key the snapshot saved, not an internal variation id.
    variationId: "1",
    value: "US",
    unitShare: 0.25,
    gap: 0,
    sliceVsRest: { z, pValueAdjusted },
    slice: { lift, ciLower, ciUpper },
    dimensionId: "exp:country",
    tier: "high",
    ...overrides,
  } as DimensionFindingComputedRow;
}

const findingMetrics = new Map<string, ExperimentMetricInterface>([
  [
    "met_goal",
    { id: "met_goal", name: "Revenue" } as ExperimentMetricInterface,
  ],
  ["met_gr", { id: "met_gr", name: "Errors" } as ExperimentMetricInterface],
]);
const findingRoles = {
  goalMetrics: ["met_goal"],
  guardrailMetrics: ["met_gr"],
};

describe("toDimensionFindingAdvisories", () => {
  const base = {
    metricMap: findingMetrics,
    variationsByKey: new Map([["1", { id: "var_1", name: "Treatment" }]]),
    metricRoles: findingRoles,
    differenceType: "relative" as const,
    limit: 10,
  };

  it("emits a dimension-finding insight for a tiered row", () => {
    const [advisory] = toDimensionFindingAdvisories({
      ...base,
      rows: [computedRow()],
    });

    expect(advisory.type).toBe("dimension-finding");
    expect(advisory.kind).toBe("insight");
    expect(advisory.subject).toEqual({
      metricId: "met_goal",
      variationId: "var_1",
      dimensionId: "exp:country",
      dimensionValue: "US",
    });
    expect(advisory.evidence).toEqual({
      tier: "high",
      slice: {
        unitShare: 0.25,
        percentChange: 0.12,
        ciLow: 0.05,
        ciHigh: 0.2,
      },
      sliceVsRest: { pValueAdjusted: 0.004 },
    });
    // The p-value is the slice against the rest; the effect is within the
    // slice, and the message must not read as one against the rest.
    expect(advisory.message).toBe(
      'Strong evidence that "Revenue" for "Treatment" differs between units where country is "US" and the rest (adjusted p-value 0.004): +12.0% within that slice, which is 25.0% of units.',
    );
  });

  it("emits nothing below the high tier", () => {
    // Only the strongest tier is surfaced for now.
    expect(
      toDimensionFindingAdvisories({
        ...base,
        rows: [computedRow({ tier: "some", pValueAdjusted: 0.03 })],
      }),
    ).toEqual([]);
  });

  it.each([
    ["an exploratory row with no tier", { tier: null, pValueAdjusted: null }],
    ["a row whose variation was removed", { variationId: "7" }],
    ["a row whose metric is gone", { metricId: "met_gone" }],
  ])("drops %s", (_label, overrides) => {
    expect(
      toDimensionFindingAdvisories({ ...base, rows: [computedRow(overrides)] }),
    ).toEqual([]);
  });

  it("renders a relative effect as a percentage and an absolute one plainly", () => {
    const [relative] = toDimensionFindingAdvisories({
      ...base,
      rows: [computedRow()],
    });
    const [absolute] = toDimensionFindingAdvisories({
      ...base,
      differenceType: "absolute",
      rows: [computedRow()],
    });

    expect(relative.message).toContain("+12.0%");
    expect(absolute.message).toContain("+0.12");
  });

  it("leaves a null interval bound out of the evidence", () => {
    const [advisory] = toDimensionFindingAdvisories({
      ...base,
      rows: [computedRow({ ciLower: null, lift: null })],
    });

    expect(advisory.evidence?.slice).toEqual({ unitShare: 0.25, ciHigh: 0.2 });
  });

  it("never emits internal fields", () => {
    const [advisory] = toDimensionFindingAdvisories({
      ...base,
      rows: [computedRow()],
    });

    expect(advisory.evidence).not.toHaveProperty("z");
    expect(advisory.evidence).not.toHaveProperty("gap");
    expect(advisory.evidence).not.toHaveProperty("error");
  });

  it("orders goal metrics first, then by adjusted p-value", () => {
    const advisories = toDimensionFindingAdvisories({
      ...base,
      rows: [
        computedRow({ metricId: "met_gr", value: "guardrail" }),
        computedRow({ pValueAdjusted: 0.002, value: "best" }),
        computedRow({ pValueAdjusted: 0.008, value: "second" }),
      ],
    });

    expect(
      advisories.map(
        (a) => (a.subject as { dimensionValue: string }).dimensionValue,
      ),
    ).toEqual(["best", "second", "guardrail"]);
  });

  it("respects the limit", () => {
    expect(
      toDimensionFindingAdvisories({
        ...base,
        limit: 2,
        rows: [
          computedRow({ value: "a" }),
          computedRow({ value: "b" }),
          computedRow({ value: "c" }),
        ],
      }),
    ).toHaveLength(2);
  });

  it.each([
    ["exp:country", "country"],
    ["pre:date", "date"],
    ["dim_abc123", "dim_abc123"],
  ])("labels the dimension %s as %s", (dimensionId, label) => {
    const [advisory] = toDimensionFindingAdvisories({
      ...base,
      rows: [computedRow({ dimensionId })],
    });

    expect(advisory.message).toContain(`${label} is "US"`);
  });
});

describe("getSnapshotAdvisories with dimension findings", () => {
  // Keys and internal ids differ, which is the normal case: the stored row
  // carries the key and the response must carry the id.
  const experiment = {
    id: "exp_1",
    project: "",
    phases: [{ variations: [] }],
    variations: [
      { id: "var_ctl", key: "0", name: "Control" },
      { id: "var_trt", key: "1", name: "Treatment" },
    ],
  } as unknown as ExperimentInterface;

  const snapshot = {
    id: "snp_main",
    phase: 0,
    dimension: null,
    settings: {
      variations: [
        { id: "0", weight: 0.5 },
        { id: "1", weight: 0.5 },
      ],
      goalMetrics: ["met_goal"],
      guardrailMetrics: [],
    },
    analyses: [
      {
        settings: { statsEngine: "frequentist", differenceType: "relative" },
        results: [{ name: "", srm: 1, variations: [] }],
      },
    ],
  } as unknown as ExperimentSnapshotInterface;

  // The real significance settings resolve from these, so only the findings
  // read is stubbed.
  const context = {
    org: { id: "org_1", settings: {} },
    getProjects: async () => [],
  } as unknown as ReqContext;

  beforeEach(() => {
    jest.clearAllMocks();
  });

  function findings(overrides = {}) {
    return {
      experiment: "exp_1",
      phase: 0,
      snapshotId: "snp_main",
      status: "done" as const,
      dimensions: {},
      familySize: 1,
      testsByMetric: {},
      rows: [computedRow()],
      ...overrides,
    };
  }

  it("translates the stored variation key to the experiment's variation id", async () => {
    mockGetFindings.mockResolvedValue(findings());

    const result = await getSnapshotAdvisories({
      context,
      experiment,
      snapshot,
      metricMap: findingMetrics,
    });

    const finding = result?.advisories.items.find(
      (a) => a.type === "dimension-finding",
    );
    expect((finding?.subject as { variationId: string }).variationId).toBe(
      "var_trt",
    );
    expect(result?.advisories.status).toBe("done");
  });

  it("emits nothing for a row whose variation is no longer in the phase", async () => {
    mockGetFindings.mockResolvedValue(
      findings({ rows: [computedRow({ variationId: "9" })] }),
    );

    const result = await getSnapshotAdvisories({
      context,
      experiment,
      snapshot,
      metricMap: findingMetrics,
    });

    expect(
      result?.advisories.items.filter((a) => a.type === "dimension-finding"),
    ).toEqual([]);
  });

  it("withholds findings while dimensions are still landing", async () => {
    // Their p-values are corrected over the dimensions done so far, so a tier
    // can weaken later: publishing now would mean retracting it.
    mockGetFindings.mockResolvedValue(findings({ status: "analyzing" }));

    const result = await getSnapshotAdvisories({
      context,
      experiment,
      snapshot,
      metricMap: findingMetrics,
    });

    expect(result?.advisories.status).toBe("analyzing");
    expect(
      result?.advisories.items.filter((a) => a.type === "dimension-finding"),
    ).toEqual([]);
  });

  it("keeps the adjustment advisories when the findings read fails", async () => {
    mockGetFindings.mockRejectedValue(new Error("findings unavailable"));

    const result = await getSnapshotAdvisories({
      context,
      experiment,
      snapshot,
      metricMap: findingMetrics,
    });

    expect(result).toEqual({ advisories: { items: [] } });
  });

  it("reads no findings for a dimension breakdown", async () => {
    await getSnapshotAdvisories({
      context,
      experiment,
      snapshot: { ...snapshot, dimension: "exp:country" },
      metricMap: findingMetrics,
    });

    expect(mockGetFindings).not.toHaveBeenCalled();
  });
});
