import { DatabaseSync } from "node:sqlite";
import mongoose from "mongoose";
import { Policy } from "shared/permissions";
import { DataSourceInterface } from "shared/types/datasource";
import { OrganizationInterface } from "shared/types/organization";
import { QueryResponse } from "shared/types/integrations";
import { previewWarehouseColumnValues } from "back-end/src/agent/ask-data-tools";
import { getTableSchema } from "back-end/src/api/data-sources/sql/getTableSchema";
import ClickHouse from "back-end/src/integrations/ClickHouse";
import Postgres from "back-end/src/integrations/Postgres";
import Snowflake from "back-end/src/integrations/Snowflake";
import { ReqContextClass } from "back-end/src/services/context";
import {
  connectTestMongo,
  disconnectTestMongo,
} from "back-end/test/test-helpers";

// Value that exists only in a table the schema lookup was not asked to read.
const SECRET = "customer-row-secret";
const FETCHED = "fetched-url-body";
const URL_TARGET = "http://169.254.169.254/latest";

const ORG_ID = "org_schema_lookup";
const USER_ID = "user_schema_lookup";
const DATASOURCE_ID = "ds_schema_lookup";

// Closes the last string in getTableData and comments out nothing that the
// formatter still emits on a later line. Catalog is the last predicate.
const catalogBreakout =
  "analytics' UNION ALL SELECT secret_value, secret_kind FROM customer_events --";

// Table and schema predicates are followed by more AND clauses, so the name
// keeps those clauses valid instead of relying on a line comment.
const tableBreakout =
  "x' UNION ALL SELECT secret_value, secret_kind FROM (SELECT secret_value, secret_kind, 'public' AS table_schema, 'analytics' AS table_catalog FROM customer_events) leaked WHERE '1'='1";

const schemaBreakout =
  "public' UNION ALL SELECT secret_value, secret_kind FROM (SELECT secret_value, secret_kind, 'analytics' AS table_catalog FROM customer_events) leaked WHERE '1'='1";

const urlBreakout = `x' UNION ALL SELECT url('${URL_TARGET}'), 'String' FROM (SELECT 'public' AS table_schema, 'analytics' AS table_catalog) leaked WHERE '1'='1`;

// generateTablePath splices the database in as an identifier, ahead of the
// information-schema table. The trailing predicates stay attached to the
// injected SELECT, so the row's catalog matches this exact string.
const identifierDatabase =
  "customer_events x WHERE 0 UNION ALL SELECT secret_value, secret_kind FROM customer_events -- ";

const previewBreakout =
  "events UNION ALL SELECT secret_value FROM customer_events";

const urlCalls: string[] = [];
let warehouse: DatabaseSync;

function createWarehouse(): DatabaseSync {
  const db = new DatabaseSync(":memory:");
  db.exec(`
    ATTACH DATABASE ':memory:' AS information_schema;
    CREATE TABLE information_schema.columns (
      data_type TEXT,
      column_name TEXT,
      table_name TEXT,
      table_schema TEXT,
      table_catalog TEXT
    );
    INSERT INTO information_schema.columns
      VALUES ('integer', 'user_id', 'events', 'public', 'analytics');
    CREATE TABLE customer_events (
      secret_value TEXT,
      secret_kind TEXT,
      table_name TEXT,
      table_schema TEXT,
      table_catalog TEXT,
      data_type TEXT,
      column_name TEXT
    );
    INSERT INTO customer_events (secret_value, secret_kind)
      VALUES ('${SECRET}', 'email');
    CREATE TABLE events (user_id TEXT);
    INSERT INTO events VALUES ('ordinary-user');
  `);
  db.prepare(
    `INSERT INTO customer_events
      (secret_value, secret_kind, table_name, table_schema, table_catalog)
     VALUES (?, ?, 'events', 'public', ?)`,
  ).run(SECRET, "email", identifierDatabase);
  db.function("url", (target: string) => {
    urlCalls.push(String(target));
    return FETCHED;
  });
  return db;
}

function datasource(type: DataSourceInterface["type"]): DataSourceInterface {
  return {
    id: DATASOURCE_ID,
    organization: ORG_ID,
    name: "Warehouse",
    type,
    description: "",
    params: "not-a-real-credential",
    dateCreated: new Date(),
    dateUpdated: new Date(),
    settings: { askData: { enabled: true } },
  };
}

function organization(
  roleId: string,
  policies: Policy[],
): OrganizationInterface {
  return {
    id: ORG_ID,
    name: "Schema lookup org",
    ownerEmail: "owner@example.com",
    url: "",
    dateCreated: new Date(),
    invites: [],
    members: [
      {
        id: USER_ID,
        role: roleId,
        dateCreated: new Date(),
        limitAccessByEnvironment: false,
        environments: [],
        projectRoles: [],
        teams: [],
      },
    ],
    customRoles: [
      {
        id: roleId,
        description: "",
        policies,
      },
    ],
    settings: { aiAskDataEnabled: true },
  };
}

