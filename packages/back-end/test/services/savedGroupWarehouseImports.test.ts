import mongoose from "mongoose";
import { MongoMemoryServer } from "mongodb-memory-server";
import { ReqContextClass } from "back-end/src/services/context";
import { waitForIndexes } from "back-end/src/models/BaseModel";
import { getCollection } from "back-end/src/util/mongo.util";
import { deleteFile } from "back-end/src/services/files";
import { encryptParams } from "back-end/src/services/datasource";
import {
  dismissWarehouseImport,
  expireDeadImportsAndCount,
  getShownWarehouseImports,
  getWarehouseImport,
  runWarehouseImport,
  startWarehouseImport,
} from "back-end/src/services/savedGroupWarehouseImports";
import {
  QUEUED_WAREHOUSE_IMPORT_STALE_MS,
  WAREHOUSE_IMPORT_STALE_MS,
} from "back-end/src/models/SavedGroupWarehouseImportModel";

jest.mock("back-end/src/services/files", () => ({
  deleteFile: jest.fn(async () => undefined),
}));
// Remote groups need S3 or Google Cloud Storage; tests otherwise run with local
jest.mock("back-end/src/util/secrets", () => ({
  ...jest.requireActual("back-end/src/util/secrets"),
  UPLOAD_METHOD: "s3",
}));

let mongo: MongoMemoryServer;
const makeContext = (role = "admin") =>
  new ReqContextClass({
    org: {
      id: "org_1",
      name: "Org",
      ownerEmail: "admin@example.com",
      url: "",
      dateCreated: new Date(),
      // Remote groups need an Enterprise plan
      enterprise: true,
      members: [{ id: "u_1", role }],
      settings: {
        attributeSchema: [{ property: "user_id", datatype: "string" }],
      },
    },
    user: { id: "u_1", email: "admin@example.com" },
    auditUser: { id: "u_1", email: "admin@example.com", name: "Admin" },
  });
const stagingKey = "org_1/remote-saved-groups/grp_1/staging/abc.csv";

// An enterprise org gets the Enterprise plan on Cloud
const isCloud = process.env.IS_CLOUD;
beforeAll(async () => {
  process.env.IS_CLOUD = "true";
  mongo = await MongoMemoryServer.create();
  await mongoose.connect(mongo.getUri());
}, 30000);
afterAll(async () => {
  if (isCloud === undefined) delete process.env.IS_CLOUD;
  else process.env.IS_CLOUD = isCloud;
  await waitForIndexes();
  await mongoose.disconnect();
  await mongo?.stop();
});
beforeEach(async () => {
  jest.clearAllMocks();
  const now = new Date();
  await getCollection("savedgroups").insertOne({
    id: "grp_1",
    organization: "org_1",
    groupName: "VIP",
    owner: "",
    type: "remote",
    attributeKey: "user_id",
    dateCreated: now,
    dateUpdated: now,
  });
  await getCollection("populations").insertOne({
    id: "pop_1",
    organization: "org_1",
    name: "Buyers",
    description: "",
    owner: "u_1",
    datasource: "ds_1",
    userIdTypes: ["user_id"],
    steps: [
      { source: { type: "factTable", factTableId: "ft_1" }, rowFilters: [] },
    ],
    dateCreated: now,
    dateUpdated: now,
  });
});
afterEach(async () => {
  await Promise.all(
    [
      "savedgroups",
      "populations",
      "savedgroupwarehouseimports",
      "savedgroupuploads",
      "datasources",
      "organizations",
    ].map((name) => getCollection(name).deleteMany({})),
  );
});

describe("getWarehouseImport", () => {
  it("deletes an expired import's staged file and logs the version it published", async () => {
    const now = new Date();
    // A process that died after publishing, before it could record the version
    await getCollection("savedgroupwarehouseimports").insertOne({
      id: "sgwimp_1",
      organization: "org_1",
      savedGroupId: "grp_1",
      createdBy: "u_1",
      source: {
        type: "population",
        populationId: "pop_1",
        unit: "user_id",
        dateRange: { predefined: "last30Days" },
        dateStart: now.toISOString(),
        dateEnd: now.toISOString(),
        populationSnapshot: [],
      },
      stagingKey,
      fileName: "Buyers.csv",
      queries: [],
      runStarted: now,
      status: "running",
      heartbeat: new Date(now.getTime() - WAREHOUSE_IMPORT_STALE_MS - 1000),
      error: null,
      memberCount: null,
      uploadVersion: null,
      dateCreated: now,
      dateUpdated: now,
    });
    await getCollection("savedgroupuploads").insertOne({
      id: "sgu_1",
      organization: "org_1",
      savedGroupId: "grp_1",
      version: 3,
      sourceKey: stagingKey,
      fileKey: "org_1/remote-saved-groups/grp_1/uploads/copy.csv",
      size: 10,
      createdBy: "u_1",
      status: { type: "pending" },
      source: { type: "warehouseImport", warehouseImportId: "sgwimp_1" },
      dateCreated: now,
      dateUpdated: now,
    });
    const context = makeContext();
    const logError = jest.spyOn(context.logger, "error");

    const result = await getWarehouseImport(context, "grp_1", "sgwimp_1");

    expect(result.status).toBe("error");
    expect(deleteFile).toHaveBeenCalledWith(stagingKey);
    expect(logError).toHaveBeenCalledWith(
      expect.objectContaining({ importId: "sgwimp_1", uploadVersion: 3 }),
      "Warehouse import published a Saved Group version after it was no longer running",
    );
  });
});

