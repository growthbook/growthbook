import { ColumnInterface } from "shared/types/fact-table";
import { ManagedWarehouseOutOfMemoryError } from "shared/util";
import { DataSourceInterface } from "shared/types/datasource";
import { TestQueryResult } from "shared/types/integrations";
import {
  runColumnsTopValueCountsQuery,
  refreshColumnTopValues,
  runColumnDetectionQuery,
  selectColumnsForTopValues,
} from "back-end/src/services/factTableColumns";
import { getSourceIntegrationObject } from "back-end/src/services/datasource";
import { SourceIntegrationInterface } from "back-end/src/types/Integration";
import { ReqContext } from "back-end/types/request";

jest.mock("back-end/src/services/datasource", () => ({
  getSourceIntegrationObject: jest.fn(),
}));
jest.mock("back-end/src/util/logger", () => ({
  logger: { error: jest.fn(), info: jest.fn() },
}));

const getSourceIntegrationObjectMock =
  getSourceIntegrationObject as jest.MockedFunction<
    typeof getSourceIntegrationObject
  >;

function makeCol(
  column: string,
  overrides: Partial<ColumnInterface> = {},
): ColumnInterface {
  return {
    column,
    datatype: "string",
    deleted: false,
    name: column,
    description: "",
    numberFormat: "",
    dateCreated: new Date(),
    dateUpdated: new Date(),
    ...overrides,
  };
}

async function refreshColumns({
  column,
  result,
  loadColumns,
  managedWarehouse = false,
}: {
  column: ColumnInterface;
  result: TestQueryResult;
  loadColumns?: () => Promise<ColumnInterface[]>;
  managedWarehouse?: boolean;
}): Promise<ColumnInterface[]> {
  // @ts-expect-error - this test only needs the query methods
  const integration: SourceIntegrationInterface = {
    getTestQuery: jest.fn().mockReturnValue("SELECT * FROM fact_table"),
    runTestQuery: jest.fn().mockResolvedValue(result),
  };
  getSourceIntegrationObjectMock.mockReturnValue(integration);

  // @ts-expect-error - this test only needs permissions and organization settings
  const context: ReqContext = {
    permissions: { canRunFactQueries: () => true },
    org: {},
  };
  // @ts-expect-error - this test only reads the datasource type
  const datasource: DataSourceInterface = managedWarehouse
    ? { type: "growthbook_clickhouse" }
    : {};

  return runColumnDetectionQuery(
    context,
    datasource,
    {
      id: managedWarehouse ? "ch_events" : "ftb_1",
      sql: "SELECT * FROM fact_table",
      eventName: "",
      columns: [column],
      userIdTypes: [],
    },
    loadColumns,
  );
}

