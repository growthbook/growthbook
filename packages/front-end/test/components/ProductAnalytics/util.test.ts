import { describe, expect, it } from "vitest";
import {
  ColumnInterface,
  FactMetricInterface,
  FactTableInterface,
} from "shared/types/fact-table";
import {
  ExplorationConfig,
  ExplorationDataset,
  SqlDataset,
} from "shared/validators";
import {
  applyTimestampColumn,
  createEmptyFunnelStep,
  getAvailableDimensionColumns,
  getQueryTimeoutErrorMessage,
  getColumnTopValues,
  normalizeFunnelStepOrder,
  normalizeTimelessSqlConfig,
  resolveSqlPreviewTimestamp,
  stripExplorerDraftFields,
  validateDimensions,
  type ExplorerDraftConfig,
  buildExplorationTableColumnFormats,
  formatExplorationTableCell,
} from "@/enterprise/components/ProductAnalytics/util";

function makeColumn(overrides: Partial<ColumnInterface>): ColumnInterface {
  return {
    dateCreated: new Date(),
    dateUpdated: new Date(),
    name: "",
    description: "",
    column: "",
    datatype: "string",
    numberFormat: "",
    deleted: false,
    ...overrides,
  };
}

// getAvailableDimensionColumns only reads `columns` and `userIdTypes` off the fact table.
function makeFactTable(
  columns: ColumnInterface[],
  userIdTypes: string[] = [],
): FactTableInterface {
  return { columns, userIdTypes } as FactTableInterface;
}

function factTableDataset(): ExplorationDataset {
  return {
    type: "fact_table",
    factTableId: "ft_1",
    values: [
      {
        type: "fact_table",
        name: "value",
        rowFilters: [],
        valueType: "count",
        valueColumn: null,
        unit: null,
      },
    ],
  };
}

const noFactMetric = () => null;