const insertImport = (
  id: string,
  savedGroupId: string,
  runStarted: Date | null,
  heartbeatAgeMs: number,
) => {
  const now = new Date();
  return getCollection("savedgroupwarehouseimports").insertOne({
    id,
    organization: "org_1",
    savedGroupId,
    createdBy: "u_1",
    source: {
      type: "population",
      populationId: "pop_1",
      unit: "user_id",
      dateRange: { predefined: "last30Days" },
      dateStart: now.toISOString(),
      dateEnd: now.toISOString(),
      populationSnapshot: [],
    },
    stagingKey: `org_1/remote-saved-groups/${savedGroupId}/staging/${id}.csv`,
    fileName: "Buyers.csv",
    queries: [],
    runStarted,
    status: "running",
    heartbeat: new Date(now.getTime() - heartbeatAgeMs),
    error: null,
    memberCount: null,
    uploadVersion: null,
    dateCreated: now,
    dateUpdated: now,
  });
};

describe("getShownWarehouseImports", () => {
  const DAY_MS = 24 * 60 * 60 * 1000;
  const setImport = (id: string, fields: Record<string, unknown>) =>
    getCollection("savedgroupwarehouseimports").updateOne(
      { id },
      { $set: fields },
    );

  it("lists the running import and recent failures nobody dismissed, newest first", async () => {
    const now = Date.now();
    await insertImport("sgwimp_running", "grp_1", new Date(), 0);
    await insertImport("sgwimp_failed", "grp_1", new Date(), 0);
    await setImport("sgwimp_failed", {
      status: "error",
      error: "Query failed.",
      dateCreated: new Date(now - DAY_MS),
    });
    await insertImport("sgwimp_dismissed", "grp_1", new Date(), 0);
    await setImport("sgwimp_dismissed", {
      status: "error",
      dateDismissed: new Date(),
    });
    await insertImport("sgwimp_old", "grp_1", new Date(), 0);
    await setImport("sgwimp_old", {
      status: "error",
      dateCreated: new Date(now - 8 * DAY_MS),
    });
    // Its version is listed instead
    await insertImport("sgwimp_done", "grp_1", new Date(), 0);
    await setImport("sgwimp_done", { status: "success", uploadVersion: 1 });
    await insertImport("sgwimp_other_group", "grp_2", new Date(), 0);

    const shown = await getShownWarehouseImports(makeContext(), "grp_1");

    expect(shown.map((i) => i.id)).toEqual(["sgwimp_running", "sgwimp_failed"]);
  });

  it("shows an import whose process died as failed", async () => {
    await insertImport(
      "sgwimp_1",
      "grp_1",
      new Date(),
      WAREHOUSE_IMPORT_STALE_MS + 1000,
    );

    const [shown] = await getShownWarehouseImports(makeContext(), "grp_1");

    expect(shown.status).toBe("error");
  });
});

describe("dismissWarehouseImport", () => {
  it("hides a failed import from the list", async () => {
    await insertImport("sgwimp_1", "grp_1", new Date(), 0);
    await getCollection("savedgroupwarehouseimports").updateOne(
      { id: "sgwimp_1" },
      { $set: { status: "error", error: "Query failed." } },
    );
    const context = makeContext();

    await dismissWarehouseImport(context, "grp_1", "sgwimp_1");

    expect(await getShownWarehouseImports(context, "grp_1")).toEqual([]);
  });

  it("refuses an import that hasn't failed", async () => {
    await insertImport("sgwimp_1", "grp_1", new Date(), 0);

    await expect(
      dismissWarehouseImport(makeContext(), "grp_1", "sgwimp_1"),
    ).rejects.toThrow("Only a failed import can be dismissed.");
  });

  it("refuses someone who can't add versions to the group", async () => {
    await insertImport("sgwimp_1", "grp_1", new Date(), 0);
    await getCollection("savedgroupwarehouseimports").updateOne(
      { id: "sgwimp_1" },
      { $set: { status: "error" } },
    );

    await expect(
      dismissWarehouseImport(makeContext("readonly"), "grp_1", "sgwimp_1"),
    ).rejects.toThrow("You do not have permission");
    const stored = await getCollection("savedgroupwarehouseimports").findOne({
      id: "sgwimp_1",
    });
    expect(stored?.dateDismissed).toBeUndefined();
  });
});

