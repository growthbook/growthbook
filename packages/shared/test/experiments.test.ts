import normal from "@stdlib/stats/base/dists/normal";
import {
  FactTableInterface,
  FactMetricInterface,
  ColumnInterface,
  FactFilterInterface,
} from "shared/types/fact-table";
import { IndexedPValue } from "shared/types/stats";
import { MetricGroupInterface } from "shared/types/metric-groups";
import {
  getColumnRefWhereClause,
  canInlineFilterColumn,
  getInlineFilterPromptColumns,
  reconcileInlineFilterPrompts,
  getAggregateFilters,
  getColumnExpression,
  expandVirtualColumnsInSql,
  validateVirtualColumnExpression,
  getSelectedColumnDatatype,
  adjustPValuesBenjaminiHochberg,
  adjustPValuesHolmBonferroni,
  adjustedCI,
  setAdjustedPValuesOnResults,
  chanceToWinFlatPrior,
  getRowFilterSQL,
  getRowFilterViolations,
  getEffectiveLookbackOverride,
  getIntersectionBaseMetricIds,
  isFactMetricJoinable,
  getFactTableIdsForMetrics,
  parseSliceQueryString,
  parseSliceMetricId,
  generateSliceString,
  getAllExpandedMetricIdsFromExperiment,
  isAutoSnapshotScheduled,
  getClusterMetricAnalysisLevel,
  getClusterExperimentMetricEligibility,
  isScalableClusterSubUnitMetric,
  ExperimentMetricInterface,
  withScheduledBy,
  areVariationWeightsValid,
  getMetricSampleSize,
  getMetricResultStatus,
  hasEnoughData,
  getDefaultRegressionAdjustmentDays,
  getUnjoinableMetricNames,
  DELETED_PHASE,
  getPhaseMovesOnDelete,
  getPhaseMovesOnReplace,
} from "../src/experiments";
import { createLikeStringMatchFn } from "../src/sql";
import { athenaDialect, prestoDialect } from "../src/dialects";
import { LookbackOverride } from "../src/validators/experiments";

