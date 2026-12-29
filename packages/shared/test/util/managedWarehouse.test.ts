import { SDKAttributeSchema } from "../../types/organization";
import {
  GrowthbookClickhouseSettings,
  MaterializedColumn,
} from "../../types/datasource";
import {
  buildManagedWarehouseAttributeAliasClause,
  buildManagedWarehouseEventsFactTableSql,
  buildManagedWarehouseExposureQueries,
  getDataSourceUserIdTypesForAttribute,
  getManagedWarehouseAttributesJsonFields,
  getManagedWarehouseCustomIdentifiers,
  getManagedWarehouseEventsFactTableColumns,
  getManagedWarehouseExposureQueryIdForAttribute,
  getManagedWarehouseIdentifierForAttribute,
  getManagedWarehouseTypedAttributeColumns,
  getManagedWarehouseBuiltinIdentifiers,
  getManagedWarehouseUnmappedBuiltinIdentifiers,
  getManagedWarehouseUserIdTypes,
  getManagedWarehouseUserIdTypeSettings,
  isManagedWarehouse,
  withManagedWarehouseColumnPresets,
  isManagedWarehouseNoEventsGuidanceMessage,
  isManagedWarehouseOutOfMemoryQueryError,
  isManagedWarehousePendingQueryError,
  keepSavedDimensionSettings,
  MANAGED_WAREHOUSE_DEFAULT_DIMENSIONS,
  ManagedWarehouseOutOfMemoryError,
  MANAGED_WAREHOUSE_NO_EVENTS_MESSAGE,
  MANAGED_WAREHOUSE_PENDING_ERROR_CODE,
  MANAGED_WAREHOUSE_SENDING_EVENTS_DOC_URL,
} from "../../src/util/managedWarehouse";

describe("isManagedWarehouseOutOfMemoryQueryError", () => {
  it.each([
    [new ManagedWarehouseOutOfMemoryError().message, true],
    ["managed_warehouse_out_of_memory", true],
    ["Syntax error", false],
  ])("for %s returns %s", (message, expected) => {
    expect(isManagedWarehouseOutOfMemoryQueryError(message)).toBe(expected);
  });
});

describe("withManagedWarehouseColumnPresets", () => {
  const columns = [
    { column: "ip" },
    { column: "event_uuid", disableTopValues: false },
    { column: "url_path" },
  ];

  it("turns top values off on preset columns of the managed events fact table that never saved the setting", () => {
    expect(
      withManagedWarehouseColumnPresets(
        "growthbook_clickhouse",
        "ch_events",
        columns,
      ),
    ).toEqual([
      { column: "ip", disableTopValues: true },
      { column: "event_uuid", disableTopValues: false },
      { column: "url_path" },
    ]);
  });

  it("leaves other fact tables' columns alone", () => {
    expect(
      withManagedWarehouseColumnPresets("clickhouse", "ch_events", columns),
    ).toEqual(columns);
    expect(
      withManagedWarehouseColumnPresets(
        "growthbook_clickhouse",
        "ftb_other",
        columns,
      ),
    ).toEqual(columns);
  });
});

describe("isManagedWarehouse", () => {
  it("is true only for the growthbook_clickhouse datasource type", () => {
    expect(isManagedWarehouse({ type: "growthbook_clickhouse" })).toBe(true);
  });

  it("is false for self-hosted ClickHouse and other warehouses", () => {
    expect(isManagedWarehouse({ type: "clickhouse" })).toBe(false);
    expect(isManagedWarehouse({ type: "bigquery" })).toBe(false);
    expect(isManagedWarehouse({ type: "snowflake" })).toBe(false);
  });
});

describe("isManagedWarehousePendingQueryError", () => {
  it("matches the bare error code", () => {
    expect(
      isManagedWarehousePendingQueryError(MANAGED_WAREHOUSE_PENDING_ERROR_CODE),
    ).toBe(true);
  });

  it("matches when the code is appended (e.g. QueryRunner analysis prefix)", () => {
    expect(
      isManagedWarehousePendingQueryError(
        `Error running analysis: ${MANAGED_WAREHOUSE_PENDING_ERROR_CODE}`,
      ),
    ).toBe(true);
  });

  it("returns false for empty and unrelated messages", () => {
    expect(isManagedWarehousePendingQueryError("")).toBe(false);
    expect(isManagedWarehousePendingQueryError(undefined)).toBe(false);
    expect(isManagedWarehousePendingQueryError(null)).toBe(false);
    expect(isManagedWarehousePendingQueryError("Connection refused")).toBe(
      false,
    );
  });
});

