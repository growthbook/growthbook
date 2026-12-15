import mongoose from "mongoose";
import { MongoMemoryServer } from "mongodb-memory-server";
import type { QueryInterface } from "shared/types/query";
import { ReqContextClass } from "back-end/src/services/context";
import { waitForIndexes } from "back-end/src/models/BaseModel";
import { getCollection } from "back-end/src/util/mongo.util";
import { deleteFile } from "back-end/src/services/files";
import { encryptParams } from "back-end/src/services/datasource";
import {
  expireDeadImportsAndCount,
  getWarehouseImport,
  runWarehouseImport,
  startWarehouseImport,
} from "back-end/src/services/savedGroupWarehouseImports";
import {
  MAX_WAREHOUSE_IMPORT_RUN_MS,
  QUEUED_WAREHOUSE_IMPORT_STALE_MS,
  WAREHOUSE_IMPORT_STALE_MS,
} from "back-end/src/models/SavedGroupWarehouseImportModel";

import { SavedGroupWarehouseImportQueryRunner } from "back-end/src/queryRunners/SavedGroupWarehouseImportQueryRunner";
import type { QueryMap } from "back-end/src/queryRunners/QueryExecutor";
import type { SourceIntegrationInterface } from "back-end/src/types/Integration";
import Snowflake from "back-end/src/integrations/Snowflake";

jest.mock("back-end/src/services/files", () => ({
  deleteFile: jest.fn(async () => undefined),
}));
// Remote groups need S3 or Google Cloud Storage; tests otherwise run with local
jest.mock("back-end/src/util/secrets", () => ({
  ...jest.requireActual("back-end/src/util/secrets"),
  UPLOAD_METHOD: "s3",
}));

