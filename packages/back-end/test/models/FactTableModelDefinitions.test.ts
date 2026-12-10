import mongoose from "mongoose";
import { Permissions, roleToPermissionMap } from "shared/permissions";
import { OrganizationInterface } from "shared/types/organization";
import { FactTableInterface } from "shared/types/fact-table";
import {
  connectTestMongo,
  disconnectTestMongo,
} from "back-end/test/test-helpers";
import {
  dangerouslyGetFactTableByIdBypassPermission,
  getAllFactTablesForColumnRefresh,
  getAllFactTablesForDefinitions,
  updateColumn,
  updateColumnsTopValues,
} from "back-end/src/models/FactTableModel";
import { ReqContext } from "back-end/types/request";

const org: OrganizationInterface = {
  id: "org_1",
  name: "Test",
  url: "",
  ownerEmail: "",
  dateCreated: new Date(),
  members: [],
  invites: [],
  settings: {},
};

const context = {
  org,
  permissions: new Permissions({
    global: {
      permissions: roleToPermissionMap("admin", org),
      limitAccessByEnvironment: false,
      environments: [],
    },
    projects: {},
  }),
} as unknown as ReqContext;

function makeFactTable(
  overrides: Partial<FactTableInterface> = {},
): FactTableInterface {
  return {
    id: "ftb_1",
    organization: "org_1",
    dateCreated: new Date(),
    dateUpdated: new Date(),
    name: "Test Fact Table",
    description: "",
    owner: "",
    projects: [],
    tags: [],
    datasource: "ds_1",
    userIdTypes: ["user_id"],
    sql: "SELECT user_id, timestamp, value FROM purchases",
    eventName: "purchase",
    columns: [
      {
        column: "value",
        name: "value",
        description: "",
        datatype: "number",
        numberFormat: "",
        dateCreated: new Date(),
        dateUpdated: new Date(),
        deleted: false,
      },
      {
        column: "attributes",
        name: "attributes",
        description: "",
        datatype: "json",
        numberFormat: "",
        dateCreated: new Date(),
        dateUpdated: new Date(),
        deleted: false,
        jsonFields: { country: { datatype: "string" } },
      },
    ],
    filters: [
      {
        id: "flt_1",
        name: "US only",
        description: "",
        value: "country = 'US'",
        dateCreated: new Date(),
        dateUpdated: new Date(),
      },
    ],
    ...overrides,
  };
}

describe("getAllFactTablesForDefinitions", () => {
  beforeAll(async () => {
    await connectTestMongo();
  }, 60000);

  afterAll(async () => {
    await disconnectTestMongo();
  });

  afterEach(async () => {
    await mongoose.connection.db!.collection("facttables").deleteMany({});
  });

  it("excludes sql and column jsonFields but keeps other column and filter values", async () => {
    await mongoose.connection
      .db!.collection("facttables")
      .insertMany([
        makeFactTable(),
        makeFactTable({ id: "ftb_2", name: "Other" }),
      ]);

    const factTables = await getAllFactTablesForDefinitions(context);

    expect(factTables).toHaveLength(2);
    factTables.forEach((f) => {
      expect(f).not.toHaveProperty("sql");
      f.columns.forEach((c) => {
        expect(c).not.toHaveProperty("jsonFields");
      });
    });
    // Column skeleton (name/datatype) is preserved even though jsonFields is not
    expect(factTables[0].columns).toHaveLength(2);
    expect(factTables[0].columns[1].column).toEqual("attributes");
    expect(factTables[0].columns[1].datatype).toEqual("json");
    expect(factTables[0].filters[0].value).toEqual("country = 'US'");
  });

  it("does not return fact tables from other organizations", async () => {
    await mongoose.connection
      .db!.collection("facttables")
      .insertMany([
        makeFactTable(),
        makeFactTable({ id: "ftb_other", organization: "org_2" }),
      ]);

    const factTables = await getAllFactTablesForDefinitions(context);

    expect(factTables.map((f) => f.id)).toEqual(["ftb_1"]);
  });
});