describe("isManagedWarehouseNoEventsGuidanceMessage", () => {
  it("matches pending code and legacy long copy", () => {
    expect(
      isManagedWarehouseNoEventsGuidanceMessage(
        MANAGED_WAREHOUSE_PENDING_ERROR_CODE,
      ),
    ).toBe(true);
    expect(
      isManagedWarehouseNoEventsGuidanceMessage(
        `${MANAGED_WAREHOUSE_NO_EVENTS_MESSAGE} Read our full docs (${MANAGED_WAREHOUSE_SENDING_EVENTS_DOC_URL}) with instructions.`,
      ),
    ).toBe(true);
  });

  it("returns false for unrelated errors", () => {
    expect(isManagedWarehouseNoEventsGuidanceMessage("")).toBe(false);
    expect(isManagedWarehouseNoEventsGuidanceMessage(undefined)).toBe(false);
    expect(isManagedWarehouseNoEventsGuidanceMessage("No tables found.")).toBe(
      false,
    );
  });
});

// The default org attribute schema: a single `id` identifier (folds into the
// built-in device_id column) plus non-identifier attributes.
const defaultSchema: SDKAttributeSchema = [
  { property: "id", datatype: "string", hashAttribute: true },
  { property: "url", datatype: "string" },
  { property: "browser", datatype: "enum", enum: "chrome,safari" },
];

// Non-identifier dimensions preserved from a legacy migration.
const migratedDims: MaterializedColumn[] = [
  {
    columnName: "plan",
    sourceField: "plan",
    datatype: "string",
    type: "dimension",
  },
  {
    columnName: "revenue",
    sourceField: "revenue",
    datatype: "number",
    type: "dimension",
  },
];

describe("getManagedWarehouseCustomIdentifiers", () => {
  it("returns no custom identifiers for the default schema (id folds into device_id)", () => {
    expect(getManagedWarehouseCustomIdentifiers(defaultSchema)).toEqual([]);
    expect(getManagedWarehouseCustomIdentifiers(undefined)).toEqual([]);
  });

  it("includes custom hashAttributes that live in context_json (sorted)", () => {
    const schema: SDKAttributeSchema = [
      { property: "id", datatype: "string", hashAttribute: true },
      { property: "company_id", datatype: "string", hashAttribute: true },
      { property: "account", datatype: "number", hashAttribute: true },
    ];
    expect(getManagedWarehouseCustomIdentifiers(schema)).toEqual([
      "account",
      "company_id",
    ]);
  });

  it("excludes hashAttributes that collide with a real SELECT * column", () => {
    const schema: SDKAttributeSchema = [
      // These would clash with ingestor/standard columns -> duplicate column in SELECT *
      { property: "geo_country", datatype: "string", hashAttribute: true },
      { property: "event_name", datatype: "string", hashAttribute: true },
      { property: "timestamp", datatype: "string", hashAttribute: true },
      { property: "company_id", datatype: "string", hashAttribute: true },
    ];
    expect(getManagedWarehouseCustomIdentifiers(schema)).toEqual([
      "company_id",
    ]);
  });

  it("excludes array-typed hashAttributes (can't be scalar join keys)", () => {
    const schema: SDKAttributeSchema = [
      { property: "team_ids", datatype: "string[]", hashAttribute: true },
      { property: "scores", datatype: "number[]", hashAttribute: true },
      { property: "company_id", datatype: "string", hashAttribute: true },
    ];
    expect(getManagedWarehouseCustomIdentifiers(schema)).toEqual([
      "company_id",
    ]);
  });

  it("excludes reserved top-level keys, archived, and non-identifier attributes", () => {
    const schema: SDKAttributeSchema = [
      { property: "user_id", datatype: "string", hashAttribute: true },
      { property: "device_id", datatype: "string", hashAttribute: true },
      { property: "utmSource", datatype: "string", hashAttribute: true },
      {
        property: "archived_id",
        datatype: "string",
        hashAttribute: true,
        archived: true,
      },
      { property: "not_an_id", datatype: "string" },
    ];
    expect(getManagedWarehouseCustomIdentifiers(schema)).toEqual([]);
  });

  it("de-dupes repeated properties", () => {
    const schema: SDKAttributeSchema = [
      { property: "company_id", datatype: "string", hashAttribute: true },
      { property: "company_id", datatype: "string", hashAttribute: true },
    ];
    expect(getManagedWarehouseCustomIdentifiers(schema)).toEqual([
      "company_id",
    ]);
  });

  it("merges extraIdentifiers (preserved legacy ids), de-duped and sorted", () => {
    const schema: SDKAttributeSchema = [
      { property: "account", datatype: "string", hashAttribute: true },
    ];
    // company_id is a preserved legacy identifier (not a hashAttribute); account
    // is also passed as extra but already comes from the schema -> de-duped.
    expect(
      getManagedWarehouseCustomIdentifiers(schema, ["company_id", "account"]),
    ).toEqual(["account", "company_id"]);
  });

  it("applies the same exclusions to extraIdentifiers (reserved-collision)", () => {
    expect(
      getManagedWarehouseCustomIdentifiers(undefined, [
        "geo_country", // collides with a real SELECT * column
        "company_id",
      ]),
    ).toEqual(["company_id"]);
  });

  it("extraIdentifiers flow through to userIdTypes", () => {
    expect(getManagedWarehouseUserIdTypes(undefined, ["company_id"])).toEqual([
      "user_id",
      "device_id",
      "company_id",
    ]);
  });
});

