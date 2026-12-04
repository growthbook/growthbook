import type {
  ColumnInterface,
  ColumnRef,
  FactMetricInterface,
  NumberFormat,
} from "shared/types/fact-table";
import type { ExplorationConfig, ShowAs } from "shared/validators";
import type { ExplorationRenderOpts, ValueAxis } from "shared/enterprise";
import {
  formatExplorerAxisTick,
  formatExplorerValue,
  getAxisTitleWithUnit,
  getExplorationColumnFormat,
  getExplorerValueFormats,
  getValueAxisFormat,
  type ExplorerValueFormats,
} from "@/enterprise/components/ProductAnalytics/valueFormat";

const column = (name: string, numberFormat: NumberFormat) =>
  ({ column: name, numberFormat }) as ColumnInterface;

const factTable = {
  columns: [
    column("amount", "currency"),
    column("cost", "currency"),
    column("duration", "time:seconds"),
    column("quantity", ""),
  ],
};
const getFactTableById = (id: string) => (id === "ft_1" ? factTable : null);

const ref = (
  columnName: string,
  aggregation?: ColumnRef["aggregation"],
): ColumnRef => ({
  factTableId: "ft_1",
  column: columnName,
  ...(aggregation ? { aggregation } : {}),
});

type TestMetric = Pick<
  FactMetricInterface,
  "metricType" | "numerator" | "denominator" | "displayAsPercentage"
>;
type TestValue = { metric: TestMetric | null; showAs?: ShowAs | null };

function formatsFor(values: TestValue[]): ExplorerValueFormats[] {
  const config = {
    dataset: {
      type: "metric",
      values: values.map((_v, i) => ({
        type: "metric",
        name: `Value ${i}`,
        metricId: `fact__${i}`,
      })),
    },
  } as ExplorationConfig;
  const renderOpts = {
    values: values.map((v) => ({ showAs: v.showAs ?? null })),
  } as ExplorationRenderOpts;
  return getExplorerValueFormats(
    config,
    renderOpts,
    (id) => values[Number(id.replace("fact__", ""))]?.metric ?? null,
    getFactTableById,
  );
}

const mean = (numerator: ColumnRef): TestMetric => ({
  metricType: "mean",
  numerator,
  denominator: null,
});
const ratio = (
  numerator: ColumnRef,
  denominator: ColumnRef,
  displayAsPercentage?: boolean,
): TestMetric => ({
  metricType: "ratio",
  numerator,
  denominator,
  displayAsPercentage,
});

describe("getExplorerValueFormats", () => {
  it("gives a mean metric its numerator column's format in total, per unit and per member modes", () => {
    const modes: ShowAs[] = ["total", "per_unit", "per_population_member"];
    const formats = formatsFor(
      modes.map((showAs) => ({ metric: mean(ref("amount")), showAs })),
    );
    expect(formats.map((f) => f.value)).toEqual([
      "currency",
      "currency",
      "currency",
    ]);
  });

  it("uses the column's own format, not always currency", () => {
    const [time, plain] = formatsFor([
      { metric: mean(ref("duration")), showAs: "total" },
      { metric: mean(ref("quantity")), showAs: "total" },
    ]);
    expect(time.value).toBe("time:seconds");
    expect(plain.value).toBeNull();
  });

  it("keeps counts plain: proportions, row counts and distinct counts of a currency column", () => {
    const formats = formatsFor([
      {
        metric: {
          metricType: "proportion",
          numerator: ref("amount"),
          denominator: null,
        },
        showAs: "total",
      },
      { metric: mean(ref("$$count")), showAs: "total" },
      { metric: mean(ref("amount", "count distinct")), showAs: "per_unit" },
    ]);
    expect(formats.map((f) => f.value)).toEqual([null, null, null]);
  });

  it("keeps % of Population plain whatever the metric", () => {
    const [format] = formatsFor([
      { metric: mean(ref("amount")), showAs: "percent_of_population" },
    ]);
    expect(format.value).toBeNull();
  });

  it("keeps a value plain when its metric or Fact Table isn't found", () => {
    const formats = formatsFor([
      { metric: null },
      {
        metric: mean({ factTableId: "ft_deleted", column: "amount" }),
        showAs: "total",
      },
    ]);
    expect(formats.map((f) => f.value)).toEqual([null, null]);
  });

  it("formats a quantile like its column", () => {
    const [format] = formatsFor([
      {
        metric: {
          metricType: "quantile",
          numerator: ref("amount"),
          denominator: null,
        },
      },
    ]);
    expect(format.value).toBe("currency");
  });

  describe("ratio metrics", () => {
    it("takes the numerator's format over a count", () => {
      const [format] = formatsFor([
        { metric: ratio(ref("amount"), ref("$$count")) },
      ]);
      expect(format).toEqual({
        value: "currency",
        numerator: "currency",
        denominator: null,
      });
    });

    it("is a plain number when both sides share a format, keeping the parts' formats", () => {
      const [format] = formatsFor([
        { metric: ratio(ref("amount"), ref("cost")) },
      ]);
      expect(format).toEqual({
        value: null,
        numerator: "currency",
        denominator: "currency",
      });
    });

    it("is a percentage when the metric displays as one", () => {
      const [format] = formatsFor([
        { metric: ratio(ref("amount"), ref("$$count"), true) },
      ]);
      expect(format.value).toBe("percent");
      expect(format.numerator).toBe("currency");
    });

    it("stays plain when only the denominator has a format", () => {
      const [format] = formatsFor([
        { metric: ratio(ref("$$count"), ref("amount")) },
      ]);
      expect(format.value).toBeNull();
      expect(format.denominator).toBe("currency");
    });
  });

  it("has no formats for a dataset without values", () => {
    const config = {
      dataset: { type: "funnel", steps: [] },
    } as unknown as ExplorationConfig;
    const renderOpts = { values: [] } as unknown as ExplorationRenderOpts;
    expect(
      getExplorerValueFormats(config, renderOpts, () => null, getFactTableById),
    ).toEqual([]);
  });
});