describe("getAvailableDimensionColumns", () => {
  it("returns empty when dataset is null", () => {
    expect(
      getAvailableDimensionColumns(null, () => null, noFactMetric),
    ).toEqual([]);
  });

  it("returns empty when the dataset has no values", () => {
    const dataset: ExplorationDataset = {
      type: "fact_table",
      factTableId: "ft_1",
      values: [],
    };
    expect(
      getAvailableDimensionColumns(dataset, () => null, noFactMetric),
    ).toEqual([]);
  });

  it("includes only top-level string columns, sorted by name", () => {
    const ft = makeFactTable([
      makeColumn({ column: "country", name: "Country", datatype: "string" }),
      makeColumn({ column: "age", name: "Age", datatype: "number" }),
      makeColumn({ column: "signup", name: "Signup", datatype: "date" }),
      makeColumn({ column: "browser", name: "Browser", datatype: "string" }),
    ]);

    expect(
      getAvailableDimensionColumns(factTableDataset(), () => ft, noFactMetric),
    ).toEqual([
      { column: "browser", name: "Browser", datatype: "string" },
      { column: "country", name: "Country", datatype: "string" },
    ]);
  });

  it("excludes deleted columns and userIdType columns", () => {
    const ft = makeFactTable(
      [
        makeColumn({ column: "country", name: "Country" }),
        makeColumn({ column: "old", name: "Old", deleted: true }),
        makeColumn({ column: "user_id", name: "User ID" }),
      ],
      ["user_id"],
    );

    expect(
      getAvailableDimensionColumns(factTableDataset(), () => ft, noFactMetric),
    ).toEqual([{ column: "country", name: "Country", datatype: "string" }]);
  });

  it("expands string JSON fields into dot-notation columns", () => {
    const ft = makeFactTable([
      makeColumn({ column: "country", name: "Country", datatype: "string" }),
      makeColumn({
        column: "props",
        name: "Props",
        datatype: "json",
        jsonFields: {
          plan: { datatype: "string" },
          age: { datatype: "number" },
          city: { datatype: "string" },
        },
      }),
    ]);

    expect(
      getAvailableDimensionColumns(factTableDataset(), () => ft, noFactMetric),
    ).toEqual([
      { column: "country", name: "Country", datatype: "string" },
      { column: "props.city", name: "Props.city", datatype: "string" },
      { column: "props.plan", name: "Props.plan", datatype: "string" },
    ]);
  });

  it("does not expand JSON fields on non-json columns", () => {
    const ft = makeFactTable([
      // jsonFields present but datatype is string, so it is treated as a
      // plain string column and the fields are ignored.
      makeColumn({
        column: "country",
        name: "Country",
        datatype: "string",
        jsonFields: { nested: { datatype: "string" } },
      }),
    ]);

    expect(
      getAvailableDimensionColumns(factTableDataset(), () => ft, noFactMetric),
    ).toEqual([{ column: "country", name: "Country", datatype: "string" }]);
  });

  it("falls back to the column id when a JSON column has no name", () => {
    const ft = makeFactTable([
      makeColumn({
        column: "props",
        name: "",
        datatype: "json",
        jsonFields: { plan: { datatype: "string" } },
      }),
    ]);

    expect(
      getAvailableDimensionColumns(factTableDataset(), () => ft, noFactMetric),
    ).toEqual([
      { column: "props.plan", name: "props.plan", datatype: "string" },
    ]);
  });

  it("maps data_source columnTypes to string columns", () => {
    const dataset: ExplorationDataset = {
      type: "data_source",
      table: "events",
      path: "",
      timestampColumn: "ts",
      columnTypes: {
        country: "string",
        age: "number",
        signup: "date",
      },
      values: [
        {
          type: "data_source",
          name: "value",
          rowFilters: [],
          valueType: "count",
          valueColumn: null,
          unit: null,
        },
      ],
    };

    expect(
      getAvailableDimensionColumns(dataset, () => null, noFactMetric),
    ).toEqual([{ column: "country", name: "country", datatype: "string" }]);
  });

  it("offers every scalar column of a sql dataset, but not `other`", () => {
    const dataset: ExplorationDataset = {
      type: "sql",
      sql: "SELECT ...",
      timestampColumn: "month",
      columnTypes: {
        month: "date",
        plan: "string",
        installs: "number",
        active: "boolean",
        // Catch-all for unidentified types — arrays and structs land here, and
        // warehouses reject casting those to string.
        countries: "other",
      },
      hiddenColumns: [],
      values: [
        {
          type: "sql",
          name: "installs",
          rowFilters: [],
          valueType: "sum",
          valueColumn: "installs",
          unit: null,
        },
      ],
    };

    expect(
      getAvailableDimensionColumns(dataset, () => null, noFactMetric),
    ).toEqual([
      { column: "active", name: "active", datatype: "boolean" },
      { column: "installs", name: "installs", datatype: "number" },
      { column: "month", name: "month", datatype: "date" },
      { column: "plan", name: "plan", datatype: "string" },
    ]);
  });

  it("intersects columns across multiple metrics in a metric dataset", () => {
    const dataset: ExplorationDataset = {
      type: "metric",
      values: [
        {
          type: "metric",
          name: "a",
          rowFilters: [],
          metricId: "met_a",
          unit: null,
          denominatorUnit: null,
        },
        {
          type: "metric",
          name: "b",
          rowFilters: [],
          metricId: "met_b",
          unit: null,
          denominatorUnit: null,
        },
      ],
    };

    const ftA = makeFactTable([
      makeColumn({ column: "country", name: "Country" }),
      makeColumn({ column: "browser", name: "Browser" }),
    ]);
    const ftB = makeFactTable([
      makeColumn({ column: "country", name: "Country" }),
      makeColumn({ column: "device", name: "Device" }),
    ]);

    const getFactTableById = (id: string) =>
      id === "ft_a" ? ftA : id === "ft_b" ? ftB : null;
    const getFactMetricById = (id: string) =>
      ({
        numerator: { factTableId: id === "met_a" ? "ft_a" : "ft_b" },
      }) as FactMetricInterface;

    expect(
      getAvailableDimensionColumns(
        dataset,
        getFactTableById,
        getFactMetricById,
      ),
    ).toEqual([{ column: "country", name: "Country", datatype: "string" }]);
  });

  it("excludes columns a ratio metric's denominator table can't resolve", () => {
    const dataset: ExplorationDataset = {
      type: "metric",
      values: [
        {
          type: "metric",
          name: "a",
          rowFilters: [],
          metricId: "met_a",
          unit: null,
          denominatorUnit: null,
        },
      ],
    };

    const numeratorFt = makeFactTable([
      makeColumn({ column: "country", name: "Country" }),
      makeColumn({ column: "browser", name: "Browser" }),
    ]);
    const denominatorFt = makeFactTable([
      makeColumn({ column: "country", name: "Country" }),
    ]);

    const getFactTableById = (id: string) =>
      id === "ft_numerator"
        ? numeratorFt
        : id === "ft_denominator"
          ? denominatorFt
          : null;
    const getFactMetricById = () =>
      ({
        numerator: { factTableId: "ft_numerator" },
        denominator: { factTableId: "ft_denominator" },
      }) as FactMetricInterface;

    expect(
      getAvailableDimensionColumns(
        dataset,
        getFactTableById,
        getFactMetricById,
      ),
    ).toEqual([{ column: "country", name: "Country", datatype: "string" }]);
  });
});