describe("getManagedWarehouseUserIdTypes", () => {
  it("always includes the built-in identity columns", () => {
    expect(getManagedWarehouseUserIdTypes(defaultSchema)).toEqual([
      "user_id",
      "device_id",
    ]);
  });

  it("appends custom identifiers", () => {
    const schema: SDKAttributeSchema = [
      { property: "company_id", datatype: "string", hashAttribute: true },
    ];
    expect(getManagedWarehouseUserIdTypes(schema)).toEqual([
      "user_id",
      "device_id",
      "company_id",
    ]);
  });

  describe("schema-derived identifiers (identifiersFromAttributes)", () => {
    const hash = (property: string): SDKAttributeSchema[number] => ({
      property,
      datatype: "string",
      hashAttribute: true,
    });
    const derive = (
      schema: SDKAttributeSchema,
      migratedIdentifiers?: string[],
    ) =>
      getManagedWarehouseUserIdTypes(
        schema,
        [],
        getManagedWarehouseBuiltinIdentifiers(
          { identifiersFromAttributes: true, migratedIdentifiers },
          schema,
        ),
      );

    it("lists built-ins only when a hash attribute folds into them", () => {
      expect(derive([hash("device_id")])).toEqual(["device_id"]);
      expect(derive([hash("anonymous_id"), hash("user_id")])).toEqual([
        "user_id",
        "device_id",
      ]);
      expect(derive([hash("company_id")])).toEqual(["company_id"]);
      expect(derive([{ ...hash("user_id"), archived: true }])).toEqual([
        "device_id",
      ]);
    });

    it("makes id its own identifier", () => {
      expect(derive([hash("id")])).toEqual(["id"]);
      expect(derive([hash("id"), hash("device_id")])).toEqual([
        "device_id",
        "id",
      ]);
      expect(
        getManagedWarehouseIdentifierForAttribute({
          settings: { userIdTypes: [{ userIdType: "id", description: "" }] },
          attribute: "id",
        }),
      ).toBe("id");
      // A warehouse that doesn't list `id` (no such attribute) folds it instead
      expect(
        getManagedWarehouseIdentifierForAttribute({
          settings: {
            identifiersFromAttributes: true,
            userIdTypes: [{ userIdType: "device_id", description: "" }],
          },
          attribute: "id",
        }),
      ).toBe("device_id");
    });

    it("keeps preserved built-ins after the derived identifiers", () => {
      expect(derive([hash("id")], ["user_id", "device_id", "old"])).toEqual([
        "id",
        "user_id",
        "device_id",
      ]);
    });

    it("aliases id from the attribute, falling back to the device_id column", () => {
      const schema = [hash("id")];
      const builtins = getManagedWarehouseBuiltinIdentifiers(
        { identifiersFromAttributes: true },
        schema,
      );
      const idAlias =
        "coalesce(nullIf(attributes.id::Nullable(String), ''), nullIf(device_id, '')) AS id";
      expect(
        buildManagedWarehouseEventsFactTableSql(schema, [], [], builtins),
      ).toContain(idAlias);
      const queries = buildManagedWarehouseExposureQueries(
        schema,
        [],
        [],
        builtins,
      );
      expect(queries.map((q) => q.id)).toEqual(["id"]);
      expect(queries[0].query).toContain(idAlias);
      expect(
        getManagedWarehouseEventsFactTableColumns(schema, [], [], builtins).map(
          (c) => c.column,
        ),
      ).toContain("id");
      // Settings-only path (Product Analytics) emits the same alias
      expect(
        buildManagedWarehouseAttributeAliasClause({
          useJsonColumns: true,
          identifiersFromAttributes: true,
          userIdTypes: [{ userIdType: "id", description: "" }],
        }),
      ).toContain(idAlias);
    });

    it("leaves older warehouses on both built-ins", () => {
      expect(
        getManagedWarehouseBuiltinIdentifiers({}, [hash("device_id")]),
      ).toEqual(["user_id", "device_id"]);
      expect(
        buildManagedWarehouseEventsFactTableSql([hash("id")]),
      ).not.toContain("AS id");
      expect(
        getManagedWarehouseUnmappedBuiltinIdentifiers({}, [hash("id")]),
      ).toEqual(["user_id", "device_id"]);
      expect(
        getManagedWarehouseUnmappedBuiltinIdentifiers({}, [
          hash("id"),
          hash("user_id"),
        ]),
      ).toEqual(["device_id"]);
      expect(
        getManagedWarehouseUnmappedBuiltinIdentifiers(
          { identifiersFromAttributes: true },
          [hash("id")],
        ),
      ).toEqual([]);
    });
  });

  it("shapes userIdTypes for settings", () => {
    expect(getManagedWarehouseUserIdTypeSettings(defaultSchema)).toEqual([
      { userIdType: "user_id", description: "" },
      { userIdType: "device_id", description: "" },
    ]);
  });
});

