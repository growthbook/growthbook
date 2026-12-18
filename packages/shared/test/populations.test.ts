import {
  apiCreatePopulationBody,
  apiUpdatePopulationBody,
  type ExperimentExposurePopulationStep,
  type FactTablePopulationStep,
  type PopulationStep,
  populationValidator,
} from "shared/validators";
import {
  getPopulationExperimentOptions,
  getPopulationFactTableIds,
  getPopulationProjectViolations,
  getPopulationRuleViolations,
  getSinglePopulationStep,
  getPopulationDependencyOptions,
  parseExperimentExposureStep,
  wouldPopulationLoseDependency,
  MAX_POPULATION_FACT_TABLES,
  MAX_POPULATION_STEPS,
  type PopulationRuleFactTable,
} from "shared/populations";
import type { ExposureQuery } from "shared/types/datasource";
import type { ColumnInterface } from "shared/types/fact-table";

function column(
  name: string,
  datatype: ColumnInterface["datatype"],
  extra: Partial<ColumnInterface> = {},
): ColumnInterface {
  return {
    dateCreated: new Date(0),
    dateUpdated: new Date(0),
    name,
    description: "",
    column: name,
    datatype,
    numberFormat: "",
    deleted: false,
    ...extra,
  };
}

function step(factTableId: string): FactTablePopulationStep {
  return {
    source: { type: "factTable", factTableId },
    rowFilters: [],
  };
}

function experimentStep(
  experimentId: string,
  fields: Pick<ExperimentExposurePopulationStep, "phase" | "variationIds"> = {},
): ExperimentExposurePopulationStep {
  return { source: { type: "experimentExposure", experimentId }, ...fields };
}

const assignmentQuery: ExposureQuery = {
  id: "logged_in",
  name: "Logged-in users",
  userIdType: "user_id",
  userIdTypes: ["user_id", "device_id"],
  query: "SELECT * FROM exposures",
  dimensions: [],
};
const mainWarehouse = {
  id: "ds_main",
  settings: { queries: { exposure: [assignmentQuery] } },
};
const checkout = {
  id: "exp_checkout",
  name: "Checkout",
  type: "standard",
  datasource: "ds_main",
  exposureQueryId: "logged_in",
  project: "prj_a",
  phases: [{ name: "Ramp" }, { name: "Main" }],
  variations: [
    { id: "var_control", key: "0" },
    { id: "var_treatment", key: "1" },
  ],
};

const events: PopulationRuleFactTable = {
  id: "ftb_events",
  datasource: "ds_main",
  userIdTypes: ["user_id", "anonymous_id"],
  filters: [{ id: "flt_mobile", name: "Mobile", value: "device = 'mobile'" }],
  columns: [
    column("amount", "number"),
    column("country", "string"),
    column("signup_date", "date"),
    column("props", "json", {
      jsonFields: {
        quantity: { datatype: "number" },
        coupon: { datatype: "string" },
      },
    }),
    column("refund", "number", { deleted: true }),
    column("legacy", "json", {
      deleted: true,
      jsonFields: { quantity: { datatype: "number" } },
    }),
  ],
};
const orders: PopulationRuleFactTable = {
  id: "ftb_orders",
  datasource: "ds_main",
  userIdTypes: ["user_id"],
  columns: [],
  filters: [],
};
const otherWarehouse: PopulationRuleFactTable = {
  id: "ftb_other",
  datasource: "ds_other",
  userIdTypes: ["user_id"],
  columns: [],
  filters: [],
};

describe("getPopulationFactTableIds", () => {
  it("dedupes fact tables in first-seen order", () => {
    expect(
      getPopulationFactTableIds([
        step("ftb_orders"),
        step("ftb_events"),
        step("ftb_orders"),
      ]),
    ).toEqual(["ftb_orders", "ftb_events"]);
  });
});

describe("getSinglePopulationStep", () => {
  it("returns the only step", () => {
    const only = step("ftb_orders");
    expect(getSinglePopulationStep({ steps: [only] })).toBe(only);
  });

  it("returns null for no steps or several", () => {
    expect(getSinglePopulationStep({ steps: [] })).toBeNull();
    expect(
      getSinglePopulationStep({
        steps: [step("ftb_orders"), step("ftb_events")],
      }),
    ).toBeNull();
  });
});