describe("selectColumnsForTopValues", () => {
  it("adds safe string JSON fields by path after plain columns", () => {
    const result = selectColumnsForTopValues({
      columns: [
        makeCol("props", {
          datatype: "json",
          jsonFields: {
            "address.city": { datatype: "string" },
            "o'brien": { datatype: "string" },
            count: { datatype: "number" },
          },
        }),
        makeCol("virtual_props", {
          datatype: "json",
          isVirtual: true,
          jsonFields: { plan: { datatype: "string" } },
        }),
        makeCol("country"),
      ],
      userIdTypes: [],
    });
    expect(result.map((c) => [c.column, c.datatype])).toEqual([
      ["country", "string"],
      ["props.address.city", "string"],
    ]);
  });

  it("skips columns that turn top values off, even opted-in ones", () => {
    const result = selectColumnsForTopValues({
      columns: [
        makeCol("event_uuid", { disableTopValues: true }),
        makeCol("event_name", {
          alwaysInlineFilter: true,
          disableTopValues: true,
        }),
        makeCol("props", {
          datatype: "json",
          disableTopValues: true,
          jsonFields: { plan: { datatype: "string" } },
        }),
        makeCol("country"),
      ],
      userIdTypes: [],
    });
    expect(result.map((c) => c.column)).toEqual(["country"]);
  });

  it("selects all eligible string columns when under the cap", () => {
    const columns = [
      makeCol("country"),
      makeCol("browser"),
      makeCol("plan_type"),
    ];
    const result = selectColumnsForTopValues({
      columns,
      userIdTypes: [],
    });
    expect(result.map((c) => c.column)).toEqual([
      "country",
      "browser",
      "plan_type",
    ]);
  });

  it("excludes user-id type columns", () => {
    const columns = [
      makeCol("user_id"),
      makeCol("device_id"),
      makeCol("country"),
    ];
    const result = selectColumnsForTopValues({
      columns,
      userIdTypes: ["user_id", "device_id"],
    });
    expect(result.map((c) => c.column)).toEqual(["country"]);
  });

  it("excludes non-string columns", () => {
    const columns = [
      makeCol("country"),
      makeCol("revenue", { datatype: "number" }),
      makeCol("created_at", { datatype: "date" }),
      makeCol("is_active", { datatype: "boolean" }),
      makeCol("payload", { datatype: "json" }),
    ];
    const result = selectColumnsForTopValues({
      columns,
      userIdTypes: [],
    });
    expect(result.map((c) => c.column)).toEqual(["country"]);
  });

  it("excludes deleted columns", () => {
    const columns = [
      makeCol("country"),
      makeCol("old_col", { deleted: true }),
      makeCol("browser"),
    ];
    const result = selectColumnsForTopValues({
      columns,
      userIdTypes: [],
    });
    expect(result.map((c) => c.column)).toEqual(["country", "browser"]);
  });

  it("caps total columns at maxColumns", () => {
    const columns = Array.from({ length: 60 }, (_, i) => makeCol(`col_${i}`));
    const result = selectColumnsForTopValues({
      columns,
      userIdTypes: [],
      maxColumns: 50,
    });
    expect(result).toHaveLength(50);
    expect(result[0].column).toBe("col_0");
    expect(result[49].column).toBe("col_49");
  });

  it("always includes alwaysInlineFilter and isAutoSliceColumn; fills remaining slots with new columns up to the total cap", () => {
    const columns: ColumnInterface[] = [];
    // A bunch of plain columns
    for (let i = 0; i < 60; i++) {
      columns.push(makeCol(`plain_${i}`));
    }
    // Always-captured columns
    columns.push(makeCol("always_1", { alwaysInlineFilter: true }));
    columns.push(makeCol("auto_slice_1", { isAutoSliceColumn: true }));

    const result = selectColumnsForTopValues({
      columns,
      userIdTypes: [],
      maxColumns: 50,
    });

    const columnNames = result.map((c) => c.column);

    // Total cap is 50: 2 always-captured + 48 new = 50 total
    expect(result).toHaveLength(50);
    expect(columnNames).toContain("always_1");
    expect(columnNames).toContain("auto_slice_1");
    expect(columnNames).toContain("plain_0");
    expect(columnNames).toContain("plain_47");
    expect(columnNames).not.toContain("plain_48");
    expect(columnNames).not.toContain("plain_59");
  });

  it("still includes all always-captured columns even if they exceed the total cap", () => {
    const columns: ColumnInterface[] = [];
    // More always-captured columns than the cap
    for (let i = 0; i < 55; i++) {
      columns.push(makeCol(`always_${i}`, { alwaysInlineFilter: true }));
    }
    columns.push(makeCol("plain_1"));

    const result = selectColumnsForTopValues({
      columns,
      userIdTypes: [],
      maxColumns: 50,
    });

    const columnNames = result.map((c) => c.column);
    // All 55 always-captured included; no room for plain
    expect(result).toHaveLength(55);
    expect(columnNames).not.toContain("plain_1");
  });

  it("excludes user-id type columns even when marked alwaysInlineFilter", () => {
    const columns = [
      makeCol("user_id", { alwaysInlineFilter: true }),
      makeCol("country"),
    ];
    const result = selectColumnsForTopValues({
      columns,
      userIdTypes: ["user_id"],
    });
    expect(result.map((c) => c.column)).toEqual(["country"]);
  });
});

