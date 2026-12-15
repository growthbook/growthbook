import {
  ColumnInterface,
  FactMetricInterface,
  FactTableInterface,
} from "shared/types/fact-table";
import {
  getReasonLabel,
  getRecommendedFactMetrics,
} from "./recommendedFactMetrics";

function column(
  name: string,
  datatype: ColumnInterface["datatype"],
  extra: Partial<ColumnInterface> = {},
): ColumnInterface {
  return { column: name, name, datatype, ...extra } as ColumnInterface;
}

function inlineColumn(name: string, topValues: string[]): ColumnInterface {
  return column(name, "string", { alwaysInlineFilter: true, topValues });
}

function table(
  columns: ColumnInterface[],
  extra: Partial<FactTableInterface> = {},
): FactTableInterface {
  return {
    id: "ft_target",
    name: "Target",
    datasource: "ds_1",
    userIdTypes: ["user_id"],
    userIdColumns: {},
    columns,
    ...extra,
  } as FactTableInterface;
}

function metric(
  factTableId: string,
  metricType: FactMetricInterface["metricType"],
  numerator: Partial<NonNullable<FactMetricInterface["numerator"]>>,
  extra: Partial<FactMetricInterface> = {},
): FactMetricInterface {
  return {
    id: `fact__${Math.random()}`,
    datasource: "ds_1",
    metricType,
    numerator: { factTableId, column: "$$count", rowFilters: [], ...numerator },
    denominator: null,
    ...extra,
  } as FactMetricInterface;
}

const noOrg = { factTables: [], factMetrics: [] };

function names(
  factTable: FactTableInterface,
  existing: FactMetricInterface[] = [],
) {
  return getRecommendedFactMetrics(factTable, existing, noOrg).map(
    (m) => m.name,
  );
}

it("suggests top values from every inline filter column, at most 5 each", () => {
  const result = names(
    table([
      inlineColumn("country", ["US", "UK", "CA"]),
      inlineColumn("browser", [
        "chrome",
        "safari",
        "firefox",
        "edge",
        "opera",
        "brave",
        "ie",
      ]),
    ]),
  );
  expect(result).toContain("CA - Proportion of Users");
  expect(result).toContain("CA - Count per User");
  expect(result).toContain("opera - Proportion of Users");
  expect(result).not.toContain("brave - Proportion of Users");
  expect(result).not.toContain("ie - Count per User");
  expect(result).toHaveLength(2 + (3 + 5) * 2);
});

it("skips top values that are blank once trimmed, without using up the 5", () => {
  const result = names(
    table([inlineColumn("country", ["", "  ", "US", "UK", "CA", "MX", "FR"])]),
  );
  expect(result).toContain("FR - Count per User");
  expect(result).toHaveLength(2 + 5 * 2);
});

it("names a top value by its column when another column shares the value", () => {
  const result = names(
    table([
      inlineColumn("billing_country", ["US", "CA"]),
      inlineColumn("shipping_country", ["US", "UK"]),
    ]),
  );
  expect(result).toEqual([
    "Proportion of Users",
    "Count per User",
    "billing_country = US - Proportion of Users",
    "billing_country = US - Count per User",
    "CA - Proportion of Users",
    "CA - Count per User",
    "shipping_country = US - Proportion of Users",
    "shipping_country = US - Count per User",
    "UK - Proportion of Users",
    "UK - Count per User",
  ]);
});

it("caps the list at 20 suggestions", () => {
  const values = ["a", "b", "c", "d", "e"];
  const result = names(
    table([
      inlineColumn("one", values),
      inlineColumn("two", values),
      inlineColumn("three", values),
    ]),
  );
  expect(result).toHaveLength(20);
  expect(result.slice(0, 2)).toEqual(["Proportion of Users", "Count per User"]);
});

it("names a top value by its column only when the other column's row is listed too", () => {
  const values = ["a", "b", "c", "d", "e"];
  const result = names(
    table([
      inlineColumn("one", values),
      inlineColumn("two", values),
      inlineColumn("three", values),
    ]),
  );
  // The cap drops two = e and three = e, so one = e needs no column
  expect(result).toContain("e - Proportion of Users");
  expect(result).toContain("two = d - Count per User");
});

