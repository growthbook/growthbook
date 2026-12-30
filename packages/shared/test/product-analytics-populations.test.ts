import {
  encodeExplorationConfig,
  decodeExplorationConfigJson,
  getPopulationCacheKey,
  parseMetricExplorationPopulation,
  buildFactTableStepQueryInput,
  checkSavedPopulation,
  resolvePowerPopulation,
} from "shared/enterprise";
import {
  MetricExplorationConfig,
  explorationPopulationValidator,
  metricTypeValidator,
  explorationConfigValidator,
  productAnalyticsExplorationValidator,
  FactTablePopulationStep,
  factTablePopulationStepValidator,
} from "shared/validators";
import { FactMetricInterface } from "shared/types/fact-table";
import {
  ALL_METRICS,
  DAILY,
  POPULATION_ID,
  Results,
  explore,
  generate,
  loggedIn,
  mobileRevenueOver10,
  mobileUsers,
  purchaseDevices,
  purchasers,
  repeatPurchasers,
  revenue,
  revenuePerPurchase,
  run,
  savedPopulationFor,
  table,
  violations,
} from "./product-analytics-populations.fixture";

describe("metric explorations with a population", () => {
  // Proportions report: numerator = members who converted (null when none did,
  // as without a population), denominator = members with any matching
  // activity, and populationCount = all members in the bucket.
  it.each<[string, MetricExplorationConfig, Results]>([
    [
      "applies one population to every metric (mobile users spending over $10 that day)",
      explore({
        metrics: [purchasers, loggedIn],
        population: mobileRevenueOver10,
      }),
      {
        // Members: Alice ($12) and the NULL user ($99). Both purchased; neither
        // logged in.
        "2026-09-01": {
          populationCount: 2,
          values: [
            [2, 2],
            [null, 0],
          ],
        },
        // Members: Erin ($20, purchased) and Gina ($15, logged in).
        "2026-09-02": {
          populationCount: 2,
          values: [
            [1, 1],
            [1, 1],
          ],
        },
        // Frank has events but spent $0: with no members, the day has no row,
        // as a day with no activity has none without a population.
      },
    ],
    [
      "evaluates membership over the whole range for an overall total",
      explore({
        metrics: [purchasers, loggedIn],
        population: mobileRevenueOver10,
        overall: true,
      }),
      {
        // Members: Alice ($12), Erin ($20), Gina ($15), the NULL user ($99).
        // Bob's $5 doesn't qualify.
        // Purchased: Alice, Erin, NULL user. Logged in: Alice, Gina.
        overall: {
          populationCount: 4,
          values: [
            [3, 3],
            [2, 2],
          ],
        },
      },
    ],
    [
      "uses row filters alone when there's no aggregate condition",
      explore({ metrics: [purchasers], population: mobileUsers() }),
      {
        // Members: Alice, Bob, NULL user. Alice and the NULL user purchased.
        "2026-09-01": { populationCount: 3, values: [[2, 2]] },
        // Members: Alice, Bob, Erin, Gina. Bob and Erin purchased.
        "2026-09-02": { populationCount: 4, values: [[2, 2]] },
        // Member: Frank, who didn't purchase.
        "2026-09-03": { populationCount: 1, values: [[null, 0]] },
      },
    ],
    [
      "supports a row-count condition (at least two mobile events that day)",
      explore({
        metrics: [purchasers],
        population: mobileUsers({
          aggregateFilter: ">=2",
          aggregateFilterColumn: "$$count",
        }),
      }),
      {
        "2026-09-01": { populationCount: 1, values: [[1, 1]] }, // Alice (2 purchases)
        "2026-09-02": { populationCount: 1, values: [[1, 1]] }, // Bob (login + purchase)
      },
    ],
    [
      "requires population activity even when the condition accepts zero (mobile spend <= $0)",
      explore({
        metrics: [purchasers],
        population: mobileUsers({
          aggregateFilter: "<=0",
          aggregateFilterColumn: "revenue",
        }),
      }),
      {
        // Bob qualifies; Carol's desktop-only $0 doesn't make her a member.
        "2026-09-01": { populationCount: 1, values: [[null, 0]] },
        "2026-09-02": { populationCount: 1, values: [[null, 0]] }, // Alice ($0 login)
        "2026-09-03": { populationCount: 1, values: [[null, 0]] }, // Frank ($0 login)
      },
    ],
    [
      "still applies the metric's own conditions within the population",
      explore({ metrics: [repeatPurchasers], population: mobileUsers() }),
      {
        // Members: Alice, Bob, NULL user. Only Alice made 2 purchases. Dylan
        // made 6 but on desktop, so isn't a member.
        "2026-09-01": { populationCount: 3, values: [[1, 1]] },
        // Bob and Erin made one purchase each.
        "2026-09-02": { populationCount: 4, values: [[null, 0]] },
        "2026-09-03": { populationCount: 1, values: [[null, 0]] },
      },
    ],
    [
      "limits mean metrics to members, mixed with a proportion",
      explore({
        metrics: [revenue, purchaseDevices, purchasers],
        population: mobileUsers(),
      }),
      {
        // Members: Alice, Bob, NULL user. Revenue is $12 + $99 from the two
        // purchasers; Dylan's desktop $21 is left out. Bob has no purchases,
        // so he isn't in any metric's denominator.
        "2026-09-01": {
          populationCount: 3,
          values: [
            [111, 2],
            [2, 2],
            [2, 2],
          ],
        },
        // Members: Alice, Bob, Erin, Gina. Bob ($5) and Erin ($20) purchased.
        "2026-09-02": {
          populationCount: 4,
          values: [
            [25, 2],
            [2, 2],
            [2, 2],
          ],
        },
        // Member: Frank, who didn't purchase.
        "2026-09-03": {
          populationCount: 1,
          values: [
            [null, 0],
            [null, 0],
            [null, 0],
          ],
        },
      },
    ],
    [
      "returns an empty overall row when nothing happened in the date range",
      explore({
        metrics: [purchasers],
        population: mobileRevenueOver10,
        overall: true,
        dateRange: {
          predefined: "customDateRange",
          startDate: "2025-01-01",
          endDate: "2025-01-02",
        },
      }),
      { overall: { populationCount: 0, values: [[null, 0]] } },
    ],
  ])("%s", (_, config, expected) => {
    expect(run(config)).toEqual(expected);
  });

  describe("rejected requests", () => {
    it.each<[string, MetricExplorationConfig, string]>([
      [
        "an unsupported metric listed first",
        explore({
          metrics: [revenuePerPurchase, purchasers],
          population: mobileRevenueOver10,
        }),
        'Metric "Revenue per purchase" can\'t be combined with a Population.',
      ],
      [
        "a population on a different Fact Table",
        explore({
          metrics: [purchasers],
          population: mobileUsers({
            source: { type: "factTable", factTableId: "other" },
          }),
        }),
        'Metric "Purchasers" must use the same Fact Table as the Population.',
      ],
      [
        "a population unit the Fact Table doesn't have",
        explore({
          metrics: [purchasers],
          population: mobileUsers({ unit: "anonymous_id" }),
          unit: "anonymous_id",
        }),
        "does not support identifier types: anonymous_id",
      ],
      [
        "a metric unit that doesn't match the population",
        explore({
          metrics: [purchasers],
          population: mobileRevenueOver10,
          unit: null,
        }),
        'Metric "Purchasers" must use the population\'s identifier type "user_id".',
      ],
      [
        "grouping by something other than date",
        explore({
          metrics: [purchasers],
          population: mobileRevenueOver10,
          dimensions: [
            { dimensionType: "dynamic", column: "device_type", maxValues: 5 },
          ],
        }),
        "Metrics with populations can only be grouped by one date dimension.",
      ],
      [
        "grouping by two dates",
        explore({
          metrics: [purchasers],
          population: mobileRevenueOver10,
          dimensions: [
            ...DAILY,
            { dimensionType: "date", column: null, dateGranularity: "month" },
          ],
        }),
        "Metrics with populations can only be grouped by one date dimension.",
      ],
      [
        "an invalid aggregate condition",
        explore({
          metrics: [purchasers],
          population: mobileUsers({
            aggregateFilter: "invalid",
            aggregateFilterColumn: "revenue",
          }),
        }),
        "Invalid aggregate filter",
      ],
    ])("rejects %s", (_, config, message) => {
      expect(violations(config)).toContain(message);
    });

    // Fact Tables come from the metrics, so the population's own Fact Table
    // isn't loaded; that must not read as "not found".
    it("reports only the mismatch for a population on another Fact Table", () => {
      expect(
        violations(
          explore({
            metrics: [purchasers],
            population: mobileUsers({
              source: { type: "factTable", factTableId: "other" },
            }),
          }),
        ),
      ).toBe(
        'Metric "Purchasers" must use the same Fact Table as the Population.',
      );
    });

    it("reports a missing metric rather than checking the population", () => {
      expect(
        violations(
          explore({ metrics: [purchasers], population: mobileUsers() }),
          [],
        ),
      ).toBe("Metric purchasers not found.");
    });

    it("skips the identifier type of a metric no Population can use", () => {
      expect(
        violations(
          explore({
            metrics: [revenuePerPurchase],
            population: mobileRevenueOver10,
            unit: null,
          }),
        ),
      ).toBe(
        'Metric "Revenue per purchase" can\'t be combined with a Population. Populations currently support only proportion and mean metrics, and the Population applies to every metric in the request.',
      );
    });

    it("still checks the identifier type of a metric on another Fact Table", () => {
      expect(
        violations(
          explore({
            metrics: [purchasers],
            population: mobileUsers({
              source: { type: "factTable", factTableId: "other" },
            }),
            unit: null,
          }),
        ),
      ).toBe(
        'Metric "Purchasers" must use the same Fact Table as the Population. Metric "Purchasers" must use the population\'s identifier type "user_id".',
      );
    });

    describe("the saved Population", () => {
      const config = explore({
        metrics: [purchasers],
        population: mobileUsers(),
      });
      const saved = savedPopulationFor(mobileUsers());
      const check = (savedPopulation: typeof saved) =>
        parseMetricExplorationPopulation({
          population: { populationId: POPULATION_ID, unit: "user_id" },
          savedPopulation,
          values: config.dataset.values,
          dimensions: config.dimensions,
          datasource: { id: config.datasource, settings: {} },
          metricMap: new Map(ALL_METRICS.map((m) => [m.id, m])),
          factTableMap: new Map([[table.id, table]]),
        });

      it("accepts it when it fits the request", () => {
        expect(check(saved)).toEqual({ ok: true });
      });

      describe("of experiment exposures", () => {
        const experimentPopulation = {
          ...saved,
          steps: [
            {
              source: {
                type: "experimentExposure" as const,
                experimentId: "exp_1",
              },
            },
          ],
        };
        const checkOn = (factTable: typeof table) =>
          parseMetricExplorationPopulation({
            population: { populationId: POPULATION_ID, unit: "user_id" },
            savedPopulation: experimentPopulation,
            values: config.dataset.values,
            dimensions: config.dimensions,
            datasource: { id: config.datasource, settings: {} },
            metricMap: new Map(ALL_METRICS.map((m) => [m.id, m])),
            factTableMap: new Map([[factTable.id, factTable]]),
          });

        it("fits a metric on any Fact Table with the identifier type", () => {
          expect(checkOn(table)).toEqual({ ok: true });
        });

        it("rejects a metric on a Fact Table without the identifier type", () => {
          expect(checkOn({ ...table, userIdTypes: ["anonymous_id"] })).toEqual({
            ok: false,
            violations: [
              'Metric "Purchasers" is on a Fact Table that doesn\'t support the identifier type "user_id".',
            ],
          });
        });
      });

      it.each<[string, typeof saved, string]>([
        [
          "one on another Data Source",
          { ...saved, datasource: "other" },
          "The Population must use the same Data Source as the metrics.",
        ],
        [
          "one with several steps",
          { ...saved, steps: [...saved.steps, ...saved.steps] },
          "Only Populations with a single step can be combined with metrics.",
        ],
        [
          "one without the chart's identifier type",
          { ...saved, userIdTypes: ["anonymous_id"] },
          'The Population doesn\'t support the identifier type "user_id".',
        ],
      ])("rejects %s", (_, savedPopulation, message) => {
        expect(check(savedPopulation)).toEqual({
          ok: false,
          violations: [message],
        });
      });
    });

    it("rejects a population with no metrics", () => {
      expect(
        violations(explore({ metrics: [], population: mobileUsers() })),
      ).toBe("Populations require at least one metric.");
    });

    it("rejects a mean metric with percentile capping", () => {
      const cappedRevenue = {
        ...revenue,
        cappingSettings: { type: "percentile", value: 0.99 },
      } as FactMetricInterface;
      expect(
        violations(
          explore({ metrics: [cappedRevenue], population: mobileUsers() }),
          [cappedRevenue],
        ),
      ).toBe(
        "Metric \"Revenue\" can't be combined with a Population because it uses percentile capping, which is computed across all units rather than the Population's members.",
      );
    });

    it("rejects a mean metric with percentile capping on the lower tail alone", () => {
      const cappedRevenue = {
        ...revenue,
        cappingSettings: { type: "absolute", value: 50 },
        lowerCappingSettings: { type: "percentile", value: 0.05 },
      } as FactMetricInterface;
      expect(
        violations(
          explore({ metrics: [cappedRevenue], population: mobileUsers() }),
          [cappedRevenue],
        ),
      ).toBe(
        "Metric \"Revenue\" can't be combined with a Population because it uses percentile capping, which is computed across all units rather than the Population's members.",
      );
    });

    it("accepts a mean metric with an absolute cap", () => {
      const cappedRevenue = {
        ...revenue,
        cappingSettings: { type: "absolute", value: 50 },
      } as FactMetricInterface;
      expect(
        violations(
          explore({ metrics: [cappedRevenue], population: mobileUsers() }),
          [cappedRevenue],
        ),
      ).toBe("");
    });

    it.each(
      metricTypeValidator.options.filter(
        (type) => type !== "proportion" && type !== "mean",
      ),
    )("rejects a %s metric", (metricType) => {
      const config = explore({
        metrics: [purchasers],
        population: mobileRevenueOver10,
      });
      const metric = {
        ...purchasers,
        metricType,
        numerator: metricType === "funnel" ? null : purchasers.numerator,
      } as FactMetricInterface;
      expect(violations(config, [metric])).toContain(
        "Populations currently support only proportion and mean metrics",
      );
    });
  });

  describe("request schema", () => {
    const config = explore({
      metrics: [purchasers],
      population: mobileRevenueOver10,
    });

    it("keeps the population through URLs, the public API, and saved explorations", () => {
      expect(
        explorationConfigValidator.parse(
          decodeExplorationConfigJson(encodeExplorationConfig(config)),
        ),
      ).toEqual(config);
      expect(
        productAnalyticsExplorationValidator.shape.config.parse(config),
      ).toEqual(config);
    });

    it("accepts a saved Population id and identifier type", () => {
      expect(
        explorationPopulationValidator.parse({
          populationId: POPULATION_ID,
          unit: "user_id",
        }),
      ).toEqual({ populationId: POPULATION_ID, unit: "user_id" });
    });

    it.each<[string, Record<string, unknown>]>([
      ["a missing unit", { unit: undefined }],
      ["a missing Population id", { populationId: undefined }],
      ["an inline definition", { source: mobileRevenueOver10.source }],
      ["row filters", { rowFilters: [] }],
    ])("rejects %s", (_, change) => {
      expect(
        explorationPopulationValidator.safeParse({
          populationId: POPULATION_ID,
          unit: "user_id",
          ...change,
        }).success,
      ).toBe(false);
    });
  });

  describe("generated SQL", () => {
    it("adds the population as one extra series shared by all metrics", () => {
      const { sql, orderedMetricIds } = generate(
        explore({
          metrics: [purchasers, loggedIn],
          population: mobileRevenueOver10,
        }),
      );
      // The population count isn't returned as a metric, and its columns are
      // named, not numbered after the metrics.
      expect(orderedMetricIds).toEqual([purchasers.id, loggedIn.id]);
      expect(sql).not.toMatch(/\bm2\b/);
      // The population count has no denominator column.
      expect(sql).not.toContain("population_count_denominator");
      // Each metric is read only for members, filtered in the rollup; no joins.
      expect(sql).toMatch(/WHERE\s+population_count IS NOT NULL/);
      expect(sql).not.toContain("JOIN");
    });

    // Request validation catches this first; the builder still refuses rather
    // than return a series unfiltered by membership.
    it("rejects a metric outside the population's unit", () => {
      expect(() =>
        generate(
          explore({
            metrics: [purchasers],
            population: mobileUsers({ unit: "anonymous_id" }),
          }),
        ),
      ).toThrow(
        "Every metric must use the population's Fact Table and identifier type in order to be filtered by population membership.",
      );
    });

    it.each([
      ["without a population", undefined],
      ["with a population", mobileRevenueOver10],
    ])("matches the snapshot %s", (_, population) => {
      expect(
        generate(explore({ metrics: [purchasers], population })).sql,
      ).toMatchSnapshot();
    });
  });
});