describe("getPopulationRuleViolations", () => {
  it("accepts a valid multi-step population", () => {
    expect(
      getPopulationRuleViolations({
        datasource: "ds_main",
        userIdTypes: ["user_id"],
        steps: [step("ftb_events"), step("ftb_orders")],
        factTables: [events, orders],
      }),
    ).toEqual([]);
  });

  it("reports a fact table that was not found", () => {
    expect(
      getPopulationRuleViolations({
        datasource: "ds_main",
        userIdTypes: ["user_id"],
        steps: [step("ftb_missing")],
        factTables: [],
      }),
    ).toEqual(["Fact table ftb_missing not found."]);
  });

  it("reports a saved filter the fact table doesn't have", () => {
    const savedFilter = (id: string): FactTablePopulationStep => ({
      ...step("ftb_events"),
      rowFilters: [{ operator: "saved_filter", values: [id] }],
    });
    const check = (id: string) =>
      getPopulationRuleViolations({
        datasource: "ds_main",
        userIdTypes: ["user_id"],
        steps: [savedFilter(id)],
        factTables: [events],
      });
    expect(check("flt_mobile")).toEqual([]);
    expect(check("flt_deleted")).toEqual([
      "Row filter 1 uses saved filter flt_deleted, which isn't on Fact Table ftb_events.",
    ]);
  });

  it("reports row filters that would add no SQL", () => {
    const check = (rowFilters: FactTablePopulationStep["rowFilters"]) =>
      getPopulationRuleViolations({
        datasource: "ds_main",
        userIdTypes: ["user_id"],
        steps: [{ ...step("ftb_events"), rowFilters }],
        factTables: [events],
      });
    expect(
      check([
        { operator: "=", column: "country", values: ["US"] },
        { operator: "=", values: ["US"] },
        { operator: "sql_expr", values: ["  "] },
        { operator: "in", column: "country", values: [] },
        { operator: "is_null", column: "country" },
      ]),
    ).toEqual([
      "Row filter 2 needs a column.",
      "Row filter 3 has no SQL expression.",
      "Row filter 4 needs a value.",
    ]);
  });

  it("reports a date filter whose values are all blank", () => {
    expect(
      getPopulationRuleViolations({
        datasource: "ds_main",
        userIdTypes: ["user_id"],
        steps: [
          {
            ...step("ftb_events"),
            rowFilters: [
              { operator: "=", column: "signup_date", values: [" "] },
              { operator: ">=", column: "signup_date", values: ["2026-01-01"] },
            ],
          },
        ],
        factTables: [events],
      }),
    ).toEqual(["Row filter 1 needs a value."]);
  });

  it("reports a range whose two bounds are blank on any column", () => {
    expect(
      getPopulationRuleViolations({
        datasource: "ds_main",
        userIdTypes: ["user_id"],
        steps: [
          {
            ...step("ftb_events"),
            rowFilters: [
              { operator: "between", column: "country", values: [" ", ""] },
              { operator: "not_between", column: "country", values: [" "] },
              { operator: "between", column: "country", values: ["", "", "5"] },
              { operator: "between", column: "country", values: ["", "M"] },
            ],
          },
        ],
        factTables: [events],
      }),
    ).toEqual([
      "Row filter 1 needs a value.",
      "Row filter 2 needs a value.",
      "Row filter 3 needs a value.",
    ]);
  });

  it("reports the filters the editor leaves untouched", () => {
    expect(
      getPopulationRuleViolations({
        datasource: "ds_main",
        userIdTypes: ["user_id"],
        steps: [
          {
            ...step("ftb_events"),
            rowFilters: [
              { operator: "=", column: "country", values: [""] },
              { operator: "saved_filter", values: [""] },
              { operator: "=", column: "country", values: [" "] },
            ],
          },
        ],
        factTables: [events],
      }),
    ).toEqual([
      "Row filter 1 needs a value.",
      "Row filter 2 has no saved filter.",
    ]);
  });

  it("reports filters missing the parts getRowFilterSQL reads", () => {
    expect(
      getPopulationRuleViolations({
        datasource: "ds_main",
        userIdTypes: ["user_id"],
        steps: [
          {
            ...step("ftb_events"),
            rowFilters: [
              { operator: "is_null" },
              { operator: "sql_expr", values: [] },
              { operator: "sql_expr", values: ["", "a = 1"] },
              { operator: "saved_filter", values: ["  "] },
              { operator: "saved_filter", values: ["", "flt_mobile"] },
            ],
          },
        ],
        factTables: [events],
      }),
    ).toEqual([
      "Row filter 1 needs a column.",
      "Row filter 2 has no SQL expression.",
      "Row filter 3 has no SQL expression.",
      "Row filter 4 has no saved filter.",
      "Row filter 5 has no saved filter.",
    ]);
  });

  it("reports a fact table from a different Data Source", () => {
    expect(
      getPopulationRuleViolations({
        datasource: "ds_main",
        userIdTypes: ["user_id"],
        steps: [step("ftb_other")],
        factTables: [otherWarehouse],
      }),
    ).toEqual(["Fact table ftb_other is not in Data Source ds_main."]);
  });

  it("lists every identifier type a fact table is missing", () => {
    expect(
      getPopulationRuleViolations({
        datasource: "ds_main",
        userIdTypes: ["user_id", "anonymous_id", "device_id"],
        steps: [step("ftb_orders")],
        factTables: [orders],
      }),
    ).toEqual([
      "Fact table ftb_orders does not support identifier types: anonymous_id, device_id.",
    ]);
  });

  it("reports a fact table used by several steps only once", () => {
    expect(
      getPopulationRuleViolations({
        datasource: "ds_main",
        userIdTypes: ["user_id"],
        steps: [step("ftb_missing"), step("ftb_missing")],
        factTables: [],
      }),
    ).toEqual(["Fact table ftb_missing not found."]);
  });

  it("limits the number of distinct fact tables, not steps per fact table", () => {
    const tables = Array.from(
      { length: MAX_POPULATION_FACT_TABLES + 1 },
      (_, i): PopulationRuleFactTable => ({
        id: `ftb_${i}`,
        datasource: "ds_main",
        userIdTypes: ["user_id"],
        columns: [],
        filters: [],
      }),
    );
    const atCap = tables.slice(0, MAX_POPULATION_FACT_TABLES);

    expect(
      getPopulationRuleViolations({
        datasource: "ds_main",
        userIdTypes: ["user_id"],
        steps: [...atCap, ...atCap].map((t) => step(t.id)),
        factTables: atCap,
      }),
    ).toEqual([]);
    expect(
      getPopulationRuleViolations({
        datasource: "ds_main",
        userIdTypes: ["user_id"],
        steps: tables.map((t) => step(t.id)),
        factTables: tables,
      }),
    ).toEqual([
      `Populations can read from at most ${MAX_POPULATION_FACT_TABLES} distinct fact tables (this one reads from ${MAX_POPULATION_FACT_TABLES + 1}).`,
    ]);
  });

  it("requires aggregateFilter and aggregateFilterColumn together", () => {
    const run = (steps: FactTablePopulationStep[]) =>
      getPopulationRuleViolations({
        datasource: "ds_main",
        userIdTypes: ["user_id"],
        steps,
        factTables: [events],
      });

    expect(
      run([
        step("ftb_events"),
        {
          ...step("ftb_events"),
          aggregateFilter: ">=3",
          aggregateFilterColumn: "$$count",
        },
      ]),
    ).toEqual([]);
    expect(
      run([
        { ...step("ftb_events"), aggregateFilter: ">=3" },
        step("ftb_events"),
        { ...step("ftb_events"), aggregateFilterColumn: "amount" },
      ]),
    ).toEqual([
      'Must specify both "aggregateFilter" and "aggregateFilterColumn" or neither (step 1, 3).',
    ]);
  });

  describe("aggregate filter column and syntax", () => {
    const withAggregate = (
      aggregateFilterColumn: string,
      aggregateFilter = ">=3",
      factTableId = "ftb_events",
    ): FactTablePopulationStep => ({
      ...step(factTableId),
      aggregateFilter,
      aggregateFilterColumn,
    });
    const run = (...steps: FactTablePopulationStep[]) =>
      getPopulationRuleViolations({
        datasource: "ds_main",
        userIdTypes: ["user_id"],
        steps,
        factTables: [events, orders],
      });

    it("accepts numeric columns, numeric JSON fields, and $$count", () => {
      expect(
        run(
          withAggregate("amount"),
          withAggregate("props.quantity", ">=1,<10"),
          withAggregate("$$count", "> 2"),
        ),
      ).toEqual([]);
    });

    it("rejects non-numeric and unknown columns", () => {
      expect(
        run(
          withAggregate("country"),
          withAggregate("props.coupon"),
          withAggregate("missing"),
        ),
      ).toEqual([
        `Aggregate filter column 'country' must be a numeric column or "$$count" (step 1).`,
        `Aggregate filter column 'props.coupon' must be a numeric column or "$$count" (step 2).`,
        `Aggregate filter column 'missing' must be a numeric column or "$$count" (step 3).`,
      ]);
    });

    it("rejects deleted numeric columns and fields of deleted JSON columns", () => {
      expect(
        run(withAggregate("refund"), withAggregate("legacy.quantity")),
      ).toEqual([
        `Aggregate filter column 'refund' must be a numeric column or "$$count" (step 1).`,
        `Aggregate filter column 'legacy.quantity' must be a numeric column or "$$count" (step 2).`,
      ]);
    });

    it("rejects filters that are not comma-separated comparisons", () => {
      expect(
        run(
          withAggregate("$$count", "lots"),
          withAggregate("$$count", ">=3,<"),
          withAggregate("$$count", ","),
        ),
      ).toEqual([
        'Invalid aggregate filter "lots" (step 1). Use comparisons such as ">=3" or ">=3,<10".',
        'Invalid aggregate filter ">=3,<" (step 2). Use comparisons such as ">=3" or ">=3,<10".',
        'Invalid aggregate filter "," (step 3). Use comparisons such as ">=3" or ">=3,<10".',
      ]);
    });

    it("rejects JSON sub-fields when the fact table has no jsonFields", () => {
      const slimEvents: PopulationRuleFactTable = {
        ...events,
        columns: events.columns.map((c) => ({ ...c, jsonFields: undefined })),
      };
      expect(
        getPopulationRuleViolations({
          datasource: "ds_main",
          userIdTypes: ["user_id"],
          steps: [withAggregate("props.quantity")],
          factTables: [slimEvents],
        }),
      ).toEqual([
        `Aggregate filter column 'props.quantity' must be a numeric column or "$$count".`,
      ]);
    });

    it("leaves a missing fact table to the existence check", () => {
      expect(
        getPopulationRuleViolations({
          datasource: "ds_main",
          userIdTypes: ["user_id"],
          steps: [withAggregate("amount", ">=3", "ftb_missing")],
          factTables: [],
        }),
      ).toEqual(["Fact table ftb_missing not found."]);
    });
  });

  it("leaves an experiment step to its own rules", () => {
    expect(
      getPopulationRuleViolations({
        datasource: "ds_main",
        userIdTypes: ["user_id"],
        steps: [experimentStep("exp_checkout")],
        factTables: [],
      }),
    ).toEqual([]);
  });

  it("returns every violation together", () => {
    expect(
      getPopulationRuleViolations({
        datasource: "ds_main",
        userIdTypes: ["anonymous_id"],
        steps: [step("ftb_events"), step("ftb_orders"), step("ftb_other")],
        factTables: [events, orders, otherWarehouse],
      }),
    ).toEqual([
      "Fact table ftb_orders does not support identifier types: anonymous_id.",
      "Fact table ftb_other is not in Data Source ds_main.",
    ]);
  });
});