it("names a suggestion by its column when another suggestion has its name", () => {
  const result = names(
    table([
      column("amount", "number", { name: "Amount" }),
      column("amt", "number", { name: "Amount" }),
    ]),
  );
  expect(result).toEqual([
    "Proportion of Users",
    "Count per User",
    "Amount per User",
    "amt per User",
  ]);
});

it("suggests a top value once when others differ from it only in whitespace", () => {
  const result = names(table([inlineColumn("country", ["US", " US ", "UK"])]));
  expect(result).toEqual([
    "Proportion of Users",
    "Count per User",
    "US - Proportion of Users",
    "US - Count per User",
    "UK - Proportion of Users",
    "UK - Count per User",
  ]);
});

it("hides only suggestions that exactly match an existing Fact Metric", () => {
  const result = names(table([inlineColumn("country", ["US", "UK"])]), [
    metric("ft_target", "proportion", {
      column: "$$distinctUsers",
      rowFilters: [{ column: "country", operator: "=", values: ["US"] }],
    }),
    metric("ft_target", "mean", { column: "$$count" }),
  ]);
  expect(result).not.toContain("US - Proportion of Users");
  expect(result).not.toContain("Count per User");
  expect(result).toContain("US - Count per User");
  expect(result).toContain("Proportion of Users");
});

it("suggests a Sum per User for numeric columns, currency columns first", () => {
  const result = getRecommendedFactMetrics(
    table([
      column("quantity", "number", { name: "Quantity" }),
      column("revenue", "number", {
        name: "Revenue",
        numberFormat: "currency",
      }),
    ]),
    [],
    noOrg,
  );
  const revenue = result.findIndex((m) => m.name === "Revenue per User");
  const quantity = result.findIndex((m) => m.name === "Quantity per User");
  expect(revenue).toBeGreaterThan(-1);
  expect(quantity).toBeGreaterThan(revenue);
  expect(result[revenue]).toMatchObject({
    metricType: "mean",
    numerator: { column: "revenue" },
    reason: { kind: "currency" },
  });
  expect(result[quantity].reason.kind).toBe("numeric");
});

it("skips id-like, identifier and deleted numeric columns", () => {
  const result = getRecommendedFactMetrics(
    table(
      [
        column("amount", "number"),
        column("user_id", "number"),
        column("order_id", "number"),
        column("visitor", "number"),
        column("price", "number", { deleted: true }),
      ],
      { userIdTypes: ["anonymous"], userIdColumns: { anonymous: "visitor" } },
    ),
    [],
    noOrg,
  );
  expect(
    result.filter((m) => m.reason.kind === "numeric").map((m) => m.name),
  ).toEqual(["amount per User"]);
});

it("treats a column as id-like only when id is a standalone word or suffix", () => {
  const idLike = ["id", "user_id", "orderId", "order-id", "USER_ID"];
  const notIdLike = ["amount_paid", "prepaid", "bid", "paid", "valid"];
  const result = getRecommendedFactMetrics(
    table(
      [...idLike, ...notIdLike].map((name) =>
        column(name, "number", {
          numberFormat: name === "amount_paid" ? "currency" : "",
        }),
      ),
    ),
    [],
    noOrg,
  );
  expect(
    result
      .filter(
        (m) => m.reason.kind === "currency" || m.reason.kind === "numeric",
      )
      .map((m) => m.numerator.column),
  ).toEqual(notIdLike);
});

it("keeps a suggestion when the existing Fact Metric aggregates differently", () => {
  const result = names(table([column("revenue", "number")]), [
    metric("ft_target", "mean", { column: "revenue", aggregation: "max" }),
    metric("ft_target", "proportion", {
      column: "$$distinctUsers",
      aggregateFilterColumn: "$$count",
      aggregateFilter: ">= 2",
    }),
  ]);
  expect(result).toContain("revenue per User");
  expect(result).toContain("Proportion of Users");
});