describe("metric explorations without a population", () => {
  // Hand-checked results for each metric type, to show the population changes
  // didn't affect requests without one.
  it.each<[string, FactMetricInterface, Results]>([
    [
      "proportion",
      purchasers,
      {
        "2026-09-01": { values: [[3, 3]] }, // Alice, Dylan, NULL user
        "2026-09-02": { values: [[2, 2]] }, // Bob, Erin
      },
    ],
    [
      "sum mean",
      revenue,
      {
        "2026-09-01": { values: [[132, 3]] }, // $12 + $21 + $99 over 3 purchasers
        "2026-09-02": { values: [[25, 2]] }, // $5 + $20
      },
    ],
    [
      "distinct-count mean",
      purchaseDevices,
      {
        "2026-09-01": { values: [[3, 3]] },
        "2026-09-02": { values: [[2, 2]] },
      },
    ],
    [
      "ratio",
      revenuePerPurchase,
      {
        "2026-09-01": { values: [[132, 9]] }, // $132 over 9 purchases
        "2026-09-02": { values: [[25, 2]] },
      },
    ],
  ])("reports a %s metric", (_, metric, expected) => {
    expect(run(explore({ metrics: [metric] }))).toEqual(expected);
  });

  it("reports each metric the same whether it runs alone or with others", () => {
    const metrics = [purchasers, loggedIn, revenue, purchaseDevices];
    const together = run(explore({ metrics }));
    metrics.forEach((metric, i) => {
      const alone = run(explore({ metrics: [metric] }));
      Object.entries(alone).forEach(([day, { values }]) => {
        expect(together[day].values[i]).toEqual(values[0]);
      });
    });
    // Login-only users (Carol, Gina, Frank) must not count as zero-device
    // purchasers once login rows are in the same scan.
    expect(together["2026-09-01"].values[3]).toEqual([3, 3]);
  });
});