describe("population step limits in validators", () => {
  const steps = (count: number) =>
    Array.from({ length: count }, () => step("ftb_events"));
  const createBody = (count: number) => ({
    name: "Purchasers",
    owner: "u_1",
    datasource: "ds_main",
    userIdTypes: ["user_id"],
    steps: steps(count),
  });

  it("caps steps on the API create body", () => {
    expect(
      apiCreatePopulationBody.safeParse(createBody(MAX_POPULATION_STEPS))
        .success,
    ).toBe(true);
    expect(
      apiCreatePopulationBody.safeParse(createBody(MAX_POPULATION_STEPS + 1))
        .success,
    ).toBe(false);
  });

  it("trims the name and rejects one that is only spaces", () => {
    const parsed = apiCreatePopulationBody.parse({
      ...createBody(1),
      name: "  Purchasers  ",
    });
    expect(parsed.name).toBe("Purchasers");
    expect(
      apiCreatePopulationBody.safeParse({ ...createBody(1), name: "   " })
        .success,
    ).toBe(false);
    expect(apiUpdatePopulationBody.safeParse({ name: "   " }).success).toBe(
      false,
    );
    expect(apiUpdatePopulationBody.safeParse({}).success).toBe(true);
  });

  it("caps steps on the stored document", () => {
    const stepsField = populationValidator.shape.steps;
    expect(stepsField.safeParse(steps(MAX_POPULATION_STEPS)).success).toBe(
      true,
    );
    expect(stepsField.safeParse(steps(MAX_POPULATION_STEPS + 1)).success).toBe(
      false,
    );
  });
});