describe("runColumnsTopValueCountsQuery", () => {
  // @ts-expect-error - this test only needs permissions and organization settings
  const context: ReqContext = {
    permissions: { canRunFactQueries: () => true },
    org: {},
  };
  // @ts-expect-error - this test only needs a datasource type
  const datasource: DataSourceInterface = { type: "clickhouse" };
  const factTable = {
    id: "ftb_1",
    sql: "SELECT * FROM fact_table",
    eventName: "",
    columns: [],
  };

  // A warehouse that returns these rows; the result lists the columns each
  // query asked for
  function stubWarehouse(
    rows: Record<string, unknown>[] = [],
    columnNamesAreCaseSensitive = false,
  ) {
    const getColumnsTopValuesQuery = jest
      .fn()
      .mockReturnValue("SELECT top_values");
    const runColumnsTopValuesQuery = jest.fn().mockResolvedValue({ rows });
    // @ts-expect-error - this test only needs the top-values query methods
    const integration: SourceIntegrationInterface = {
      getColumnsTopValuesQuery,
      runColumnsTopValuesQuery,
      columnNamesAreCaseSensitive,
    };
    getSourceIntegrationObjectMock.mockReturnValue(integration);
    return {
      runColumnsTopValuesQuery,
      lookbackDays: () =>
        getColumnsTopValuesQuery.mock.calls.map(([args]) => args.lookbackDays),
      queriedColumns: () =>
        getColumnsTopValuesQuery.mock.calls.map(([args]) =>
          args.columns.map((c: ColumnInterface) => c.column),
        ),
    };
  }

  beforeEach(() => {
    jest.clearAllMocks();
  });

  it("groups the returned counts by column", async () => {
    const { runColumnsTopValuesQuery } = stubWarehouse([
      { column: "country", value: "US", count: 3 },
    ]);

    const result = await runColumnsTopValueCountsQuery(
      context,
      datasource,
      factTable,
      [makeCol("country")],
    );

    expect(runColumnsTopValuesQuery).toHaveBeenCalledWith(
      "SELECT top_values",
      "ftb_1",
    );
    expect(result).toEqual({ country: [{ value: "US", count: 3 }] });
  });
  it.each([
    { type: "growthbook_clickhouse", setting: undefined, expected: 7 },
    { type: "growthbook_clickhouse", setting: 30, expected: 7 },
    { type: "growthbook_clickhouse", setting: 3, expected: 3 },
    { type: "clickhouse", setting: 30, expected: 30 },
  ])(
    "scans $expected days on $type when the setting is $setting",
    async ({ type, setting, expected }) => {
      const { lookbackDays } = stubWarehouse();

      await runColumnsTopValueCountsQuery(
        {
          ...context,
          org: { settings: { topValuesLookbackValue: setting } },
        } as ReqContext,
        { type } as DataSourceInterface,
        factTable,
        [makeCol("country")],
      );

      expect(lookbackDays()).toEqual([expected]);
    },
  );
  it("never queries a column that turns top values off", async () => {
    const { queriedColumns } = stubWarehouse();
    const ip = makeCol("ip", { disableTopValues: true });

    await runColumnsTopValueCountsQuery(context, datasource, factTable, [
      ip,
      makeCol("country"),
    ]);
    await runColumnsTopValueCountsQuery(context, datasource, factTable, [ip]);

    expect(queriedColumns()).toEqual([["country"]]);
  });
  it("uses the fact table's saved setting when a caller's column omits it", async () => {
    const { queriedColumns } = stubWarehouse();

    await runColumnsTopValueCountsQuery(
      context,
      datasource,
      {
        ...factTable,
        columns: [
          makeCol("ip", { disableTopValues: true }),
          makeCol("attributes", {
            datatype: "json",
            disableTopValues: true,
            jsonFields: { plan: { datatype: "string" } },
          }),
          makeCol("country"),
        ],
      },
      // Built fresh by the caller, as the AI agent does
      [makeCol("ip"), makeCol("attributes.plan"), makeCol("country")],
    );

    expect(queriedColumns()).toEqual([["country"]]);
  });
  it("skips a managed warehouse column whose preset turns top values off until a setting is saved", async () => {
    const { queriedColumns } = stubWarehouse();
    // @ts-expect-error - this test only needs a datasource type
    const managed: DataSourceInterface = { type: "growthbook_clickhouse" };
    const events = { ...factTable, id: "ch_events" };

    await runColumnsTopValueCountsQuery(
      context,
      managed,
      { ...events, columns: [makeCol("ip"), makeCol("country")] },
      [makeCol("ip"), makeCol("country")],
    );
    await runColumnsTopValueCountsQuery(
      context,
      managed,
      { ...events, columns: [makeCol("ip", { disableTopValues: false })] },
      [makeCol("ip", { disableTopValues: false })],
    );

    expect(queriedColumns()).toEqual([["country"], ["ip"]]);
  });
  it("keeps a column whose name differs only in case on a case-sensitive warehouse", async () => {
    const { queriedColumns } = stubWarehouse([], true);

    await runColumnsTopValueCountsQuery(
      context,
      datasource,
      {
        ...factTable,
        columns: [
          makeCol("Country", { disableTopValues: true }),
          makeCol("country"),
        ],
      },
      [makeCol("country")],
    );

    expect(queriedColumns()).toEqual([["country"]]);
  });
});