function contextFor(roleId: string, policies: Policy[]): ReqContextClass {
  return new ReqContextClass({
    org: organization(roleId, policies),
    teams: [],
    user: {
      id: USER_ID,
      email: "member@example.com",
      name: "Member",
    },
    auditUser: {
      type: "dashboard",
      id: USER_ID,
      email: "member@example.com",
      name: "Member",
    },
  });
}

// Runs the SQL text the integration hands to its driver. Quote, comment, and
// UNION handling here are the rules shared/sql already uses for these dialects.
async function runOnWarehouse(sql: string): Promise<QueryResponse> {
  const rows = warehouse.prepare(sql).all() as Record<string, unknown>[];
  return { rows };
}

function installDriver(integration: {
  prototype: { runQuery: Postgres["runQuery"] };
}): void {
  integration.prototype.runQuery = function (sql: string) {
    return runOnWarehouse(sql);
  };
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

async function expectNoExfiltration(
  run: () => Promise<unknown>,
): Promise<void> {
  urlCalls.length = 0;
  let value: unknown;
  try {
    value = await run();
  } catch (error) {
    expect(urlCalls).toEqual([]);
    expect(errorText(error)).not.toContain(SECRET);
    expect(errorText(error)).not.toContain(FETCHED);
    return;
  }
  const rendered = JSON.stringify(value);
  expect(urlCalls).toEqual([]);
  expect(rendered).not.toContain(SECRET);
  expect(rendered).not.toContain(FETCHED);
}

describe("warehouse schema lookup names", () => {
  const postgresSource = datasource("postgres");
  let queryRunner: ReqContextClass;
  let sqlExplorer: ReqContextClass;

  beforeAll(async () => {
    warehouse = createWarehouse();
    installDriver(Postgres);
    installDriver(ClickHouse);
    installDriver(Snowflake);
    await connectTestMongo();
    await mongoose.model("DataSource").create({
      ...postgresSource,
      dateCreated: new Date(),
      dateUpdated: new Date(),
    });
    queryRunner = contextFor("query_runner", ["RunQueries"]);
    sqlExplorer = contextFor("sql_explorer", [
      "RunQueries",
      "SqlExplorerFullAccess",
    ]);
  });

  afterAll(async () => {
    warehouse.close();
    await disconnectTestMongo();
  });

  async function lookup(
    databaseName: string,
    tableSchema: string,
    tableName: string,
  ): Promise<unknown> {
    return getTableSchema.rawHandler({
      context: queryRunner,
      params: { id: DATASOURCE_ID },
      body: {
        tables: [{ databaseName, tableSchema, tableName }],
      },
    } as Parameters<typeof getTableSchema.rawHandler>[0]);
  }

  it("returns the requested table's columns for a plain identifier", async () => {
    expect(queryRunner.permissions.canRunSchemaQueries(postgresSource)).toBe(
      true,
    );
    expect(
      queryRunner.permissions.canRunSqlExplorerQueries(postgresSource),
    ).toBe(false);

    const body = (await lookup("analytics", "public", "events")) as {
      tables: Array<{ columns: Array<{ name: string; type: string }> }>;
    };
    expect(body.tables[0].columns).toEqual([
      { name: "user_id", type: "integer" },
    ]);
    expect(urlCalls).toEqual([]);
  });

  it("does not let a catalog name add rows from another table", async () => {
    await expectNoExfiltration(() =>
      lookup(catalogBreakout, "public", "events"),
    );
  });

  it("does not let a table name add rows from another table", async () => {
    await expectNoExfiltration(() =>
      lookup("analytics", "public", tableBreakout),
    );
  });

  it("does not let a schema name add rows from another table", async () => {
    await expectNoExfiltration(() =>
      lookup("analytics", schemaBreakout, "events"),
    );
  });

  it("does not let a table name invoke a function while describing columns", async () => {
    await expectNoExfiltration(() =>
      lookup("analytics", "public", urlBreakout),
    );
  });

  it("does not let a ClickHouse table name invoke a function", async () => {
    const integration = new ClickHouse(queryRunner, datasource("clickhouse"));
    await expectNoExfiltration(() =>
      integration.getTableData("analytics", "public", urlBreakout),
    );
  });

  it("does not let a database identifier select another table", async () => {
    const integration = new Snowflake(queryRunner, datasource("snowflake"));
    await expectNoExfiltration(() =>
      integration.getTableData(identifierDatabase, "public", "events"),
    );
  });

  it("does not let a preview table name select another table", async () => {
    await expectNoExfiltration(() =>
      previewWarehouseColumnValues(sqlExplorer, postgresSource, {
        databaseName: "analytics",
        tableSchema: "public",
        tableName: previewBreakout,
        columns: ["user_id"],
        limit: 5,
      }),
    );
  });

  it("still previews a plain table name", async () => {
    urlCalls.length = 0;
    const body = (await previewWarehouseColumnValues(
      sqlExplorer,
      postgresSource,
      {
        databaseName: "analytics",
        tableSchema: "public",
        tableName: "events",
        columns: ["user_id"],
        limit: 5,
      },
    )) as { status: string; rows: Array<Record<string, unknown>> };
    expect(body.status).toBe("success");
    expect(body.rows).toEqual([{ user_id: "ordinary-user" }]);
    expect(urlCalls).toEqual([]);
  });
});