describe("experiment exposure steps in validators", () => {
  const body = (steps: unknown[]) => ({
    name: "Checkout users",
    owner: "u_1",
    datasource: "ds_main",
    userIdTypes: ["user_id"],
    steps,
  });
  const exposure = experimentStep("exp_checkout", {
    phase: 0,
    variationIds: ["var_treatment"],
  });

  it("accepts one on the API bodies and the stored document, without fact table filters", () => {
    expect(apiCreatePopulationBody.parse(body([exposure])).steps).toEqual([
      exposure,
    ]);
    expect(apiUpdatePopulationBody.parse({ steps: [exposure] }).steps).toEqual([
      exposure,
    ]);
    expect(populationValidator.shape.steps.parse([exposure])).toEqual([
      exposure,
    ]);
    expect(
      apiCreatePopulationBody.safeParse(
        body([{ ...exposure, rowFilters: [], aggregateFilter: ">=3" }]),
      ).success,
    ).toBe(false);
  });
});

describe("parseExperimentExposureStep", () => {
  const parse = (
    fields: Parameters<typeof experimentStep>[1] = {},
    overrides: Partial<
      Parameters<typeof parseExperimentExposureStep<typeof checkout>>[0]
    > = {},
  ) =>
    parseExperimentExposureStep({
      step: experimentStep(checkout.id, fields),
      experiment: checkout,
      datasource: mainWarehouse,
      userIdTypes: ["user_id"],
      sharesDataSourceWith: "Population",
      ...overrides,
    });

  it("reads the latest phase and every variation unless the step names them", () => {
    expect(parse()).toEqual({
      ok: true,
      experiment: checkout,
      phaseIndex: 1,
      phase: { name: "Main" },
      exposureQuery: assignmentQuery,
      variations: [],
    });
    expect(parse({ phase: 0, variationIds: ["var_treatment"] })).toMatchObject({
      ok: true,
      phaseIndex: 0,
      phase: { name: "Ramp" },
      variations: [{ id: "var_treatment", key: "1" }],
    });
  });

  it.each<[string, Parameters<typeof parse>[1], string]>([
    [
      "an experiment that is missing or can't be read",
      { experiment: null },
      "Experiment exp_checkout not found.",
    ],
    [
      "an experiment that isn't a standard one",
      { experiment: { ...checkout, type: "multi-armed-bandit" } },
      "Only standard experiments can be used as a population.",
    ],
    [
      "an experiment on another Data Source",
      { experiment: { ...checkout, datasource: "ds_other" } },
      "The experiment must use the same Data Source as the Population.",
    ],
    [
      "an experiment that hasn't started",
      { experiment: { ...checkout, phases: [] } },
      "The experiment has no phases yet.",
    ],
    [
      "an assignment query that is no longer on the Data Source",
      { datasource: { id: "ds_main", settings: {} } },
      "The experiment's assignment query was not found on the Data Source.",
    ],
  ])("rejects %s", (_, overrides, message) => {
    expect(parse({}, overrides)).toEqual({ ok: false, violations: [message] });
  });

  it("returns every problem with the phase, identifier types and variations together", () => {
    expect(
      parse(
        { phase: 5, variationIds: ["var_control", "var_gone"] },
        { userIdTypes: ["user_id", "anonymous_id", "account_id"] },
      ),
    ).toEqual({
      ok: false,
      violations: [
        "The experiment has no phase 5.",
        "The experiment's assignment query doesn't support the identifier type \"anonymous_id\".",
        "The experiment's assignment query doesn't support the identifier type \"account_id\".",
        "The experiment has no variation var_gone.",
      ],
    });
  });
});