describe("getColumnTopValues", () => {
  it("returns empty when dataset or column is missing", () => {
    const ft = makeFactTable([
      makeColumn({ column: "country", topValues: ["US", "CA"] }),
    ]);
    expect(getColumnTopValues(null, "country", () => ft, noFactMetric)).toEqual(
      [],
    );
    expect(
      getColumnTopValues(factTableDataset(), null, () => ft, noFactMetric),
    ).toEqual([]);
  });

  it("reads cached top values off the fact table for a fact_table dataset", () => {
    const ft = makeFactTable([
      makeColumn({ column: "country", topValues: ["US", "CA"] }),
    ]);
    expect(
      getColumnTopValues(factTableDataset(), "country", () => ft, noFactMetric),
    ).toEqual(["US", "CA"]);
  });

  it("returns empty for a data_source dataset (no cached column metadata)", () => {
    const dataset: ExplorationDataset = {
      type: "data_source",
      table: "events",
      path: "events",
      timestampColumn: "timestamp",
      columnTypes: { country: "string" },
      values: [
        {
          type: "data_source",
          name: "value",
          rowFilters: [],
          valueType: "count",
          valueColumn: null,
          unit: null,
        },
      ],
    };
    expect(
      getColumnTopValues(dataset, "country", () => null, noFactMetric),
    ).toEqual([]);
  });

  it("unions top values across every metric's fact table for a metric dataset", () => {
    const dataset: ExplorationDataset = {
      type: "metric",
      values: [
        {
          type: "metric",
          name: "a",
          rowFilters: [],
          metricId: "met_a",
          unit: null,
          denominatorUnit: null,
        },
        {
          type: "metric",
          name: "b",
          rowFilters: [],
          metricId: "met_b",
          unit: null,
          denominatorUnit: null,
        },
      ],
    };

    const ftA = makeFactTable([
      makeColumn({ column: "country", topValues: ["US", "CA"] }),
    ]);
    const ftB = makeFactTable([
      makeColumn({ column: "country", topValues: ["CA", "MX"] }),
    ]);

    const getFactTableById = (id: string) =>
      id === "ft_a" ? ftA : id === "ft_b" ? ftB : null;
    const getFactMetricById = (id: string) =>
      ({
        numerator: { factTableId: id === "met_a" ? "ft_a" : "ft_b" },
      }) as FactMetricInterface;

    expect(
      getColumnTopValues(
        dataset,
        "country",
        getFactTableById,
        getFactMetricById,
      ).sort(),
    ).toEqual(["CA", "MX", "US"]);
  });

  it("includes top values from a ratio metric's denominator fact table, not just the numerator", () => {
    const dataset: ExplorationDataset = {
      type: "metric",
      values: [
        {
          type: "metric",
          name: "a",
          rowFilters: [],
          metricId: "met_a",
          unit: null,
          denominatorUnit: null,
        },
      ],
    };

    const numeratorFt = makeFactTable([
      makeColumn({ column: "country", topValues: ["US"] }),
    ]);
    const denominatorFt = makeFactTable([
      makeColumn({ column: "country", topValues: ["CA"] }),
    ]);

    const getFactTableById = (id: string) =>
      id === "ft_numerator"
        ? numeratorFt
        : id === "ft_denominator"
          ? denominatorFt
          : null;
    const getFactMetricById = () =>
      ({
        numerator: { factTableId: "ft_numerator" },
        denominator: { factTableId: "ft_denominator" },
      }) as FactMetricInterface;

    expect(
      getColumnTopValues(
        dataset,
        "country",
        getFactTableById,
        getFactMetricById,
      ).sort(),
    ).toEqual(["CA", "US"]);
  });
});

