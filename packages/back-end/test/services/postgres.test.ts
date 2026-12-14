import type { DataSourceInterface } from "shared/types/datasource";
import { previewWarehouseColumnValues } from "back-end/src/agent/ask-data-tools";
import Postgres from "back-end/src/integrations/Postgres";
import type { ReqContext } from "back-end/types/request";
import {
  getNextVerifyServerCert,
  getPostgresSSLConfig,
} from "back-end/src/services/postgres";

const mockQuery = jest.fn();
jest.mock("pg", () => ({
  Client: jest.fn(() => ({
    on: jest.fn(),
    connect: async () => {},
    query: mockQuery,
    end: async () => {},
  })),
}));

it("rejects control characters in preview columns even without dialect restrictions", async () => {
  await expect(
    previewWarehouseColumnValues(
      {
        permissions: { canRunSqlExplorerQueries: () => true },
      } as unknown as ReqContext,
      { type: "postgres", settings: {} } as DataSourceInterface,
      {
        databaseName: "warehouse",
        tableSchema: "public",
        tableName: "events",
        columns: ["order\nid"],
        limit: 5,
      },
    ),
  ).rejects.toThrow(/column names cannot contain control characters/i);
});

it("binds PostgreSQL schema lookup values when calling the driver", async () => {
  const integration = new Postgres(
    { models: { queryLogs: { create: jest.fn() } } } as unknown as ReqContext,
    { type: "postgres", settings: {} } as DataSourceInterface,
  );
  const rows = [{ column_name: "id", data_type: "integer" }];
  mockQuery.mockResolvedValueOnce({ rows, fields: [] });
  const table = "owner's events";
  const schema = "analytics\\archive";
  await expect(
    integration.getTableData("warehouse", schema, table),
  ).resolves.toEqual({ tableData: rows });
  expect(mockQuery).toHaveBeenCalledWith(
    expect.stringMatching(
      /table_name\s*=\s*\$1\s+AND\s+table_schema\s*=\s*\$2\s+AND\s+table_catalog\s*=\s*\$3/i,
    ),
    [table, schema, "warehouse"],
  );
});

describe("getPostgresSSLConfig", () => {
  it("disables TLS when ssl is off", () => {
    expect(getPostgresSSLConfig({ host: "db", ssl: false, caCert: "CA" })).toBe(
      false,
    );
    expect(getPostgresSSLConfig({ host: "db", ssl: "" })).toBe(false);
  });

  it("verifies the server certificate when a CA is provided", () => {
    expect(
      getPostgresSSLConfig({
        host: "10.0.0.1",
        ssl: "true",
        caCert: "CA",
        clientCert: "CERT",
        clientKey: "KEY",
      }),
    ).toEqual({
      rejectUnauthorized: true,
      host: "10.0.0.1",
      ca: "CA",
      cert: "CERT",
      key: "KEY",
    });
  });

  it("does not reject in lenient mode", () => {
    expect(
      getPostgresSSLConfig({ host: "db", ssl: true, caCert: "CA" }, true),
    ).toEqual({ rejectUnauthorized: false, host: "db", ca: "CA" });
  });

  it("encrypts without verifying when no CA is provided", () => {
    expect(getPostgresSSLConfig({ host: "db", ssl: true })).toEqual({
      rejectUnauthorized: false,
      host: "db",
    });
  });
});

describe("getNextVerifyServerCert", () => {
  const withCa = { ssl: "true", caCert: "CA" };

  it("only applies to the Postgres family", () => {
    expect(getNextVerifyServerCert("mysql", {}, withCa, null)).toBeUndefined();
    expect(getNextVerifyServerCert("redshift", {}, withCa, null)).toBe(true);
    expect(getNextVerifyServerCert("vertica", {}, withCa, null)).toBe(true);
  });

  it("enforces a new or replaced CA", () => {
    expect(getNextVerifyServerCert("postgres", {}, withCa, null)).toBe(true);
    expect(
      getNextVerifyServerCert("postgres", { caCert: "OLD" }, withCa, false),
    ).toBe(true);
  });

  it("clears the setting when no CA is in use", () => {
    expect(
      getNextVerifyServerCert("postgres", withCa, { ssl: "true" }, false),
    ).toBeNull();
    expect(
      getNextVerifyServerCert("postgres", withCa, { caCert: "CA" }, true),
    ).toBeNull();
  });

  it("keeps enforcing, and re-checks a failing source, on other edits", () => {
    expect(getNextVerifyServerCert("postgres", withCa, withCa, true)).toBe(
      true,
    );
    expect(
      getNextVerifyServerCert("postgres", withCa, withCa, false),
    ).toBeNull();
    expect(
      getNextVerifyServerCert("postgres", withCa, withCa, undefined),
    ).toBeNull();
  });
});