describe("buildManagedWarehouseEventsFactTableSql", () => {
  it("selects all columns with no JSON aliases for the default schema", () => {
    const sql = buildManagedWarehouseEventsFactTableSql(defaultSchema);
    expect(sql).toContain("SELECT * REPLACE (");
    expect(sql).toContain("FROM events");
    expect(sql).toContain(
      "WHERE timestamp BETWEEN '{{startDate}}' AND '{{endDate}}'",
    );
    // Only the built-in fallback REPLACE, no alias list after it.
    expect(sql).toContain(")\nFROM events");
  });

  it("falls back to the attributes JSON for the built-in identifier columns", () => {
    const sql = buildManagedWarehouseEventsFactTableSql(defaultSchema);
    expect(sql).toContain(
      "coalesce(nullIf(user_id, ''), nullIf(attributes.user_id::Nullable(String), '')) AS user_id",
    );
    expect(sql).toContain(
      "coalesce(nullIf(device_id, ''), nullIf(attributes.device_id::Nullable(String), ''), nullIf(attributes.anonymous_id::Nullable(String), ''), nullIf(attributes.id::Nullable(String), '')) AS device_id",
    );
  });

  it("aliases custom identifiers out of the attributes JSON column", () => {
    const schema: SDKAttributeSchema = [
      { property: "company_id", datatype: "string", hashAttribute: true },
    ];
    const sql = buildManagedWarehouseEventsFactTableSql(schema);
    expect(sql).toContain(
      "attributes.company_id::Nullable(String) AS company_id",
    );
  });

  it("backtick-quotes identifiers that are not safe SQL identifiers", () => {
    const schema: SDKAttributeSchema = [
      { property: "company id", datatype: "string", hashAttribute: true },
    ];
    const sql = buildManagedWarehouseEventsFactTableSql(schema);
    expect(sql).toContain(
      "attributes.`company id`::Nullable(String) AS `company id`",
    );
  });

  it("escapes backslashes so a name can't close its own quoted identifier", () => {
    const schema: SDKAttributeSchema = [
      { property: "a\\` x", datatype: "string", hashAttribute: true },
    ];
    const sql = buildManagedWarehouseEventsFactTableSql(schema);
    expect(sql).toContain("AS `a\\\\`` x`");
  });

  it("aliases preserved dimensions out of the attributes JSON column", () => {
    const sql = buildManagedWarehouseEventsFactTableSql(
      defaultSchema,
      [],
      migratedDims,
    );
    // String dimension casts to Nullable(String); numeric coerces via toFloat64OrNull.
    expect(sql).toContain("attributes.plan::Nullable(String) AS plan");
    expect(sql).toContain(
      "toFloat64OrNull(attributes.revenue::Nullable(String)) AS revenue",
    );
  });

  it("drops a migrated dimension whose name collides with a custom identifier", () => {
    const schema: SDKAttributeSchema = [
      { property: "plan", datatype: "string", hashAttribute: true },
    ];
    const sql = buildManagedWarehouseEventsFactTableSql(
      schema,
      [],
      [
        {
          columnName: "plan",
          sourceField: "plan",
          datatype: "string",
          type: "dimension",
        },
      ],
    );
    // `plan` is aliased once (as the identifier), not twice.
    expect(sql.match(/AS plan\b/g)?.length).toBe(1);
  });
});

describe("buildManagedWarehouseExposureQueries", () => {
  it("creates one exposure query per identifier reading from experiment_views", () => {
    const queries = buildManagedWarehouseExposureQueries(defaultSchema);
    expect(queries.map((q) => q.userIdType)).toEqual(["user_id", "device_id"]);
    queries.forEach((q) => {
      expect(q.query).toContain("FROM experiment_views");
      expect(q.query).toContain("experiment_id LIKE '{{ experimentId }}'");
      expect(q.dimensions).toContain("geo_country");
    });
  });

  it("includes the custom identifier alias in every generated query", () => {
    const schema: SDKAttributeSchema = [
      { property: "company_id", datatype: "string", hashAttribute: true },
    ];
    const queries = buildManagedWarehouseExposureQueries(schema);
    expect(queries.map((q) => q.userIdType)).toEqual([
      "user_id",
      "device_id",
      "company_id",
    ]);
    queries.forEach((q) => {
      expect(q.query).toContain(
        "attributes.company_id::Nullable(String) AS company_id",
      );
    });
  });

  it("aliases preserved dimensions and lists them as breakdown dimensions", () => {
    const queries = buildManagedWarehouseExposureQueries(
      defaultSchema,
      [],
      migratedDims,
    );
    queries.forEach((q) => {
      expect(q.query).toContain("attributes.plan::Nullable(String) AS plan");
      expect(q.dimensions).toContain("geo_country"); // defaults still present
      expect(q.dimensions).toContain("plan"); // preserved breakdown
      expect(q.dimensions).toContain("revenue");
    });
  });
});