it("skips a numeric column that already has a Sum per User", () => {
  const result = names(
    table([column("revenue", "number"), column("price", "number")]),
    [metric("ft_target", "mean", { column: "revenue" })],
  );
  expect(result).toContain("price per User");
  expect(result).not.toContain("revenue per User");
});

const sourceColumns = [
  column("amount", "number"),
  column("plan", "string"),
  column("country", "string"),
];

function sources(
  count: number,
  metricType: FactMetricInterface["metricType"],
  numerator: Partial<NonNullable<FactMetricInterface["numerator"]>>,
  extra: Partial<FactMetricInterface> = {},
) {
  const factTables = Array.from({ length: count }, (_, i) =>
    table(sourceColumns, { id: `ft_source_${i}` }),
  );
  const factMetrics = factTables.map((t) =>
    metric(t.id, metricType, numerator, extra),
  );
  return { factTables, factMetrics };
}

function merge(...orgs: ReturnType<typeof sources>[]) {
  return {
    factTables: orgs.flatMap((o) => o.factTables),
    factMetrics: orgs.flatMap((o) => o.factMetrics),
  };
}

const usFilter = {
  rowFilters: [{ column: "country", operator: "=" as const, values: ["US"] }],
};

it("suggests a pattern used by 2 Fact Metrics on other Fact Tables", () => {
  const result = getRecommendedFactMetrics(
    table([column("amount", "number")]),
    [],
    sources(2, "mean", { column: "amount" }),
  );
  const amount = result.filter((m) => m.name === "amount per User");
  expect(amount).toHaveLength(1);
  expect(amount[0].reason).toEqual({ kind: "orgPattern", count: 2 });
  expect(getReasonLabel(amount[0].reason)).toBe("Used by 2 other Fact Metrics");
});

it("ignores patterns used once or from another data source", () => {
  const target = table([column("amount", "number")]);
  for (const org of [
    sources(1, "mean", { column: "amount" }),
    sources(2, "mean", { column: "amount" }, { datasource: "ds_2" }),
  ]) {
    const amount = getRecommendedFactMetrics(target, [], org).find(
      (m) => m.name === "amount per User",
    );
    expect(amount?.reason.kind).toBe("numeric");
  }
});

it("matches pattern columns by name and datatype", () => {
  const result = getRecommendedFactMetrics(
    table([column("AMOUNT", "string"), column("Country", "string")]),
    [],
    merge(
      sources(2, "mean", { column: "amount" }),
      sources(2, "mean", { column: "$$count", ...usFilter }),
    ),
  );
  expect(
    result.filter((m) => m.reason.kind === "orgPattern").map((m) => m.name),
  ).toEqual(["US - Count per User"]);
  expect(
    result.find((m) => m.name === "US - Count per User")?.numerator.rowFilters,
  ).toEqual([{ column: "Country", operator: "=", values: ["US"] }]);
});

it("ignores archived and ratio Fact Metrics when counting patterns", () => {
  const result = getRecommendedFactMetrics(
    table([column("amount", "number"), column("country", "string")]),
    [],
    merge(
      sources(2, "mean", { column: "amount" }, { archived: true }),
      sources(
        2,
        "ratio",
        { column: "amount" },
        {
          denominator: { factTableId: "ft_source_0", column: "$$count" },
        },
      ),
      sources(2, "proportion", { column: "$$distinctUsers", ...usFilter }),
    ),
  );
  expect(
    result.filter((m) => m.reason.kind === "orgPattern").map((m) => m.name),
  ).toEqual(["US - Proportion of Users"]);
});