describe("getPopulationProjectViolations", () => {
  const scope = (
    projects: string[],
    factTableId = "ft_a",
  ): { projects: string[]; steps: PopulationStep[] } => ({
    projects,
    steps: [step(factTableId)],
  });
  const experimentScope = (projects: string[], experimentId: string) => ({
    projects,
    steps: [experimentStep(experimentId)],
  });
  const sourceB = { name: "B events", projects: ["prj_b"] };
  const violations = (
    population: ReturnType<typeof scope>,
    previous: ReturnType<typeof scope> | null = null,
    experiments: { name: string; projects: string[] }[] = [],
  ) =>
    getPopulationProjectViolations({
      population,
      previous,
      datasource: { name: "Warehouse", projects: [] },
      factTables: [sourceB, { name: "All events", projects: [] }],
      experiments,
    });
  const outsideB =
    'Fact table "B events" must be in every Project this Population is in.';

  it("names each source outside a new Population's Projects", () => {
    expect(violations(scope(["prj_a"]))).toEqual([outsideB]);
  });

  it("only lets a Population in all Projects use sources in all Projects", () => {
    expect(violations(scope([]))).toEqual([outsideB]);
  });

  it("leaves a saved Population alone when its Projects and fact tables are unchanged", () => {
    const previous = scope(["prj_a"]);
    expect(
      violations(
        {
          ...previous,
          steps: [{ ...previous.steps[0], aggregateFilter: ">=3" }],
        },
        previous,
      ),
    ).toEqual([]);
  });

  it("doesn't count reordered Projects as a change", () => {
    expect(
      violations(scope(["prj_c", "prj_a"]), scope(["prj_a", "prj_c"])),
    ).toEqual([]);
  });

  it("checks a saved Population given new Projects or a new fact table", () => {
    expect(violations(scope(["prj_c"]), scope(["prj_a"]))).toEqual([outsideB]);
    expect(violations(scope(["prj_a"], "ft_b"), scope(["prj_a"]))).toEqual([
      outsideB,
    ]);
  });

  describe("with an experiment", () => {
    const checkoutInB = [{ name: "Checkout", projects: ["prj_b"] }];
    const experimentViolations = (
      population: ReturnType<typeof experimentScope>,
      previous: ReturnType<typeof experimentScope> | null = null,
    ) =>
      getPopulationProjectViolations({
        population,
        previous,
        datasource: { name: "Warehouse", projects: [] },
        factTables: [],
        experiments: checkoutInB,
      });
    const outsideCheckout =
      'Experiment "Checkout" must be in every Project this Population is in.';

    it("names one outside a new Population's Projects", () => {
      expect(experimentViolations(experimentScope(["prj_a"], "exp_1"))).toEqual(
        [outsideCheckout],
      );
      expect(experimentViolations(experimentScope([], "exp_1"))).toEqual([
        outsideCheckout,
      ]);
      expect(experimentViolations(experimentScope(["prj_b"], "exp_1"))).toEqual(
        [],
      );
    });

    it("checks a saved Population only once its experiment changes", () => {
      const previous = experimentScope(["prj_a"], "exp_1");
      expect(
        experimentViolations(
          { ...previous, steps: [experimentStep("exp_1", { phase: 0 })] },
          previous,
        ),
      ).toEqual([]);
      expect(
        experimentViolations(experimentScope(["prj_a"], "exp_2"), previous),
      ).toEqual([outsideCheckout]);
    });
  });
});