describe("keepSavedDimensionSettings", () => {
  const plan = migratedDims.filter((c) => c.columnName === "plan");
  const revenue = migratedDims.filter((c) => c.columnName === "revenue");

  it("carries saved slices and metadata over by query id", () => {
    const [userId, deviceId] =
      buildManagedWarehouseExposureQueries(defaultSchema);
    const metadata = [{ dimension: "geo_country", specifiedSlices: ["US"] }];
    const stored = [
      {
        ...userId,
        dimensionSlicesId: "dimslice_1",
        dimensionMetadata: metadata,
      },
      deviceId,
      { ...userId, id: "company_id", dimensionSlicesId: "dimslice_2" },
    ];

    const result = keepSavedDimensionSettings(
      stored,
      buildManagedWarehouseExposureQueries(defaultSchema),
    );

    expect(result.map((q) => q.id)).toEqual(["user_id", "device_id"]);
    expect(result[0].dimensionSlicesId).toBe("dimslice_1");
    expect(result[0].dimensionMetadata).toEqual(metadata);
    expect(result[1].dimensionSlicesId).toBeUndefined();
    expect(result[1].dimensionMetadata).toBeUndefined();
  });

  it("keeps the saved order, drops removed columns and appends new ones", () => {
    const [stored] = buildManagedWarehouseExposureQueries(
      defaultSchema,
      [],
      revenue,
    );
    const savedOrder = [
      "revenue",
      "utm_campaign",
      "geo_country",
      ...MANAGED_WAREHOUSE_DEFAULT_DIMENSIONS.filter(
        (d) => d !== "utm_campaign" && d !== "geo_country",
      ),
    ];

    const [result] = keepSavedDimensionSettings(
      [
        {
          ...stored,
          dimensions: savedOrder,
          dimensionMetadata: [
            { dimension: "revenue", specifiedSlices: ["100"] },
            { dimension: "geo_country", specifiedSlices: ["US"] },
          ],
          postStratificationDimensions: [
            "exp:utm_campaign",
            "exp:revenue",
            "exp:geo_country",
          ],
        },
      ],
      buildManagedWarehouseExposureQueries(defaultSchema, [], plan),
    );

    expect(result.dimensions).toEqual([...savedOrder.slice(1), "plan"]);
    expect(result.dimensionMetadata).toEqual([
      { dimension: "geo_country", specifiedSlices: ["US"] },
    ]);
    expect(result.postStratificationDimensions).toEqual([
      "exp:utm_campaign",
      "exp:geo_country",
    ]);
  });
});

describe("getManagedWarehouseEventsFactTableColumns", () => {
  it("always includes the attributes/properties JSON columns and standard fields", () => {
    const columns = getManagedWarehouseEventsFactTableColumns(defaultSchema);
    const byName = Object.fromEntries(columns.map((c) => [c.column, c]));
    expect(byName["attributes"].datatype).toBe("json");
    expect(byName["properties"].datatype).toBe("json");
    expect(byName["user_id"].datatype).toBe("string");
    expect(byName["device_id"].datatype).toBe("string");
    expect(byName["event_name"].alwaysInlineFilter).toBe(true);
    expect(byName["company_id"]).toBeUndefined();
  });

  it("turns top values off for the event id and the IP address", () => {
    const columns = getManagedWarehouseEventsFactTableColumns(defaultSchema);
    expect(
      columns.filter((c) => c.disableTopValues).map((c) => c.column),
    ).toEqual(["event_uuid", "ip"]);
  });

  it("appends a string column per custom identifier", () => {
    const schema: SDKAttributeSchema = [
      { property: "company_id", datatype: "string", hashAttribute: true },
    ];
    const columns = getManagedWarehouseEventsFactTableColumns(schema);
    const company = columns.find((c) => c.column === "company_id");
    expect(company).toEqual({ column: "company_id", datatype: "string" });
  });

  it("attaches non-identifier attributes as `attributes` JSON fields", () => {
    const columns = getManagedWarehouseEventsFactTableColumns(defaultSchema);
    const attributes = columns.find((c) => c.column === "attributes");
    // `id` folds into device_id (identifier) and `url` collides with the
    // reserved top-level column, so only `browser` remains.
    expect(attributes?.jsonFields).toEqual({
      browser: { datatype: "string" },
    });
  });

  it("appends a top-level column per preserved dimension", () => {
    const schema: SDKAttributeSchema = [
      { property: "browser", datatype: "enum", enum: "chrome,safari" },
      { property: "plan", datatype: "string" },
      { property: "revenue", datatype: "number" },
    ];
    const columns = getManagedWarehouseEventsFactTableColumns(
      schema,
      [],
      migratedDims,
    );
    expect(columns.find((c) => c.column === "plan")).toEqual({
      column: "plan",
      datatype: "string",
    });
    expect(columns.find((c) => c.column === "revenue")).toEqual({
      column: "revenue",
      datatype: "number",
    });
    // A live attribute stays in `attributes` JSON fields too — the top-level alias and
    // the pseudo-field both resolve to the same data (accepted, data-driven duplication).
    const attributes = columns.find((c) => c.column === "attributes");
    expect(attributes?.jsonFields).toEqual({
      browser: { datatype: "string" },
      plan: { datatype: "string" },
      revenue: { datatype: "number" },
    });
  });
});