describe("refreshColumnTopValues", () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it("reports only columns from successful chunks", async () => {
    const columns = Array.from({ length: 26 }, (_, index) =>
      makeCol(`col_${index}`, {
        topValues: [`stale_${index}`],
      }),
    );
    const runColumnsTopValuesQuery = jest
      .fn()
      .mockResolvedValueOnce({
        rows: [{ column: "col_0", value: "fresh", count: 3 }],
      })
      .mockRejectedValueOnce(new Error("query failed"));
    // @ts-expect-error - this test only needs the top-values query methods
    const integration: SourceIntegrationInterface = {
      getColumnsTopValuesQuery: jest.fn().mockReturnValue("SELECT top_values"),
      runColumnsTopValuesQuery,
    };
    getSourceIntegrationObjectMock.mockReturnValue(integration);
    // @ts-expect-error - this test only needs permissions and organization settings
    const context: ReqContext = {
      permissions: { canRunFactQueries: () => true },
      org: {},
    };
    // @ts-expect-error - this test only needs a datasource type
    const datasource: DataSourceInterface = { type: "bigquery" };

    const updates = await refreshColumnTopValues(
      context,
      datasource,
      {
        id: "ftb_1",
        sql: "SELECT * FROM fact_table",
        eventName: "",
        userIdTypes: [],
      },
      columns,
    );

    expect(updates.map((u) => u.column)).toEqual(
      columns.slice(0, 25).map((column) => column.column),
    );
    expect(updates[0].snapshot.values).toEqual([{ value: "fresh", count: 3 }]);
    expect(updates[1].snapshot.values).toEqual([]);
    // The detected columns themselves are left for the caller to update
    expect(columns[0].topValues).toEqual(["stale_0"]);
  });
});