describe("validateDimensions", () => {
  function makeConfig(
    dimensions: ExplorationConfig["dimensions"],
  ): ExplorationConfig {
    return {
      type: "fact_table",
      datasource: "ds_1",
      dataset: {
        type: "fact_table",
        factTableId: "ft_1",
        values: [
          {
            type: "fact_table",
            name: "value",
            rowFilters: [],
            valueType: "count",
            valueColumn: null,
            unit: null,
          },
        ],
      },
      dimensions,
      chartType: "bar",
      dateRange: { predefined: "last7Days" },
    };
  }

  it("keeps a static dimension pinned on a JSON dot-notation column", () => {
    const ft = makeFactTable([
      makeColumn({
        column: "props",
        name: "Props",
        datatype: "json",
        jsonFields: { plan: { datatype: "string" } },
      }),
    ]);
    const config = makeConfig([
      { dimensionType: "static", column: "props.plan", values: ["pro"] },
    ]);

    expect(
      validateDimensions(config, () => ft, noFactMetric).dimensions,
    ).toEqual(config.dimensions);
  });

  it("keeps a dynamic dimension pinned on a JSON dot-notation column", () => {
    const ft = makeFactTable([
      makeColumn({
        column: "props",
        name: "Props",
        datatype: "json",
        jsonFields: { plan: { datatype: "string" } },
      }),
    ]);
    const config = makeConfig([
      { dimensionType: "dynamic", column: "props.plan", maxValues: 5 },
    ]);

    expect(
      validateDimensions(config, () => ft, noFactMetric).dimensions,
    ).toEqual(config.dimensions);
  });

  it("drops a dimension whose column no longer exists on the fact table", () => {
    const ft = makeFactTable([
      makeColumn({ column: "country", name: "Country" }),
    ]);
    const config = makeConfig([
      { dimensionType: "static", column: "removed_column", values: ["x"] },
    ]);

    expect(
      validateDimensions(config, () => ft, noFactMetric).dimensions,
    ).toEqual([]);
  });

  it("keeps dimensions when the fact table can't be resolved at all", () => {
    const config = makeConfig([
      { dimensionType: "static", column: "country", values: ["US"] },
    ]);

    expect(
      validateDimensions(config, () => null, noFactMetric).dimensions,
    ).toEqual(config.dimensions);
  });

  it("keeps dimensions on a sql dataset with no known columnTypes", () => {
    const config: ExplorationConfig = {
      ...makeConfig([
        { dimensionType: "dynamic", column: "country", maxValues: 5 },
      ]),
      type: "sql",
      dataset: {
        type: "sql",
        sql: "SELECT * FROM events",
        timestampColumn: null,
        columnTypes: {},
        values: [
          {
            type: "sql",
            name: "value",
            rowFilters: [],
            valueType: "count",
            valueColumn: null,
            unit: null,
          },
        ],
      },
    };

    expect(
      validateDimensions(config, () => null, noFactMetric).dimensions,
    ).toEqual(config.dimensions);
  });
});

