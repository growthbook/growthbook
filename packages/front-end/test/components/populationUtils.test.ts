import type {
  ApiPopulation,
  ExperimentExposurePopulationStep,
  FactTablePopulationStep,
  PopulationStep,
} from "shared/validators";
import type {
  ColumnInterface,
  FactTableDefinition,
  RowFilter,
} from "shared/types/fact-table";
import {
  describeExperimentExposureStep,
  describePopulationStep,
  getFormUserIdTypes,
  getPopulationMemberCounts,
  getPopulationPreviewConfig,
  keepSupportedIdTypes,
  type PopulationFormValues,
  toFormValues,
  toStep,
} from "@/components/Populations/populationUtils";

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

describe("describePopulationStep", () => {
  const eventsTable: FactTableDefinition = {
    organization: "org_1",
    id: "ftb_events",
    dateCreated: new Date(0),
    dateUpdated: new Date(0),
    name: "Events",
    description: "",
    owner: "",
    projects: [],
    tags: [],
    datasource: "ds_main",
    userIdTypes: ["user_id"],
    eventName: "",
    columns: [column("amount", "number"), column("country", "string")],
    filters: [
      {
        id: "flt_purchases",
        dateCreated: new Date(0),
        dateUpdated: new Date(0),
        name: "Purchases only",
        description: "",
        value: "event_name = 'purchase'",
      },
    ],
  };
  const country: RowFilter = {
    column: "country",
    operator: "=",
    values: ["US"],
  };
  const amount: RowFilter = {
    column: "amount",
    operator: ">",
    values: ["100"],
  };

  const getStepDescription = (
    overrides: Partial<FactTablePopulationStep>,
    factTable: FactTableDefinition | null = eventsTable,
  ) => {
    return describePopulationStep({
      step: { ...step("ftb_events"), ...overrides },
      identifierTypes: ["user_id"],
      factTable,
    })
      .map((segment) => (typeof segment === "string" ? segment : segment.label))
      .join("");
  };

  it("links the fact table name", () => {
    expect(
      describePopulationStep({
        step: { ...step("ftb_has"), rowFilters: [country] },
        identifierTypes: ["user_id"],
        factTable: { ...eventsTable, name: "Has" },
      }),
    ).toEqual([
      "Has ",
      { label: "Has", href: "/fact-tables/ftb_has" },
      " matching country = US",
    ]);
  });

  it("omits the trailing segment when there are no filters", () => {
    expect(
      describePopulationStep({
        step: step("ftb_events"),
        identifierTypes: ["user_id"],
        factTable: eventsTable,
      }),
    ).toEqual(["Has ", { label: "Events", href: "/fact-tables/ftb_events" }]);
  });

  it("shows the fact table id as plain text when the fact table is missing", () => {
    expect(
      describePopulationStep({
        step: step("ftb_events"),
        identifierTypes: ["user_id"],
        factTable: null,
      }),
    ).toEqual(["Has ", "ftb_events"]);
  });

  it("describes a step with no filters", () => {
    expect(getStepDescription({})).toBe("Has Events");
  });

  it("describes a step with one row filter", () => {
    expect(getStepDescription({ rowFilters: [country] })).toBe(
      "Has Events matching country = US",
    );
  });

  it("describes a step with multiple row filters", () => {
    expect(getStepDescription({ rowFilters: [country, amount] })).toBe(
      "Has Events matching country = US, amount > 100",
    );
  });

  it("describes a step with row filters and an aggregate filter", () => {
    expect(
      getStepDescription({
        rowFilters: [country],
        aggregateFilterColumn: "$$count",
        aggregateFilter: ">=3",
      }),
    ).toBe("Has Events matching country = US and count >=3 per user_id");
  });

  it("describes a step with row filters and an aggregate filter with multiple conditions", () => {
    expect(
      getStepDescription({
        rowFilters: [country],
        aggregateFilterColumn: "$$count",
        aggregateFilter: ">=3,<=10",
      }),
    ).toBe("Has Events matching country = US and count >=3,<=10 per user_id");
  });

  it("describes a step with an aggregate filter and no row filters", () => {
    expect(
      getStepDescription({
        aggregateFilterColumn: "amount",
        aggregateFilter: ">100",
      }),
    ).toBe("Has Events matching total amount >100 per user_id");
  });

  it("uses saved filter names", () => {
    expect(
      getStepDescription({
        rowFilters: [{ operator: "saved_filter", values: ["flt_purchases"] }],
      }),
    ).toBe("Has Events matching Purchases only");
  });

  it("uses column display names", () => {
    expect(
      getStepDescription(
        { rowFilters: [country] },
        {
          ...eventsTable,
          columns: [column("country", "string", { name: "Country" })],
        },
      ),
    ).toBe("Has Events matching Country = US");
  });

  it("falls back to ids when the fact table is missing", () => {
    expect(
      getStepDescription(
        {
          rowFilters: [country],
          aggregateFilterColumn: "amount",
          aggregateFilter: ">100",
        },
        null,
      ),
    ).toBe(
      "Has ftb_events matching country = US and total amount >100 per user_id",
    );
  });
});

