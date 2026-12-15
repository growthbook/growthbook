import { DataSourceInterface } from "shared/types/datasource";
import {
  runFreeFormQuery,
  testQueryValidity,
} from "back-end/src/services/datasource";
import BigQuery from "back-end/src/integrations/BigQuery";
import { SourceIntegrationInterface } from "back-end/src/types/Integration";
import { ReqContext } from "back-end/types/request";

// @ts-expect-error - we are not testing all the properties of the integration
const mockDataSourceIntegration: SourceIntegrationInterface = {
  getTestValidityQuery: jest.fn(),
  runTestQuery: jest.fn(),
};

// Mock integration whose test queries report the output columns
// @ts-expect-error - we are not testing all the properties of the integration
const mockSchemaIntegration: SourceIntegrationInterface = {
  getTestValidityQuery: jest.fn(),
  runTestQuery: jest.fn(),
};

describe("testQueryValidity", () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it("should return undefined if integration does not support test queries", async () => {
    const query = {
      id: "user_id",
      name: "Logged in Users",
      userIdType: "user_id",
      userIdTypes: ["user_id"],
      dimensions: ["country"],
      hasNameCol: true,
      query: "SELECT * FROM experiments",
    };

    // @ts-expect-error - we are testing the case where integration does not support test queries
    const result = await testQueryValidity({}, query);

    expect(result).toBeUndefined();
  });

  describe("integrations that report no column metadata (row-based validation)", () => {
    it('should return "No rows returned" if test query returns no results', async () => {
      const query = {
        id: "user_id",
        name: "Logged in Users",
        userIdType: "user_id",
        userIdTypes: ["user_id"],
        dimensions: ["country"],
        hasNameCol: true,
        query: "SELECT * FROM experiments",
      };

      mockDataSourceIntegration.getTestValidityQuery = jest
        .fn()
        .mockReturnValue("SELECT * FROM experiments");
      mockDataSourceIntegration.runTestQuery = jest
        .fn()
        .mockResolvedValue({ results: [] });

      const result = await testQueryValidity(mockDataSourceIntegration, query);

      expect(result).toBe("No rows returned");
      expect(
        mockDataSourceIntegration.getTestValidityQuery,
      ).toHaveBeenCalledWith(query.query, undefined, undefined, "timestamp");
      expect(mockDataSourceIntegration.runTestQuery).toHaveBeenCalledWith(
        "SELECT * FROM experiments",
        undefined,
        "exposureQueryValidation",
        null,
      );
    });

    it('should return "Missing required columns in response" if test query results do not contain all required columns', async () => {
      const query = {
        id: "user_id",
        name: "Logged in Users",
        userIdType: "user_id",
        userIdTypes: ["user_id", "anonymous_id"],
        dimensions: ["country"],
        hasNameCol: true,
        query: "SELECT * FROM experiments",
      };

      mockDataSourceIntegration.getTestValidityQuery = jest
        .fn()
        .mockReturnValue("SELECT * FROM experiments");
      mockDataSourceIntegration.runTestQuery = jest.fn().mockResolvedValue({
        results: [
          {
            experiment_id: 1,
            variation_id: 1,
            timestamp: "2022-01-01",
          },
        ],
      });

      const result = await testQueryValidity(mockDataSourceIntegration, query);

      expect(result).toBe(
        "Missing required columns in response: user_id, anonymous_id, country, experiment_name, variation_name",
      );
      expect(
        mockDataSourceIntegration.getTestValidityQuery,
      ).toHaveBeenCalledWith(query.query, undefined, undefined, "timestamp");
      expect(mockDataSourceIntegration.runTestQuery).toHaveBeenCalledWith(
        "SELECT * FROM experiments",
        undefined,
        "exposureQueryValidation",
        null,
      );
    });

    it("should return undefined if test query results contain all required columns", async () => {
      const query = {
        id: "user_id",
        name: "Logged in Users",
        userIdType: "user_id",
        userIdTypes: ["user_id"],
        dimensions: ["country"],
        hasNameCol: true,
        query: "SELECT * FROM experiments",
      };

      mockDataSourceIntegration.getTestValidityQuery = jest
        .fn()
        .mockReturnValue("SELECT * FROM experiments");
      mockDataSourceIntegration.runTestQuery = jest.fn().mockResolvedValue({
        results: [
          {
            user_id: 1,
            experiment_id: 1,
            variation_id: 1,
            timestamp: "2022-01-01",
            country: "US",
            experiment_name: "A",
            variation_name: "A1",
          },
        ],
      });

      const result = await testQueryValidity(mockDataSourceIntegration, query);

      expect(result).toBeUndefined();
      expect(
        mockDataSourceIntegration.getTestValidityQuery,
      ).toHaveBeenCalledWith(query.query, undefined, undefined, "timestamp");
      expect(mockDataSourceIntegration.runTestQuery).toHaveBeenCalledWith(
        "SELECT * FROM experiments",
        undefined,
        "exposureQueryValidation",
        null,
      );
    });
  });

  describe("integrations that report column metadata", () => {
    const camelCaseQuery = {
      id: "user_id",
      name: "Logged in Users",
      userIdType: "user_id",
      userIdTypes: ["user_id"],
      dimensions: ["browserFamily"],
      hasNameCol: false,
      query: "SELECT * FROM experiments",
    };
    const lowercasedMetadataColumns = [
      { name: "user_id" },
      { name: "experiment_id" },
      { name: "variation_id" },
      { name: "timestamp" },
      { name: "browserfamily" },
    ];
    const missingCamelCaseDimension =
      "Missing required columns in response: browserFamily";

    it('should return "Unable to determine columns from query" if no column metadata is returned', async () => {
      const query = {
        id: "user_id",
        name: "Logged in Users",
        userIdType: "user_id",
        userIdTypes: ["user_id"],
        dimensions: ["country"],
        hasNameCol: true,
        query: "SELECT * FROM experiments",
      };

      mockSchemaIntegration.getTestValidityQuery = jest
        .fn()
        .mockReturnValue("SELECT * FROM experiments LIMIT 0");
      mockSchemaIntegration.runTestQuery = jest
        .fn()
        .mockResolvedValue({ results: [], columns: [] });

      const result = await testQueryValidity(mockSchemaIntegration, query);

      expect(result).toBe("Unable to determine columns from query");
    });

    it('should return "Missing required columns in response" if column metadata does not contain all required columns', async () => {
      const query = {
        id: "user_id",
        name: "Logged in Users",
        userIdType: "user_id",
        userIdTypes: ["user_id"],
        dimensions: ["country"],
        hasNameCol: true,
        query: "SELECT * FROM experiments",
      };

      mockSchemaIntegration.getTestValidityQuery = jest
        .fn()
        .mockReturnValue("SELECT * FROM experiments LIMIT 0");
      mockSchemaIntegration.runTestQuery = jest.fn().mockResolvedValue({
        results: [],
        columns: [
          { name: "experiment_id" },
          { name: "variation_id" },
          { name: "timestamp" },
        ],
      });

      const result = await testQueryValidity(mockSchemaIntegration, query);

      expect(result).toBe(
        "Missing required columns in response: user_id, country, experiment_name, variation_name",
      );
    });

    it("should return undefined if column metadata contains all required columns", async () => {
      const query = {
        id: "user_id",
        name: "Logged in Users",
        userIdType: "user_id",
        userIdTypes: ["user_id"],
        dimensions: ["country"],
        hasNameCol: true,
        query: "SELECT * FROM experiments",
      };

      mockSchemaIntegration.getTestValidityQuery = jest
        .fn()
        .mockReturnValue("SELECT * FROM experiments LIMIT 0");
      mockSchemaIntegration.runTestQuery = jest.fn().mockResolvedValue({
        results: [],
        columns: [
          { name: "user_id" },
          { name: "experiment_id" },
          { name: "variation_id" },
          { name: "timestamp" },
          { name: "country" },
          { name: "experiment_name" },
          { name: "variation_name" },
        ],
      });

      const result = await testQueryValidity(mockSchemaIntegration, query);

      expect(result).toBeUndefined();
    });

    it.each([
      {
        name: "matches a camelCase dimension against lowercased column metadata",
        queryResult: { results: [], columns: lowercasedMetadataColumns },
        expected: undefined,
      },
      {
        name: "matches a camelCase dimension against lowercased row keys",
        queryResult: {
          results: [
            {
              user_id: 1,
              experiment_id: 1,
              variation_id: 1,
              timestamp: "2022-01-01",
              browserfamily: "Chrome",
            },
          ],
        },
        expected: undefined,
      },
      {
        name: "reports the configured casing when a column is genuinely absent",
        queryResult: {
          results: [],
          columns: [
            { name: "user_id" },
            { name: "experiment_id" },
            { name: "variation_id" },
            { name: "timestamp" },
          ],
        },
        expected: missingCamelCaseDimension,
      },
    ])("$name", async ({ queryResult, expected }) => {
      mockSchemaIntegration.getTestValidityQuery = jest
        .fn()
        .mockReturnValue("SELECT * FROM experiments LIMIT 0");
      mockSchemaIntegration.runTestQuery = jest
        .fn()
        .mockResolvedValue(queryResult);

      const result = await testQueryValidity(
        mockSchemaIntegration,
        camelCaseQuery,
      );

      expect(result).toBe(expected);
    });

    it("reports a casing-only mismatch as missing on a case-sensitive engine (ClickHouse)", async () => {
      // Local stub: jest.clearAllMocks does not reset plain props on the shared mock.
      const caseSensitiveIntegration = {
        columnNamesAreCaseSensitive: true,
        getTestValidityQuery: jest
          .fn()
          .mockReturnValue("SELECT * FROM experiments LIMIT 0"),
        runTestQuery: jest.fn().mockResolvedValue({
          results: [],
          columns: lowercasedMetadataColumns,
        }),
      } as unknown as SourceIntegrationInterface;

      const result = await testQueryValidity(
        caseSensitiveIntegration,
        camelCaseQuery,
      );

      expect(result).toBe(missingCamelCaseDimension);
    });
  });

  it("should return the error message if an error occurs while running the test query", async () => {
    const query = {
      id: "user_id",
      name: "Logged in Users",
      userIdType: "user_id",
      userIdTypes: ["user_id"],
      dimensions: ["country"],
      hasNameCol: true,
      query: "SELECT * FROM experiments",
    };

    mockDataSourceIntegration.getTestValidityQuery = jest
      .fn()
      .mockReturnValue("SELECT * FROM experiments");
    mockDataSourceIntegration.runTestQuery = jest
      .fn()
      .mockRejectedValue(new Error("Test query failed"));

    const result = await testQueryValidity(mockDataSourceIntegration, query);

    expect(result).toBe("Test query failed");
    expect(mockDataSourceIntegration.getTestValidityQuery).toHaveBeenCalledWith(
      query.query,
      undefined,
      undefined,
      "timestamp",
    );
    expect(mockDataSourceIntegration.runTestQuery).toHaveBeenCalledWith(
      "SELECT * FROM experiments",
      undefined,
      "exposureQueryValidation",
      null,
    );
  });
});