describe("applyTimestampColumn", () => {
  function sqlDraft(
    overrides: Omit<Partial<ExplorerDraftConfig>, "dataset"> & {
      dataset?: Partial<SqlDataset>;
    } = {},
  ): ExplorerDraftConfig {
    return {
      type: "sql",
      datasource: "ds_1",
      chartType: "line",
      dateRange: {
        predefined: "last7Days",
        startDate: null,
        endDate: null,
        lookbackValue: null,
        lookbackUnit: null,
      },
      dimensions: [
        {
          dimensionType: "date",
          column: "date",
          dateGranularity: "auto",
        },
      ],
      ...overrides,
      dataset: {
        type: "sql",
        sql: "SELECT 1",
        timestampColumn: "created_at",
        columnTypes: { created_at: "date" },
        values: [],
        ...(overrides.dataset ?? {}),
      },
    } as ExplorerDraftConfig;
  }

  it("defaults bar/table to a line chart and adds a date dimension when a timestamp appears", () => {
    const config = sqlDraft({
      chartType: "bar",
      dimensions: [],
      dataset: { timestampColumn: null },
    });
    const next = applyTimestampColumn(config, "created_at");
    expect(next.chartType).toBe("line");
    expect(next.dimensions[0]).toEqual({
      dimensionType: "date",
      column: "date",
      dateGranularity: "auto",
    });
    expect(
      next.dataset.type === "sql" ? next.dataset.timestampColumn : null,
    ).toBe("created_at");
  });

  it.each(["bigNumber", "kpiTiles"] as const)(
    "keeps a %s chart free of dimensions when a timestamp appears",
    (chartType) => {
      const config = sqlDraft({
        chartType,
        dimensions: [],
        dataset: { timestampColumn: null },
      });
      const next = applyTimestampColumn(config, "created_at");
      expect(next.chartType).toBe(chartType);
      expect(next.dimensions).toEqual([]);
    },
  );

  it("resets a line chart, date dimension, and comparison window when the timestamp is cleared", () => {
    const config = sqlDraft({
      previousTimeFrame: {
        predefined: "last7Days",
        startDate: null,
        endDate: null,
        lookbackValue: null,
        lookbackUnit: null,
      },
      comparisonMode: "previousPeriod",
    });
    const next = applyTimestampColumn(config, null);
    expect(next.chartType).toBe("bar");
    expect(next.dimensions).toEqual([]);
    expect(next.previousTimeFrame).toBeUndefined();
    expect(next.comparisonMode).toBeUndefined();
    expect(
      next.dataset.type === "sql" ? next.dataset.timestampColumn : null,
    ).toBe(null);
  });

  it("returns the same reference when a timeless config is already clean", () => {
    const config = sqlDraft({
      chartType: "bar",
      dimensions: [],
      dataset: { timestampColumn: null },
    });
    expect(normalizeTimelessSqlConfig(config)).toBe(config);
  });
});

describe("resolveSqlPreviewTimestamp", () => {
  it("keeps a still-valid manual timestamp pick", () => {
    expect(
      resolveSqlPreviewTimestamp({
        previousTimestamp: "event_at",
        previousColumnTypes: { event_at: "date", created_at: "date" },
        columnTypes: { event_at: "date", created_at: "date" },
        inferredTimestamp: "created_at",
      }),
    ).toBe("event_at");
  });

  it("infers a timestamp when date columns newly appear", () => {
    expect(
      resolveSqlPreviewTimestamp({
        previousTimestamp: null,
        previousColumnTypes: { event_name: "string" },
        columnTypes: { event_name: "string", created_at: "date" },
        inferredTimestamp: "created_at",
      }),
    ).toBe("created_at");
  });

  it("clears the timestamp when the new results have no date columns", () => {
    expect(
      resolveSqlPreviewTimestamp({
        previousTimestamp: "created_at",
        previousColumnTypes: { created_at: "date" },
        columnTypes: { event_name: "string" },
        inferredTimestamp: null,
      }),
    ).toBe(null);
  });

  it("preserves explicit None while date columns still exist", () => {
    expect(
      resolveSqlPreviewTimestamp({
        previousTimestamp: null,
        previousColumnTypes: { created_at: "date" },
        columnTypes: { created_at: "date", event_at: "date" },
        inferredTimestamp: "created_at",
      }),
    ).toBe(null);
  });
});

