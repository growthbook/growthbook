import { MAX_FUNNEL_STEPS } from "../src/funnels";
import {
  postFactMetricValidator,
  postMetricValidator,
  putMetricValidator,
  updateFactMetricValidator,
} from "../src/validators";
import { normalizeLegacyFactMetricInput } from "../src/validators/fact-metric-legacy-input";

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

describe("Legacy names on Fact Metric input", () => {
  const mean = { factTableId: "ft_orders", column: "amount" };
  const bare = { factTableId: "ft_orders" };

  it.each<[string, Record<string, unknown>, Record<string, unknown>]>([
    [
      "binomial type",
      { type: "binomial", numerator },
      { metricType: "proportion", numerator },
    ],
    [
      "binomial metricType",
      { metricType: "binomial", numerator },
      { metricType: "proportion", numerator },
    ],
    [
      "count without a column",
      { type: "count", numerator: bare },
      {
        metricType: "mean",
        numerator: { ...bare, column: "$$count", aggregation: "sum" },
      },
    ],
    [
      "count with a column and aggregation",
      { type: "count", numerator: { ...mean, aggregation: "max" } },
      { metricType: "mean", numerator: { ...mean, aggregation: "max" } },
    ],
    [
      "count with an empty column",
      { type: "count", numerator: { ...bare, column: "" } },
      {
        metricType: "mean",
        numerator: { ...bare, column: "$$count", aggregation: "sum" },
      },
    ],
    [
      "duration with a column",
      { metricType: "duration", numerator: mean },
      { metricType: "mean", numerator: { ...mean, aggregation: "sum" } },
    ],
    [
      "revenue with a column",
      { type: "revenue", numerator: mean },
      { metricType: "mean", numerator: { ...mean, aggregation: "sum" } },
    ],
    [
      "a current type value",
      { type: "ratio", numerator },
      { metricType: "ratio", numerator },
    ],
    [
      "type agreeing with metricType",
      { type: "binomial", metricType: "proportion" },
      { metricType: "proportion" },
    ],
    ["goal decrease", { goal: "decrease" }, { inverse: true }],
    [
      "behavior goal increase",
      { behavior: { goal: "increase" } },
      { inverse: false },
    ],
    [
      "conversion window and delay hours",
      { conversionWindowHours: 72, conversionDelayHours: 24 },
      {
        windowSettings: {
          type: "conversion",
          windowValue: 72,
          windowUnit: "hours",
          delayValue: 24,
          delayUnit: "hours",
        },
      },
    ],
    [
      "behavior conversion window start and end",
      { behavior: { conversionWindowStart: 24, conversionWindowEnd: 72 } },
      {
        windowSettings: {
          type: "conversion",
          delayValue: 24,
          delayUnit: "hours",
          windowValue: 48,
          windowUnit: "hours",
        },
      },
    ],
    [
      "behavior windowSettings",
      { behavior: { windowSettings: { type: "lookback", delayHours: 2 } } },
      { windowSettings: { type: "lookback", delayHours: 2 } },
    ],
    [
      "cap",
      { cap: 100 },
      { cappingSettings: { type: "absolute", value: 100 } },
    ],
    [
      "cap of zero",
      { behavior: { cap: 0 } },
      { cappingSettings: { type: "none" } },
    ],
    [
      "percentile capping",
      { behavior: { capping: "percentile", capValue: 0.99 } },
      { cappingSettings: { type: "percentile", value: 0.99 } },
    ],
    [
      "percentile capping of zero",
      { behavior: { capping: "percentile", capValue: 0 } },
      { cappingSettings: { type: "none" } },
    ],
    [
      "absolute capping of zero",
      { capping: "absolute", capValue: 0 },
      { cappingSettings: { type: "none" } },
    ],
    ["null capping", { capping: null }, { cappingSettings: { type: "none" } }],
    [
      "behavior cappingSettings with a null type",
      { behavior: { cappingSettings: { type: null } } },
      { cappingSettings: { type: "none" } },
    ],
    [
      "behavior settings moved to the top level",
      {
        behavior: {
          priorSettings: {
            override: false,
            proper: false,
            mean: 0,
            stddev: 0.3,
          },
          minPercentChange: 0.01,
          maxPercentChange: 0.5,
          minSampleSize: 100,
          targetMDE: 0.1,
          riskThresholdSuccess: 0.001,
          riskThresholdDanger: 0.01,
        },
      },
      {
        priorSettings: { override: false, proper: false, mean: 0, stddev: 0.3 },
        minPercentChange: 0.01,
        maxPercentChange: 0.5,
        minSampleSize: 100,
        targetMDE: 0.1,
        riskThresholdSuccess: 0.001,
        riskThresholdDanger: 0.01,
      },
    ],
    [
      "unlisted behavior keys left nested",
      { behavior: { goal: "decrease", unknown: 1 } },
      { inverse: true, behavior: { unknown: 1 } },
    ],
    [
      "null legacy keys",
      { metricType: "mean", cap: null, type: undefined, behavior: null },
      { metricType: "mean" },
    ],
    [
      "a null behavior key beside a top-level key",
      { cap: 5, behavior: { cap: null } },
      { cappingSettings: { type: "absolute", value: 5 } },
    ],
    ["a null behavior key", { behavior: { priorSettings: null } }, {}],
    [
      "null behavior capping",
      { behavior: { capping: null } },
      { cappingSettings: { type: "none" } },
    ],
  ])("translates %s", (_, input, expected) => {
    expect(normalizeLegacyFactMetricInput(input)).toEqual({
      ok: true,
      body: expected,
    });
  });

  it.each<[string, Record<string, unknown>, string[], string]>([
    [
      "duration without a column",
      { type: "duration", numerator: bare },
      ["type"],
      'type "duration" is a legacy metric type. Use metricType "mean" and set numerator.column to the column that holds the duration.',
    ],
    [
      "revenue without a column",
      { metricType: "revenue" },
      ["metricType"],
      'type "revenue" is a legacy metric type. Use metricType "mean" and set numerator.column to the column that holds the revenue amount.',
    ],
    [
      "revenue with an empty column",
      { type: "revenue", numerator: { ...bare, column: "" } },
      ["type"],
      'type "revenue" is a legacy metric type. Use metricType "mean" and set numerator.column to the column that holds the revenue amount.',
    ],
    [
      "count without a numerator",
      { metricType: "count" },
      ["metricType"],
      'type "count" is a legacy metric type. Use metricType "mean" and send numerator { factTableId, column }; column defaults to "$$count" when omitted.',
    ],
    [
      "conversionDelayHours without conversionWindowHours",
      { conversionDelayHours: 2 },
      ["conversionDelayHours"],
      "Send conversionWindowHours with conversionDelayHours, or use windowSettings.",
    ],
    [
      "type disagreeing with metricType",
      { type: "binomial", metricType: "mean" },
      ["type"],
      "Send either type or metricType, not both. type is the legacy name for metricType.",
    ],
    [
      "behavior ignoreNulls",
      { behavior: { ignoreNulls: true } },
      ["behavior", "ignoreNulls"],
      'ignoreNulls is not supported on Fact Metrics. For a close match, use metricType "ratio" with denominator { factTableId, column: "$$distinctUsers", rowFilters: [{ operator: "!=", column, values: ["0"] }] }, with the Fact Table and column from the numerator. If the numerator column is "$$count", leave out rowFilters.',
    ],
    [
      "a metric ID denominator",
      { denominator: "met_abc" },
      ["denominator"],
      'denominator must be an object, not a metric ID. To divide by another value, use metricType "ratio" with denominator { factTableId, column, aggregation }.',
    ],
    [
      "sql",
      { sql: "SELECT 1" },
      ["sql"],
      "sql is not supported on Fact Metrics. Create a Fact Table with your SQL (POST /api/v1/fact-tables) and set numerator.factTableId to its ID.",
    ],
    [
      "sqlBuilder",
      { sqlBuilder: {} },
      ["sqlBuilder"],
      "sqlBuilder is not supported on Fact Metrics. Create a Fact Table for the table (POST /api/v1/fact-tables) and set numerator.factTableId to its ID.",
    ],
    [
      "queryFormat",
      { queryFormat: "sql" },
      ["queryFormat"],
      "queryFormat is not supported on Fact Metrics. Create a Fact Table with your SQL (POST /api/v1/fact-tables) and set numerator.factTableId to its ID.",
    ],
    [
      "mixpanel",
      { mixpanel: {} },
      ["mixpanel"],
      "mixpanel is not supported on Fact Metrics. To create a metric on a Mixpanel Data Source, use POST /api/v1/metrics.",
    ],
    [
      "datasourceId",
      { datasourceId: "ds_1" },
      ["datasourceId"],
      "datasourceId is not set on Fact Metrics. The Data Source comes from the Fact Table in numerator.factTableId.",
    ],
    [
      "userIdTypes",
      { userIdTypes: ["user_id"] },
      ["userIdTypes"],
      "userIdTypes is not set on Fact Metrics. Identifier types come from the Fact Table in numerator.factTableId.",
    ],
    [
      "windowSettings with a legacy window key",
      { windowSettings: { type: "conversion" }, conversionWindowHours: 72 },
      ["conversionWindowHours"],
      "Send either windowSettings or conversionWindowHours, not both. conversionWindowHours is a legacy name; use windowSettings.",
    ],
    [
      "behavior windowSettings with a legacy window key",
      {
        behavior: { windowSettings: { type: "conversion" } },
        conversionDelayHours: 1,
      },
      ["conversionDelayHours"],
      "Send either windowSettings or conversionDelayHours, not both. conversionDelayHours is a legacy name; use windowSettings.",
    ],
    [
      "cappingSettings with a legacy cap key",
      { cappingSettings: { type: "none" }, behavior: { cap: 5 } },
      ["behavior", "cap"],
      "Send either cappingSettings or behavior.cap, not both. behavior.cap is a legacy name; use cappingSettings.",
    ],
    [
      "cap with capping",
      { cap: 5, capping: "absolute", capValue: 5 },
      ["cap"],
      "Send either cap or capping with capValue, not both. Use cappingSettings { type, value }.",
    ],
    [
      "a key at the top level and in behavior",
      { goal: "increase", behavior: { goal: "decrease" } },
      ["behavior", "goal"],
      "Send goal either at the top level or in behavior, not both.",
    ],
    [
      "windowSettings at the top level and in behavior",
      {
        windowSettings: { type: "conversion" },
        behavior: { windowSettings: { type: "conversion" } },
      },
      ["behavior", "windowSettings"],
      "Send either windowSettings or behavior.windowSettings, not both. behavior.windowSettings is a legacy name; use windowSettings.",
    ],
    [
      "cappingSettings at the top level and in behavior",
      {
        cappingSettings: { type: "none" },
        behavior: { cappingSettings: { type: "none" } },
      },
      ["behavior", "cappingSettings"],
      "Send either cappingSettings or behavior.cappingSettings, not both. behavior.cappingSettings is a legacy name; use cappingSettings.",
    ],
    [
      "capping without capValue",
      { behavior: { capping: "percentile" } },
      ["behavior", "capValue"],
      "behavior.capValue is required when capping is set. Or use cappingSettings { type, value }.",
    ],
    [
      "capValue without capping",
      { capValue: 0.9 },
      ["capValue"],
      "capping is required when capValue is set. Or use cappingSettings { type, value }.",
    ],
    [
      "only conversionWindowStart",
      { conversionWindowStart: 1 },
      ["conversionWindowStart"],
      "Send both conversionWindowStart and conversionWindowEnd, or neither. Or use windowSettings.",
    ],
    [
      "conversionWindowEnd not after conversionWindowStart",
      { conversionWindowStart: 5, conversionWindowEnd: 5 },
      ["conversionWindowEnd"],
      "conversionWindowEnd must be greater than conversionWindowStart.",
    ],
    [
      "hours keys with start and end",
      {
        conversionWindowHours: 5,
        conversionWindowStart: 1,
        conversionWindowEnd: 2,
      },
      ["conversionWindowStart"],
      "Send either conversionWindowStart and conversionWindowEnd, or conversionWindowHours and conversionDelayHours, not both. Or use windowSettings.",
    ],
    [
      "a behavior that is not an object",
      { behavior: "binomial" },
      ["behavior"],
      "behavior must be an object.",
    ],
    [
      "goal sent with inverse",
      { goal: "decrease", inverse: false },
      ["goal"],
      "Send either inverse or goal, not both. goal is a legacy name; use inverse.",
    ],
    [
      "behavior goal sent with inverse",
      { inverse: true, behavior: { goal: "increase" } },
      ["behavior", "goal"],
      "Send either inverse or behavior.goal, not both. behavior.goal is a legacy name; use inverse.",
    ],
    [
      "a goal that is not increase or decrease",
      { goal: "lower" },
      ["goal"],
      'goal must be "increase" or "decrease". goal is a legacy name; use inverse.',
    ],
    [
      "a behavior goal that is not increase or decrease",
      { behavior: { goal: true } },
      ["behavior", "goal"],
      'behavior.goal must be "increase" or "decrease". behavior.goal is a legacy name; use inverse.',
    ],
  ])("rejects %s", (_, input, path, message) => {
    expect(normalizeLegacyFactMetricInput(input)).toEqual({
      ok: false,
      issues: [{ path, message }],
    });
  });

  const legacyBehaviorKeys = [
    ...new Set(
      [postMetricValidator, putMetricValidator].flatMap((v) =>
        Object.keys(v.bodySchema.shape.behavior.unwrap().shape),
      ),
    ),
  ];

  it.each(legacyBehaviorKeys)(
    "recognizes behavior.%s from the legacy Metrics API",
    (key) => {
      expect(
        normalizeLegacyFactMetricInput({ [key]: 1, behavior: { [key]: 1 } }),
      ).toMatchObject({
        ok: false,
        issues: expect.arrayContaining([
          expect.objectContaining({ path: ["behavior", key] }),
        ]),
      });
    },
  );

  it("returns a body without legacy names unchanged", () => {
    const body = { name: "Purchases", metricType: "proportion", numerator };
    expect(normalizeLegacyFactMetricInput(body)).toEqual({ ok: true, body });
    expect(
      (normalizeLegacyFactMetricInput(body) as { body: unknown }).body,
    ).toBe(body);
  });

  it("reports every legacy problem in one response", () => {
    const result = normalizeLegacyFactMetricInput({
      sql: "SELECT 1",
      type: "duration",
      capValue: 1,
    });
    expect(result.ok).toBe(false);
    expect(!result.ok && result.issues.map((i) => i.path)).toEqual([
      ["sql"],
      ["type"],
      ["capValue"],
    ]);
  });

  it("surfaces legacy problems through the create validator", () => {
    const result = postFactMetricValidator.bodySchema.safeParse({
      name: "Duration",
      type: "duration",
      numerator: bare,
    });
    expect(result.success).toBe(false);
    expect(result.error?.issues).toMatchObject([
      { path: ["type"], message: expect.stringMatching(/legacy metric type/) },
    ]);
  });

  it("translates legacy names through the update validator", () => {
    expect(
      updateFactMetricValidator.bodySchema.parse({ behavior: { cap: 10 } }),
    ).toEqual({ cappingSettings: { type: "absolute", value: 10 } });
  });
});