describe("getManagedWarehouseAttributesJsonFields", () => {
  it("maps datatypes and excludes identifiers, reserved keys, and collisions", () => {
    const schema: SDKAttributeSchema = [
      { property: "company_id", datatype: "string", hashAttribute: true },
      { property: "plan", datatype: "enum", enum: "free,pro" },
      { property: "age", datatype: "number" },
      { property: "is_admin", datatype: "boolean" },
      { property: "team_ids", datatype: "string[]" },
      { property: "user_id", datatype: "string" }, // reserved top-level key
      { property: "geo_country", datatype: "string" }, // collides with column
      { property: "archived", datatype: "string", archived: true },
    ];
    expect(getManagedWarehouseAttributesJsonFields(schema)).toEqual({
      plan: { datatype: "string" },
      age: { datatype: "number" },
      is_admin: { datatype: "boolean" },
      team_ids: { datatype: "other" },
    });
  });

  it("returns an empty object when there are no JSON attributes", () => {
    expect(getManagedWarehouseAttributesJsonFields(undefined)).toEqual({});
  });
});

describe("getManagedWarehouseTypedAttributeColumns", () => {
  it("includes every attribute stored in the attributes JSON, typed and sorted", () => {
    const schema: SDKAttributeSchema = [
      { property: "plan", datatype: "enum", enum: "free,pro" },
      { property: "company_id", datatype: "string", hashAttribute: true },
      { property: "age", datatype: "number" },
      { property: "is_admin", datatype: "boolean" },
      { property: "team_ids", datatype: "string[]" },
      // Extracted by the SDK to a top-level column; never inside `attributes`.
      { property: "user_id", datatype: "string" },
      { property: "archived", datatype: "string", archived: true },
      // Reserved column-name collisions don't matter for dotted names.
      { property: "geo_country", datatype: "string" },
    ];
    expect(getManagedWarehouseTypedAttributeColumns(schema)).toEqual([
      { property: "age", datatype: "number" },
      { property: "company_id", datatype: "string" },
      { property: "geo_country", datatype: "string" },
      { property: "is_admin", datatype: "string" },
      { property: "plan", datatype: "string" },
      { property: "team_ids", datatype: "string" },
    ]);
  });

  it("includes preserved legacy identifiers without duplicating schema entries", () => {
    const schema: SDKAttributeSchema = [
      { property: "company_id", datatype: "string", hashAttribute: true },
    ];
    expect(
      getManagedWarehouseTypedAttributeColumns(schema, [
        "legacy_id",
        "company_id",
        "user_id", // SDK-extracted; excluded
      ]),
    ).toEqual([
      { property: "company_id", datatype: "string" },
      { property: "legacy_id", datatype: "string" },
    ]);
  });

  it("forces string typing for numeric identifiers (exact-value join keys)", () => {
    const schema: SDKAttributeSchema = [
      { property: "company_id", datatype: "number", hashAttribute: true },
      // Non-identifier numbers keep their numeric typing.
      { property: "age", datatype: "number" },
      // Reserved-name collision keeps this out of the identifier set, so its
      // declared numeric type wins.
      { property: "timestamp", datatype: "number", hashAttribute: true },
    ];
    expect(getManagedWarehouseTypedAttributeColumns(schema)).toEqual([
      { property: "age", datatype: "number" },
      { property: "company_id", datatype: "string" },
      { property: "timestamp", datatype: "number" },
    ]);
  });

  it("includes preserved legacy dimensions typed like their fact-table alias", () => {
    const schema: SDKAttributeSchema = [
      { property: "plan", datatype: "string" },
    ];
    expect(
      getManagedWarehouseTypedAttributeColumns(
        schema,
        [],
        [
          { columnName: "score_col", sourceField: "score", datatype: "number" },
          { columnName: "tier_col", sourceField: "tier", datatype: "string" },
          // Schema entry wins over the migrated column's datatype.
          { columnName: "plan_col", sourceField: "plan", datatype: "number" },
          // SDK-extracted; excluded.
          { columnName: "uid_col", sourceField: "user_id", datatype: "string" },
        ],
      ),
    ).toEqual([
      { property: "plan", datatype: "string" },
      { property: "score", datatype: "number" },
      { property: "tier", datatype: "string" },
    ]);
  });

  it("returns an empty list for an empty schema", () => {
    expect(getManagedWarehouseTypedAttributeColumns(undefined)).toEqual([]);
  });
});

describe("getManagedWarehouseIdentifierForAttribute", () => {
  const jsonSchema: SDKAttributeSchema = [
    { property: "company_id", datatype: "string", hashAttribute: true },
  ];
  const jsonSettings: GrowthbookClickhouseSettings = {
    useJsonColumns: true,
    userIdTypes: getManagedWarehouseUserIdTypeSettings(jsonSchema),
    queries: { exposure: buildManagedWarehouseExposureQueries(jsonSchema) },
  };

  it("folds built-in attributes into user_id/device_id (JSON warehouse)", () => {
    const cases: Array<[string, string]> = [
      ["user_id", "user_id"],
      ["device_id", "device_id"],
      ["anonymous_id", "device_id"],
      ["id", "device_id"],
    ];
    cases.forEach(([attribute, identifier]) => {
      expect(
        getManagedWarehouseIdentifierForAttribute({
          settings: jsonSettings,
          attribute,
        }),
      ).toBe(identifier);
    });
  });

  it("uses the attribute property as the column for JSON custom identifiers", () => {
    expect(
      getManagedWarehouseIdentifierForAttribute({
        settings: jsonSettings,
        attribute: "company_id",
      }),
    ).toBe("company_id");
  });
});