describe("getQueryTimeoutErrorMessage", () => {
  it("suggests fewer steps for funnels", () => {
    expect(getQueryTimeoutErrorMessage("funnel")).toBe(
      "This query is taking longer than expected. Try a shorter date range or fewer steps, then run again.",
    );
  });

  it("suggests only a shorter date range otherwise", () => {
    expect(getQueryTimeoutErrorMessage("metric")).toBe(
      "This query is taking longer than expected. Try a shorter date range, then run again.",
    );
  });
});

describe("normalizeFunnelStepOrder", () => {
  const step = (name: string) => createEmptyFunnelStep({ name });

  it("renumbers default names by position and keeps custom names", () => {
    // Inserted after step 1: [Step 1, new "Step 2", old "Step 2", custom]
    const result = normalizeFunnelStepOrder([
      step("Step 1"),
      step("Step 2"),
      step("Step 2"),
      step("Checkout"),
    ]);
    expect(result.map((s) => s.name)).toEqual([
      "Step 1",
      "Step 2",
      "Step 3",
      "Checkout",
    ]);
  });

  it("clears optional and conversion window on the first step only", () => {
    const later = {
      ...step("b"),
      optional: true,
      conversionWindow: { unit: "days" as const, value: 2 },
    };
    const result = normalizeFunnelStepOrder([{ ...later, name: "a" }, later]);
    expect(result[0]).toMatchObject({
      name: "a",
      optional: false,
      conversionWindow: null,
    });
    expect(result[1]).toBe(later);
  });

  it("keeps step objects when nothing changes", () => {
    const steps = [step("Step 1"), step("Checkout")];
    const result = normalizeFunnelStepOrder(steps);
    expect(result[0]).toBe(steps[0]);
    expect(result[1]).toBe(steps[1]);
    expect(normalizeFunnelStepOrder([])).toEqual([]);
  });
});

describe("stripExplorerDraftFields", () => {
  function lineDraft(
    chartSettings?: ExplorerDraftConfig["chartSettings"],
  ): ExplorerDraftConfig {
    return {
      type: "sql",
      datasource: "ds_1",
      chartType: "line",
      dateRange: {
        predefined: "last7Days",
        startDate: null,
        endDate: null,
        lookbackValue: null,
        lookbackUnit: null,
      },
      dimensions: [
        { dimensionType: "date", column: "date", dateGranularity: "auto" },
      ],
      dataset: {
        type: "sql",
        sql: "SELECT 1",
        timestampColumn: "created_at",
        columnTypes: { created_at: "date" },
        values: [],
      },
      ...(chartSettings ? { chartSettings } : {}),
    } as ExplorerDraftConfig;
  }

  it("keeps anchorYAxisToZero when it is turned off", () => {
    expect(
      stripExplorerDraftFields(lineDraft({ anchorYAxisToZero: false }))
        .chartSettings,
    ).toEqual({ anchorYAxisToZero: false });
  });

  it("drops anchorYAxisToZero when it is the default (true)", () => {
    expect(
      stripExplorerDraftFields(lineDraft({ anchorYAxisToZero: true })),
    ).not.toHaveProperty("chartSettings");
  });

  it("leaves chartSettings absent when nothing is set", () => {
    expect(stripExplorerDraftFields(lineDraft())).not.toHaveProperty(
      "chartSettings",
    );
  });

  it("keeps custom axis labels alongside an unanchored axis", () => {
    expect(
      stripExplorerDraftFields(
        lineDraft({
          categoryAxisLabel: " Day ",
          valueAxisLabel: "",
          anchorYAxisToZero: false,
        }),
      ).chartSettings,
    ).toEqual({
      categoryAxisLabel: "Day",
      valueAxisLabel: "",
      anchorYAxisToZero: false,
    });
  });

  it("keeps custom axis labels but drops a default anchorYAxisToZero", () => {
    expect(
      stripExplorerDraftFields(
        lineDraft({ valueAxisLabel: "Revenue", anchorYAxisToZero: true }),
      ).chartSettings,
    ).toEqual({ valueAxisLabel: "Revenue" });
  });

  it("keeps the Tiles style for Big Numbers", () => {
    expect(
      stripExplorerDraftFields(lineDraft({ bigNumberStyle: "tiles" }))
        .chartSettings,
    ).toEqual({ bigNumberStyle: "tiles" });
  });

  it("drops the Cards style, which is the default", () => {
    expect(
      stripExplorerDraftFields(lineDraft({ bigNumberStyle: "cards" })),
    ).not.toHaveProperty("chartSettings");
  });
});