it("ranks base, Org Patterns by count, currency, numeric, then top values", () => {
  const result = getRecommendedFactMetrics(
    table([
      column("quantity", "number"),
      column("revenue", "number", { numberFormat: "currency" }),
      inlineColumn("country", ["CA"]),
      column("plan", "string"),
    ]),
    [],
    merge(
      sources(2, "mean", {
        rowFilters: [{ column: "plan", operator: "=", values: ["free"] }],
      }),
      sources(3, "proportion", {
        column: "$$distinctUsers",
        rowFilters: [{ column: "plan", operator: "=", values: ["pro"] }],
      }),
    ),
  );
  expect(result.map((m) => [m.name, m.reason.kind])).toEqual([
    ["Proportion of Users", "base"],
    ["Count per User", "base"],
    ["pro - Proportion of Users", "orgPattern"],
    ["free - Count per User", "orgPattern"],
    ["revenue per User", "currency"],
    ["quantity per User", "numeric"],
    ["CA - Proportion of Users", "topValue"],
    ["CA - Count per User", "topValue"],
  ]);
});

it("skips an Org Pattern whose column is id-like on the target Fact Table", () => {
  const result = getRecommendedFactMetrics(
    table([column("order_id", "number")]),
    [],
    {
      factTables: [0, 1].map((i) =>
        table([column("order_id", "number")], { id: `ft_source_${i}` }),
      ),
      factMetrics: [0, 1].map((i) =>
        metric(`ft_source_${i}`, "mean", { column: "order_id" }),
      ),
    },
  );
  expect(result.map((m) => m.name)).toEqual([
    "Proportion of Users",
    "Count per User",
  ]);
});

it("merges an Org Pattern into the matching numeric or base row", () => {
  const result = getRecommendedFactMetrics(
    table([column("quantity", "number"), column("amount", "number")]),
    [],
    merge(
      sources(2, "mean", { column: "amount" }),
      sources(3, "mean", { column: "$$count" }),
    ),
  );
  expect(result.map((m) => [m.name, m.reason])).toEqual([
    ["Proportion of Users", { kind: "base" }],
    ["Count per User", { kind: "base", count: 3 }],
    ["amount per User", { kind: "orgPattern", count: 2 }],
    ["quantity per User", { kind: "numeric" }],
  ]);
  expect(getReasonLabel(result[1].reason)).toBe("Used by 3 other Fact Metrics");
});

it("suggests at most 5 numeric columns, currency first, so top values still fit", () => {
  const numeric = ["n1", "n2", "n3", "n4", "n5"].map((n) =>
    column(n, "number"),
  );
  const result = getRecommendedFactMetrics(
    table([
      ...numeric,
      column("price", "number", { numberFormat: "currency" }),
      column("amount", "number"),
      inlineColumn("country", ["US"]),
    ]),
    [],
    sources(2, "mean", { column: "amount" }),
  );
  expect(result.map((m) => m.name)).toEqual([
    "Proportion of Users",
    "Count per User",
    // An Org Pattern row isn't a numeric-column row, so it doesn't count
    "amount per User",
    "price per User",
    "n1 per User",
    "n2 per User",
    "n3 per User",
    "n4 per User",
    "US - Proportion of Users",
    "US - Count per User",
  ]);
});

it("ignores Fact Metrics with a per-user aggregate filter when counting patterns", () => {
  const result = getRecommendedFactMetrics(
    table([column("country", "string")]),
    [],
    merge(
      sources(2, "proportion", {
        column: "$$distinctUsers",
        aggregateFilterColumn: "$$count",
        aggregateFilter: ">= 3",
        rowFilters: [{ column: "country", operator: "=", values: ["UK"] }],
      }),
      sources(2, "proportion", { column: "$$distinctUsers", ...usFilter }),
    ),
  );
  expect(
    result.filter((m) => m.reason.kind === "orgPattern").map((m) => m.name),
  ).toEqual(["US - Proportion of Users"]);
});

it("names a top value by its column when an Org Pattern filters another column on it", () => {
  const result = getRecommendedFactMetrics(
    table([
      inlineColumn("billing_country", ["US"]),
      column("country", "string"),
    ]),
    [],
    sources(2, "proportion", { column: "$$distinctUsers", ...usFilter }),
  );
  expect(result.map((m) => m.name)).toEqual([
    "Proportion of Users",
    "Count per User",
    "country = US - Proportion of Users",
    "billing_country = US - Proportion of Users",
    "billing_country = US - Count per User",
  ]);
});
