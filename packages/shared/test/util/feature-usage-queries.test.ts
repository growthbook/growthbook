import {
  adobeExperiencePlatformQueryServiceDialect,
  athenaDialect,
  bigQueryDialect,
  clickHouseDialect,
  databricksDialect,
  mssqlDialect,
  mysqlDialect,
  postgresDialect,
  prestoDialect,
  redshiftDialect,
  snowflakeDialect,
  verticaDialect,
} from "../../src/dialects";
import {
  featureUsageQueryReturnsColumn,
  getFeatureUsageReturnedColumn,
  findFeatureUsageColumnsNeedingQuotes,
  getFeatureUsageIdentifierExpression,
  getFeatureUsageIdentifierJsonField,
  getFeatureUsageAttributesColumn,
  getFeatureUsageJsonFieldError,
  getFeatureUsageFeatureKeyColumn,
  getFeatureUsageIdentifierColumn,
  getFeatureUsageRequiredColumns,
  getFeatureUsageRuleIdColumn,
  getFeatureUsageTimestampColumn,
  isStandardFeatureUsageTable,
} from "../../src/util/feature-usage-queries";

describe("feature usage query column getters", () => {
  it("fall back to the standard names without a mapping", () => {
    const query = {};
    expect(getFeatureUsageTimestampColumn(query)).toBe("timestamp");
    expect(getFeatureUsageFeatureKeyColumn(query)).toBe("feature_key");
    expect(getFeatureUsageRuleIdColumn(query)).toBe("rule_id");
    expect(getFeatureUsageAttributesColumn(query)).toBe("attributes");
    expect(getFeatureUsageIdentifierColumn(query, "user_id")).toBe("user_id");
  });

  it("return the mapped columns", () => {
    const query = {
      columnMapping: {
        timestampColumn: "ts",
        featureKeyColumn: "feature",
        ruleIdColumn: "ruleId",
        attributesColumn: "context",
        userIdColumns: { user_id: "uid" },
      },
    };
    expect(getFeatureUsageAttributesColumn(query)).toBe("context");
    expect(getFeatureUsageTimestampColumn(query)).toBe("ts");
    expect(getFeatureUsageFeatureKeyColumn(query)).toBe("feature");
    expect(getFeatureUsageRuleIdColumn(query)).toBe("ruleId");
    expect(getFeatureUsageIdentifierColumn(query, "user_id")).toBe("uid");
    expect(getFeatureUsageIdentifierColumn(query, "device_id")).toBe(
      "device_id",
    );
  });
});

describe("getFeatureUsageRequiredColumns", () => {
  it("only requires timestamp and feature_key for an unmapped query", () => {
    expect(getFeatureUsageRequiredColumns({})).toEqual([
      "timestamp",
      "feature_key",
    ]);
  });

  it("requires every mapped column and each declared identifier", () => {
    expect(
      getFeatureUsageRequiredColumns({
        userIdTypes: ["user_id", "device_id"],
        columnMapping: {
          timestampColumn: "ts",
          valueColumn: "val",
          attributesColumn: "context",
          userIdColumns: { user_id: "uid" },
        },
      }),
    ).toEqual(["ts", "feature_key", "val", "context", "uid", "device_id"]);
  });
});

describe("isStandardFeatureUsageTable", () => {
  it("accepts a table whose matched columns all use standard names", () => {
    expect(
      isStandardFeatureUsageTable({
        timestamp: "timestamp",
        feature_key: "feature_key",
        environment: "environment",
        value: "value",
      }),
    ).toBe(true);
  });

  it("ignores standard columns the table doesn't have", () => {
    expect(
      isStandardFeatureUsageTable({
        timestamp: "timestamp",
        feature_key: "feature_key",
        rule_id: undefined,
        revision: "",
      }),
    ).toBe(true);
  });

  it("rejects a renamed timestamp or feature key", () => {
    expect(
      isStandardFeatureUsageTable({
        timestamp: "ts",
        feature_key: "feature_key",
      }),
    ).toBe(false);
    expect(
      isStandardFeatureUsageTable({
        timestamp: "timestamp",
        feature_key: "feature",
      }),
    ).toBe(false);
    expect(isStandardFeatureUsageTable({ timestamp: "timestamp" })).toBe(false);
  });

  it("rejects a standard column matched under another name", () => {
    expect(
      isStandardFeatureUsageTable({
        timestamp: "timestamp",
        feature_key: "feature_key",
        rule_id: "ruleId",
      }),
    ).toBe(false);
    expect(
      isStandardFeatureUsageTable({
        timestamp: "timestamp",
        feature_key: "feature_key",
        environment: "env",
      }),
    ).toBe(false);
  });
});