describe("getValueAxisFormat", () => {
  const currency: ExplorerValueFormats = {
    value: "currency",
    numerator: "currency",
    denominator: null,
  };
  const plain: ExplorerValueFormats = {
    value: null,
    numerator: null,
    denominator: null,
  };
  const opts = (axes: ValueAxis[]) =>
    ({
      values: axes.map((valueAxis) => ({ valueAxis })),
    }) as ExplorationRenderOpts;

  it("uses the format every value on the axis shares", () => {
    expect(
      getValueAxisFormat(
        [currency, currency],
        opts(["primary", "primary"]),
        "primary",
      ),
    ).toBe("currency");
  });

  it("falls back to plain numbers when values on the axis differ", () => {
    expect(
      getValueAxisFormat(
        [currency, plain],
        opts(["primary", "primary"]),
        "primary",
      ),
    ).toBeNull();
  });

  it("ignores values drawn on the other axis", () => {
    const renderOpts = opts(["primary", "secondary"]);
    expect(getValueAxisFormat([currency, plain], renderOpts, "primary")).toBe(
      "currency",
    );
    expect(
      getValueAxisFormat([currency, plain], renderOpts, "secondary"),
    ).toBeNull();
  });
});

describe("getExplorationColumnFormat", () => {
  const formats: ExplorerValueFormats[] = [
    { value: null, numerator: "currency", denominator: "time:seconds" },
  ];
  const metricCol = (sub: "numerator" | "denominator" | "value" | "single") =>
    ({ kind: "metric", key: "k", label: "l", metricIndex: 0, sub }) as const;

  it("gives a ratio's Numerator, Denominator and Value columns their own formats", () => {
    expect(getExplorationColumnFormat(metricCol("numerator"), formats)).toBe(
      "currency",
    );
    expect(getExplorationColumnFormat(metricCol("denominator"), formats)).toBe(
      "time:seconds",
    );
    expect(getExplorationColumnFormat(metricCol("value"), formats)).toBeNull();
  });

  it("keeps dimension and Population count columns plain", () => {
    const currencyFormats: ExplorerValueFormats[] = [
      { value: "currency", numerator: "currency", denominator: null },
    ];
    expect(
      getExplorationColumnFormat(
        { kind: "dimension", key: "d", label: "Date", dimIndex: 0 },
        currencyFormats,
      ),
    ).toBeNull();
    expect(
      getExplorationColumnFormat(
        { kind: "populationCount", key: "p", label: "Population count" },
        currencyFormats,
      ),
    ).toBeNull();
  });
});

