import { DELETED_PHASE } from "shared/experiments";
import type {
  SavedExperimentExposurePopulationStep,
  ExplorationDateRange,
  FactTablePopulationStep,
  PopulationStep,
  ProductAnalyticsExploration,
} from "shared/validators";
import type {
  ColumnInterface,
  FactTableDefinition,
  RowFilter,
} from "shared/types/fact-table";
import {
  type DescribedExperiment,
  describePopulationStep,
  getPopulationMemberCounts,
  getPopulationPreviewConfig,
  type FactTableSourceDraft,
  keepSupportedIdTypes,
  toFactTableStep,
  toFormValues,
} from "@/components/Populations/populationUtils";
import { getPopulationSizeQuery } from "@/components/Populations/populationSizeEstimate";

type ProductAnalyticsExplorationRows = NonNullable<
  ProductAnalyticsExploration["result"]
>["rows"];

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
      experiment: null,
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
        experiment: null,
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
        experiment: null,
      }),
    ).toEqual(["Has ", { label: "Events", href: "/fact-tables/ftb_events" }]);
  });

  it("shows the fact table id as plain text when the fact table is missing", () => {
    expect(
      describePopulationStep({
        step: step("ftb_events"),
        identifierTypes: ["user_id"],
        factTable: null,
        experiment: null,
      }),
    ).toEqual(["Has ", "ftb_events"]);
  });

  describe("for an experiment step", () => {
    const experiment: DescribedExperiment = {
      name: "Checkout redesign",
      phases: [{ name: "Ramp" }, { name: "Launch" }],
      variations: [
        { id: "var_control", name: "Control" },
        { id: "var_treatment", name: "Treatment" },
      ],
    };
    const describeExperimentStep = (
      criteria: Omit<SavedExperimentExposurePopulationStep, "source">,
      loaded: DescribedExperiment | null = experiment,
    ) =>
      describePopulationStep({
        step: {
          source: { type: "experimentExposure", experimentId: "exp_1" },
          ...criteria,
        },
        identifierTypes: ["user_id"],
        factTable: null,
        experiment: loaded,
      });

    it("links the experiment and names the pinned phase and variations", () => {
      expect(
        describeExperimentStep({
          phase: 1,
          variationIds: ["var_treatment"],
        }),
      ).toEqual([
        "Exposed to ",
        { label: "Checkout redesign", href: "/experiment/exp_1" },
        " in Phase 2: Launch, variation Treatment",
      ]);
    });

    it("says an unpinned step follows the latest phase", () => {
      expect(describeExperimentStep({})[2]).toBe(" in its latest phase");
    });

    it("says when the pinned phase was deleted", () => {
      expect(describeExperimentStep({ phase: DELETED_PHASE })[2]).toBe(
        " in a deleted phase",
      );
    });

    it("shows the experiment id as plain text when the experiment is missing", () => {
      expect(describeExperimentStep({ phase: 1 }, null)).toEqual([
        "Exposed to ",
        "exp_1",
      ]);
    });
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
    expect(config.dataset).toEqual({
      type: "population",
      unit: "anonymous_id",
      steps: [
        {
          source: { type: "factTable", factTableId: "ftb_events" },
          rowFilters: [region],
          aggregateFilter: ">=3",
          aggregateFilterColumn: "$$count",
        },
      ],
    });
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

describe("toFactTableStep", () => {
  const draft: FactTableSourceDraft = {
    datasource: "ds_1",
    factTableId: "ftb_events",
    rowFilters: [{ operator: "=", column: "country", values: ["US"] }],
    aggregateFilterColumn: "",
    aggregateFilter: "",
  };

  it("leaves out the threshold when there is no comparison", () => {
    expect(toFactTableStep({ ...draft, aggregateFilter: "   " })).toEqual({
      source: { type: "factTable", factTableId: "ftb_events" },
      rowFilters: draft.rowFilters,
    });
  });

  it("trims the comparison and counts rows when no column is chosen", () => {
    expect(
      toFactTableStep({ ...draft, aggregateFilter: " >=3 " }),
    ).toMatchObject({
      aggregateFilter: ">=3",
      aggregateFilterColumn: "$$count",
    });
  });

  it("keeps a chosen column", () => {
    expect(
      toFactTableStep({
        ...draft,
        aggregateFilter: ">=100",
        aggregateFilterColumn: "amount",
      }),
    ).toMatchObject({ aggregateFilterColumn: "amount" });
  });
});

describe("toFormValues", () => {
  const savedPopulation = (savedStep: PopulationStep) => ({
    id: "pop_1",
    dateCreated: "",
    dateUpdated: "",
    projects: [],
    owner: "u_1",
    name: "Buyers",
    description: "",
    datasource: "ds_1",
    userIdTypes: ["user_id"],
    steps: [savedStep],
  });
  const defaults = { datasource: "ds_other", sourceType: "factTable" } as const;

  it("starts a new Population empty, in the default Data Source and source", () => {
    expect(
      toFormValues(null, { datasource: "ds_1", sourceType: "factTable" }),
    ).toEqual({
      name: "",
      description: "",
      userIdTypes: { factTable: [], experimentExposure: [] },
      sourceType: "factTable",
      sources: {
        factTable: {
          datasource: "ds_1",
          factTableId: "",
          rowFilters: [],
          aggregateFilterColumn: "",
          aggregateFilter: "",
        },
        experimentExposure: {
          source: { type: "experimentExposure", experimentId: "" },
        },
      },
    });
  });

  it("gives back the saved fact table step when an existing Population is saved unchanged", () => {
    const savedStep: PopulationStep = {
      source: { type: "factTable", factTableId: "ftb_events" },
      rowFilters: [{ operator: "=", column: "country", values: ["US"] }],
      aggregateFilter: ">=3",
      aggregateFilterColumn: "amount",
    };
    const values = toFormValues(savedPopulation(savedStep), defaults);
    expect(values.sourceType).toBe("factTable");
    expect(toFactTableStep(values.sources.factTable)).toEqual(savedStep);
  });

  it("gives back the saved experiment step when an existing Population is saved unchanged", () => {
    const savedStep: PopulationStep = {
      source: { type: "experimentExposure", experimentId: "exp_1" },
      phase: 1,
      variationIds: ["var_treatment"],
    };
    const values = toFormValues(savedPopulation(savedStep), defaults);
    expect(values.sourceType).toBe("experimentExposure");
    expect(values.sources.experimentExposure).toEqual(savedStep);
  });

  it("gives the saved identifier types to the saved source only, so the other source can't change them", () => {
    const values = toFormValues(
      savedPopulation({
        source: { type: "factTable", factTableId: "ftb_events" },
        rowFilters: [],
      }),
      defaults,
    );
    expect(values.userIdTypes).toEqual({
      factTable: ["user_id"],
      experimentExposure: [],
    });
  });

  it("keeps a saved Population on its own Data Source", () => {
    const values = toFormValues(
      savedPopulation({
        source: { type: "experimentExposure", experimentId: "exp_1" },
      }),
      defaults,
    );
    expect(values.sources.factTable.datasource).toBe("ds_1");
  });
});

describe("keepSupportedIdTypes", () => {
  it("keeps the selected identifier types the new choice supports", () => {
    expect(
      keepSupportedIdTypes(["user_id", "device_id"], ["device_id", "org_id"]),
    ).toEqual(["device_id"]);
  });

  it("starts with the first supported identifier type when none of the selected ones are", () => {
    expect(keepSupportedIdTypes(["user_id"], ["device_id", "org_id"])).toEqual([
      "device_id",
    ]);
    expect(keepSupportedIdTypes([], ["device_id"])).toEqual(["device_id"]);
  });

  it("selects nothing when the new choice supports no identifier type", () => {
    expect(keepSupportedIdTypes(["user_id"], [])).toEqual([]);
  });
});

describe("getPopulationSizeQuery", () => {
  const dateRange: ExplorationDateRange = {
    predefined: "customDateRange",
    startDate: "2026-09-01",
    endDate: "2026-09-03",
  };
  const count = (numerator: number | null) => [
    { metricId: "count", numerator, denominator: null },
  ];
  const sizeExploration = (rows: ProductAnalyticsExplorationRows) => ({
    dateStart: "2026-09-01T00:00:00Z",
    dateEnd: "2026-09-03T12:00:00Z",
    dateUpdated: new Date("2026-09-04T00:00:00Z"),
    result: { rows },
  });

  function sizeQueryOf(populationStep: PopulationStep) {
    return getPopulationSizeQuery(
      { datasource: "ds_main", steps: [populationStep] },
      "user_id",
      dateRange,
    );
  }

  it("counts a Fact Table Population's members once, with no date dimension", () => {
    const sizeQuery = sizeQueryOf(step("ftb_events"));
    expect(sizeQuery.config.dimensions).toEqual([]);
    expect(
      sizeQuery.readSize(
        sizeExploration([{ dimensions: [], values: count(12400) }]),
      ),
    ).toEqual({
      type: "estimated",
      members: 12400,
      computedAt: new Date("2026-09-04T00:00:00Z"),
      computedFor: {
        startDate: new Date("2026-09-01T00:00:00Z"),
        endDate: new Date("2026-09-03T12:00:00Z"),
      },
    });
  });

  it("reads a Fact Table Population with no members as 0, not as not calculated", () => {
    expect(
      sizeQueryOf(step("ftb_events")).readSize(
        sizeExploration([{ dimensions: [], values: count(null) }]),
      ),
    ).toMatchObject({ type: "estimated", members: 0 });
  });

  it("reads an experiment Population's size from its preview query, adding up the days", () => {
    const exposed: PopulationStep = {
      source: { type: "experimentExposure", experimentId: "exp_1" },
    };
    const sizeQuery = sizeQueryOf(exposed);
    expect(sizeQuery.config).toEqual(
      getPopulationPreviewConfig(
        { datasource: "ds_main", steps: [exposed] },
        "user_id",
        dateRange,
      ),
    );
    expect(
      sizeQuery.readSize(
        sizeExploration([
          { dimensions: ["2026-09-01"], values: count(8) },
          { dimensions: ["2026-09-03"], values: count(12) },
        ]),
      ),
    ).toMatchObject({
      type: "estimated",
      members: 20,
      computedFor: {
        startDate: new Date("2026-09-01T00:00:00Z"),
        endDate: new Date("2026-09-03T12:00:00Z"),
      },
    });
  });

  it("is not calculated for either source type when nothing is cached", () => {
    for (const populationStep of [
      step("ftb_events"),
      {
        source: { type: "experimentExposure" as const, experimentId: "exp_1" },
      },
    ]) {
      expect(sizeQueryOf(populationStep).readSize(null)).toEqual({
        type: "notCalculated",
      });
    }
  });
});