describe("getDataSourceUserIdTypesForAttribute", () => {
  it("links a managed warehouse's attributes by its fixed mapping", () => {
    const schema: SDKAttributeSchema = [
      { property: "company_id", datatype: "string", hashAttribute: true },
    ];
    // Managed warehouses never store userIdType.attributes
    const datasource = {
      type: "growthbook_clickhouse" as const,
      settings: { userIdTypes: getManagedWarehouseUserIdTypeSettings(schema) },
    };
    expect(getDataSourceUserIdTypesForAttribute(datasource, "user_id")).toEqual(
      ["user_id"],
    );
    expect(
      getDataSourceUserIdTypesForAttribute(datasource, "company_id"),
    ).toEqual(["company_id"]);
  });

  it("uses the stored links on other Data Sources", () => {
    const datasource = {
      type: "postgres" as const,
      settings: {
        userIdTypes: [
          { userIdType: "user_id", attributes: [] },
          { userIdType: "account", attributes: ["company_id"] },
        ],
      },
    };
    expect(getDataSourceUserIdTypesForAttribute(datasource, "user_id")).toEqual(
      [],
    );
    expect(
      getDataSourceUserIdTypesForAttribute(datasource, "company_id"),
    ).toEqual(["account"]);
  });
});

describe("getManagedWarehouseExposureQueryIdForAttribute", () => {
  it("resolves the exposure query for a built-in attribute (JSON warehouse)", () => {
    const settings: GrowthbookClickhouseSettings = {
      useJsonColumns: true,
      queries: {
        exposure: buildManagedWarehouseExposureQueries(defaultSchema),
      },
    };
    // `id` folds into the device_id exposure query.
    expect(
      getManagedWarehouseExposureQueryIdForAttribute({
        settings,
        attribute: "id",
      }),
    ).toBe("device_id");
    expect(
      getManagedWarehouseExposureQueryIdForAttribute({
        settings,
        attribute: "user_id",
      }),
    ).toBe("user_id");
  });

  it("resolves the exposure query for a JSON custom identifier", () => {
    const schema: SDKAttributeSchema = [
      { property: "company_id", datatype: "string", hashAttribute: true },
    ];
    const settings: GrowthbookClickhouseSettings = {
      useJsonColumns: true,
      queries: { exposure: buildManagedWarehouseExposureQueries(schema) },
    };
    expect(
      getManagedWarehouseExposureQueryIdForAttribute({
        settings,
        attribute: "company_id",
      }),
    ).toBe("company_id");
  });

  it("returns an empty string when the attribute maps to no exposure query", () => {
    const settings: GrowthbookClickhouseSettings = {
      useJsonColumns: true,
      queries: {
        exposure: buildManagedWarehouseExposureQueries(defaultSchema),
      },
    };
    expect(
      getManagedWarehouseExposureQueryIdForAttribute({
        settings,
        attribute: "not_an_identifier",
      }),
    ).toBe("");
  });
});