describe("runFreeFormQuery", () => {
  const context = {
    org: { id: "org_1", settings: {} },
    permissions: { canRunSqlExplorerQueries: () => true },
  } as unknown as ReqContext;
  const datasource = {
    id: "ds_1",
    organization: "org_1",
    type: "bigquery",
    params: "",
    settings: {},
    projects: [],
  } as unknown as DataSourceInterface;

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it("reports a query that isn't read-only as a failed query, without running it", async () => {
    const runQuery = jest
      .spyOn(BigQuery.prototype, "runQuery")
      .mockResolvedValue({ rows: [{ n: 1 }] });

    const refused = await runFreeFormQuery(
      context,
      datasource,
      "SELECT 1 AS n INTO t",
    );
    expect(refused.error).toContain("INTO");
    expect(refused.results).toBeUndefined();
    expect(runQuery).not.toHaveBeenCalled();

    for (const sql of ["SELECT 1 AS n", "SHOW TABLES"]) {
      const ran = await runFreeFormQuery(context, datasource, sql);
      expect(ran.error).toBeUndefined();
      expect(ran.results).toEqual([{ n: 1 }]);
    }
    expect(runQuery).toHaveBeenCalledTimes(2);
  });

  it("checks the query it sends, not only the one it was given", async () => {
    const runQuery = jest
      .spyOn(BigQuery.prototype, "runQuery")
      .mockResolvedValue({ rows: [{ n: 1 }] });
    jest
      .spyOn(BigQuery.prototype, "getFreeFormQuery")
      .mockReturnValueOnce("SELECT 1 AS n INTO t");

    const { error } = await runFreeFormQuery(
      context,
      datasource,
      "SELECT 1 AS n",
    );
    expect(error).toContain("INTO");
    expect(runQuery).not.toHaveBeenCalled();
  });
});