describe("Experiments", () => {
  describe("Fact Tables", () => {
    const column: ColumnInterface = {
      column: "event_name",
      datatype: "string",
      dateCreated: new Date(),
      dateUpdated: new Date(),
      description: "The name of the event",
      numberFormat: "",
      name: "Event Name",
      alwaysInlineFilter: true,
      deleted: false,
      autoSlices: ["s1", "s2", "s3"],
      isAutoSliceColumn: true,
    };
    const column2: ColumnInterface = {
      column: "page",
      datatype: "string",
      dateCreated: new Date(),
      dateUpdated: new Date(),
      description: "The page location",
      numberFormat: "",
      name: "Page Location",
      deleted: false,
    };
    const userIdColumn: ColumnInterface = {
      column: "user_id",
      datatype: "string",
      dateCreated: new Date(),
      dateUpdated: new Date(),
      description: "The user id",
      numberFormat: "",
      name: "User ID",
      deleted: false,
    };
    const numericColumn: ColumnInterface = {
      column: "event_count",
      datatype: "number",
      dateCreated: new Date(),
      dateUpdated: new Date(),
      description: "The count of the event",
      numberFormat: "",
      name: "Event Count",
      deleted: false,
    };
    const jsonColumn: ColumnInterface = {
      column: "data",
      datatype: "json",
      dateCreated: new Date(),
      dateUpdated: new Date(),
      description: "JSON data",
      numberFormat: "",
      name: "data",
      deleted: false,
      jsonFields: {
        a: { datatype: "string" },
        b: { datatype: "number" },
        "c.d": { datatype: "string" },
        "c.e": { datatype: "number" },
        bool: { datatype: "boolean" },
      },
    };
    const boolColumn: ColumnInterface = {
      column: "is_bot",
      datatype: "boolean",
      dateCreated: new Date(),
      dateUpdated: new Date(),
      description: "Is bot",
      numberFormat: "",
      name: "Is Bot",
      deleted: false,
    };
    const dateColumn: ColumnInterface = {
      column: "signup_date",
      datatype: "date",
      dateCreated: new Date(),
      dateUpdated: new Date(),
      description: "The signup date",
      numberFormat: "",
      name: "Signup Date",
      deleted: false,
    };
    const deletedColumn: ColumnInterface = {
      column: "deleted_column",
      datatype: "string",
      dateCreated: new Date(),
      dateUpdated: new Date(),
      description: "The name of the event",
      numberFormat: "",
      name: "Deleted Column",
      deleted: true,
    };
    const filter: FactFilterInterface = {
      dateCreated: new Date(),
      dateUpdated: new Date(),
      description: "The name of the event",
      id: "filter_1",
      managedBy: "",
      name: "Event Name",
      value: "device='mobile'",
    };
    const filter2: FactFilterInterface = {
      dateCreated: new Date(),
      dateUpdated: new Date(),
      description: "The name of the event",
      id: "filter_2",
      managedBy: "",
      name: "Event Name",
      value: "country='us'",
    };
    const filter3: FactFilterInterface = {
      dateCreated: new Date(),
      dateUpdated: new Date(),
      description: "The name of the event",
      id: "filter_3",
      managedBy: "",
      name: "Event Name",
      value: "event_name = 'login'",
    };

    const factTable: Pick<
      FactTableInterface,
      "userIdTypes" | "columns" | "filters"
    > = {
      columns: [
        column,
        column2,
        userIdColumn,
        numericColumn,
        deletedColumn,
        jsonColumn,
        boolColumn,
        dateColumn,
      ],
      filters: [filter, filter2, filter3],
      userIdTypes: ["user_id"],
    };

    const escapeStringLiteral = (str: string) => str.replace(/'/g, "''");
    const stringMatch = createLikeStringMatchFn({
      escapeStringLiteral,
      emitEscapeClause: false,
    });
    const jsonExtract = (jsonCol: string, path: string, isNumeric: boolean) => {
      if (isNumeric) {
        return `${jsonCol}:'${path}'::float`;
      }
      return `${jsonCol}:'${path}'`;
    };
    const evalBoolean = (col: string, value: boolean) => {
      return `${col} IS ${value ? "TRUE" : "FALSE"}`;
    };
    const castToTimestamp = (col: string) => `CAST(${col} AS TIMESTAMP)`;

    describe("getRowFilterViolations", () => {
      it("accepts filters on the fact table's own columns", () => {
        expect(
          getRowFilterViolations(factTable, [
            { operator: "=", column: "event_name", values: ["login"] },
            { operator: ">", column: "data.b", values: ["3"] },
            { operator: "is_null", column: "page" },
            { operator: "saved_filter", values: ["filter_2"] },
          ]),
        ).toEqual([]);
      });

      it("allows a saved Population's SQL expressions when told to", () => {
        const filters = [
          { operator: "sql_expr" as const, values: ["amount > 10"] },
          { operator: "=" as const, column: "event_name", values: ["login"] },
        ];
        expect(getRowFilterViolations(factTable, filters)).toHaveLength(1);
        expect(
          getRowFilterViolations(factTable, filters, { allowSql: true }),
        ).toEqual([]);
        expect(
          getRowFilterViolations(
            factTable,
            [{ operator: "sql_expr", values: ["  "] }],
            { allowSql: true },
          ),
        ).toHaveLength(1);
      });

      it("rejects raw SQL, unknown columns and missing saved filters", () => {
        expect(
          getRowFilterViolations(factTable, [
            { operator: "sql_expr", values: ["1 = 1"] },
            { operator: "=", column: "x) OR (1 = 1", values: ["a"] },
            { operator: "=", column: "deleted_column", values: ["a"] },
            { operator: "=", column: "data.nope", values: ["a"] },
            { operator: "=", values: ["a"] },
            { operator: "saved_filter", values: ["filter_nope"] },
          ]),
        ).toHaveLength(6);
      });

      it("rejects a value that is not a date on a date column", () => {
        expect(
          getRowFilterViolations(factTable, [
            { operator: ">=", column: "signup_date", values: ["2026-01-15"] },
            { operator: "=", column: "signup_date", values: ["US"] },
          ]),
        ).toEqual(['Filter 2: "US" is not a valid date']);
      });
    });

    describe("canInlineFilterColumn", () => {
      it("returns true for string columns with alwaysInlineFilter", () => {
        expect(canInlineFilterColumn(factTable, column.column)).toBe(true);
      });
      it("returns true for string columns, even if alwaysInlineFilter is false", () => {
        expect(canInlineFilterColumn(factTable, column2.column)).toBe(true);
      });
      it("returns true for boolean columns", () => {
        expect(canInlineFilterColumn(factTable, boolColumn.column)).toBe(true);
      });
      it("returns false for deleted columns", () => {
        expect(canInlineFilterColumn(factTable, deletedColumn.column)).toBe(
          false,
        );
      });
      it("returns false for numeric columns", () => {
        expect(canInlineFilterColumn(factTable, numericColumn.column)).toBe(
          false,
        );
      });
      it("returns false for userId columns", () => {
        expect(canInlineFilterColumn(factTable, userIdColumn.column)).toBe(
          false,
        );
      });
      it("returns false for unknown column", () => {
        expect(canInlineFilterColumn(factTable, "unknown_column")).toBe(false);
      });
      it("returns true for nested JSON string field", () => {
        expect(canInlineFilterColumn(factTable, `${jsonColumn.column}.a`)).toBe(
          true,
        );
      });
      it("returns false for nested JSON non-string field", () => {
        expect(canInlineFilterColumn(factTable, `${jsonColumn.column}.b`)).toBe(
          false,
        );
      });
    });

    describe("getColumnRefWhereClause", () => {
      it("returns empty array when there are no filters", () => {
        expect(
          getColumnRefWhereClause({
            factTable,
            columnRef: {
              column: "event_name",
              factTableId: "",
            },
            escapeStringLiteral,
            jsonExtract,
            evalBoolean,
            stringMatch,
          }),
        ).toStrictEqual([]);

        expect(
          getColumnRefWhereClause({
            factTable,
            columnRef: {
              column: "event_name",
              rowFilters: [],
              factTableId: "",
            },
            escapeStringLiteral,
            jsonExtract,
            evalBoolean,
            stringMatch,
          }),
        ).toStrictEqual([]);

        expect(
          getColumnRefWhereClause({
            factTable,
            columnRef: {
              column: "event_name",
              rowFilters: [
                {
                  operator: "in",
                  column: column.column,
                  values: [],
                },
              ],
              factTableId: "",
            },
            escapeStringLiteral,
            jsonExtract,
            evalBoolean,
            stringMatch,
          }),
        ).toStrictEqual([]);

        expect(
          getColumnRefWhereClause({
            factTable,
            columnRef: {
              column: "event_name",
              rowFilters: [
                // Missing value
                {
                  operator: "sql_expr",
                },
                {
                  operator: "sql_expr",
                  values: [""],
                },
                {
                  operator: "saved_filter",
                  values: [],
                },
                // Invalid values
                {
                  operator: "saved_filter",
                  values: ["invalid_id"],
                },
                // Missing column
                {
                  operator: "in",
                  column: "",
                  values: ["value1", "value2"],
                },
                {
                  operator: "is_null",
                },
              ],
              factTableId: "",
            },
            escapeStringLiteral,
            jsonExtract,
            evalBoolean,
            stringMatch,
          }),
        ).toStrictEqual([]);
      });
      it("Adds row filters even for columns that don't exist", () => {
        expect(
          getColumnRefWhereClause({
            factTable,
            columnRef: {
              column: column.column,
              rowFilters: [
                {
                  operator: "=",
                  column: "unknown_column",
                  values: ["unknown_value"],
                },
                {
                  operator: "=",
                  column: numericColumn.column,
                  values: ["1"],
                },
                {
                  operator: "=",
                  column: deletedColumn.column,
                  values: ["deleted"],
                },
                {
                  operator: "=",
                  column: userIdColumn.column,
                  values: ["user"],
                },
              ],
              factTableId: "",
            },
            escapeStringLiteral,
            jsonExtract,
            evalBoolean,
            stringMatch,
          }),
        ).toStrictEqual([
          "(unknown_column = 'unknown_value')",
          `(${numericColumn.column} = 1)`,
          `(${deletedColumn.column} = 'deleted')`,
          `(${userIdColumn.column} = 'user')`,
        ]);
      });
      it("returns where clause for single filter", () => {
        expect(
          getColumnRefWhereClause({
            factTable,
            columnRef: {
              column: column.column,
              rowFilters: [
                {
                  operator: "saved_filter",
                  values: [filter.id],
                },
              ],
              factTableId: "",
            },
            escapeStringLiteral,
            jsonExtract,
            evalBoolean,
            stringMatch,
          }),
        ).toStrictEqual([`(${filter.value})`]);
      });
      it("returns where clause for multiple filters", () => {
        expect(
          getColumnRefWhereClause({
            factTable,
            columnRef: {
              column: column.column,
              rowFilters: [
                {
                  operator: "saved_filter",
                  values: [filter.id],
                },
                {
                  operator: "saved_filter",
                  values: [filter2.id],
                },
              ],
              factTableId: "",
            },
            escapeStringLiteral,
            jsonExtract,
            evalBoolean,
            stringMatch,
          }),
        ).toStrictEqual([`(${filter.value})`, `(${filter2.value})`]);
      });
      it("returns where clause for single row filter value", () => {
        expect(
          getColumnRefWhereClause({
            factTable,
            columnRef: {
              column: column.column,
              rowFilters: [
                {
                  operator: "in",
                  column: column.column,
                  values: ["login"],
                },
              ],
              factTableId: "",
            },
            escapeStringLiteral,
            jsonExtract,
            evalBoolean,
            stringMatch,
          }),
        ).toStrictEqual([`(${column.column} = 'login')`]);
      });
      it("converts in to =, not_in to != when there is only 1 value", () => {
        expect(
          getColumnRefWhereClause({
            factTable,
            columnRef: {
              column: column.column,
              rowFilters: [
                {
                  operator: "in",
                  column: column.column,
                  values: ["login"],
                },
                {
                  operator: "not_in",
                  column: column.column,
                  values: ["logout"],
                },
              ],
              factTableId: "",
            },
            escapeStringLiteral,
            jsonExtract,
            evalBoolean,
            stringMatch,
          }),
        ).toStrictEqual([
          `(${column.column} = 'login')`,
          `(${column.column} != 'logout')`,
        ]);
      });

      it("uses in clause", () => {
        expect(
          getColumnRefWhereClause({
            factTable,
            columnRef: {
              column: column.column,
              rowFilters: [
                {
                  column: column.column,
                  operator: "in",
                  values: ["login", "signup"],
                },
              ],
              factTableId: "",
            },
            escapeStringLiteral,
            jsonExtract,
            evalBoolean,
            stringMatch,
          }),
        ).toStrictEqual([`(${column.column} IN (\n  'login',\n  'signup'\n))`]);
      });

      it("ignores duplicate values", () => {
        expect(
          getColumnRefWhereClause({
            factTable,
            columnRef: {
              column: column.column,
              rowFilters: [
                {
                  column: column.column,
                  operator: "in",
                  values: ["login", "login", "signup"],
                },
              ],
              factTableId: "",
            },
            escapeStringLiteral,
            jsonExtract,
            evalBoolean,
            stringMatch,
          }),
        ).toStrictEqual([`(${column.column} IN (\n  'login',\n  'signup'\n))`]);
      });
      it("supports multiple row filters", () => {
        expect(
          getColumnRefWhereClause({
            factTable,
            columnRef: {
              column: column.column,
              rowFilters: [
                {
                  operator: "in",
                  column: column.column,
                  values: ["login"],
                },
                {
                  operator: "starts_with",
                  column: column.column,
                  values: ["sign"],
                },
                {
                  operator: "sql_expr",
                  values: ["device='desktop'"],
                },
                {
                  operator: "saved_filter",
                  values: [filter.id],
                },
              ],
              factTableId: "",
            },
            escapeStringLiteral,
            jsonExtract,
            evalBoolean,
            stringMatch,
          }),
        ).toStrictEqual([
          `(${column.column} = 'login')`,
          `(${column.column} LIKE 'sign%')`,
          `(device='desktop')`,
          `(${filter.value})`,
        ]);
      });
      it("removes duplicate inline filter and filter values", () => {
        expect(
          getColumnRefWhereClause({
            factTable,
            columnRef: {
              column: column.column,
              rowFilters: [
                {
                  operator: "saved_filter",
                  values: [filter3.id],
                },
                {
                  operator: "=",
                  column: column.column,
                  values: ["login"],
                },
                {
                  operator: "in",
                  column: column.column,
                  values: ["login"],
                },
              ],
              factTableId: "",
            },
            escapeStringLiteral,
            jsonExtract,
            evalBoolean,
            stringMatch,
          }),
        ).toStrictEqual([`(${column.column} = 'login')`]);
      });

      describe("getRowFilterSQL", () => {
        it("escapes string literals", () => {
          expect(
            getRowFilterSQL({
              factTable,
              rowFilter: {
                operator: "=",
                column: column.column,
                values: ["login's"],
              },
              escapeStringLiteral,
              jsonExtract,
              evalBoolean,
              stringMatch,
            }),
          ).toStrictEqual(`(${column.column} = 'login''s')`);
        });

        it("supports JSON columns", () => {
          expect(
            getRowFilterSQL({
              factTable,
              rowFilter: {
                column: `${jsonColumn.column}.b`,
                operator: "=",
                values: ["hello"],
              },
              escapeStringLiteral,
              jsonExtract,
              evalBoolean,
              stringMatch,
            }),
          ).toStrictEqual(`(${jsonColumn.column}:'b'::float = 'hello')`);
        });
        it("changes = true to is_true for boolean columns", () => {
          expect(
            getRowFilterSQL({
              factTable,
              rowFilter: {
                column: boolColumn.column,
                operator: "=",
                values: ["true"],
              },
              escapeStringLiteral,
              jsonExtract,
              evalBoolean,
              stringMatch,
            }),
          ).toStrictEqual(`(${boolColumn.column} IS TRUE)`);
        });
        it("changes = false to is_false for boolean columns", () => {
          expect(
            getRowFilterSQL({
              factTable,
              rowFilter: {
                column: boolColumn.column,
                operator: "=",
                values: ["false"],
              },
              escapeStringLiteral,
              jsonExtract,
              evalBoolean,
              stringMatch,
            }),
          ).toStrictEqual(`(${boolColumn.column} IS FALSE)`);
        });
        it("uses equality for boolean filters on Presto and Athena", () => {
          for (const dialect of [prestoDialect, athenaDialect]) {
            for (const value of ["true", "false"]) {
              expect(
                getRowFilterSQL({
                  factTable,
                  rowFilter: {
                    column: boolColumn.column,
                    operator: "=",
                    values: [value],
                  },
                  escapeStringLiteral,
                  jsonExtract,
                  evalBoolean: dialect.evalBoolean,
                  stringMatch,
                }),
              ).toStrictEqual(`(${boolColumn.column} = ${value})`);
            }
          }
        });
        it("can detect column types for JSON fields", () => {
          expect(
            getRowFilterSQL({
              factTable,
              rowFilter: {
                column: `${jsonColumn.column}.bool`,
                operator: "=",
                values: ["true"],
              },
              escapeStringLiteral,
              jsonExtract,
              evalBoolean,
              stringMatch,
            }),
          ).toStrictEqual(`(${jsonColumn.column}:'bool' IS TRUE)`);
        });
        it("handles direct operators for strings", () => {
          const operators = [">", "<", ">=", "<=", "!=", "="] as const;
          for (const operator of operators) {
            expect(
              getRowFilterSQL({
                factTable,
                rowFilter: {
                  column: column.column,
                  operator,
                  values: ["foo"],
                },
                escapeStringLiteral,
                jsonExtract,
                evalBoolean,
              }),
            ).toStrictEqual(`(${column.column} ${operator} 'foo')`);
          }
        });
        it("casts both sides to timestamp for date columns", () => {
          const operators = [">", "<", ">=", "<=", "!=", "="] as const;
          for (const operator of operators) {
            expect(
              getRowFilterSQL({
                factTable,
                rowFilter: {
                  column: dateColumn.column,
                  operator,
                  values: ["2024-01-01T17:00:00.000Z"],
                },
                escapeStringLiteral,
                jsonExtract,
                evalBoolean,
                stringMatch,
                castToTimestamp,
              }),
            ).toStrictEqual(
              `(CAST(${dateColumn.column} AS TIMESTAMP) ${operator} CAST('2024-01-01 17:00:00' AS TIMESTAMP))`,
            );
          }
        });
        it("pads minute-precision values to whole seconds", () => {
          // DateFilterInput stores `yyyy-MM-dd'T'HH:mm` for the ordering
          // operators. ClickHouse rejects a seconds-less DateTime literal.
          const operators = [">", "<", ">=", "<=", "!="] as const;
          for (const operator of operators) {
            expect(
              getRowFilterSQL({
                factTable,
                rowFilter: {
                  column: dateColumn.column,
                  operator,
                  values: ["2024-01-01T17:00"],
                },
                escapeStringLiteral,
                jsonExtract,
                evalBoolean,
                stringMatch,
                castToTimestamp,
              }),
            ).toStrictEqual(
              `(CAST(${dateColumn.column} AS TIMESTAMP) ${operator} CAST('2024-01-01 17:00:00' AS TIMESTAMP))`,
            );
          }
        });
        it("compares date-only values against the start of the day for < and >=", () => {
          const call = (operator: "<" | ">=") =>
            getRowFilterSQL({
              factTable,
              rowFilter: {
                column: dateColumn.column,
                operator,
                values: ["2024-01-01"],
              },
              escapeStringLiteral,
              jsonExtract,
              evalBoolean,
              stringMatch,
              castToTimestamp,
            });
          expect(call(">=")).toStrictEqual(
            `(CAST(${dateColumn.column} AS TIMESTAMP) >= CAST('2024-01-01' AS TIMESTAMP))`,
          );
          expect(call("<")).toStrictEqual(
            `(CAST(${dateColumn.column} AS TIMESTAMP) < CAST('2024-01-01' AS TIMESTAMP))`,
          );
        });
        it("compares date-only values against the end of the day for <= and >", () => {
          const call = (operator: "<=" | ">") =>
            getRowFilterSQL({
              factTable,
              rowFilter: {
                column: dateColumn.column,
                operator,
                values: ["2024-01-01"],
              },
              escapeStringLiteral,
              jsonExtract,
              evalBoolean,
              stringMatch,
              castToTimestamp,
            });
          // "on or before Jan 1" runs through the whole of Jan 1
          expect(call("<=")).toStrictEqual(
            `(CAST(${dateColumn.column} AS TIMESTAMP) < CAST('2024-01-02' AS TIMESTAMP))`,
          );
          // "after Jan 1" starts once Jan 1 is over
          expect(call(">")).toStrictEqual(
            `(CAST(${dateColumn.column} AS TIMESTAMP) >= CAST('2024-01-02' AS TIMESTAMP))`,
          );
        });
        it("matches the whole calendar day for date-only equality", () => {
          const col = `CAST(${dateColumn.column} AS TIMESTAMP)`;
          expect(
            getRowFilterSQL({
              factTable,
              rowFilter: {
                column: dateColumn.column,
                operator: "=",
                values: ["2024-01-01"],
              },
              escapeStringLiteral,
              jsonExtract,
              evalBoolean,
              stringMatch,
              castToTimestamp,
            }),
          ).toStrictEqual(
            `(${col} >= CAST('2024-01-01' AS TIMESTAMP) AND ${col} < CAST('2024-01-02' AS TIMESTAMP))`,
          );
          expect(
            getRowFilterSQL({
              factTable,
              rowFilter: {
                column: dateColumn.column,
                operator: "!=",
                values: ["2024-01-01"],
              },
              escapeStringLiteral,
              jsonExtract,
              evalBoolean,
              stringMatch,
              castToTimestamp,
            }),
          ).toStrictEqual(
            `(NOT (${col} >= CAST('2024-01-01' AS TIMESTAMP) AND ${col} < CAST('2024-01-02' AS TIMESTAMP)))`,
          );
        });
        it("rolls a date-only day end over month and year boundaries", () => {
          const col = `CAST(${dateColumn.column} AS TIMESTAMP)`;
          const call = (value: string) =>
            getRowFilterSQL({
              factTable,
              rowFilter: {
                column: dateColumn.column,
                operator: "=",
                values: [value],
              },
              escapeStringLiteral,
              jsonExtract,
              evalBoolean,
              stringMatch,
              castToTimestamp,
            });
          // leap day
          expect(call("2024-02-29")).toStrictEqual(
            `(${col} >= CAST('2024-02-29' AS TIMESTAMP) AND ${col} < CAST('2024-03-01' AS TIMESTAMP))`,
          );
          expect(call("2024-12-31")).toStrictEqual(
            `(${col} >= CAST('2024-12-31' AS TIMESTAMP) AND ${col} < CAST('2025-01-01' AS TIMESTAMP))`,
          );
        });
        it("expands date-only in/not_in into per-day ranges", () => {
          const col = `CAST(${dateColumn.column} AS TIMESTAMP)`;
          const day = (from: string, to: string) =>
            `(${col} >= CAST('${from}' AS TIMESTAMP) AND ${col} < CAST('${to}' AS TIMESTAMP))`;
          expect(
            getRowFilterSQL({
              factTable,
              rowFilter: {
                column: dateColumn.column,
                operator: "in",
                values: ["2024-01-01", "2024-02-01"],
              },
              escapeStringLiteral,
              jsonExtract,
              evalBoolean,
              stringMatch,
              castToTimestamp,
            }),
          ).toStrictEqual(
            `(${day("2024-01-01", "2024-01-02")} OR ${day("2024-02-01", "2024-02-02")})`,
          );
          expect(
            getRowFilterSQL({
              factTable,
              rowFilter: {
                column: dateColumn.column,
                operator: "not_in",
                values: ["2024-01-01", "2024-02-01"],
              },
              escapeStringLiteral,
              jsonExtract,
              evalBoolean,
              stringMatch,
              castToTimestamp,
            }),
          ).toStrictEqual(
            `(NOT (${day("2024-01-01", "2024-01-02")} OR ${day("2024-02-01", "2024-02-02")}))`,
          );
        });
        it("casts each value for date in/not_in with a time component", () => {
          expect(
            getRowFilterSQL({
              factTable,
              rowFilter: {
                column: dateColumn.column,
                operator: "in",
                values: ["2024-01-01T09:00:00Z", "2024-02-01T09:00:00Z"],
              },
              escapeStringLiteral,
              jsonExtract,
              evalBoolean,
              stringMatch,
              castToTimestamp,
            }),
          ).toStrictEqual(
            `(CAST(${dateColumn.column} AS TIMESTAMP) IN (\n  CAST('2024-01-01 09:00:00' AS TIMESTAMP),\n  CAST('2024-02-01 09:00:00' AS TIMESTAMP)\n))`,
          );
        });
        it("does not cast is_null/not_null for date columns", () => {
          expect(
            getRowFilterSQL({
              factTable,
              rowFilter: {
                column: dateColumn.column,
                operator: "is_null",
              },
              escapeStringLiteral,
              jsonExtract,
              evalBoolean,
              stringMatch,
              castToTimestamp,
            }),
          ).toStrictEqual(`(${dateColumn.column} IS NULL)`);
        });
        it("ignores blank values for date columns", () => {
          expect(
            getRowFilterSQL({
              factTable,
              rowFilter: {
                column: dateColumn.column,
                operator: ">",
                values: [""],
              },
              escapeStringLiteral,
              jsonExtract,
              evalBoolean,
              stringMatch,
              castToTimestamp,
            }),
          ).toBeNull();
        });
        it("matches no rows for unparseable date values instead of dropping the filter", () => {
          for (const values of [
            ["foo"],
            ["2024-13-45"],
            ["2024-01-01 24:00"],
          ]) {
            expect(
              getRowFilterSQL({
                factTable,
                rowFilter: {
                  column: dateColumn.column,
                  operator: ">",
                  values,
                },
                escapeStringLiteral,
                jsonExtract,
                evalBoolean,
                stringMatch,
                castToTimestamp,
              }),
            ).toStrictEqual("(1 = 0)");
          }
        });
        it("accepts an all-zero fractional part but rejects sub-second precision", () => {
          const call = (value: string) =>
            getRowFilterSQL({
              factTable,
              rowFilter: {
                column: dateColumn.column,
                operator: ">",
                values: [value],
              },
              escapeStringLiteral,
              jsonExtract,
              evalBoolean,
              stringMatch,
              castToTimestamp,
            });

          // `Date.toISOString()` always emits a fraction; dropping an all-zero
          // one doesn't move the boundary.
          for (const value of [
            "2024-01-01T17:00:00.000Z",
            "2024-01-01T17:00:00.0",
            "2024-01-01 17:00:00.000",
          ]) {
            expect(call(value)).toStrictEqual(
              `(CAST(${dateColumn.column} AS TIMESTAMP) > CAST('2024-01-01 17:00:00' AS TIMESTAMP))`,
            );
          }

          // Anything finer than a second can't be honoured — the column is cast
          // to the same (sometimes second-precision) type — so match no rows
          // rather than silently comparing against a truncated boundary.
          for (const value of [
            "2024-01-01T17:00:00.500Z",
            "2024-01-01T17:00:00.001",
            "2024-01-01 17:00:00.5",
          ]) {
            expect(call(value)).toStrictEqual("(1 = 0)");
          }
        });
        it("matches no rows when only some date in/not_in values are unparseable", () => {
          for (const operator of ["in", "not_in"] as const) {
            expect(
              getRowFilterSQL({
                factTable,
                rowFilter: {
                  column: dateColumn.column,
                  operator,
                  values: ["2024-01-01", "foo", "2024-02-01"],
                },
                escapeStringLiteral,
                jsonExtract,
                evalBoolean,
                stringMatch,
                castToTimestamp,
              }),
            ).toStrictEqual("(1 = 0)");
          }
        });
        it("keeps an inclusive upper bound for a date between with a time", () => {
          expect(
            getRowFilterSQL({
              factTable,
              rowFilter: {
                column: dateColumn.column,
                operator: "between",
                values: ["2024-01-01", "2024-02-01T17:00:00.000Z"],
              },
              escapeStringLiteral,
              jsonExtract,
              evalBoolean,
              stringMatch,
              castToTimestamp,
            }),
          ).toStrictEqual(
            `(CAST(${dateColumn.column} AS TIMESTAMP) BETWEEN CAST('2024-01-01' AS TIMESTAMP) AND CAST('2024-02-01 17:00:00' AS TIMESTAMP))`,
          );
        });
        it("includes the whole final day of a date-only between", () => {
          const col = `CAST(${dateColumn.column} AS TIMESTAMP)`;
          expect(
            getRowFilterSQL({
              factTable,
              rowFilter: {
                column: dateColumn.column,
                operator: "between",
                values: ["2024-01-01", "2024-02-01"],
              },
              escapeStringLiteral,
              jsonExtract,
              evalBoolean,
              stringMatch,
              castToTimestamp,
            }),
          ).toStrictEqual(
            `(${col} >= CAST('2024-01-01' AS TIMESTAMP) AND ${col} < CAST('2024-02-02' AS TIMESTAMP))`,
          );
        });
        it("excludes the whole final day of a date-only not_between", () => {
          const col = `CAST(${dateColumn.column} AS TIMESTAMP)`;
          expect(
            getRowFilterSQL({
              factTable,
              rowFilter: {
                column: dateColumn.column,
                operator: "not_between",
                values: ["2024-01-01", "2024-02-01"],
              },
              escapeStringLiteral,
              jsonExtract,
              evalBoolean,
              stringMatch,
              castToTimestamp,
            }),
          ).toStrictEqual(
            `(${col} < CAST('2024-01-01' AS TIMESTAMP) OR ${col} >= CAST('2024-02-02' AS TIMESTAMP))`,
          );
        });
        it("returns null for between with no bounds set", () => {
          for (const values of [undefined, [], ["", ""]]) {
            expect(
              getRowFilterSQL({
                factTable,
                rowFilter: {
                  column: dateColumn.column,
                  operator: "between",
                  values,
                },
                escapeStringLiteral,
                jsonExtract,
                evalBoolean,
                stringMatch,
                castToTimestamp,
              }),
            ).toBeNull();
          }
        });
        it("matches no rows for a between whose bounds are unparseable", () => {
          expect(
            getRowFilterSQL({
              factTable,
              rowFilter: {
                column: dateColumn.column,
                operator: "between",
                values: ["foo", "bar"],
              },
              escapeStringLiteral,
              jsonExtract,
              evalBoolean,
              stringMatch,
              castToTimestamp,
            }),
          ).toStrictEqual("(1 = 0)");
        });
        it("degrades a single-bound date between to an open-ended comparison", () => {
          const call = (values: string[]) =>
            getRowFilterSQL({
              factTable,
              rowFilter: {
                column: dateColumn.column,
                operator: "between",
                values,
              },
              escapeStringLiteral,
              jsonExtract,
              evalBoolean,
              stringMatch,
              castToTimestamp,
            });
          // only lower bound -> >=
          expect(call(["2024-01-01", ""])).toStrictEqual(
            `(CAST(${dateColumn.column} AS TIMESTAMP) >= CAST('2024-01-01' AS TIMESTAMP))`,
          );
          // only upper bound -> through the end of that day
          expect(call(["", "2024-02-01"])).toStrictEqual(
            `(CAST(${dateColumn.column} AS TIMESTAMP) < CAST('2024-02-02' AS TIMESTAMP))`,
          );
          // an unparseable bound is malformed, not absent
          expect(call(["2024-01-01", "foo"])).toStrictEqual("(1 = 0)");
        });
        it("degrades a single-bound not_between to the inverted comparison", () => {
          const call = (values: string[]) =>
            getRowFilterSQL({
              factTable,
              rowFilter: {
                column: dateColumn.column,
                operator: "not_between",
                values,
              },
              escapeStringLiteral,
              jsonExtract,
              evalBoolean,
              stringMatch,
              castToTimestamp,
            });
          // not_between [lower, ∞) -> < lower
          expect(call(["2024-01-01", ""])).toStrictEqual(
            `(CAST(${dateColumn.column} AS TIMESTAMP) < CAST('2024-01-01' AS TIMESTAMP))`,
          );
          // not_between (-∞, upper] -> after the end of that day
          expect(call(["", "2024-02-01"])).toStrictEqual(
            `(CAST(${dateColumn.column} AS TIMESTAMP) >= CAST('2024-02-02' AS TIMESTAMP))`,
          );
        });
        it("handles between for numeric columns without a cast", () => {
          expect(
            getRowFilterSQL({
              factTable,
              rowFilter: {
                column: numericColumn.column,
                operator: "between",
                values: ["1", "10"],
              },
              escapeStringLiteral,
              jsonExtract,
              evalBoolean,
              stringMatch,
            }),
          ).toStrictEqual(`(${numericColumn.column} BETWEEN 1 AND 10)`);
        });
        it("falls back to lexicographic comparison without a timestamp cast", () => {
          expect(
            getRowFilterSQL({
              factTable,
              rowFilter: {
                column: dateColumn.column,
                operator: ">",
                values: ["2024-01-01"],
              },
              escapeStringLiteral,
              jsonExtract,
              evalBoolean,
              stringMatch,
            }),
          ).toStrictEqual(`(${dateColumn.column} > '2024-01-01')`);
        });
        it("does not cast string columns even when a timestamp cast is available", () => {
          expect(
            getRowFilterSQL({
              factTable,
              rowFilter: {
                column: column.column,
                operator: ">",
                values: ["2024-01-01"],
              },
              escapeStringLiteral,
              jsonExtract,
              evalBoolean,
              stringMatch,
              castToTimestamp,
            }),
          ).toStrictEqual(`(${column.column} > '2024-01-01')`);
        });
        it("handles direct operators for integers", () => {
          const operators = [">", "<", ">=", "<=", "!=", "="] as const;
          for (const operator of operators) {
            expect(
              getRowFilterSQL({
                factTable,
                rowFilter: {
                  column: numericColumn.column,
                  operator,
                  values: ["42"],
                },
                escapeStringLiteral,
                jsonExtract,
                evalBoolean,
              }),
            ).toStrictEqual(`(${numericColumn.column} ${operator} 42)`);
          }
        });
        it("handles direct operators for floats and negatives", () => {
          const operators = [">", "<", ">=", "<=", "!=", "="] as const;
          for (const operator of operators) {
            expect(
              getRowFilterSQL({
                factTable,
                rowFilter: {
                  column: numericColumn.column,
                  operator,
                  values: ["-42.5"],
                },
                escapeStringLiteral,
                jsonExtract,
                evalBoolean,
              }),
            ).toStrictEqual(`(${numericColumn.column} ${operator} -42.5)`);
          }
        });
        it("quotes non-numbers even for numeric columns", () => {
          expect(
            getRowFilterSQL({
              factTable,
              rowFilter: {
                column: numericColumn.column,
                operator: "=",
                values: ["123a"],
              },
              escapeStringLiteral,
              jsonExtract,
              evalBoolean,
              stringMatch,
            }),
          ).toStrictEqual(`(${numericColumn.column} = '123a')`);
        });
        it("quotes numbers for string columns", () => {
          expect(
            getRowFilterSQL({
              factTable,
              rowFilter: {
                column: column.column,
                operator: "=",
                values: ["123"],
              },
              escapeStringLiteral,
              jsonExtract,
              evalBoolean,
              stringMatch,
            }),
          ).toStrictEqual(`(${column.column} = '123')`);
        });
        it("handles not_in operator", () => {
          expect(
            getRowFilterSQL({
              factTable,
              rowFilter: {
                column: column.column,
                operator: "not_in",
                values: ["foo", "bar"],
              },
              escapeStringLiteral,
              jsonExtract,
              evalBoolean,
              stringMatch,
            }),
          ).toStrictEqual(`(${column.column} NOT IN (\n  'foo',\n  'bar'\n))`);
        });
        it("handles not_in operator for numbers", () => {
          expect(
            getRowFilterSQL({
              factTable,
              rowFilter: {
                column: numericColumn.column,
                operator: "not_in",
                values: ["1", "-2", "3.5", "5c"],
              },
              escapeStringLiteral,
              jsonExtract,
              evalBoolean,
              stringMatch,
            }),
          ).toStrictEqual(
            `(${numericColumn.column} NOT IN (\n  1,\n  -2,\n  3.5,\n  '5c'\n))`,
          );
        });
        it("handles is_null operator", () => {
          expect(
            getRowFilterSQL({
              factTable,
              rowFilter: {
                column: column.column,
                operator: "is_null",
              },
              escapeStringLiteral,
              jsonExtract,
              evalBoolean,
              stringMatch,
            }),
          ).toStrictEqual(`(${column.column} IS NULL)`);
        });
        it("handles not_null operator", () => {
          expect(
            getRowFilterSQL({
              factTable,
              rowFilter: {
                column: column.column,
                operator: "not_null",
              },
              escapeStringLiteral,
              jsonExtract,
              evalBoolean,
              stringMatch,
            }),
          ).toStrictEqual(`(${column.column} IS NOT NULL)`);
        });
        it("handles starts_with operator", () => {
          expect(
            getRowFilterSQL({
              factTable,
              rowFilter: {
                column: column.column,
                operator: "starts_with",
                values: ["foo"],
              },
              escapeStringLiteral,
              jsonExtract,
              evalBoolean,
              stringMatch,
            }),
          ).toStrictEqual(`(${column.column} LIKE 'foo%')`);
        });
        it("handles ends_with operator", () => {
          expect(
            getRowFilterSQL({
              factTable,
              rowFilter: {
                column: column.column,
                operator: "ends_with",
                values: ["foo"],
              },
              escapeStringLiteral,
              jsonExtract,
              evalBoolean,
              stringMatch,
            }),
          ).toStrictEqual(`(${column.column} LIKE '%foo')`);
        });
        it("handles contains operator", () => {
          expect(
            getRowFilterSQL({
              factTable,
              rowFilter: {
                column: column.column,
                operator: "contains",
                values: ["foo"],
              },
              escapeStringLiteral,
              jsonExtract,
              evalBoolean,
              stringMatch,
            }),
          ).toStrictEqual(`(${column.column} LIKE '%foo%')`);
        });
        it("handles not_contains operator", () => {
          expect(
            getRowFilterSQL({
              factTable,
              rowFilter: {
                column: column.column,
                operator: "not_contains",
                values: ["foo"],
              },
              escapeStringLiteral,
              jsonExtract,
              evalBoolean,
              stringMatch,
            }),
          ).toStrictEqual(`(${column.column} NOT LIKE '%foo%')`);
        });
        it("escapes strings in LIKE clauses", () => {
          expect(
            getRowFilterSQL({
              factTable,
              rowFilter: {
                column: column.column,
                operator: "contains",
                values: ["f_o'o%"],
              },
              escapeStringLiteral,
              jsonExtract,
              evalBoolean,
              stringMatch,
            }),
          ).toStrictEqual(`(${column.column} LIKE '%f\\_o''o\\%%')`);
        });
        it.each(["matches_pattern", "not_matches_pattern"] as const)(
          "supports %s row filters",
          (operator) => {
            expect(
              getRowFilterSQL({
                factTable,
                rowFilter: {
                  column: column.column,
                  operator,
                  values: ["/items/*/detail?"],
                },
                escapeStringLiteral,
                jsonExtract,
                evalBoolean,
                stringMatch,
              }),
            ).toBe(
              `(${column.column} ${operator === "matches_pattern" ? "LIKE" : "NOT LIKE"} '/items/%/detail_')`,
            );
          },
        );
        // Dialects like BigQuery/Snowflake treat backslash as a string-literal
        // escape character. The wildcard-escaping backslash must be inserted
        // before escapeStringLiteral runs so it gets doubled into a valid
        // escape sequence, rather than leaving an illegal bare `\_` / `\%`.
        const backslashEscapeStringLiteral = (str: string) =>
          str.replace(/(['\\])/g, "\\$1");
        it("doubles wildcard-escape backslashes for backslash-escaping dialects", () => {
          expect(
            getRowFilterSQL({
              factTable,
              rowFilter: {
                column: column.column,
                operator: "starts_with",
                values: ["foo_bar"],
              },
              escapeStringLiteral: backslashEscapeStringLiteral,
              jsonExtract,
              evalBoolean,
              stringMatch: createLikeStringMatchFn({
                escapeStringLiteral: backslashEscapeStringLiteral,
                emitEscapeClause: false,
              }),
            }),
          ).toStrictEqual(`(${column.column} LIKE 'foo\\\\_bar%')`);
        });
        it("escapes percent wildcards for backslash-escaping dialects", () => {
          expect(
            getRowFilterSQL({
              factTable,
              rowFilter: {
                column: column.column,
                operator: "contains",
                values: ["50%off"],
              },
              escapeStringLiteral: backslashEscapeStringLiteral,
              jsonExtract,
              evalBoolean,
              stringMatch: createLikeStringMatchFn({
                escapeStringLiteral: backslashEscapeStringLiteral,
                emitEscapeClause: false,
              }),
            }),
          ).toStrictEqual(`(${column.column} LIKE '%50\\\\%off%')`);
        });
        it("escapes a literal backslash in the value as a LIKE metacharacter", () => {
          // Base-style dialect (only doubles quotes). The value `a\b` must have
          // its backslash escaped so it matches literally rather than being
          // consumed as a LIKE escape.
          expect(
            getRowFilterSQL({
              factTable,
              rowFilter: {
                column: column.column,
                operator: "starts_with",
                values: ["a\\b"],
              },
              escapeStringLiteral,
              jsonExtract,
              evalBoolean,
              stringMatch: createLikeStringMatchFn({
                escapeStringLiteral,
                emitEscapeClause: true,
              }),
            }),
          ).toStrictEqual(`(${column.column} LIKE 'a\\\\b%' ESCAPE '\\')`);
        });
        it("appends an ESCAPE clause for backslash-doubling dialects when supported", () => {
          // Snowflake-style dialect: escapeStringLiteral doubles backslashes, so
          // the ESCAPE clause's escape char must also be doubled in the literal.
          expect(
            getRowFilterSQL({
              factTable,
              rowFilter: {
                column: column.column,
                operator: "starts_with",
                values: ["foo_bar"],
              },
              escapeStringLiteral: backslashEscapeStringLiteral,
              jsonExtract,
              evalBoolean,
              stringMatch: createLikeStringMatchFn({
                escapeStringLiteral: backslashEscapeStringLiteral,
                emitEscapeClause: true,
              }),
            }),
          ).toStrictEqual(
            `(${column.column} LIKE 'foo\\\\_bar%' ESCAPE '\\\\')`,
          );
        });
      });

      it("includes metric slices", () => {
        expect(
          getColumnRefWhereClause({
            factTable,
            columnRef: {
              column: "foo",
              factTableId: "",
            },
            escapeStringLiteral,
            jsonExtract,
            evalBoolean,
            sliceInfo: {
              isSliceMetric: true,
              baseMetricId: "fact__abc123",
              sliceLevels: [
                {
                  column: column.column,
                  datatype: "string",
                  levels: ["l1"],
                },
                {
                  column: column2.column,
                  datatype: "string",
                  levels: ["l2", "l3"],
                },
              ],
            },
            stringMatch,
          }),
        ).toStrictEqual([
          `(${column.column} = 'l1')`,
          // TODO: this should be an IN clause, fix the test once the code is updated
          `(${column2.column} = 'l2')`,
        ]);
      });
      it("includes metric auto slices - boolean", () => {
        expect(
          getColumnRefWhereClause({
            factTable,
            columnRef: {
              column: "foo",
              factTableId: "",
            },
            escapeStringLiteral,
            jsonExtract,
            evalBoolean,
            sliceInfo: {
              isSliceMetric: true,
              baseMetricId: "fact__abc123",
              sliceLevels: [
                {
                  column: boolColumn.column,
                  datatype: "boolean",
                  levels: ["true"],
                },
              ],
            },
            stringMatch,
          }),
        ).toStrictEqual([`(${boolColumn.column} IS TRUE)`]);
      });
      it("includes metric auto slices - other", () => {
        expect(
          getColumnRefWhereClause({
            factTable,
            columnRef: {
              column: "foo",
              factTableId: "",
            },
            escapeStringLiteral,
            jsonExtract,
            evalBoolean,
            sliceInfo: {
              isSliceMetric: true,
              baseMetricId: "fact__abc123",
              sliceLevels: [
                {
                  column: column.column,
                  datatype: "string",
                  levels: [],
                },
              ],
            },
            stringMatch,
          }),
        ).toStrictEqual([
          `(${column.column} NOT IN (\n  's1',\n  's2',\n  's3'\n))`,
        ]);
      });
      it("combines multiple types of filters", () => {
        expect(
          getColumnRefWhereClause({
            factTable,
            columnRef: {
              column: "foo",
              rowFilters: [
                {
                  operator: "is_false",
                  column: boolColumn.column,
                },
                {
                  operator: "saved_filter",
                  values: [filter.id],
                },
              ],
              factTableId: "",
            },
            escapeStringLiteral,
            jsonExtract,
            evalBoolean,
            sliceInfo: {
              isSliceMetric: true,
              baseMetricId: "fact__abc123",
              sliceLevels: [
                {
                  column: column.column,
                  datatype: "string",
                  levels: ["l1"],
                },
              ],
            },
            stringMatch,
          }),
        ).toStrictEqual([
          `(${column.column} = 'l1')`,
          `(${boolColumn.column} IS FALSE)`,
          `(${filter.value})`,
        ]);
      });
    });
    describe("getAggregateFilter", () => {
      it("returns empty array for empty input", () => {
        expect(
          getAggregateFilters({
            columnRef: null,
            column: "value",
          }),
        ).toStrictEqual([]);
        expect(
          getAggregateFilters({
            columnRef: {
              column: "$$distinctUsers",
              aggregateFilter: ">10",
              aggregateFilterColumn: "",
            },
            column: "value",
          }),
        ).toStrictEqual([]);
        expect(
          getAggregateFilters({
            columnRef: {
              column: "$$distinctUsers",
              aggregateFilter: "",
              aggregateFilterColumn: "v",
            },
            column: "value",
          }),
        ).toStrictEqual([]);
        expect(
          getAggregateFilters({
            columnRef: {
              column: "$$distinctUsers",
              aggregateFilter: " ",
              aggregateFilterColumn: "v",
            },
            column: "value",
          }),
        ).toStrictEqual([]);
        expect(
          getAggregateFilters({
            columnRef: {
              column: "$$distinctUsers",
              aggregateFilter: " , ",
              aggregateFilterColumn: "v",
            },
            column: "value",
          }),
        ).toStrictEqual([]);
      });
      it("parses a single filter with different operators", () => {
        expect(
          getAggregateFilters({
            columnRef: {
              column: "$$distinctUsers",
              aggregateFilter: "> 0",
              aggregateFilterColumn: "v",
            },
            column: "value",
          }),
        ).toStrictEqual(["value > 0"]);
        expect(
          getAggregateFilters({
            columnRef: {
              column: "$$distinctUsers",
              aggregateFilter: " < 5,",
              aggregateFilterColumn: "v",
            },
            column: "value",
          }),
        ).toStrictEqual(["value < 5"]);
        expect(
          getAggregateFilters({
            columnRef: {
              column: "$$distinctUsers",
              aggregateFilter: ">= 10",
              aggregateFilterColumn: "v",
            },
            column: "value",
          }),
        ).toStrictEqual(["value >= 10"]);
        expect(
          getAggregateFilters({
            columnRef: {
              column: "$$distinctUsers",
              aggregateFilter: "<= 15",
              aggregateFilterColumn: "v",
            },
            column: "value",
          }),
        ).toStrictEqual(["value <= 15"]);
        expect(
          getAggregateFilters({
            columnRef: {
              column: "$$distinctUsers",
              aggregateFilter: "=1.5",
              aggregateFilterColumn: "v",
            },
            column: "value",
          }),
        ).toStrictEqual(["value = 1.5"]);
        expect(
          getAggregateFilters({
            columnRef: {
              column: "$$distinctUsers",
              aggregateFilter: "!=0.15",
              aggregateFilterColumn: "v",
            },
            column: "value",
          }),
        ).toStrictEqual(["value != 0.15"]);
        expect(
          getAggregateFilters({
            columnRef: {
              column: "$$distinctUsers",
              aggregateFilter: "<> 0.15",
              aggregateFilterColumn: "v",
            },
            column: "value",
          }),
        ).toStrictEqual(["value <> 0.15"]);
      });
      it("parses multiple filters", () => {
        expect(
          getAggregateFilters({
            columnRef: {
              aggregateFilter:
                ",> 0, < 5 , >= 10, <= 15, =1.5, !=0.15,,, <> 0.15",
              column: "$$distinctUsers",
              aggregateFilterColumn: "v",
            },
            column: "value",
          }),
        ).toStrictEqual([
          "value > 0",
          "value < 5",
          "value >= 10",
          "value <= 15",
          "value = 1.5",
          "value != 0.15",
          "value <> 0.15",
        ]);
      });
      it("throws by default", () => {
        expect(() =>
          getAggregateFilters({
            columnRef: {
              column: "$$distinctUsers",
              aggregateFilter: ">5, %3, foobar,,,",
              aggregateFilterColumn: "v",
            },
            column: "value",
          }),
        ).toThrowError("Invalid user filter: %3");
      });
      it("ignores invalid filters when opted in", () => {
        expect(
          getAggregateFilters({
            columnRef: {
              column: "$$distinctUsers",
              aggregateFilter: ">5, %3, foobar,,,",
              aggregateFilterColumn: "v",
            },
            column: "col",
            ignoreInvalid: true,
          }),
        ).toStrictEqual(["col > 5"]);
      });
      it("skips when column is not $$distinctUsers", () => {
        expect(
          getAggregateFilters({
            columnRef: {
              column: "col",
              aggregateFilter: ">5",
              aggregateFilterColumn: "v",
            },
            column: "value",
          }),
        ).toStrictEqual([]);
        expect(
          getAggregateFilters({
            columnRef: {
              column: "$$count",
              aggregateFilter: ">5",
              aggregateFilterColumn: "v",
            },
            column: "value",
          }),
        ).toStrictEqual([]);
      });
    });

    describe("getColumnExpression", () => {
      it("replaces JSON column access with proper syntax", () => {
        expect(
          getColumnExpression(`${jsonColumn.column}.a`, factTable, jsonExtract),
        ).toBe(`${jsonColumn.column}:'a'`);

        expect(
          getColumnExpression(`${jsonColumn.column}.b`, factTable, jsonExtract),
        ).toBe(`${jsonColumn.column}:'b'::float`);

        expect(
          getColumnExpression(
            `${jsonColumn.column}.c.d`,
            factTable,
            jsonExtract,
          ),
        ).toBe(`${jsonColumn.column}:'c.d'`);

        expect(
          getColumnExpression(
            `${jsonColumn.column}.c.e`,
            factTable,
            jsonExtract,
          ),
        ).toBe(`${jsonColumn.column}:'c.e'::float`);
      });

      it("returns untransformed column for non-JSON columns", () => {
        expect(getColumnExpression(column.column, factTable, jsonExtract)).toBe(
          column.column,
        );
      });

      it("returns untransformed column for unknown columns", () => {
        expect(
          getColumnExpression("unknown_column", factTable, jsonExtract),
        ).toBe("unknown_column");
      });

      it("supports aliases", () => {
        expect(
          getColumnExpression(
            `${jsonColumn.column}.b`,
            factTable,
            jsonExtract,
            "m",
          ),
        ).toBe(`m.${jsonColumn.column}:'b'::float`);

        expect(
          getColumnExpression(column.column, factTable, jsonExtract, "m"),
        ).toBe(`m.${column.column}`);

        expect(
          getColumnExpression("unknown", factTable, jsonExtract, "m"),
        ).toBe(`m.unknown`);
      });

      it("assumes datatype of string for unknown JSON fields", () => {
        expect(
          getColumnExpression(
            `${jsonColumn.column}.unknown`,
            factTable,
            jsonExtract,
          ),
        ).toBe(`${jsonColumn.column}:'unknown'`);

        expect(
          getColumnExpression(
            `${jsonColumn.column}.c.unknown`,
            factTable,
            jsonExtract,
          ),
        ).toBe(`${jsonColumn.column}:'c.unknown'`);

        expect(
          getColumnExpression(
            `${jsonColumn.column}.unknown.unknown`,
            factTable,
            jsonExtract,
          ),
        ).toBe(`${jsonColumn.column}:'unknown.unknown'`);
      });
    });
    describe("getSelectedColumnDatatype", () => {
      it("returns the datatype of the selected column", () => {
        expect(
          getSelectedColumnDatatype({ factTable, column: column.column }),
        ).toBe(column.datatype);
        expect(
          getSelectedColumnDatatype({ factTable, column: column2.column }),
        ).toBe(column2.datatype);
        expect(
          getSelectedColumnDatatype({ factTable, column: userIdColumn.column }),
        ).toBe(userIdColumn.datatype);
        expect(
          getSelectedColumnDatatype({
            factTable,
            column: numericColumn.column,
          }),
        ).toBe(numericColumn.datatype);
        expect(
          getSelectedColumnDatatype({
            factTable,
            column: deletedColumn.column,
          }),
        ).toBe(deletedColumn.datatype);
        expect(
          getSelectedColumnDatatype({ factTable, column: jsonColumn.column }),
        ).toBe(jsonColumn.datatype);
      });

      it("supports nested JSON fields", () => {
        expect(
          getSelectedColumnDatatype({
            factTable,
            column: `${jsonColumn.column}.a`,
          }),
        ).toBe("string");
        expect(
          getSelectedColumnDatatype({
            factTable,
            column: `${jsonColumn.column}.b`,
          }),
        ).toBe("number");
        expect(
          getSelectedColumnDatatype({
            factTable,
            column: `${jsonColumn.column}.c.d`,
          }),
        ).toBe("string");
        expect(
          getSelectedColumnDatatype({
            factTable,
            column: `${jsonColumn.column}.c.e`,
          }),
        ).toBe("number");
      });

      it("returns undefined for unknown columns", () => {
        expect(
          getSelectedColumnDatatype({ factTable, column: "unknown" }),
        ).toBe(undefined);

        expect(
          getSelectedColumnDatatype({
            factTable,
            column: `${jsonColumn.column}.unknown`,
          }),
        ).toBe(undefined);
      });

      it("Can exclude deleted columns", () => {
        expect(
          getSelectedColumnDatatype({
            factTable,
            column: deletedColumn.column,
            excludeDeleted: true,
          }),
        ).toBe(undefined);
      });
    });
  });
});

function mockIndexedPvalue(
  pvalues: number[],
  index?: number[],
): IndexedPValue[] {
  // @ts-expect-error IndexedPValue typing here is for convenience
  return pvalues.map((p, i) => {
    return { pValue: p, index: [index ? index[i] : i] };
  });
}

describe("pvalue correction method", () => {
  it("does HB procedure correctly", () => {
    expect(
      adjustPValuesHolmBonferroni(
        mockIndexedPvalue([0.01, 0.04, 0.03, 0.005, 0.55, 0.6]),
      ),
    ).toEqual(
      mockIndexedPvalue([0.03, 0.05, 0.12, 0.12, 1, 1], [3, 0, 2, 1, 4, 5]),
    );
  });
  it("does BH procedure correctly", () => {
    expect(
      adjustPValuesBenjaminiHochberg(
        mockIndexedPvalue([0.898, 0.138, 0.007, 0.964, 0.538, 0.006, 0.138]),
      ).map((x) => {
        return { pValue: +x.pValue.toFixed(8), index: x.index };
      }),
    ).toEqual(
      mockIndexedPvalue(
        [0.964, 0.964, 0.7532, 0.2415, 0.2415, 0.0245, 0.0245],
        [3, 0, 4, 1, 6, 2, 5],
      ),
    );
  });
});

describe("pvalue correction on results", () => {
  it("pvals and CIs adjusted in place", () => {
    const results = [
      {
        name: "res1",
        srm: 0.5,
        variations: [
          {
            users: 100,
            metrics: {
              met1: { value: 0, cr: 0, users: 0, pValue: 0.025 },
              met2: { value: 0, cr: 0, users: 0, pValue: 0.03 },
            },
          },
        ],
      },
    ];
    const expectedResultsHB = [
      {
        name: "res1",
        srm: 0.5,
        variations: [
          {
            users: 100,
            metrics: {
              met1: {
                value: 0,
                cr: 0,
                users: 0,
                pValue: 0.025,
                pValueAdjusted: 0.05,
              },
              met2: {
                value: 0,
                cr: 0,
                users: 0,
                pValue: 0.03,
                pValueAdjusted: 0.05,
              },
            },
          },
        ],
      },
    ];
    const expectedResultsBH = [
      {
        name: "res1",
        srm: 0.5,
        variations: [
          {
            users: 100,
            metrics: {
              met1: {
                value: 0,
                cr: 0,
                users: 0,
                pValue: 0.025,
                pValueAdjusted: 0.03,
              },
              met2: {
                value: 0,
                cr: 0,
                users: 0,
                pValue: 0.03,
                pValueAdjusted: 0.03,
              },
            },
          },
        ],
      },
    ];

    setAdjustedPValuesOnResults(results, ["met1", "met2"], "holm-bonferroni");
    expect(results).toEqual(expectedResultsHB);
    setAdjustedPValuesOnResults(
      results,
      ["met1", "met2"],
      "benjamini-hochberg",
    );
    expect(results).toEqual(expectedResultsBH);
  });

  it("does BH procedure correctly", () => {
    expect(
      adjustPValuesBenjaminiHochberg(
        mockIndexedPvalue([0.898, 0.138, 0.007, 0.964, 0.538, 0.006, 0.138]),
      ).map((x) => {
        return { pValue: +x.pValue.toFixed(8), index: x.index };
      }),
    ).toEqual(
      mockIndexedPvalue(
        [0.964, 0.964, 0.7532, 0.2415, 0.2415, 0.0245, 0.0245],
        [3, 0, 4, 1, 6, 2, 5],
      ),
    );
  });

  it("adjusts CIs as we expect", () => {
    const adjCIs95pct = adjustedCI(0.049999999, 0.1, 0.05);
    expect(adjCIs95pct[0]).toBeGreaterThan(0);
    expect(adjCIs95pct[1]).toBeLessThan(0.2);
    expect(adjCIs95pct.map((x) => +x.toFixed(8))).toEqual([0, 0.2]);

    expect(
      adjustedCI(0.0099999999, 0.1, 0.01).map((x) => +x.toFixed(8)),
    ).toEqual([0, 0.2]);
  });
});

function roundToSeventhDecimal(num: number): number {
  return Number(num.toFixed(7));
}

describe("chanceToWinFlatPrior", () => {
  it("chance to win flat prior correct", () => {
    const alpha = Math.PI / 100;
    const expected = Math.sqrt(Math.PI);
    const s = Math.PI;
    const multiplier_two_sided = normal.quantile(1 - alpha / 2, 0, 1);
    const multiplier_one_sided = normal.quantile(1 - alpha, 0, 1);

    const truth = 0.7136874;
    const truthInverse = 1 - truth;
    const lower_two_sided = expected - s * multiplier_two_sided;
    const upper_two_sided = expected + s * multiplier_two_sided;
    const lower_one_sided = expected - s * multiplier_one_sided;
    const upper_one_sided = expected + s * multiplier_one_sided;

    expect(
      chanceToWinFlatPrior(
        expected,
        Number.NEGATIVE_INFINITY,
        Number.POSITIVE_INFINITY,
        alpha,
        true,
      ),
    ).toEqual(0);
    expect(chanceToWinFlatPrior(0, -1, 1, alpha, true)).toEqual(0.5); //sanity check that effect size of 0 results in 0.5
    expect(chanceToWinFlatPrior(0, 0, 0, alpha, true)).toEqual(0); //sanity check that effect size of 0 and 0 uncertainty results in 0
    expect(chanceToWinFlatPrior(1, 0, 0, alpha, true)).toEqual(0); //sanity check that effect size of 1 and 0 uncertainty results in 1 for inverse case
    expect(chanceToWinFlatPrior(1, 0, 0, alpha, false)).toEqual(1); //sanity check that effect size of 1 and 0 uncertainty results in 1 for non-inverse case
    expect(
      roundToSeventhDecimal(
        chanceToWinFlatPrior(
          expected,
          lower_two_sided,
          upper_two_sided,
          alpha,
          false,
        ),
      ),
    ).toEqual(roundToSeventhDecimal(truth));
    expect(
      roundToSeventhDecimal(
        chanceToWinFlatPrior(
          expected,
          lower_two_sided,
          upper_two_sided,
          alpha,
          true,
        ),
      ),
    ).toEqual(roundToSeventhDecimal(truthInverse));
    expect(
      roundToSeventhDecimal(
        chanceToWinFlatPrior(
          expected,
          Number.NEGATIVE_INFINITY,
          upper_one_sided,
          alpha,
          false,
        ),
      ),
    ).toEqual(roundToSeventhDecimal(truth));
    expect(
      roundToSeventhDecimal(
        chanceToWinFlatPrior(
          expected,
          Number.NEGATIVE_INFINITY,
          upper_one_sided,
          alpha,
          true,
        ),
      ),
    ).toEqual(roundToSeventhDecimal(truthInverse));
    expect(
      roundToSeventhDecimal(
        chanceToWinFlatPrior(
          expected,
          lower_one_sided,
          Number.POSITIVE_INFINITY,
          alpha,
          false,
        ),
      ),
    ).toEqual(roundToSeventhDecimal(truth));
    expect(
      roundToSeventhDecimal(
        chanceToWinFlatPrior(
          expected,
          lower_one_sided,
          Number.POSITIVE_INFINITY,
          alpha,
          true,
        ),
      ),
    ).toEqual(roundToSeventhDecimal(truthInverse));
  });
});

describe("getEffectiveLookbackOverride", () => {
  const windowOverride: LookbackOverride = {
    type: "window",
    value: 7,
    valueUnit: "days",
  };
  const dateOverride: LookbackOverride = {
    type: "date",
    value: new Date("2025-06-01"),
  };

  it("returns the override when attributionModel is 'lookbackOverride' and override is defined", () => {
    expect(
      getEffectiveLookbackOverride("lookbackOverride", windowOverride),
    ).toEqual(windowOverride);
  });

  it("returns the date override when attributionModel is 'lookbackOverride'", () => {
    expect(
      getEffectiveLookbackOverride("lookbackOverride", dateOverride),
    ).toEqual(dateOverride);
  });

  it("returns undefined when attributionModel is 'firstExposure'", () => {
    expect(
      getEffectiveLookbackOverride("firstExposure", windowOverride),
    ).toBeUndefined();
  });

  it("returns undefined when attributionModel is 'experimentDuration'", () => {
    expect(
      getEffectiveLookbackOverride("experimentDuration", windowOverride),
    ).toBeUndefined();
  });

  it("returns undefined when attributionModel is 'lookbackOverride' but override is undefined", () => {
    expect(
      getEffectiveLookbackOverride("lookbackOverride", undefined),
    ).toBeUndefined();
  });

  it("returns undefined when both are undefined", () => {
    expect(getEffectiveLookbackOverride(undefined, undefined)).toBeUndefined();
  });

  it("returns undefined when attributionModel is undefined but override is defined", () => {
    expect(
      getEffectiveLookbackOverride(undefined, windowOverride),
    ).toBeUndefined();
  });
});

describe("getIntersectionBaseMetricIds", () => {
  it("returns non-slice subset ids when superset is empty", () => {
    expect(
      getIntersectionBaseMetricIds(["a", "b", "m_goal?dim:country=us"], []),
    ).toEqual(["a", "b"]);
  });

  it("omits slice metrics and keeps base ids in superset order", () => {
    const sliceId = "m_goal?dim:country=us";
    expect(
      getIntersectionBaseMetricIds(["m_goal"], ["m_goal", sliceId, "other"]),
    ).toEqual(["m_goal"]);
  });

  it("includes every base metric in the subset that appears in the superset", () => {
    expect(
      getIntersectionBaseMetricIds(
        ["m_a", "m_b"],
        ["m_b", "m_a?dim:x=y", "m_a"],
      ),
    ).toEqual(["m_b", "m_a"]);
  });
});

describe("parseSliceQueryString", () => {
  it("parses a simple slice query string", () => {
    expect(parseSliceQueryString("dim:browser=Chrome&dim:country=AU")).toEqual([
      { column: "browser", datatype: "string", levels: ["Chrome"] },
      { column: "country", datatype: "string", levels: ["AU"] },
    ]);
  });

  it("treats an empty value as no levels", () => {
    expect(parseSliceQueryString("dim:browser=")).toEqual([
      { column: "browser", datatype: "string", levels: [] },
    ]);
  });

  it("round-trips values containing % and other special characters", () => {
    const slices = {
      promo: "50% off",
      pattern: "%foo%",
      "col%name": "a&b=c",
    };
    expect(parseSliceQueryString(generateSliceString(slices))).toEqual([
      { column: "col%name", datatype: "string", levels: ["a&b=c"] },
      { column: "pattern", datatype: "string", levels: ["%foo%"] },
      { column: "promo", datatype: "string", levels: ["50% off"] },
    ]);
  });

  it("parses slice metric ids with % in the level without throwing", () => {
    const sliceString = generateSliceString({ query: "LIKE '%checkout%'" });
    expect(parseSliceMetricId(`m_goal?${sliceString}`)).toEqual({
      isSliceMetric: true,
      baseMetricId: "m_goal",
      sliceLevels: [
        {
          column: "query",
          datatype: "string",
          levels: ["LIKE '%checkout%'"],
        },
      ],
    });
  });
});

describe("getAllExpandedMetricIdsFromExperiment", () => {
  // The collector only inspects ids, so the map values can be placeholders.
  const mapOf = (...ids: string[]) =>
    new Map(
      ids.map((id) => [id, { id } as unknown as ExperimentMetricInterface]),
    );

  it("includes derived metrics of the metrics being analyzed", () => {
    const ids = getAllExpandedMetricIdsFromExperiment({
      exp: { goalMetrics: ["m_a"], guardrailMetrics: ["f_b"] },
      expandedMetricMap: mapOf(
        "m_a",
        "m_a?dim:country=us",
        "m_a?dim:country=",
        "m_a?dim:a=1&dim:b=2",
        "f_b",
        "f_b?step=0",
      ),
    });
    expect(ids.sort()).toEqual(
      [
        "m_a",
        "m_a?dim:country=us",
        "m_a?dim:country=",
        "m_a?dim:a=1&dim:b=2",
        "f_b",
        "f_b?step=0",
      ].sort(),
    );
  });

  it("ignores derived metrics whose parent is not being analyzed", () => {
    // e.g. the map was expanded before an unjoinable metric was scrubbed
    const ids = getAllExpandedMetricIdsFromExperiment({
      exp: { goalMetrics: ["m_a"] },
      expandedMetricMap: mapOf(
        "m_a",
        "m_a?dim:country=us",
        "m_orphan",
        "m_orphan?dim:country=us",
        "f_orphan?step=0",
      ),
    });
    expect(ids.sort()).toEqual(["m_a", "m_a?dim:country=us"].sort());
  });

  it("resolves parents through metric groups", () => {
    const ids = getAllExpandedMetricIdsFromExperiment({
      exp: { goalMetrics: ["mg_1"] },
      expandedMetricMap: mapOf("m_a", "m_a?dim:x=1"),
      metricGroups: [
        { id: "mg_1", metrics: ["m_a"] } as unknown as MetricGroupInterface,
      ],
    });
    expect(ids.sort()).toEqual(["m_a", "m_a?dim:x=1"].sort());
  });
});

describe("Virtual Columns", () => {
  const jsonExtract = (jsonCol: string, path: string, isNumeric: boolean) =>
    `${jsonCol}:'${path}'${isNumeric ? "::float" : ""}`;

  function col(
    partial: Partial<ColumnInterface> & { column: string },
  ): ColumnInterface {
    return {
      name: partial.column,
      description: "",
      dateCreated: new Date(),
      dateUpdated: new Date(),
      datatype: "number",
      numberFormat: "",
      deleted: false,
      ...partial,
    };
  }

  describe("getColumnExpression (virtual)", () => {
    const factTable = {
      columns: [
        col({ column: "price", datatype: "number" }),
        col({ column: "quantity", datatype: "number" }),
        col({
          column: "vc_total",
          isVirtual: true,
          sql: "price * quantity",
          datatype: "number",
        }),
      ],
    };

    it("inlines the expression wrapped in parens", () => {
      expect(getColumnExpression("vc_total", factTable, jsonExtract)).toBe(
        "(price * quantity)",
      );
    });

    it("qualifies referenced columns with the alias", () => {
      expect(getColumnExpression("vc_total", factTable, jsonExtract, "m")).toBe(
        "(m.price * m.quantity)",
      );
    });

    it("leaves an already-qualified reference alone even with spaces around the dot", () => {
      // A copied qualified expression must not be re-qualified into
      // `m.m . price`, which is invalid SQL.
      const spaced = {
        columns: [
          col({ column: "price", datatype: "number" }),
          col({ column: "quantity", datatype: "number" }),
          col({
            column: "spaced_vc",
            isVirtual: true,
            sql: "m . price * quantity",
            datatype: "number",
          }),
        ],
      };
      expect(getColumnExpression("spaced_vc", spaced, jsonExtract, "m")).toBe(
        "(m . price * m.quantity)",
      );
    });

    it("does not rewrite column names inside string literals", () => {
      const withLiteral = {
        columns: [
          col({ column: "status", datatype: "string" }),
          col({ column: "price", datatype: "number" }),
          col({
            column: "flagged_vc",
            isVirtual: true,
            sql: "CASE WHEN status = 'price' THEN price ELSE 0 END",
            datatype: "number",
          }),
        ],
      };
      expect(
        getColumnExpression("flagged_vc", withLiteral, jsonExtract, "m"),
      ).toBe("(CASE WHEN m.status = 'price' THEN m.price ELSE 0 END)");
    });

    it("recursively inlines a virtual column that references another", () => {
      const chained = {
        columns: [
          col({ column: "price", datatype: "number" }),
          col({ column: "cost", datatype: "number" }),
          col({
            column: "margin_vc",
            isVirtual: true,
            sql: "price - cost",
            datatype: "number",
          }),
          col({
            column: "margin_pct_vc",
            isVirtual: true,
            sql: "margin_vc / price",
            datatype: "number",
          }),
        ],
      };
      expect(
        getColumnExpression("margin_pct_vc", chained, jsonExtract, "m"),
      ).toBe("((m.price - m.cost) / m.price)");
    });

    it("does not re-qualify already-qualified column names", () => {
      const alreadyQualified = {
        columns: [
          col({ column: "price", datatype: "number" }),
          col({ column: "quantity", datatype: "number" }),
          col({
            column: "vc_total",
            isVirtual: true,
            sql: "m.price * m.quantity",
            datatype: "number",
          }),
        ],
      };
      expect(
        getColumnExpression("vc_total", alreadyQualified, jsonExtract, "m"),
      ).toBe("(m.price * m.quantity)");
    });
  });

  describe("expandVirtualColumnsInSql", () => {
    const factTable = {
      columns: [
        col({ column: "amount", datatype: "number" }),
        col({ column: "qty", datatype: "number" }),
        col({
          column: "revenue_vc",
          isVirtual: true,
          sql: "amount * qty",
          datatype: "number",
        }),
      ],
    };

    it("expands a virtual column reference in a raw fragment (no alias)", () => {
      expect(expandVirtualColumnsInSql("revenue_vc > 100", factTable)).toBe(
        "(amount * qty) > 100",
      );
    });

    it("leaves fragments without virtual columns unchanged", () => {
      expect(expandVirtualColumnsInSql("amount > 100", factTable)).toBe(
        "amount > 100",
      );
    });

    it("does not expand a virtual column name inside a string literal", () => {
      expect(expandVirtualColumnsInSql("label = 'revenue_vc'", factTable)).toBe(
        "label = 'revenue_vc'",
      );
    });
  });

  describe("validateVirtualColumnExpression", () => {
    const ok = (sql: string, quote?: "`" | '"') =>
      validateVirtualColumnExpression(sql, quote);

    it("accepts ordinary scalar expressions", () => {
      expect(ok("price * quantity")).toBeNull();
      expect(ok("first_name || ' ' || last_name")).toBeNull();
      expect(ok("DATE_DIFF(shipped_at, ordered_at, DAY)")).toBeNull();
      expect(
        ok("CASE WHEN price > 0 THEN (price - cost) ELSE 0 END"),
      ).toBeNull();
    });

    it("rejects a statement separator", () => {
      expect(ok("price; DELETE FROM users")).toMatch(/';'/);
      expect(ok("price;")).toMatch(/';'/);
    });

    it("rejects the paren-escape stacking payload", () => {
      // Rejected on the unbalanced ')' it hits before the ';' — either way the
      // expression cannot escape the wrapping parentheses.
      expect(ok("1) AS x FROM t; DROP TABLE orders; SELECT (1")).not.toBeNull();
    });

    it("rejects escaping the wrapping parentheses", () => {
      // Would emit `(1) AS x FROM t UNION SELECT (1)` — balanced overall, but
      // it closes a paren it never opened.
      expect(ok("1) AS x FROM t UNION SELECT (1")).toMatch(/unbalanced '\)'/);
      expect(ok("1)")).toMatch(/unbalanced '\)'/);
    });

    it("rejects unbalanced open parentheses", () => {
      expect(ok("COALESCE(price, 0")).toMatch(/unbalanced '\('/);
    });

    it("rejects a trailing line comment that would swallow the closing paren", () => {
      expect(ok("1 --")).toMatch(/line comment/);
      expect(ok("1 -- trailing")).toMatch(/line comment/);
    });

    it("allows a line comment terminated by a newline", () => {
      expect(ok("price -- note\n * quantity")).toBeNull();
    });

    it("rejects an unterminated block comment", () => {
      expect(ok("price /* note")).toMatch(/block comment/);
    });

    it("allows a closed block comment", () => {
      expect(ok("price /* note */ * quantity")).toBeNull();
    });

    it("rejects an unterminated quoted string", () => {
      expect(ok("first_name || '")).toMatch(/unterminated/);
    });

    it("ignores separators and parens inside literals and comments", () => {
      expect(ok("status || ';'")).toBeNull();
      expect(ok("status || ')'")).toBeNull();
      expect(ok("price /* ; ) */ * 2")).toBeNull();
      expect(ok("$$; )$$")).toBeNull();
    });

    it("honors the dialect identifier quote", () => {
      expect(ok('"weird;col" * 2')).toBeNull();
      expect(ok("`weird;col` * 2", "`")).toBeNull();
    });
  });

  describe("dialect-aware quoted-identifier expansion", () => {
    const chained = (ref: string) => ({
      columns: [
        col({ column: "price", datatype: "number" }),
        col({ column: "cost", datatype: "number" }),
        col({
          column: "margin_vc",
          isVirtual: true,
          sql: "price - cost",
          datatype: "number",
        }),
        col({
          column: "margin_pct_vc",
          isVirtual: true,
          sql: ref,
          datatype: "number",
        }),
      ],
    });

    it("expands a nested virtual column referenced via a double-quoted identifier", () => {
      expect(
        getColumnExpression(
          "margin_pct_vc",
          chained('"margin_vc" / price'),
          jsonExtract,
          "m",
        ),
      ).toBe("((m.price - m.cost) / m.price)");
    });

    it("expands a nested virtual column referenced via a backtick identifier (backtick dialect)", () => {
      expect(
        getColumnExpression(
          "margin_pct_vc",
          chained("`margin_vc` / price"),
          jsonExtract,
          "m",
          "`",
        ),
      ).toBe("((m.price - m.cost) / m.price)");
    });

    it("re-quotes a real column referenced via a quoted identifier", () => {
      const ft = {
        columns: [
          col({ column: "price", datatype: "number" }),
          col({
            column: "doubled_vc",
            isVirtual: true,
            sql: '"price" * 2',
            datatype: "number",
          }),
        ],
      };
      expect(getColumnExpression("doubled_vc", ft, jsonExtract, "m")).toBe(
        '(m."price" * 2)',
      );
    });
  });
});

describe("isFactMetricJoinable", () => {
  const factTables = new Map<string, Pick<FactTableInterface, "userIdTypes">>([
    ["ft_users", { userIdTypes: ["user_id"] }],
    ["ft_anon", { userIdTypes: ["anonymous_id"] }],
    ["ft_both", { userIdTypes: ["user_id", "anonymous_id"] }],
  ]);
  const getFactTable = (id: string) => factTables.get(id);

  const funnelOnTables = (factTableIds: string[]) =>
    ({
      metricType: "funnel",
      numerator: null,
      denominator: null,
      funnelSettings: {
        steps: factTableIds.map((factTableId, i) => ({
          name: `Step ${i + 1}`,
          factTableId,
          rowFilters: [],
          optional: false,
          conversionWindow: null,
        })),
      },
    }) as unknown as FactMetricInterface;

  const ratioOnTables = (numerator: string, denominator: string) =>
    ({
      metricType: "ratio",
      numerator: { factTableId: numerator, column: "$$count" },
      denominator: { factTableId: denominator, column: "$$count" },
    }) as unknown as FactMetricInterface;

  it("is joinable when every step's fact table reaches the id type", () => {
    expect(
      isFactMetricJoinable(
        funnelOnTables(["ft_users", "ft_both"]),
        "user_id",
        getFactTable,
      ),
    ).toBe(true);
  });

  it("is not joinable when a later step's fact table cannot reach the id type", () => {
    expect(
      isFactMetricJoinable(
        funnelOnTables(["ft_users", "ft_anon"]),
        "user_id",
        getFactTable,
      ),
    ).toBe(false);
  });

  it("is not joinable when a cross-table ratio's denominator cannot reach the id type", () => {
    expect(
      isFactMetricJoinable(
        ratioOnTables("ft_users", "ft_anon"),
        "user_id",
        getFactTable,
      ),
    ).toBe(false);
  });

  it("treats a missing fact table as not joinable", () => {
    expect(
      isFactMetricJoinable(
        funnelOnTables(["ft_users", "ft_deleted"]),
        "user_id",
        getFactTable,
      ),
    ).toBe(false);
  });

  it("treats a metric with no resolvable fact tables as not joinable", () => {
    expect(
      isFactMetricJoinable(funnelOnTables(["", ""]), "user_id", getFactTable),
    ).toBe(false);
  });

  it("honors identity joins from datasource settings", () => {
    expect(
      isFactMetricJoinable(
        funnelOnTables(["ft_users", "ft_anon"]),
        "user_id",
        getFactTable,
        {
          queries: {
            identityJoins: [
              { ids: ["user_id", "anonymous_id"], query: "SELECT 1" },
            ],
          },
        },
      ),
    ).toBe(true);
  });
});

describe("conditional inline filter prompts", () => {
  const col = (column: string, extra: Partial<ColumnInterface> = {}) => ({
    column,
    name: column,
    datatype: "string" as const,
    dateCreated: new Date(),
    dateUpdated: new Date(),
    description: "",
    numberFormat: "" as const,
    deleted: false,
    ...extra,
  });
  const factTable = {
    userIdTypes: ["user_id"],
    columns: [
      col("user_id"),
      col("event_name", {
        alwaysInlineFilter: true,
        conditionalInlineFilters: {
          "Page View": "path",
          "Modal Open": "properties.modalType",
        },
      }),
      col("path"),
      col("properties", { datatype: "json" }),
    ],
  };
  const pageView = {
    column: "event_name",
    operator: "=" as const,
    values: ["Page View"],
  };

  describe("getInlineFilterPromptColumns", () => {
    it("prompts for the base columns only until a mapped value is chosen", () => {
      expect(getInlineFilterPromptColumns(factTable, [])).toEqual([
        "event_name",
      ]);
      expect(
        getInlineFilterPromptColumns(factTable, [
          { column: "event_name", operator: "=", values: ["Purchase"] },
        ]),
      ).toEqual(["event_name"]);
    });
    it("adds the mapped column (including JSON paths) for a single pinned value", () => {
      expect(getInlineFilterPromptColumns(factTable, [pageView])).toEqual([
        "event_name",
        "path",
      ]);
      // `in` with one value is equivalent to `=`
      expect(
        getInlineFilterPromptColumns(factTable, [
          { column: "event_name", operator: "in", values: ["Modal Open"] },
        ]),
      ).toEqual(["event_name", "properties.modalType"]);
    });
    it("does not prompt for a multi-value in: the mapped column would exclude the other events", () => {
      expect(
        getInlineFilterPromptColumns(factTable, [
          {
            column: "event_name",
            operator: "in",
            values: ["Page View", "Order"],
          },
        ]),
      ).toEqual(["event_name"]);
    });
    it("ignores other operators and blank placeholders", () => {
      expect(
        getInlineFilterPromptColumns(factTable, [
          { column: "event_name", operator: "!=", values: ["Page View"] },
          { column: "event_name", operator: "=", values: [""] },
        ]),
      ).toEqual(["event_name"]);
    });
  });

  describe("reconcileInlineFilterPrompts", () => {
    it("appends a placeholder when a mapped value is chosen", () => {
      expect(
        reconcileInlineFilterPrompts(
          factTable,
          [{ column: "event_name", operator: "=", values: [""] }],
          [pageView],
        ),
      ).toEqual([pageView, { column: "path", operator: "=", values: [""] }]);
    });
    it("drops the still-empty placeholder when the value changes", () => {
      const order = {
        column: "event_name",
        operator: "=" as const,
        values: ["Order"],
      };
      expect(
        reconcileInlineFilterPrompts(
          factTable,
          [pageView, { column: "path", operator: "=", values: [""] }],
          [order, { column: "path", operator: "=", values: [""] }],
        ),
      ).toEqual([order]);
    });
    it("keeps a filled-in filter and does not re-add a removed prompt", () => {
      const path = { column: "path", operator: "=" as const, values: ["/x"] };
      const order = {
        column: "event_name",
        operator: "=" as const,
        values: ["Order"],
      };
      expect(
        reconcileInlineFilterPrompts(
          factTable,
          [pageView, path],
          [order, path],
        ),
      ).toEqual([order, path]);
      expect(
        reconcileInlineFilterPrompts(factTable, [pageView], [pageView]),
      ).toEqual([pageView]);
    });
  });
});

describe("isAutoSnapshotScheduled", () => {
  const on = {
    autoSnapshots: true,
    disableAutoSnapshots: false,
    archived: false,
  };

  it("is scheduled only when every flag allows it", () => {
    expect(isAutoSnapshotScheduled(on)).toBe(true);
    expect(isAutoSnapshotScheduled({ ...on, autoSnapshots: false })).toBe(
      false,
    );
    expect(isAutoSnapshotScheduled({ ...on, disableAutoSnapshots: true })).toBe(
      false,
    );
    expect(isAutoSnapshotScheduled({ ...on, archived: true })).toBe(false);
  });

  it("treats a missing user override as not disabled", () => {
    expect(
      isAutoSnapshotScheduled({ autoSnapshots: true, archived: false }),
    ).toBe(true);
  });
});

describe("getClusterExperimentMetricEligibility", () => {
  const factMetric = (
    metricType: string,
    factTableId = "ft_subunit",
    aggregation: string | undefined = "sum",
  ) =>
    ({
      metricType,
      numerator: { factTableId, column: "value", aggregation },
      denominator:
        metricType === "ratio"
          ? { factTableId, column: "value", aggregation }
          : null,
    }) as unknown as ExperimentMetricInterface;

  // Fact tables: one exposes the sub-unit id (user_id), one only the cluster id.
  const factTables: Record<string, { userIdTypes: string[] }> = {
    ft_subunit: { userIdTypes: ["user_id", "region_id"] },
    ft_cluster_only: { userIdTypes: ["region_id"] },
    ft_anon: { userIdTypes: ["anonymous_id"] },
  };
  const getFactTable = (id: string) => factTables[id];

  it("rejects non-fact, quantile, and unsupported-type metrics", () => {
    expect(
      getClusterExperimentMetricEligibility(
        {
          type: "binomial",
        } as unknown as ExperimentMetricInterface,
        { clusterSubUnitIdentifier: "user_id", getFactTable },
      ).allowed,
    ).toBe(false);
    expect(
      getClusterExperimentMetricEligibility(factMetric("quantile"), {
        clusterSubUnitIdentifier: "user_id",
        getFactTable,
      }).allowed,
    ).toBe(false);
    expect(
      getClusterExperimentMetricEligibility(factMetric("funnel"), {
        clusterSubUnitIdentifier: "user_id",
        getFactTable,
      }).allowed,
    ).toBe(false);
  });

  it("allows metrics whose fact table exposes the sub-unit identifier", () => {
    expect(
      getClusterExperimentMetricEligibility(factMetric("mean", "ft_subunit"), {
        clusterSubUnitIdentifier: "user_id",
        getFactTable,
      }),
    ).toEqual({ allowed: true, level: "subunit" });
  });

  it("allows metrics whose fact table only has the cluster identifier", () => {
    expect(
      getClusterExperimentMetricEligibility(
        factMetric("mean", "ft_cluster_only"),
        {
          clusterIdentifier: "region_id",
          clusterSubUnitIdentifier: "user_id",
          getFactTable,
        },
      ),
    ).toEqual({ allowed: true, level: "cluster" });
  });

  it("allows max and hll merge aggregations at the sub-unit grain", () => {
    expect(
      getClusterExperimentMetricEligibility(
        factMetric("mean", "ft_subunit", "max"),
        {
          clusterIdentifier: "region_id",
          clusterSubUnitIdentifier: "user_id",
          getFactTable,
        },
      ),
    ).toEqual({ allowed: true, level: "subunit" });
    expect(
      getClusterExperimentMetricEligibility(
        factMetric("mean", "ft_subunit", "hll merge"),
        {
          clusterIdentifier: "region_id",
          clusterSubUnitIdentifier: "user_id",
          getFactTable,
        },
      ),
    ).toEqual({ allowed: true, level: "subunit" });
    // A max metric whose fact table reaches neither identifier is still
    // rejected, now with the generic identifier message (not an aggregation
    // message, since max is no longer special-cased).
    const result = getClusterExperimentMetricEligibility(
      factMetric("mean", "ft_anon", "max"),
      {
        clusterIdentifier: "region_id",
        clusterSubUnitIdentifier: "user_id",
        getFactTable,
      },
    );
    expect(result.allowed).toBe(false);
    if (!result.allowed) {
      expect(result.reason).toContain("user_id");
      expect(result.reason).toContain("region_id");
    }
  });

  it("rejects metrics whose fact table has neither identifier", () => {
    const result = getClusterExperimentMetricEligibility(
      factMetric("mean", "ft_anon"),
      {
        clusterIdentifier: "region_id",
        clusterSubUnitIdentifier: "user_id",
        getFactTable,
      },
    );
    expect(result.allowed).toBe(false);
    if (!result.allowed) {
      expect(result.reason).toContain("user_id");
      expect(result.reason).toContain("region_id");
    }
  });

  it("allows a fact table that reaches the sub-unit via an identity join", () => {
    expect(
      getClusterExperimentMetricEligibility(factMetric("mean", "ft_anon"), {
        clusterSubUnitIdentifier: "user_id",
        getFactTable,
        datasourceSettings: {
          queries: {
            identityJoins: [{ ids: ["user_id", "anonymous_id"] }],
          },
        } as never,
      }),
    ).toEqual({ allowed: true, level: "subunit" });
  });

  it("keeps a cluster-grained fact table at the cluster level despite a cluster↔sub-unit identity join", () => {
    expect(
      getClusterExperimentMetricEligibility(
        factMetric("mean", "ft_cluster_only"),
        {
          clusterIdentifier: "region_id",
          clusterSubUnitIdentifier: "user_id",
          getFactTable,
          datasourceSettings: {
            queries: {
              identityJoins: [{ ids: ["region_id", "user_id"] }],
            },
          } as never,
        },
      ),
    ).toEqual({ allowed: true, level: "cluster" });
  });
});

describe("isScalableClusterSubUnitMetric", () => {
  const clusterSettings = {
    isClusterExperiment: true,
    clusterSubUnitIdentifier: "user_id",
    clusterLevelMetricIds: ["fact__cluster"],
  };
  const factMetric = (metricType: string, id = "fact__m") =>
    ({
      id,
      metricType,
      numerator: { factTableId: "ft", column: "value", aggregation: "sum" },
      denominator:
        metricType === "ratio"
          ? { factTableId: "ft", column: "value", aggregation: "sum" }
          : null,
    }) as unknown as ExperimentMetricInterface;

  it("is true for mean/proportion/retention sub-unit cluster metrics", () => {
    for (const metricType of ["mean", "proportion", "retention"]) {
      expect(
        isScalableClusterSubUnitMetric(factMetric(metricType), clusterSettings),
      ).toBe(true);
    }
  });

  it("is false for ratio and quantile sub-unit cluster metrics", () => {
    expect(
      isScalableClusterSubUnitMetric(factMetric("ratio"), clusterSettings),
    ).toBe(false);
    expect(
      isScalableClusterSubUnitMetric(factMetric("quantile"), clusterSettings),
    ).toBe(false);
  });

  it("is false for cluster-level metrics analyzed with the cluster as the unit", () => {
    expect(
      isScalableClusterSubUnitMetric(
        factMetric("mean", "fact__cluster"),
        clusterSettings,
      ),
    ).toBe(false);
  });

  it("is false outside a cluster experiment or without a sub-unit identifier", () => {
    expect(
      isScalableClusterSubUnitMetric(factMetric("mean"), {
        isClusterExperiment: false,
        clusterSubUnitIdentifier: "user_id",
        clusterLevelMetricIds: [],
      }),
    ).toBe(false);
    expect(
      isScalableClusterSubUnitMetric(factMetric("mean"), {
        isClusterExperiment: true,
        clusterSubUnitIdentifier: "",
        clusterLevelMetricIds: [],
      }),
    ).toBe(false);
  });
});

describe("getClusterMetricAnalysisLevel", () => {
  const factTables: Record<string, { userIdTypes: string[] }> = {
    ft_both: { userIdTypes: ["user_id", "region_id"] },
    ft_user_only: { userIdTypes: ["user_id"] },
    ft_region_only: { userIdTypes: ["region_id"] },
  };
  const options = {
    clusterIdentifier: "region_id",
    clusterSubUnitIdentifier: "user_id",
    getFactTable: (id: string) => factTables[id],
  };
  const ratio = (numerator: string, denominator: string) =>
    ({
      metricType: "ratio",
      numerator: { factTableId: numerator, column: "value" },
      denominator: { factTableId: denominator, column: "value" },
    }) as unknown as FactMetricInterface;

  it("prefers the sub-unit when the metric is joinable at both levels", () => {
    expect(
      getClusterMetricAnalysisLevel(ratio("ft_both", "ft_both"), options),
    ).toBe("subunit");
  });

  it("falls back to the cluster when a fact table lacks the sub-unit", () => {
    expect(
      getClusterMetricAnalysisLevel(
        ratio("ft_region_only", "ft_region_only"),
        options,
      ),
    ).toBe("cluster");
    // Mixed ratio: the numerator reaches user_id, the denominator only region_id.
    expect(
      getClusterMetricAnalysisLevel(
        ratio("ft_both", "ft_region_only"),
        options,
      ),
    ).toBe("cluster");
  });

  it("routes max and hll merge like summable aggregations", () => {
    const meanWithAggregation = (factTableId: string, aggregation: string) =>
      ({
        metricType: "mean",
        numerator: { factTableId, column: "value", aggregation },
        denominator: null,
      }) as unknown as FactMetricInterface;
    // max/hll merge reduce to a per-sub-unit scalar, so they roll up at the
    // sub-unit grain whenever the sub-unit id is reachable, and only fall back
    // to the cluster grain when it isn't.
    for (const aggregation of ["max", "hll merge"]) {
      expect(
        getClusterMetricAnalysisLevel(
          meanWithAggregation("ft_both", aggregation),
          options,
        ),
      ).toBe("subunit");
      expect(
        getClusterMetricAnalysisLevel(
          meanWithAggregation("ft_user_only", aggregation),
          options,
        ),
      ).toBe("subunit");
      expect(
        getClusterMetricAnalysisLevel(
          meanWithAggregation("ft_region_only", aggregation),
          options,
        ),
      ).toBe("cluster");
    }
  });

  it("returns null when no single identifier reaches every fact table", () => {
    expect(
      getClusterMetricAnalysisLevel(
        ratio("ft_user_only", "ft_region_only"),
        options,
      ),
    ).toBeNull();
  });
});

describe("withScheduledBy", () => {
  const staged = { type: "start" as const, date: new Date(0) };
  it.each([
    ["a user", { userId: "u_1", apiKey: "key_1" }, { scheduledBy: "u_1" }],
    ["a key", { apiKey: "key_1" }, { scheduledByApiKey: "key_1" }],
    ["nobody", undefined, staged],
  ])("stamps %s", (_who, by, expected) => {
    expect(withScheduledBy(staged, by)).toEqual({ ...staged, ...expected });
  });
});

describe("getFactTableIdsForMetrics", () => {
  const metric = (m: object) => m as unknown as FactMetricInterface;
  const mean = (factTableId: string) =>
    metric({ metricType: "mean", numerator: { factTableId } });
  const ratio = (numerator: string, denominator: string) =>
    metric({
      metricType: "ratio",
      numerator: { factTableId: numerator },
      denominator: { factTableId: denominator },
    });
  const funnel = (steps: string[]) =>
    metric({
      metricType: "funnel",
      numerator: null,
      funnelSettings: { steps: steps.map((factTableId) => ({ factTableId })) },
    });

  it("returns nothing for no metrics", () => {
    expect(getFactTableIdsForMetrics([])).toEqual([]);
  });

  it("dedupes ids shared across metrics", () => {
    expect(
      getFactTableIdsForMetrics([mean("ft_a"), mean("ft_a"), mean("ft_b")]),
    ).toEqual(["ft_a", "ft_b"]);
  });

  it("includes ratio denominators and every funnel step", () => {
    expect(
      getFactTableIdsForMetrics([
        ratio("ft_a", "ft_b"),
        funnel(["ft_b", "ft_c", "ft_d"]),
      ]),
    ).toEqual(["ft_a", "ft_b", "ft_c", "ft_d"]);
  });
});

describe("areVariationWeightsValid", () => {
  it.each([
    [[0.5, 0.5]],
    [[1, 0]],
    [[1]],
    [[0.333, 0.333, 0.334]],
    [[0.5, 0.505]],
  ])("accepts %p", (weights) => {
    expect(areVariationWeightsValid(weights)).toBe(true);
  });

  it.each([
    [[0.33, 0.4, 0.3]],
    [[0.2, 0.2]],
    [[50, 50]],
    [[2, -1]],
    [[1.5, -0.5]],
    [[]],
  ])("rejects %p", (weights) => {
    expect(areVariationWeightsValid(weights)).toBe(false);
  });
});

describe("sample size source", () => {
  // Only quantileMetricType is consulted, so a plain mean metric is enough.
  const metric = {
    id: "m",
    metricType: "mean",
  } as unknown as ExperimentMetricInterface;
  const defaults = { minimumSampleSize: 150 };

  it("sizes by metric value by default", () => {
    const baseline = { value: 40, cr: 0.4, users: 100, denominator: 200 };
    const stats = { value: 60, cr: 0.6, users: 100, denominator: 200 };
    expect(getMetricSampleSize(baseline, stats, metric)).toEqual({
      baselineValue: 40,
      variationValue: 60,
    });
  });

  it("sizes by denominator when asked", () => {
    const baseline = { value: 40, cr: 0.4, users: 100, denominator: 200 };
    const stats = { value: 60, cr: 0.6, users: 100, denominator: 200 };
    expect(getMetricSampleSize(baseline, stats, metric, "denominator")).toEqual(
      { baselineValue: 200, variationValue: 200 },
    );
  });

  it("stops a unanimous split reading as no data", () => {
    // A preference row: 200 non-tied users, all preferring one ranker.
    const baseline = { value: 0, cr: 0, users: 300, denominator: 200 };
    const stats = { value: 200, cr: 1, users: 300, denominator: 200 };

    expect(hasEnoughData(baseline, stats, metric, defaults)).toBe(false);
    expect(
      hasEnoughData(baseline, stats, metric, defaults, "denominator"),
    ).toBe(true);
  });

  it("lets a unanimous row reach a won/lost status", () => {
    // 200 non-tied users all preferring treatment: 0 wins for control is a
    // real result, so the row must not be treated as empty.
    const baseline = { value: 0, cr: 0, users: 300, denominator: 200 };
    const stats = {
      value: 200,
      cr: 1,
      users: 300,
      denominator: 200,
      expected: 1,
      pValue: 0.0000001,
    };
    const args = {
      metric,
      metricDefaults: defaults,
      baseline,
      stats,
      ciLower: 0.05,
      ciUpper: 0.95,
      pValueThreshold: 0.05,
      statsEngine: "frequentist" as const,
      differenceType: "absolute" as const,
    };

    expect(getMetricResultStatus(args).resultsStatus).toBe("");
    expect(
      getMetricResultStatus({ ...args, sampleSizeFrom: "denominator" })
        .resultsStatus,
    ).toBe("won");
  });

  it("still applies the minimum to the non-tied user count", () => {
    // 65 non-tied users is below the 150 minimum, win counts notwithstanding.
    const baseline = { value: 5, cr: 0.08, users: 300, denominator: 65 };
    const stats = { value: 60, cr: 0.92, users: 300, denominator: 65 };
    expect(
      hasEnoughData(baseline, stats, metric, defaults, "denominator"),
    ).toBe(false);
  });
});

describe("getDefaultRegressionAdjustmentDays", () => {
  const metric = { regressionAdjustmentOverride: false };

  it("uses the organization's lookback only while CUPED is on there", () => {
    expect(
      getDefaultRegressionAdjustmentDays(metric, {
        regressionAdjustmentEnabled: true,
        regressionAdjustmentDays: 7,
      }),
    ).toBe(7);
    expect(
      getDefaultRegressionAdjustmentDays(metric, {
        regressionAdjustmentEnabled: false,
        regressionAdjustmentDays: 7,
      }),
    ).toBe(14);
  });

  it("prefers a metric's own lookback", () => {
    expect(
      getDefaultRegressionAdjustmentDays(
        { regressionAdjustmentOverride: true, regressionAdjustmentDays: 21 },
        { regressionAdjustmentEnabled: true, regressionAdjustmentDays: 7 },
      ),
    ).toBe(21);
  });
});

describe("getUnjoinableMetricNames", () => {
  const factTables = {
    ft_users: { id: "ft_users", userIdTypes: ["user_id"] },
    ft_both: { id: "ft_both", userIdTypes: ["user_id", "anonymous_id"] },
  };
  const metrics = {
    fact_revenue: {
      id: "fact_revenue",
      name: "Revenue",
      metricType: "mean",
      numerator: { factTableId: "ft_users", column: "amount" },
    },
    fact_clicks: {
      id: "fact_clicks",
      name: "Clicks",
      metricType: "proportion",
      numerator: { factTableId: "ft_both", column: "$$distinctUsers" },
    },
  };
  const lookups = {
    datasourceSettings: {},
    metricGroups: [
      { id: "mg_core", metrics: ["fact_revenue", "fact_clicks"] },
    ] as never,
    getMetricById: (id: string) =>
      (metrics[id as keyof typeof metrics] ?? null) as never,
    getFactTableById: (id: string) =>
      (factTables[id as keyof typeof factTables] ?? null) as never,
  };

  it("names the metrics, including in groups, that can't join the identifier", () => {
    expect(
      getUnjoinableMetricNames({
        ...lookups,
        metricIds: ["mg_core", "fact_clicks"],
        identifierType: "anonymous_id",
      }),
    ).toEqual(["Revenue"]);
    expect(
      getUnjoinableMetricNames({
        ...lookups,
        metricIds: ["mg_core"],
        identifierType: "user_id",
      }),
    ).toEqual([]);
  });
});

describe("moving pinned experiment phases", () => {
  const phase = (month: number) => ({
    dateStarted: new Date(`2026-0${month}-01`),
  });
  const [a, b, c, d] = [1, 2, 3, 4].map(phase);
  const deleted = DELETED_PHASE;

  it("marks a deleted phase and shifts later ones down", () => {
    expect(getPhaseMovesOnDelete(1, 4)).toEqual([
      { from: 1, to: deleted },
      { from: 2, to: 1 },
      { from: 3, to: 2 },
    ]);
  });

  it.each([
    [
      "an earlier phase is dropped",
      [b, c],
      [
        { from: 0, to: deleted },
        { from: 1, to: 0 },
        { from: 2, to: 1 },
      ],
    ],
    [
      "an earlier phase is dropped and one added",
      [b, c, d],
      [
        { from: 0, to: deleted },
        { from: 1, to: 0 },
        { from: 2, to: 1 },
      ],
    ],
    ["the last phase is dropped", [a, b], [{ from: 2, to: deleted }]],
    ["a phase is added", [a, b, c, d], []],
    ["a phase's start date changes", [a, phase(5), c], []],
    [
      "a phase is added and another's start date changes",
      [a, phase(5), c, d],
      [],
    ],
    [
      "an earlier phase is dropped, two added, and a kept start date changes",
      [phase(5), c, d, phase(6)],
      [
        { from: 0, to: deleted },
        { from: 1, to: deleted },
        { from: 2, to: 1 },
      ],
    ],
    [
      "an earlier phase is dropped and start dates are reformatted",
      [b, c].map((p) => ({
        dateStarted: new Date(p.dateStarted.getTime() + 1),
      })),
      [
        { from: 0, to: deleted },
        { from: 1, to: deleted },
        { from: 2, to: deleted },
      ],
    ],
  ])("when %s", (_, next, moves) => {
    expect(getPhaseMovesOnReplace([a, b, c], next)).toEqual(moves);
  });

  it("keeps pins when phases sharing a start date are sent back unchanged", () => {
    const twin = { dateStarted: new Date(a.dateStarted) };
    expect(getPhaseMovesOnReplace([a, twin], [a, twin])).toEqual([]);
  });
});