describe("buildManagedWarehouseAttributeAliasClause", () => {
  const migratedSettings: GrowthbookClickhouseSettings = {
    useJsonColumns: true,
    userIdTypes: [
      { userIdType: "user_id", description: "" },
      { userIdType: "device_id", description: "" },
      { userIdType: "company_id", description: "" },
    ],
    migratedColumns: [
      {
        columnName: "plan",
        sourceField: "plan",
        datatype: "string",
        type: "dimension",
      },
      {
        columnName: "revenue",
        sourceField: "revenue",
        datatype: "number",
        type: "dimension",
      },
    ],
  };

  // The clause every JSON warehouse gets, even with nothing custom to alias.
  const builtinOnlyClause = buildManagedWarehouseAttributeAliasClause({
    useJsonColumns: true,
    userIdTypes: [
      { userIdType: "user_id", description: "" },
      { userIdType: "device_id", description: "" },
    ],
  } as GrowthbookClickhouseSettings);

  it("aliases custom identifiers and preserved dimensions for a migrated warehouse", () => {
    const clause = buildManagedWarehouseAttributeAliasClause(migratedSettings);
    // custom identifier (the built-ins live in the REPLACE, not the alias list)
    expect(clause).toContain(
      "attributes.company_id::Nullable(String) AS company_id",
    );
    expect(clause).toContain("REPLACE (");
    // dimensions (numeric coerces via toFloat64OrNull)
    expect(clause).toContain("attributes.plan::Nullable(String) AS plan");
    expect(clause).toContain(
      "toFloat64OrNull(attributes.revenue::Nullable(String)) AS revenue",
    );
  });

  it("emits only the built-in fallback when there are no custom identifiers or dimensions", () => {
    expect(builtinOnlyClause).toContain("REPLACE (");
    expect(builtinOnlyClause).toContain(
      "coalesce(nullIf(user_id, ''), nullIf(attributes.user_id::Nullable(String), '')) AS user_id",
    );
    // No alias list after the REPLACE.
    expect(builtinOnlyClause.trimEnd().endsWith(")")).toBe(true);
  });

  it("does not alias a dimension that collides with a custom identifier", () => {
    const clause = buildManagedWarehouseAttributeAliasClause({
      useJsonColumns: true,
      userIdTypes: [{ userIdType: "company_id", description: "" }],
      migratedColumns: [
        {
          columnName: "company_id",
          sourceField: "company_id",
          datatype: "string",
          type: "dimension",
        },
      ],
    } as GrowthbookClickhouseSettings);
    expect(clause.match(/AS company_id\b/g)?.length).toBe(1);
  });

  it("drops a preserved dimension whose name collides with a real SELECT * column", () => {
    const clause = buildManagedWarehouseAttributeAliasClause({
      useJsonColumns: true,
      userIdTypes: [{ userIdType: "user_id", description: "" }],
      migratedColumns: [
        {
          columnName: "geo_country",
          sourceField: "country",
          datatype: "string",
          type: "dimension",
        },
      ],
    } as GrowthbookClickhouseSettings);
    // geo_country is a physical column post-migration; aliasing it would duplicate it.
    expect(clause).not.toContain("geo_country");
    expect(clause).toBe(builtinOnlyClause);
  });

  it("drops a custom identifier whose name collides with a real SELECT * column", () => {
    const clause = buildManagedWarehouseAttributeAliasClause({
      useJsonColumns: true,
      userIdTypes: [{ userIdType: "url", description: "" }],
    } as GrowthbookClickhouseSettings);
    expect(clause).not.toContain("url");
    expect(clause).toBe(builtinOnlyClause);
  });

  it("matches the fact-table decoration for physical identifiers", () => {
    const schema: SDKAttributeSchema = [
      { property: "session_id", datatype: "string", hashAttribute: true },
    ];
    const clause = buildManagedWarehouseAttributeAliasClause({
      useJsonColumns: true,
      userIdTypes: getManagedWarehouseUserIdTypeSettings(schema),
    } as GrowthbookClickhouseSettings);
    expect(buildManagedWarehouseEventsFactTableSql(schema)).toBe(
      `SELECT *${clause}\nFROM events\nWHERE timestamp BETWEEN '{{startDate}}' AND '{{endDate}}'`,
    );
  });
});

describe("physical identifiers (session_id / page_id)", () => {
  const schema: SDKAttributeSchema = [
    { property: "session_id", datatype: "string", hashAttribute: true },
    { property: "page_id", datatype: "string", hashAttribute: true },
    { property: "company_id", datatype: "string", hashAttribute: true },
  ];

  it("become userIdTypes without being custom JSON identifiers", () => {
    expect(getManagedWarehouseCustomIdentifiers(schema)).toEqual([
      "company_id",
    ]);
    expect(getManagedWarehouseUserIdTypes(schema)).toEqual([
      "user_id",
      "device_id",
      "page_id",
      "session_id",
      "company_id",
    ]);
  });

  it("ignores archived and non-identifier attributes", () => {
    expect(
      getManagedWarehouseUserIdTypes([
        { property: "session_id", datatype: "string" },
        {
          property: "page_id",
          datatype: "string",
          hashAttribute: true,
          archived: true,
        },
      ]),
    ).toEqual(["user_id", "device_id"]);
  });

  it("reads the physical column (empty -> NULL) instead of aliasing from JSON", () => {
    const sql = buildManagedWarehouseEventsFactTableSql(schema);
    expect(sql).toContain("nullIf(page_id, '') AS page_id");
    expect(sql).toContain("nullIf(session_id, '') AS session_id");
    expect(sql).not.toContain("attributes.session_id");
    expect(sql.match(/AS session_id\b/g)?.length).toBe(1);
  });

  it("gets an exposure query each", () => {
    const queries = buildManagedWarehouseExposureQueries(schema);
    expect(queries.map((q) => q.userIdType)).toContain("session_id");
    queries.forEach((q) => {
      expect(q.query).toContain("nullIf(session_id, '') AS session_id");
    });
  });

  it("is listed as a fact-table column", () => {
    const columns = getManagedWarehouseEventsFactTableColumns(schema).map(
      (c) => c.column,
    );
    expect(columns).toContain("session_id");
    expect(columns).toContain("page_id");
  });

  it("resolves the exposure query for the session_id attribute", () => {
    const settings = {
      useJsonColumns: true,
      queries: { exposure: buildManagedWarehouseExposureQueries(schema) },
    } as GrowthbookClickhouseSettings;
    expect(
      getManagedWarehouseExposureQueryIdForAttribute({
        settings,
        attribute: "session_id",
      }),
    ).toBe("session_id");
  });
});