describe("describeExperimentExposureStep", () => {
  const checkout = {
    name: "Checkout redesign",
    variations: [
      { id: "var_control", name: "Control" },
      { id: "var_a", name: "One page" },
      { id: "var_b", name: "Express" },
    ],
  };
  const link = { label: "Checkout redesign", href: "/experiment/exp_1" };

  it("links the experiment and says every variation's latest phase is followed", () => {
    expect(
      describeExperimentExposureStep({
        step: { source: { type: "experimentExposure", experimentId: "exp_1" } },
        experiment: checkout,
      }),
    ).toEqual(["Exposed to ", link, " in its latest phase"]);
  });

  it("names the chosen variations and counts the phase from one", () => {
    expect(
      describeExperimentExposureStep({
        step: {
          source: { type: "experimentExposure", experimentId: "exp_1" },
          phase: 0,
          variationIds: ["var_control", "var_a", "var_b"],
        },
        experiment: checkout,
      }),
    ).toEqual([
      "Exposed to Control, One page, or Express of ",
      link,
      " in phase 1",
    ]);
  });

  it("falls back to ids when the experiment is missing", () => {
    expect(
      describeExperimentExposureStep({
        step: {
          source: { type: "experimentExposure", experimentId: "exp_1" },
          variationIds: ["var_a"],
        },
        experiment: null,
      }),
    ).toEqual(["Exposed to var_a of ", "exp_1", " in its latest phase"]);
  });
});

describe("getPopulationPreviewConfig", () => {
  it("carries each step's filters and the chosen unit into the query", () => {
    const region: RowFilter = {
      column: "region",
      operator: "=",
      values: ["EU"],
    };
    const dateRange = {
      predefined: "customDateRange" as const,
      startDate: "2026-10-23",
      endDate: "2026-10-29",
    };
    const config = getPopulationPreviewConfig(
      {
        datasource: "ds_main",
        steps: [
          {
            ...step("ftb_events"),
            rowFilters: [region],
            aggregateFilter: ">=3",
            aggregateFilterColumn: "$$count",
          },
        ],
      },
      "anonymous_id",
      dateRange,
    );

    expect(config.datasource).toBe("ds_main");
    expect(config.dateRange).toBe(dateRange);
    expect(config.dimensions).toEqual([
      { dimensionType: "date", column: "date", dateGranularity: "day" },
    ]);
    expect(config.dataset.values).toEqual([
      {
        type: "population",
        name: "Members",
        unit: "anonymous_id",
        source: { type: "factTable", factTableId: "ftb_events" },
        rowFilters: [region],
        aggregateFilter: ">=3",
        aggregateFilterColumn: "$$count",
      },
    ]);
  });
});

describe("getPopulationMemberCounts", () => {
  it("orders daily counts, fills empty days, and totals the full range", () => {
    expect(
      getPopulationMemberCounts({
        dateStart: "2026-09-01T00:00:00Z",
        dateEnd: "2026-09-03T12:00:00Z",
        result: {
          rows: [
            {
              dimensions: ["2026-09-03"],
              values: [{ metricId: "count", numerator: 12, denominator: null }],
            },
            {
              dimensions: ["2026-09-01"],
              values: [{ metricId: "count", numerator: 8, denominator: null }],
            },
          ],
        },
      }),
    ).toEqual({
      dailyValues: [
        { day: "2026-09-01", value: 8 },
        { day: "2026-09-02", value: 0 },
        { day: "2026-09-03", value: 12 },
      ],
      total: 20,
    });
  });
});