describe("getAllFactTablesForColumnRefresh", () => {
  beforeAll(async () => {
    await connectTestMongo();
  }, 60000);

  afterAll(async () => {
    await disconnectTestMongo();
  });

  afterEach(async () => {
    await mongoose.connection.db!.collection("facttables").deleteMany({});
  });

  it("returns every non-archived fact table in every organization", async () => {
    await mongoose.connection
      .db!.collection("facttables")
      .insertMany([
        makeFactTable(),
        makeFactTable({ id: "ftb_other_org", organization: "org_2" }),
        makeFactTable({ id: "ftb_archived", archived: true }),
      ]);

    const factTables = await getAllFactTablesForColumnRefresh();

    expect(factTables).toEqual([
      { id: "ftb_1", organization: "org_1" },
      { id: "ftb_other_org", organization: "org_2" },
    ]);
  });
});

describe("updateColumn with disableTopValues", () => {
  beforeAll(async () => {
    await connectTestMongo();
  }, 60000);

  afterAll(async () => {
    await disconnectTestMongo();
  });

  afterEach(async () => {
    await mongoose.connection.db!.collection("facttables").deleteMany({});
  });

  it("saves the setting and deletes the stored top values", async () => {
    const ip = {
      column: "ip",
      name: "ip",
      description: "",
      datatype: "string" as const,
      numberFormat: "" as const,
      dateCreated: new Date(),
      dateUpdated: new Date(),
      deleted: false,
      topValueCounts: [{ value: "10.0.0.1", count: 4 }],
      topValuesDate: new Date(),
    };
    await mongoose.connection
      .db!.collection("facttables")
      .insertOne(makeFactTable({ columns: [ip] }));
    const factTable = await dangerouslyGetFactTableByIdBypassPermission(
      "org_1",
      "ftb_1",
    );

    await updateColumn({
      factTable: factTable!,
      column: "ip",
      changes: { disableTopValues: true },
    });

    const saved = (await dangerouslyGetFactTableByIdBypassPermission(
      "org_1",
      "ftb_1",
    ))!.columns[0];
    expect(saved.disableTopValues).toBe(true);
    expect(saved.topValueCounts).toBeUndefined();
    expect(saved.topValues).toEqual([]);
  });
});

describe("updateColumnsTopValues with disableTopValues", () => {
  beforeAll(async () => {
    await connectTestMongo();
  }, 60000);

  afterAll(async () => {
    await disconnectTestMongo();
  });

  afterEach(async () => {
    jest.restoreAllMocks();
    await mongoose.connection.db!.collection("facttables").deleteMany({});
  });

  it("writes no top values to a column that turned them off after the read", async () => {
    const ip = {
      column: "ip",
      name: "ip",
      description: "",
      datatype: "string" as const,
      numberFormat: "" as const,
      dateCreated: new Date(),
      dateUpdated: new Date(),
      deleted: false,
    };
    const base = makeFactTable();
    await mongoose.connection
      .db!.collection("facttables")
      .insertOne({ ...base, columns: [...base.columns, ip] });

    // A user turns top values off between the refresh's read and its write
    const model = mongoose.model("FactTable");
    const findOne = model.findOne.bind(model);
    jest.spyOn(model, "findOne").mockImplementationOnce(((
      ...args: Parameters<typeof findOne>
    ) =>
      findOne(...args).then(async (doc: unknown) => {
        await mongoose.connection.db!.collection("facttables").updateOne(
          { id: "ftb_1" },
          {
            $set: {
              "columns.$[c].disableTopValues": true,
            },
          },
          { arrayFilters: [{ "c.column": { $in: ["ip", "attributes"] } }] },
        );
        return doc;
      })) as unknown as typeof findOne);

    const snapshot = {
      values: [{ value: "10.0.0.1", count: 4 }],
      refreshedAt: new Date(),
    };
    await updateColumnsTopValues({
      context,
      factTable: { id: "ftb_1", organization: "org_1" },
      updates: [
        { column: "ip", snapshot },
        { column: "attributes.country", snapshot },
      ],
    });

    const saved = (await dangerouslyGetFactTableByIdBypassPermission(
      "org_1",
      "ftb_1",
    ))!.columns;
    const savedIp = saved.find((c) => c.column === "ip")!;
    expect(savedIp.disableTopValues).toBe(true);
    expect(savedIp.topValueCounts).toBeUndefined();
    expect(
      saved.find((c) => c.column === "attributes")!.jsonFields?.country
        ?.topValues,
    ).toBeUndefined();
  });
});