let mongo: MongoMemoryServer;
const makeContext = () =>
  new ReqContextClass({
    org: {
      id: "org_1",
      name: "Org",
      ownerEmail: "admin@example.com",
      url: "",
      dateCreated: new Date(),
      // Remote groups need an Enterprise plan
      enterprise: true,
      members: [{ id: "u_1", role: "admin" }],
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
      "queries",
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

describe("expireIfStale", () => {
  // Only the clock is faked: Mongo still needs real timers
  const useFakeClock = () =>
    jest.useFakeTimers({
      now: new Date("2026-01-01T00:00:00Z"),
      doNotFake: [
        "hrtime",
        "nextTick",
        "performance",
        "queueMicrotask",
        "setImmediate",
        "setInterval",
        "setTimeout",
      ],
    });

  afterEach(() => {
    jest.useRealTimers();
  });

  it("fails an import that has run too long, even with a live heartbeat", async () => {
    useFakeClock();
    const imports = makeContext().models.savedGroupWarehouseImports;
    await insertImport("sgwimp_1", "grp_1", null, 0);
    await imports.claimQueued("sgwimp_1");

    // Its runner renews the heartbeat right up to the limit
    jest.advanceTimersByTime(MAX_WAREHOUSE_IMPORT_RUN_MS - 1000);
    await imports.touchHeartbeat("sgwimp_1");
    expect(await imports.expireIfStale("sgwimp_1")).toBeNull();

    jest.advanceTimersByTime(2000);
    await imports.touchHeartbeat("sgwimp_1");
    expect(await imports.expireIfStale("sgwimp_1")).toMatchObject({
      status: "error",
      error:
        "The warehouse import ran for over an hour, so it was stopped. Try a shorter date range.",
    });
  });

  it("doesn't fail an import for running too long once it is publishing", async () => {
    useFakeClock();
    const imports = makeContext().models.savedGroupWarehouseImports;
    await insertImport("sgwimp_1", "grp_1", null, 0);
    await imports.claimQueued("sgwimp_1");

    jest.advanceTimersByTime(MAX_WAREHOUSE_IMPORT_RUN_MS - 1000);
    await imports.touchHeartbeat("sgwimp_1");
    expect(await imports.checkIn("sgwimp_1", { publish: true })).toMatchObject({
      status: "running",
    });

    // The copy outlasts the hour, with its heartbeat still renewed
    jest.advanceTimersByTime(2000);
    await imports.touchHeartbeat("sgwimp_1");
    expect(await imports.expireIfStale("sgwimp_1")).toBeNull();
  });

  it("tells an import that died early it stopped, not that it ran too long", async () => {
    const imports = makeContext().models.savedGroupWarehouseImports;
    // Started over an hour ago, but its process died minutes in
    await insertImport(
      "sgwimp_1",
      "grp_1",
      new Date(Date.now() - MAX_WAREHOUSE_IMPORT_RUN_MS - 1000),
      MAX_WAREHOUSE_IMPORT_RUN_MS - 5 * 60 * 1000,
    );

    expect(await imports.expireIfStale("sgwimp_1")).toMatchObject({
      status: "error",
      error: "The warehouse import stopped before it finished.",
    });
  });
});

describe("cancelling an expired import's query", () => {
  afterEach(() => jest.restoreAllMocks());

  it("cancels the warehouse query of an import that ran too long", async () => {
    const now = new Date();
    await getCollection("datasources").insertOne({
      id: "ds_1",
      organization: "org_1",
      name: "Warehouse",
      type: "snowflake",
      params: encryptParams({}),
      projects: [],
      settings: {},
      dateCreated: now,
      dateUpdated: now,
    });
    await getCollection("queries").insertOne({
      id: "qry_1",
      organization: "org_1",
      datasource: "ds_1",
      language: "sql",
      query: "SELECT 1",
      status: "running",
      externalId: "sf_query_1",
      dependencies: [],
      createdAt: now,
      startedAt: now,
      heartbeat: now,
      queryType: "populationImport",
    });
    // Its process is alive, but its query hasn't returned in over an hour
    await insertImport(
      "sgwimp_1",
      "grp_1",
      new Date(now.getTime() - MAX_WAREHOUSE_IMPORT_RUN_MS - 1000),
      0,
    );
    await getCollection("savedgroupwarehouseimports").updateOne(
      { id: "sgwimp_1" },
      {
        $set: {
          queries: [
            { name: "populationMembers", query: "qry_1", status: "running" },
          ],
        },
      },
    );
    const cancelQuery = jest
      .spyOn(Snowflake.prototype, "cancelQuery")
      .mockResolvedValue(undefined);
    jest
      .spyOn(Snowflake.prototype, "getExternalQueryStatus")
      .mockResolvedValue({ state: "failed", error: "cancelled" });

    const result = await getWarehouseImport(makeContext(), "grp_1", "sgwimp_1");

    expect(result.status).toBe("error");
    expect(cancelQuery).toHaveBeenCalledWith("sf_query_1", undefined);
    expect(
      await getCollection("queries").findOne({ id: "qry_1" }),
    ).toMatchObject({ status: "failed" });
  });
});

describe("SavedGroupWarehouseImportQueryRunner", () => {
  it("fails an import nobody polls once it has run too long, instead of publishing it", async () => {
    const context = makeContext();
    await insertImport(
      "sgwimp_1",
      "grp_1",
      new Date(Date.now() - MAX_WAREHOUSE_IMPORT_RUN_MS - 1000),
      0,
    );
    const model =
      await context.models.savedGroupWarehouseImports.getById("sgwimp_1");
    if (!model) throw new Error("Import not found");
    const integration = {
      datasource: { id: "ds_1", projects: [] },
    } as unknown as SourceIntegrationInterface;
    const runner = new SavedGroupWarehouseImportQueryRunner(
      context,
      model,
      integration,
      false,
    );

    // The query has returned and written its file
    const queryMap: QueryMap = new Map([
      [
        "populationMembers",
        {
          result: [{ memberCount: 1, bytes: 10 }],
        } as unknown as QueryInterface,
      ],
    ]);
    await expect(runner.runAnalysis(queryMap)).rejects.toThrow();

    expect(
      await getCollection("savedgroupwarehouseimports").findOne({
        id: "sgwimp_1",
      }),
    ).toMatchObject({
      status: "error",
      error:
        "The warehouse import ran for over an hour, so it was stopped. Try a shorter date range.",
    });
    expect(await getCollection("savedgroupuploads").countDocuments({})).toBe(0);
    expect(deleteFile).toHaveBeenCalledWith(
      "org_1/remote-saved-groups/grp_1/staging/sgwimp_1.csv",
    );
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