describe("getPopulationCacheKey", () => {
  const savedPopulationKey = (step: FactTablePopulationStep) => {
    const checked = checkSavedPopulation({
      savedPopulation: {
        datasource: "ds",
        userIdTypes: ["user_id"],
        steps: [step],
      },
      unit: "user_id",
      datasource: "ds",
    });
    if (!checked.ok) throw new Error(checked.violations.join(" "));
    return getPopulationCacheKey(
      buildFactTableStepQueryInput(checked.step, "user_id"),
    );
  };

  // Every step field changes the query, so the key takes the whole step.
  // Adding a field here means deciding whether it does; a render-only field
  // must be omitted in getPopulationCacheKey.
  it("is reconsidered when a field is added to the step", () => {
    expect(Object.keys(factTablePopulationStepValidator.shape).sort()).toEqual([
      "aggregateFilter",
      "aggregateFilterColumn",
      "rowFilters",
      "source",
    ]);
  });

  // Explorations once sent the Population inline, in this shape; results
  // cached then are still served when a saved Population's key reads the same.
  it("reads the same as the inline definition it replaced", () => {
    const step = factTablePopulationStepValidator.parse({
      aggregateFilterColumn: "revenue",
      aggregateFilter: ">10",
      rowFilters: [{ column: "device", operator: "=", values: ["mobile"] }],
      source: { factTableId: "ft_1", type: "factTable" },
    });
    // Row filters were passed through then too, so only their presence counts.
    const inline = {
      source: { type: "factTable", factTableId: "ft_1" },
      rowFilters: step.rowFilters,
      aggregateFilter: ">10",
      aggregateFilterColumn: "revenue",
      unit: "user_id",
    };
    expect(JSON.stringify(savedPopulationKey(step))).toBe(
      JSON.stringify(inline),
    );
  });

  it("leaves absent aggregate fields out, as the inline definition did", () => {
    const step = factTablePopulationStepValidator.parse({
      source: { type: "factTable", factTableId: "ft_1" },
      rowFilters: [],
    });
    expect(JSON.stringify(savedPopulationKey(step))).toBe(
      JSON.stringify({
        source: { type: "factTable", factTableId: "ft_1" },
        rowFilters: [],
        unit: "user_id",
      }),
    );
  });
});