describe("runColumnDetectionQuery", () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it("merges onto the columns loaded after the query", async () => {
    const columns = await refreshColumns({
      column: makeCol("country", { autoSlices: ["stale"] }),
      loadColumns: async () => [makeCol("country", { autoSlices: ["fresh"] })],
      result: {
        columns: [{ name: "country", dataType: "string" }],
        results: [{ country: "US" }],
        duration: 1,
      },
    });

    expect(columns.map((c) => c.autoSlices)).toEqual([["fresh"]]);
  });

  it("keeps case-distinct keys in JSON stored as a string", async () => {
    const columns = await refreshColumns({
      column: makeCol("payload", {
        datatype: "json",
        dataTypeFromWarehouse: "string",
        jsonFields: { userId: { datatype: "number" } },
      }),
      result: {
        columns: [{ name: "payload", dataType: "string" }],
        results: [{ payload: '{"userid": 2}' }],
        duration: 1,
      },
    });

    expect(columns[0].jsonFields).toEqual({
      userId: { datatype: "number" },
      userid: { datatype: "number" },
    });
  });

  it("keeps case-distinct keys in a native JSON column", async () => {
    const columns = await refreshColumns({
      column: makeCol("payload", {
        datatype: "json",
        dataTypeFromWarehouse: "json",
        jsonFields: { userId: { datatype: "number" } },
      }),
      result: {
        columns: [{ name: "payload", dataType: "json" }],
        results: [{ payload: { userid: 2 } }],
        duration: 1,
      },
    });

    expect(columns[0].jsonFields).toEqual({
      userId: { datatype: "number" },
      userid: { datatype: "number" },
    });
  });

  it("reconciles casing changes in STRUCT fields returned by warehouse schema metadata", async () => {
    const columns = await refreshColumns({
      column: makeCol("payload", {
        datatype: "json",
        dataTypeFromWarehouse: "json",
        jsonFields: { userid: { datatype: "number" } },
      }),
      result: {
        columns: [
          {
            name: "payload",
            dataType: "json",
            fields: [{ name: "userId", dataType: "number" }],
          },
        ],
        results: [{ payload: { userId: 1 } }],
        duration: 1,
      },
    });

    expect(columns[0].jsonFields).toEqual({
      userid: { datatype: "number" },
    });
  });

  it("turns top values off on managed warehouse columns that preset it", async () => {
    const result: TestQueryResult = {
      columns: [{ name: "ip", dataType: "string" }],
      results: [{ ip: "10.0.0.1" }],
      duration: 1,
    };
    const [preset] = await refreshColumns({
      column: makeCol("ip"),
      result,
      managedWarehouse: true,
    });
    expect(preset.disableTopValues).toBe(true);

    // A choice made in the column settings stays
    const [chosen] = await refreshColumns({
      column: makeCol("ip", { disableTopValues: false }),
      result,
      managedWarehouse: true,
    });
    expect(chosen.disableTopValues).toBe(false);

    const [other] = await refreshColumns({ column: makeCol("ip"), result });
    expect(other.disableTopValues).toBeUndefined();
  });

  it("samples every event only for the managed warehouse events table", async () => {
    const result = { columns: [], results: [], duration: 1 };
    const sampleParams = async (managedWarehouse: boolean) => {
      await refreshColumns({
        column: makeCol("country"),
        result,
        managedWarehouse,
      });
      const integration = getSourceIntegrationObjectMock.mock.results.at(-1);
      return integration?.value.getTestQuery.mock.calls[0][0];
    };

    // 5 rows for each of 200 events, so the outer limit drops none of them
    expect(await sampleParams(true)).toMatchObject({
      query: expect.stringContaining("LIMIT 5 BY event_name"),
      limit: 1000,
    });
    expect(await sampleParams(false)).toMatchObject({
      query: "SELECT * FROM fact_table",
      limit: 200,
    });
  });

  it("backfills a missing warehouse datatype from query metadata", async () => {
    const columns = await refreshColumns({
      column: makeCol("payload", {
        datatype: "json",
      }),
      result: {
        columns: [{ name: "payload", dataType: "string" }],
        results: [{ payload: '{"id": 1}' }],
        duration: 1,
      },
    });

    expect(columns[0]).toMatchObject({
      datatype: "json",
      dataTypeFromWarehouse: "string",
    });
  });

  it("keeps the last warehouse datatype when the query response has no metadata", async () => {
    const columns = await refreshColumns({
      column: makeCol("payload", {
        datatype: "json",
        dataTypeFromWarehouse: "string",
      }),
      result: {
        results: [{ payload: '{"id": 1}' }],
        duration: 1,
      },
    });

    expect(columns[0].dataTypeFromWarehouse).toBe("string");
  });

  it("marks a missing column deleted without clearing its warehouse datatype", async () => {
    const columns = await refreshColumns({
      column: makeCol("payload", {
        dataTypeFromWarehouse: "string",
      }),
      result: {
        results: [],
        duration: 1,
      },
    });

    expect(columns[0]).toMatchObject({
      deleted: true,
      dataTypeFromWarehouse: "string",
    });
  });

  it("does not mutate the input columns", async () => {
    const column = makeCol("missing");
    const originalDateUpdated = column.dateUpdated;

    await refreshColumns({
      column,
      result: {
        results: [],
        duration: 1,
      },
    });

    expect(column.deleted).toBe(false);
    expect(column.dateUpdated).toBe(originalDateUpdated);
  });

  it.each([
    { type: "growthbook_clickhouse", rowsWithinDays: 3, expected: [3] },
    { type: "growthbook_clickhouse", rowsWithinDays: 30, expected: [3, 30] },
    { type: "bigquery", rowsWithinDays: 30, expected: [30] },
  ])(
    "looks back $expected days on $type when rows start within $rowsWithinDays days",
    async ({ type, rowsWithinDays, expected }) => {
      const getTestQuery = jest.fn(({ testDays }) => String(testDays));
      // @ts-expect-error - this test only needs the query methods
      const integration: SourceIntegrationInterface = {
        getTestQuery,
        runTestQuery: jest.fn(async (sql) => ({
          columns: [{ name: "country", dataType: "string" as const }],
          results: Number(sql) >= rowsWithinDays ? [{ country: "US" }] : [],
          duration: 1,
        })),
      };
      getSourceIntegrationObjectMock.mockReturnValue(integration);
      // @ts-expect-error - this test only needs permissions and organization settings
      const context: ReqContext = {
        permissions: { canRunFactQueries: () => true },
        org: {},
      };

      await runColumnDetectionQuery(context, { type } as DataSourceInterface, {
        id: "ftb_1",
        sql: "SELECT * FROM fact_table",
        eventName: "",
        columns: [],
        userIdTypes: [],
      });

      expect(getTestQuery.mock.calls.map(([p]) => p.testDays)).toEqual(
        expected,
      );
    },
  );

  it.each([
    { failsAt: 30, error: new ManagedWarehouseOutOfMemoryError(), kept: true },
    { failsAt: 30, error: new Error("connection lost"), kept: false },
    { failsAt: 3, error: new ManagedWarehouseOutOfMemoryError(), kept: false },
  ])(
    "keeps the columns: $kept when the $failsAt-day query fails with $error.message",
    async ({ failsAt, error, kept }) => {
      // @ts-expect-error - this test only needs the query methods
      const integration: SourceIntegrationInterface = {
        getTestQuery: jest.fn(({ testDays }) => String(testDays)),
        runTestQuery: jest.fn(async (sql) => {
          if (Number(sql) === failsAt) throw error;
          return {
            columns: [{ name: "country", dataType: "string" as const }],
            results: [],
            duration: 1,
          };
        }),
      };
      getSourceIntegrationObjectMock.mockReturnValue(integration);
      // @ts-expect-error - this test only needs permissions and organization settings
      const context: ReqContext = {
        permissions: { canRunFactQueries: () => true },
        org: {},
      };

      const detection = runColumnDetectionQuery(
        context,
        { type: "growthbook_clickhouse" } as DataSourceInterface,
        {
          id: "ftb_1",
          sql: "SELECT * FROM fact_table",
          eventName: "",
          columns: [],
          userIdTypes: [],
        },
      ).then((columns) => columns.map((c) => c.column));

      if (kept) {
        await expect(detection).resolves.toEqual(["country"]);
      } else {
        await expect(detection).rejects.toBe(error);
      }
    },
  );
});