describe("findFeatureUsageColumnsNeedingQuotes", () => {
  it("flags special characters everywhere and capitals on lowercase-fold warehouses", () => {
    const query = {
      columnMapping: {
        featureKeyColumn: "featureKey",
        valueColumn: "my value",
        userIdColumns: { user_id: "uid" },
      },
    };
    expect(findFeatureUsageColumnsNeedingQuotes(query, "lower")).toEqual([
      "featureKey",
      "my value",
    ]);
    expect(findFeatureUsageColumnsNeedingQuotes(query, "upper")).toEqual([
      "my value",
    ]);
  });
});

describe("JSON field identifiers", () => {
  const jsonColumns = [{ column: "attributes", datatype: "json" as const }];
  const mapped = (column: string, columns = jsonColumns) => ({
    columnMapping: { userIdColumns: { user_id: column } },
    columns,
  });

  it("allows one level into a JSON column", () => {
    expect(
      getFeatureUsageJsonFieldError(mapped("attributes.customerId")),
    ).toBeNull();
  });

  it("allows a field in a text column that holds JSON", () => {
    expect(
      getFeatureUsageJsonFieldError(
        mapped("attributes.customerId", [
          { column: "attributes", datatype: "string" },
        ]),
      ),
    ).toBeNull();
  });

  it("rejects a field in a column that can't hold JSON", () => {
    expect(
      getFeatureUsageJsonFieldError(
        mapped("attributes.customerId", [
          { column: "attributes", datatype: "number" },
        ]),
      ),
    ).toMatch(/isn't a JSON or text column/);
  });

  it("rejects more than one level and unusual names", () => {
    expect(getFeatureUsageJsonFieldError(mapped("attributes.user.id"))).toMatch(
      /more than one level/,
    );
    expect(
      getFeatureUsageJsonFieldError(mapped("attributes.customer-id")),
    ).toMatch(/letters, numbers and underscores/);
  });

  it("requires the JSON column, not the field, to exist", () => {
    expect(
      getFeatureUsageRequiredColumns({
        userIdTypes: ["user_id"],
        columnMapping: { userIdColumns: { user_id: "attributes.customerId" } },
      }),
    ).toEqual(["timestamp", "feature_key", "attributes"]);
  });

  it("checks only the JSON column's name for quoting", () => {
    expect(
      findFeatureUsageColumnsNeedingQuotes(
        mapped("attributes.customerId"),
        "lower",
      ),
    ).toEqual([]);
  });

  it("reads plain identifier columns as they are", () => {
    expect(
      getFeatureUsageIdentifierExpression(
        mapped("uid"),
        "user_id",
        bigQueryDialect,
        "e",
      ),
    ).toBe("e.uid");
  });

  it.each([
    {
      name: "adobe",
      dialect: adobeExperiencePlatformQueryServiceDialect,
      expected: "get_json_object(e.attributes, '$.customerId')",
    },
    {
      name: "athena",
      dialect: athenaDialect,
      expected: "json_extract_scalar(e.attributes, '$.customerId')",
    },
    {
      name: "bigquery",
      dialect: bigQueryDialect,
      expected: "JSON_VALUE(e.attributes, '$.customerId')",
    },
    {
      name: "databricks",
      dialect: databricksDialect,
      expected: "e.attributes:customerId",
    },
    {
      name: "mssql",
      dialect: mssqlDialect,
      expected: "JSON_VALUE(e.attributes, '$.customerId')",
    },
    {
      name: "mysql",
      dialect: mysqlDialect,
      expected: "JSON_UNQUOTE(JSON_EXTRACT(e.attributes, '$.customerId'))",
    },
    {
      name: "postgres",
      dialect: postgresDialect,
      expected: "JSON_EXTRACT_PATH_TEXT(e.attributes::json, 'customerId')",
    },
    {
      name: "presto",
      dialect: prestoDialect,
      expected: "json_extract_scalar(e.attributes, '$.customerId')",
    },
    {
      name: "redshift",
      dialect: redshiftDialect,
      expected: "JSON_EXTRACT_PATH_TEXT(e.attributes, 'customerId', TRUE)",
    },
    {
      name: "snowflake",
      dialect: snowflakeDialect,
      expected: "PARSE_JSON(e.attributes):customerId::string",
    },
    {
      name: "vertica",
      dialect: verticaDialect,
      expected: "MAPLOOKUP(MapJSONExtractor(e.attributes), 'customerId')",
    },
  ])("extracts a JSON field on $name", ({ dialect, expected }) => {
    expect(
      getFeatureUsageIdentifierExpression(
        mapped("attributes.customerId"),
        "user_id",
        dialect,
        "e",
      ),
    ).toBe(expected);
  });

  it("extracts a JSON field on clickhouse from JSON or text columns", () => {
    const sql = getFeatureUsageIdentifierExpression(
      mapped("attributes.customerId"),
      "user_id",
      clickHouseDialect,
      "e",
    );
    expect(sql).toContain("e.attributes.customerId::Nullable(String)");
    expect(sql).toContain("JSONExtractString(e.attributes, 'customerId')");
  });
});

describe("featureUsageQueryReturnsColumn", () => {
  it("is true for a mapped column", () => {
    expect(
      featureUsageQueryReturnsColumn(
        { columnMapping: { environmentColumn: "env" }, columns: [] },
        "environment",
      ),
    ).toBe(true);
  });

  it("checks the stored columns for the standard name", () => {
    const columns = [{ column: "Value", datatype: "string" as const }];
    expect(featureUsageQueryReturnsColumn({ columns }, "value")).toBe(true);
    expect(featureUsageQueryReturnsColumn({ columns }, "environment")).toBe(
      false,
    );
  });

  it("assumes the column is missing when none were stored", () => {
    expect(featureUsageQueryReturnsColumn({}, "environment")).toBe(false);
  });

  it("is true for an Event Forwarder query, which stores no columns", () => {
    expect(featureUsageQueryReturnsColumn({ managedBy: "api" }, "value")).toBe(
      true,
    );
  });
});

describe("getFeatureUsageReturnedColumn", () => {
  it("returns a stored column's name as it was stored", () => {
    const columns = [{ column: "Value", datatype: "json" as const }];
    expect(getFeatureUsageReturnedColumn({ columns }, "value")).toBe("Value");
  });

  it("returns the mapped column", () => {
    expect(
      getFeatureUsageReturnedColumn(
        { columnMapping: { valueColumn: "val" }, columns: [] },
        "value",
      ),
    ).toBe("val");
  });

  it("is null when the query doesn't return the column", () => {
    expect(getFeatureUsageReturnedColumn({ columns: [] }, "value")).toBeNull();
  });
});

describe("an identifier type with a dot in its own name", () => {
  const query = { userIdTypes: ["user.id"] };

  it("is a column, not a JSON field, when unmapped", () => {
    expect(getFeatureUsageIdentifierJsonField(query, "user.id")).toBeNull();
    expect(getFeatureUsageRequiredColumns(query)).toContain("user.id");
  });

  it("is a column when mapped to its own name", () => {
    const mapped = {
      userIdTypes: ["user.id"],
      columnMapping: { userIdColumns: { "user.id": "user.id" } },
    };
    expect(getFeatureUsageIdentifierJsonField(mapped, "user.id")).toBeNull();
    expect(getFeatureUsageJsonFieldError(mapped)).toBeNull();
  });

  it("is a JSON field when mapped to one", () => {
    expect(
      getFeatureUsageIdentifierJsonField(
        { columnMapping: { userIdColumns: { user_id: "attributes.id" } } },
        "user_id",
      ),
    ).toEqual({ root: "attributes", field: "id" });
  });
});