describe("resolvePowerPopulation", () => {
  const saved = {
    datasource: "ds_1",
    userIdTypes: ["user_id", "anonymous_id"],
    steps: [
      {
        source: { type: "factTable" as const, factTableId: "ftb_1" },
        rowFilters: [
          { operator: "=" as const, column: "country", values: ["US"] },
        ],
      },
    ],
  };
  const request = { datasource: "ds_1", userIdType: "user_id" };

  it("returns the step the query runs", () => {
    expect(resolvePowerPopulation(saved, request)).toEqual({
      ok: true,
      step: saved.steps[0],
    });
  });

  it("rejects another Data Source, in the experiment's terms", () => {
    expect(
      resolvePowerPopulation(saved, { ...request, datasource: "ds_2" }),
    ).toEqual({
      ok: false,
      violations: [
        "The Population must use the same Data Source as the experiment.",
      ],
    });
  });

  it("rejects an identifier type the Population does not support", () => {
    const result = resolvePowerPopulation(saved, {
      ...request,
      userIdType: "device_id",
    });
    expect(result.ok).toBe(false);
  });

  it("rejects a Population with a threshold", () => {
    const result = resolvePowerPopulation(
      {
        ...saved,
        steps: [
          {
            ...saved.steps[0],
            aggregateFilter: ">=3",
            aggregateFilterColumn: "$$count",
          },
        ],
      },
      request,
    );
    expect(result).toEqual({
      ok: false,
      unsupported: "threshold",
      violations: [
        "Populations with a threshold are not supported for power analysis yet.",
      ],
    });
  });

  it("rejects a Population defined from an experiment", () => {
    const result = resolvePowerPopulation(
      {
        ...saved,
        steps: [
          {
            source: {
              type: "experimentExposure" as const,
              experimentId: "exp_1",
            },
          },
        ],
      },
      request,
    );
    expect(result).toEqual({
      ok: false,
      unsupported: "experimentSource",
      violations: [
        "Populations defined from an experiment are not supported for power analysis yet.",
      ],
    });
  });
});