describe("expireDeadImportsAndCount", () => {
  it("fails dead imports nobody polls, so they don't hold the organization's slots", async () => {
    const now = new Date();
    // Its process died mid-run
    await insertImport(
      "sgwimp_1",
      "grp_1",
      now,
      WAREHOUSE_IMPORT_STALE_MS + 1000,
    );
    // No job ever picked it up
    await insertImport(
      "sgwimp_2",
      "grp_2",
      null,
      QUEUED_WAREHOUSE_IMPORT_STALE_MS + 1000,
    );
    // Still running
    await insertImport("sgwimp_3", "grp_3", now, 0);
    const context = makeContext();

    expect(await expireDeadImportsAndCount(context)).toBe(1);

    const statuses = await getCollection("savedgroupwarehouseimports")
      .find({}, { sort: { id: 1 } })
      .map((doc) => doc.status)
      .toArray();
    expect(statuses).toEqual(["error", "error", "running"]);
    expect(deleteFile).toHaveBeenCalledTimes(2);
  });
});

describe("runWarehouseImport", () => {
  it("expires an import that waited in the queue past its limit, instead of running it", async () => {
    await getCollection("organizations").insertOne({
      id: "org_1",
      name: "Org",
      ownerEmail: "admin@example.com",
      url: "",
      dateCreated: new Date(),
      members: [{ id: "u_1", role: "admin" }],
    });
    await insertImport(
      "sgwimp_1",
      "grp_1",
      null,
      QUEUED_WAREHOUSE_IMPORT_STALE_MS + 1000,
    );

    await runWarehouseImport("org_1", "sgwimp_1");

    const record = await getCollection("savedgroupwarehouseimports").findOne({
      id: "sgwimp_1",
    });
    expect(record).toMatchObject({
      status: "error",
      error: "The warehouse import stopped before it finished.",
      runStarted: null,
    });
    expect(deleteFile).toHaveBeenCalledWith(
      "org_1/remote-saved-groups/grp_1/staging/sgwimp_1.csv",
    );
  });
});

describe("claimQueued", () => {
  it("lets one job start a queued import, which then expires on the running limit", async () => {
    const imports = makeContext().models.savedGroupWarehouseImports;
    // Queued for longer than a running import's limit, but not a queued one's
    await insertImport(
      "sgwimp_1",
      "grp_1",
      null,
      WAREHOUSE_IMPORT_STALE_MS * 2,
    );

    const claimed = await imports.claimQueued("sgwimp_1");
    expect(claimed?.runStarted).toBeInstanceOf(Date);
    expect(await imports.expireIfStale("sgwimp_1")).toBeNull();
    // A second job for the same import
    expect(await imports.claimQueued("sgwimp_1")).toBeNull();

    // Its process dies before the query starts.
    await getCollection("savedgroupwarehouseimports").updateOne(
      { id: "sgwimp_1" },
      {
        $set: {
          heartbeat: new Date(Date.now() - WAREHOUSE_IMPORT_STALE_MS - 1000),
        },
      },
    );
    expect(await imports.expireIfStale("sgwimp_1")).toMatchObject({
      status: "error",
    });
  });
});

describe("startWarehouseImport", () => {
  it("refuses a super admin who isn't a member, before queuing an import that couldn't run", async () => {
    // Super admins can open organizations they aren't members of
    const context = new ReqContextClass({
      org: makeContext().org,
      user: {
        id: "u_2",
        email: "support@example.com",
        superAdmin: ["impersonate"],
      },
      auditUser: { id: "u_2", email: "support@example.com", name: "Support" },
    });

    await expect(
      startWarehouseImport(context, "grp_1", {
        type: "population",
        populationId: "pop_1",
        unit: "user_id",
        dateRange: { predefined: "last30Days" },
      }),
    ).rejects.toThrow("Only members of this organization");
    expect(
      await getCollection("savedgroupwarehouseimports").countDocuments(),
    ).toBe(0);
  });

  it("refuses a unit that isn't linked to the group's attribute", async () => {
    const now = new Date();
    // user_id is an identifier type here, but no attribute is linked to it
    await getCollection("datasources").insertOne({
      id: "ds_1",
      organization: "org_1",
      name: "Warehouse",
      type: "postgres",
      params: encryptParams({}),
      projects: [],
      settings: { userIdTypes: [{ userIdType: "user_id", attributes: [] }] },
      dateCreated: now,
      dateUpdated: now,
    });

    await expect(
      startWarehouseImport(makeContext(), "grp_1", {
        type: "population",
        populationId: "pop_1",
        unit: "user_id",
        dateRange: { predefined: "last30Days" },
      }),
    ).rejects.toThrow(
      'The identifier type "user_id" isn\'t linked to the "user_id" attribute on this Data Source.',
    );
    expect(
      await getCollection("savedgroupwarehouseimports").countDocuments(),
    ).toBe(0);
  });
});