describe("formatExplorerValue", () => {
  const plainOpts = {
    currency: "EUR",
    formatPlain: (v: number) => `plain ${v}`,
  };

  it("leaves plain numbers to the surface's formatter", () => {
    expect(formatExplorerValue(1234.5, null, plainOpts)).toBe("plain 1234.5");
  });

  it("formats currency in the organization's display currency", () => {
    const formatted = formatExplorerValue(12.5, "currency", plainOpts);
    expect(formatted).toContain("€");
    expect(formatted).toContain("12.50");
  });

  it("shortens large currency amounts only when compact", () => {
    const opts = { ...plainOpts, currency: "USD" };
    expect(formatExplorerValue(1_250_000, "currency", opts)).toBe("$1,250,000");
    expect(
      formatExplorerValue(1_250_000, "currency", { ...opts, compact: true }),
    ).toBe("$1.25M");
    expect(
      formatExplorerValue(12.5, "currency", { ...opts, compact: true }),
    ).toBe("$12.50");
    expect(formatExplorerValue(0, "currency", { ...opts, compact: true })).toBe(
      "$0",
    );
    expect(formatExplorerValue(0, "currency", opts)).toBe("$0.00");
  });

  it("gives every currency cell the column's decimal count", () => {
    const cell = (v: number, fractionDigits: number) =>
      formatExplorerValue(v, "currency", {
        ...plainOpts,
        currency: "USD",
        fractionDigits,
      });
    expect([999.5, 1235, -1500.75].map((v) => cell(v, 2))).toEqual([
      "$999.50",
      "$1,235.00",
      "-$1,500.75",
    ]);
    expect(cell(12, 0)).toBe("$12");
  });

  it("gives every percentage cell the column's decimal count", () => {
    expect(
      [0.125, 0.03, 0.00123, 0.5].map((v) =>
        formatExplorerValue(v, "percent", { ...plainOpts, fractionDigits: 2 }),
      ),
    ).toEqual(["12.50%", "3.00%", "0.12%", "50.00%"]);
  });

  it("formats durations, sizes and percentages", () => {
    expect(formatExplorerValue(30, "time:seconds", plainOpts)).toBe("30s");
    expect(formatExplorerValue(30_000, "time:milliseconds", plainOpts)).toBe(
      "30s",
    );
    expect(formatExplorerValue(0.25, "percent", plainOpts)).toBe("25%");
    expect(formatExplorerValue(2048, "memory:bytes", plainOpts)).toBe(
      formatExplorerValue(2, "memory:kilobytes", plainOpts),
    );
  });
});

describe("value axis ticks", () => {
  const opts = { currency: "USD", formatPlain: (v: number) => `plain ${v}` };

  it("keeps every currency tick in one notation", () => {
    expect(
      [0, 250, 750, 1000, 1250].map((v) =>
        formatExplorerAxisTick(v, "currency", opts),
      ),
    ).toEqual(["$0", "$250", "$750", "$1K", "$1.25K"]);
  });

  it("keeps both decimals on a fractional currency tick", () => {
    expect(
      [0, 0.5, 1, 1.5].map((v) => formatExplorerAxisTick(v, "currency", opts)),
    ).toEqual(["$0", "$0.50", "$1", "$1.50"]);
  });

  it("shows durations and sizes as plain numbers with the unit in the title", () => {
    expect(formatExplorerAxisTick(3600, "time:seconds", opts)).toBe(
      "plain 3600",
    );
    expect(formatExplorerAxisTick(1500, "memory:bytes", opts)).toBe(
      "plain 1500",
    );
    expect(getAxisTitleWithUnit("Session length", "time:seconds", false)).toBe(
      "Session length (seconds)",
    );
    expect(getAxisTitleWithUnit("", "memory:kilobytes", false)).toBe(
      "Kilobytes",
    );
  });

  it("keeps a title the user hid hidden", () => {
    expect(getAxisTitleWithUnit("", "time:seconds", true)).toBe("");
  });

  it("leaves titles alone when the ticks carry the unit", () => {
    expect(getAxisTitleWithUnit("Revenue", "currency", false)).toBe("Revenue");
    expect(getAxisTitleWithUnit("Orders", null, false)).toBe("Orders");
    expect(formatExplorerAxisTick(0.25, "percent", opts)).toBe("25%");
  });
});