describe("wouldPopulationLoseDependency", () => {
  it("is true only when the Population could use the dependency before and can't after", () => {
    const population = { projects: ["prj_a"] };
    expect(wouldPopulationLoseDependency(population, [], ["prj_b"])).toBe(true);
    expect(
      wouldPopulationLoseDependency(population, [], ["prj_a", "prj_b"]),
    ).toBe(false);
    expect(
      wouldPopulationLoseDependency(population, ["prj_b"], ["prj_c"]),
    ).toBe(false);
  });
});

describe("getPopulationDependencyOptions", () => {
  const datasources = [
    { id: "ds_all", projects: [] },
    { id: "ds_a", projects: ["prj_a"] },
    { id: "ds_b", projects: ["prj_b"] },
    { id: "ds_empty", projects: [] },
  ];
  const factTables = [
    { id: "ft_all", datasource: "ds_all", projects: [] },
    { id: "ft_a", datasource: "ds_all", projects: ["prj_a"] },
    { id: "ft_ab", datasource: "ds_all", projects: ["prj_a", "prj_b"] },
    { id: "ft_b", datasource: "ds_all", projects: ["prj_b"] },
    { id: "ft_on_a", datasource: "ds_a", projects: [] },
    { id: "ft_on_b", datasource: "ds_b", projects: [] },
  ];
  const ids = (projects: string[]) => {
    const options = getPopulationDependencyOptions({
      datasources,
      factTables,
      projects,
    });
    return {
      datasources: options.datasources.map((d) => d.id),
      factTables: options.factTables.map((ft) => ft.id),
    };
  };

  it("offers only fact tables in every chosen Project", () => {
    expect(ids(["prj_a"]).factTables).toEqual([
      "ft_all",
      "ft_a",
      "ft_ab",
      "ft_on_a",
      "ft_on_b",
    ]);
    expect(ids(["prj_a", "prj_b"]).factTables).toEqual([
      "ft_all",
      "ft_ab",
      "ft_on_a",
      "ft_on_b",
    ]);
  });

  it("offers only Data Sources in every chosen Project with a fact table to use", () => {
    expect(ids(["prj_a"]).datasources).toEqual(["ds_all", "ds_a"]);
    expect(ids(["prj_a", "prj_b"]).datasources).toEqual(["ds_all"]);
  });

  it("offers only sources in all Projects for a Population in all Projects", () => {
    expect(ids([])).toEqual({
      datasources: ["ds_all"],
      factTables: ["ft_all", "ft_on_a", "ft_on_b"],
    });
  });
});