describe("toStep", () => {
  const values: PopulationFormValues = {
    name: "Buyers",
    description: "",
    datasource: "ds_1",
    sourceType: "factTable",
    userIdTypes: ["user_id"],
    factTableId: "ftb_events",
    rowFilters: [{ operator: "=", column: "country", values: ["US"] }],
    aggregateFilterColumn: "",
    aggregateFilter: "",
    experimentStep: {
      source: { type: "experimentExposure", experimentId: "" },
    },
    experimentUserIdTypes: [],
  };

  it("leaves out the threshold when there is no comparison", () => {
    expect(toStep({ ...values, aggregateFilter: "   " })).toEqual({
      source: { type: "factTable", factTableId: "ftb_events" },
      rowFilters: values.rowFilters,
    });
  });

  it("trims the comparison and counts rows when no column is chosen", () => {
    expect(toStep({ ...values, aggregateFilter: " >=3 " })).toMatchObject({
      aggregateFilter: ">=3",
      aggregateFilterColumn: "$$count",
    });
  });

  it("keeps a chosen column", () => {
    expect(
      toStep({
        ...values,
        aggregateFilter: ">=100",
        aggregateFilterColumn: "amount",
      }),
    ).toMatchObject({ aggregateFilterColumn: "amount" });
  });
});

describe("toFormValues", () => {
  const savedFactTableStep: PopulationStep = {
    source: { type: "factTable", factTableId: "ftb_events" },
    rowFilters: [{ operator: "=", column: "country", values: ["US"] }],
    aggregateFilter: ">=3",
    aggregateFilterColumn: "amount",
  };
  const savedExperimentStep: ExperimentExposurePopulationStep = {
    source: { type: "experimentExposure", experimentId: "exp_1" },
    phase: 1,
    variationIds: ["var_a"],
  };
  const saved = (
    steps: ApiPopulation["steps"],
    userIdTypes: string[],
  ): ApiPopulation => ({
    id: "pop_1",
    dateCreated: "",
    dateUpdated: "",
    projects: [],
    owner: "u_1",
    name: "Buyers",
    description: "",
    datasource: "ds_1",
    userIdTypes,
    steps,
  });

  it("starts a new Population empty, from the default Data Source and kind", () => {
    expect(
      toFormValues(null, {
        datasource: "ds_1",
        sourceType: "experimentExposure",
      }),
    ).toEqual({
      name: "",
      description: "",
      datasource: "ds_1",
      sourceType: "experimentExposure",
      userIdTypes: [],
      factTableId: "",
      rowFilters: [],
      aggregateFilterColumn: "",
      aggregateFilter: "",
      experimentStep: {
        source: { type: "experimentExposure", experimentId: "" },
      },
      experimentUserIdTypes: [],
    });
  });

  it("gives back the saved step when an existing Population is saved unchanged", () => {
    const values = toFormValues(saved([savedFactTableStep], ["user_id"]), {
      datasource: "ds_other",
      sourceType: "experimentExposure",
    });
    expect(toStep(values)).toEqual(savedFactTableStep);
    expect(getFormUserIdTypes(values)).toEqual(["user_id"]);
  });

  it("gives back a saved experiment step and its identifier types unchanged", () => {
    const values = toFormValues(
      saved([savedExperimentStep], ["user_id", "device_id"]),
      { datasource: "ds_other", sourceType: "factTable" },
    );
    expect(toStep(values)).toEqual(savedExperimentStep);
    expect(getFormUserIdTypes(values)).toEqual(["user_id", "device_id"]);
  });

  it("keeps the fact table definition while the Population is switched to an experiment", () => {
    const factTableValues = toFormValues(
      saved([savedFactTableStep], ["user_id"]),
      { datasource: "ds_1", sourceType: "factTable" },
    );
    const switched: PopulationFormValues = {
      ...factTableValues,
      sourceType: "experimentExposure",
      experimentStep: savedExperimentStep,
      experimentUserIdTypes: ["device_id"],
    };
    expect(toStep(switched)).toEqual(savedExperimentStep);
    expect(getFormUserIdTypes(switched)).toEqual(["device_id"]);

    const switchedBack = { ...switched, sourceType: "factTable" as const };
    expect(toStep(switchedBack)).toEqual(savedFactTableStep);
    expect(getFormUserIdTypes(switchedBack)).toEqual(["user_id"]);
  });
});

describe("keepSupportedIdTypes", () => {
  it("keeps the chosen identifier types the new source supports", () => {
    expect(
      keepSupportedIdTypes(
        ["user_id", "device_id"],
        ["anonymous_id", "device_id"],
      ),
    ).toEqual(["device_id"]);
  });

  it("starts from the new source's first identifier type when it supports none of the chosen ones", () => {
    expect(
      keepSupportedIdTypes(["user_id"], ["anonymous_id", "device_id"]),
    ).toEqual(["anonymous_id"]);
    expect(keepSupportedIdTypes(["user_id"], [])).toEqual([]);
  });
});