describe("formatExplorationTableCell", () => {
  it("leaves label columns untouched even when they look numeric", () => {
    expect(formatExplorationTableCell("2026", { type: "text" })).toBe("2026");
    expect(formatExplorationTableCell(90210, { type: "text" })).toBe("90210");
  });

  it("adds separators and fixed decimals to number columns", () => {
    expect(
      formatExplorationTableCell(26770, { type: "number", fractionDigits: 0 }),
    ).toBe("26,770");
    expect(
      formatExplorationTableCell(1234.5, { type: "number", fractionDigits: 2 }),
    ).toBe("1,234.50");
  });

  it("never reinterprets a string in a number column", () => {
    expect(
      formatExplorationTableCell("12.3%", {
        type: "number",
        fractionDigits: 0,
      }),
    ).toBe("12.3%");
    expect(
      formatExplorationTableCell("2026", { type: "number", fractionDigits: 0 }),
    ).toBe("2026");
  });

  it("renders empty values as blank", () => {
    expect(formatExplorationTableCell(null, { type: "text" })).toBe("");
    expect(formatExplorationTableCell(undefined, undefined)).toBe("");
  });
});

describe("buildExplorationTableColumnFormats", () => {
  const rows = [
    { date: "2026", count: 10, rate: 12.5, curr: 3, prev: 2.25 },
    { date: "2025", count: 20, rate: 12.25, curr: 4, prev: null },
  ];

  it("marks label columns as text", () => {
    const formats = buildExplorationTableColumnFormats(rows, ["date"], []);
    expect(formats).toEqual({ date: { type: "text" } });
  });

  it("keeps decimals for a column whose values all round to zero", () => {
    const tiny = [{ rate: 0.004 }, { rate: 0.001 }];
    const formats = buildExplorationTableColumnFormats(tiny, [], [["rate"]]);
    expect(formats).toEqual({ rate: { type: "number", fractionDigits: 2 } });
    expect(formatExplorationTableCell(0.004, formats.rate)).toBe("0.00");
  });

  it("uses decimals only for columns that have fractional values", () => {
    const formats = buildExplorationTableColumnFormats(
      rows,
      [],
      [["count"], ["rate"]],
    );
    expect(formats.count).toEqual({ type: "number", fractionDigits: 0 });
    expect(formats.rate).toEqual({ type: "number", fractionDigits: 2 });
  });

  it("shares one decimal count across a grouped pair", () => {
    const formats = buildExplorationTableColumnFormats(
      rows,
      [],
      [["curr", "prev"]],
    );
    expect(formats.curr).toEqual({ type: "number", fractionDigits: 2 });
    expect(formats.prev).toEqual({ type: "number", fractionDigits: 2 });
  });

  it("gives a group its value format, keeping the shared decimal count", () => {
    const formats = buildExplorationTableColumnFormats(
      rows,
      [],
      [["count"], ["curr", "prev"]],
      { groupValueFormats: ["", "currency"], currency: "USD" },
    );
    expect(formats.count).toEqual({ type: "number", fractionDigits: 0 });
    expect(formats.prev).toEqual({
      type: "value",
      format: "currency",
      currency: "USD",
      fractionDigits: 2,
    });
    expect(formatExplorationTableCell(4, formats.curr)).toBe("$4.00");
  });
});
