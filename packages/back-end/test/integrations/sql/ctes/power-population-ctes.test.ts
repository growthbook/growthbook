import type { PopulationDataQuerySettings } from "shared/types/query";
import type { ExposureQuery } from "shared/types/datasource";
import type { FactTableInterface } from "shared/types/fact-table";
import { postgresDialect } from "shared/dialects";
import { getPowerPopulationCTEs } from "back-end/src/integrations/sql/ctes/power-population-ctes";

const dates = {
  startDate: new Date("2026-01-01T00:00:00Z"),
  endDate: new Date("2026-02-26T00:00:00Z"),
};

const factTable = {
  id: "ftb_orders",
  name: "Orders",
  sql: "SELECT user_id, timestamp, country, amount FROM orders",
  userIdTypes: ["user_id"],
  eventName: "",
  filters: [],
  columns: [
    { column: "user_id", datatype: "string", deleted: false },
    { column: "timestamp", datatype: "date", deleted: false },
    { column: "country", datatype: "string", deleted: false },
    { column: "amount", datatype: "number", deleted: false },
  ],
} as unknown as FactTableInterface;

const exposureQuery = {
  id: "exq_1",
  name: "Logged-in users",
  userIdType: "user_id",
  query: "SELECT * FROM exposures",
  dimensions: [],
  columnMapping: {
    userIdColumns: { user_id: "user" },
    timestampColumn: "received_at",
    experimentIdColumn: "exp_key",
  },
} as unknown as ExposureQuery;

function buildSql(
  settings: Partial<PopulationDataQuerySettings>,
  eq: ExposureQuery | null = null,
) {
  return getPowerPopulationCTEs(postgresDialect, {
    settings: {
      ...dates,
      sourceType: "factTable",
      sourceId: factTable.id,
      userIdType: "user_id",
      ...settings,
    },
    factTableMap: new Map([[factTable.id, factTable]]),
    segment: null,
    exposureQuery: eq,
  });
}

describe("getPowerPopulationCTEs", () => {
  describe("fact table source", () => {
    it("selects every unit when there are no filters", () => {
      const sql = buildSql({});
      expect(sql).toMatch(/__source AS \(\s+SELECT\s+user_id AS user_id/);
      expect(sql).toMatch(/, timestamp AS timestamp/);
      expect(sql).toMatch(/\) ft\s+\)/);
      expect(sql).not.toMatch(/\) ft\s+WHERE/);
    });

    it("narrows the units with row filters", () => {
      const sql = buildSql({
        rowFilters: [
          { operator: "=", column: "country", values: ["US"] },
          { operator: ">", column: "amount", values: ["10"] },
        ],
      });
      expect(sql).toMatch(/\) ft\s+WHERE /);
      expect(sql).toMatch(/country\S* = 'US'/);
      expect(sql).toMatch(/AND \S*amount\S* > 10/);
    });

    it("escapes filter values", () => {
      const sql = buildSql({
        rowFilters: [{ operator: "=", column: "country", values: ["O'Brien"] }],
      });
      expect(sql).toContain("'O''Brien'");
    });

    it("never runs a filter value through the SQL template", () => {
      const sql = buildSql({
        rowFilters: [
          { operator: "=", column: "country", values: ["{{startDate}}"] },
        ],
      });
      expect(sql).toContain("'{{startDate}}'");
    });

    it("fills template variables in the Fact Table SQL and in SQL filters", () => {
      const sql = getPowerPopulationCTEs(postgresDialect, {
        settings: {
          ...dates,
          sourceType: "factTable",
          sourceId: factTable.id,
          userIdType: "user_id",
          rowFilters: [
            { operator: "sql_expr", values: ["timestamp >= '{{startDate}}'"] },
          ],
          rowFiltersMayUseSql: true,
        },
        factTableMap: new Map([
          [
            factTable.id,
            {
              ...factTable,
              sql: "SELECT * FROM orders WHERE timestamp < '{{endDate}}'",
            },
          ],
        ]),
        segment: null,
      });
      expect(sql).not.toContain("{{");
    });

    it("fails for a filter that can no longer be applied", () => {
      expect(() =>
        buildSql({
          rowFilters: [{ operator: "=", column: "deleted", values: ["x"] }],
        }),
      ).toThrow(
        'This population\'s filters can no longer be applied. Filter 1: unknown column "deleted". Update the filters, then run the analysis again.',
      );
    });

    it("runs a SQL filter only when the caller vouches for it", () => {
      const rowFilters = [
        { operator: "sql_expr" as const, values: ["amount > 10"] },
      ];
      expect(() => buildSql({ rowFilters, populationId: "pop_1" })).toThrow(
        "SQL expressions are not allowed here",
      );
      expect(buildSql({ rowFilters, rowFiltersMayUseSql: true })).toMatch(
        /\) ft\s+WHERE \(?amount > 10/,
      );
    });

    it("feeds the units CTE from the timestamp column", () => {
      const sql = buildSql({});
      expect(sql).toMatch(/__experimentUnits AS \(\s+SELECT\s+user_id/);
      expect(sql).toMatch(/FROM\s+__source\s+WHERE\s+timestamp >= /);
    });

    it("fails for an unknown fact table", () => {
      expect(() => buildSql({ sourceId: "ftb_missing" })).toThrow(
        "Fact Table not found",
      );
    });
  });

  describe("assignment query source", () => {
    const settings = {
      sourceType: "exposureQuery",
      sourceId: "exq_1",
    } as const;

    // Unqualified, Postgres reads `user` as CURRENT_USER
    it("qualifies mapped columns and names the output timestamp", () => {
      const sql = buildSql(settings, exposureQuery);
      expect(sql).toMatch(/SELECT\s+e\.user AS user_id/);
      expect(sql).toMatch(/, e\.received_at AS timestamp/);
      expect(sql).toMatch(/SELECT \* FROM exposures\s+\) e\s+\)/);
      expect(sql).toMatch(/FROM\s+__source\s+WHERE\s+timestamp >= /);
    });

    it("limits the units to one experiment by tracking key", () => {
      const sql = buildSql(
        { ...settings, trackingKey: "checkout-v2" },
        exposureQuery,
      );
      expect(sql).toMatch(/\) e\s+WHERE e\.exp_key = 'checkout-v2'/);
    });

    it("escapes the tracking key", () => {
      const sql = buildSql({ ...settings, trackingKey: "it's" }, exposureQuery);
      expect(sql).toContain("e.exp_key = 'it''s'");
    });

    it("escapes the tracking key once inside the assignment query", () => {
      const filtered = {
        ...exposureQuery,
        query:
          "SELECT * FROM exposures WHERE a = '{{experimentId}}' OR b = {{sqlstring experimentId}}",
      };
      const sql = buildSql({ ...settings, trackingKey: "it's" }, filtered);
      expect(sql).toContain("a = 'it''s' OR b = 'it''s'");
    });

    it("falls back to the canonical column names without a mapping", () => {
      const sql = buildSql(
        { ...settings, trackingKey: "k" },
        { ...exposureQuery, columnMapping: undefined },
      );
      expect(sql).toMatch(/e\.user_id AS user_id/);
      expect(sql).toMatch(/e\.timestamp AS timestamp/);
      expect(sql).toMatch(/e\.experiment_id = 'k'/);
    });

    it("fails when the query is missing or lacks the identifier type", () => {
      expect(() => buildSql(settings, null)).toThrow(
        "Unknown experiment assignment query: exq_1",
      );
      expect(() =>
        buildSql({ ...settings, userIdType: "device_id" }, exposureQuery),
      ).toThrow('does not declare identifier type "device_id"');
    });
  });
});