describe("experiments a Population can be defined by", () => {
  const withQuery = { queries: { exposure: [assignmentQuery] } };
  const datasources = [
    { id: "ds_main", projects: [], settings: withQuery },
    { id: "ds_a", projects: ["prj_a"], settings: withQuery },
    { id: "ds_no_queries", projects: [], settings: {} },
  ];
  const experiments = [
    checkout,
    { ...checkout, id: "exp_all", project: undefined },
    { ...checkout, id: "exp_b", project: "prj_b" },
    { ...checkout, id: "exp_all_on_a", project: undefined, datasource: "ds_a" },
    { ...checkout, id: "exp_not_started", phases: [] },
    { ...checkout, id: "exp_bandit", type: "multi-armed-bandit" },
    { ...checkout, id: "exp_query_gone", exposureQueryId: "deleted" },
    { ...checkout, id: "exp_datasource_gone", datasource: "ds_deleted" },
  ];
  const ids = (projects: string[]) => {
    const options = getPopulationExperimentOptions({
      datasources,
      experiments,
      projects,
    });
    return {
      experiments: options.experiments.map((e) => e.id),
      unavailableExperiments: options.unavailableExperiments.map((e) => e.id),
    };
  };

  it("offers the experiments in every chosen Project whose exposures can be read", () => {
    expect(ids(["prj_a"])).toEqual({
      experiments: ["exp_checkout", "exp_all", "exp_all_on_a"],
      unavailableExperiments: ["exp_b"],
    });
  });

  it("offers only experiments in all Projects, on a Data Source in all Projects, to a Population in all or several Projects", () => {
    const onlyUnscoped = {
      experiments: ["exp_all"],
      unavailableExperiments: ["exp_checkout", "exp_b", "exp_all_on_a"],
    };
    expect(ids([])).toEqual(onlyUnscoped);
    expect(ids(["prj_a", "prj_b"])).toEqual(onlyUnscoped);
  });
});
