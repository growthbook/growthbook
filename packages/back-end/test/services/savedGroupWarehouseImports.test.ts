import mongoose from "mongoose";
import { MongoMemoryServer } from "mongodb-memory-server";
import type { DataSourceInterface } from "shared/types/datasource";
import type { QueryInterface } from "shared/types/query";
import { ReqContextClass } from "back-end/src/services/context";
import { waitForIndexes } from "back-end/src/models/BaseModel";
import { getCollection } from "back-end/src/util/mongo.util";
import { deleteFile } from "back-end/src/services/files";
import { encryptParams } from "back-end/src/services/datasource";
import {
  failDeadImportsAndCount,
  getWarehouseImport,
  runWarehouseImport,
  startWarehouseImport,
} from "back-end/src/services/savedGroupWarehouseImports";
import {
  WAREHOUSE_IMPORT_TIME_LIMIT_MS,
  QUEUED_WAREHOUSE_IMPORT_STALE_MS,
  WAREHOUSE_IMPORT_STALE_MS,
} from "back-end/src/models/SavedGroupWarehouseImportModel";
import Snowflake from "back-end/src/integrations/Snowflake";
import Postgres from "back-end/src/integrations/Postgres";
import {
  SavedGroupWarehouseImportQueryRunner,
  type SavedGroupWarehouseImportParams,
} from "back-end/src/queryRunners/SavedGroupWarehouseImportQueryRunner";
import type { QueryMap } from "back-end/src/queryRunners/QueryExecutor";
import type { SourceIntegrationInterface } from "back-end/src/types/Integration";
import { logger } from "back-end/src/util/logger";
import { queueWarehouseImport } from "back-end/src/jobs/runSavedGroupWarehouseImport";
import { trackEventForContext } from "back-end/src/services/growthbook";

jest.mock("back-end/src/services/growthbook", () => ({
  ...jest.requireActual("back-end/src/services/growthbook"),
  trackEventForContext: jest.fn(),
}));
const trackedEvents = jest.mocked(trackEventForContext);

jest.mock("back-end/src/services/files", () => ({
  deleteFile: jest.fn(async () => undefined),
  // Reads the stream to its end, as a real upload would
  writeFileStream: jest.fn(
    async (_path: string, _type: string, chunks: AsyncIterable<unknown>) => {
      const reader = chunks[Symbol.asyncIterator]();
      while (!(await reader.next()).done);
    },
  ),
}));
jest.mock("back-end/src/jobs/runSavedGroupWarehouseImport", () => ({
  queueWarehouseImport: jest.fn(async () => undefined),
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
      "queries",
      "datasources",
      "experiments",
      "users",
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
      datasourceType: "snowflake",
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
    datasourceType: "snowflake",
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

describe("failDeadImportsAndCount", () => {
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
    trackedEvents.mockClear();

    expect(await failDeadImportsAndCount(context)).toBe(1);

    // Killed imports can still be split by warehouse
    expect(
      trackedEvents.mock.calls.map(([, name, props]) => [name, props]),
    ).toEqual([
      [
        "Saved Group Import Ended",
        expect.objectContaining({
          outcome: "expired",
          datasourceType: "snowflake",
        }),
      ],
      [
        "Saved Group Import Ended",
        expect.objectContaining({
          outcome: "expired",
          datasourceType: "snowflake",
        }),
      ],
    ]);

    const statuses = await getCollection("savedgroupwarehouseimports")
      .find({}, { sort: { id: 1 } })
      .map((doc) => doc.status)
      .toArray();
    expect(statuses).toEqual(["error", "error", "running"]);
    expect(deleteFile).toHaveBeenCalledTimes(2);
  });
});

describe("failIfDead", () => {
  it("tells an import that died early it stopped, not that it ran too long", async () => {
    const imports = makeContext().models.savedGroupWarehouseImports;
    // Started over an hour ago, but its process died minutes in
    await insertImport(
      "sgwimp_1",
      "grp_1",
      new Date(Date.now() - WAREHOUSE_IMPORT_TIME_LIMIT_MS - 1000),
      WAREHOUSE_IMPORT_TIME_LIMIT_MS - 5 * 60 * 1000,
    );

    expect(await imports.failIfDead("sgwimp_1")).toMatchObject({
      status: "error",
      error: "The warehouse import stopped before it finished.",
    });
  });
});

describe("SavedGroupWarehouseImportQueryRunner", () => {
  const overTimeLimit = () =>
    new Date(Date.now() - WAREHOUSE_IMPORT_TIME_LIMIT_MS - 1000);
  const timeLimitError =
    "The warehouse import ran for over an hour, so it was stopped. Try a shorter date range, or try again when fewer queries are running.";

  // Moves the clock, since the runner reloads its import from the database
  let clock: jest.SpyInstance | undefined;
  const passTimeLimit = () => {
    const now = Date.now.bind(Date);
    clock = jest
      .spyOn(Date, "now")
      .mockImplementation(() => now() + WAREHOUSE_IMPORT_TIME_LIMIT_MS + 1000);
  };
  afterEach(() => clock?.mockRestore());

  // Exposes the heartbeat, which otherwise only fires every 30 seconds
  class TestRunner extends SavedGroupWarehouseImportQueryRunner {
    public heartbeat() {
      this.onHeartbeat();
    }
  }

  const makeRunner = async (
    integration: SourceIntegrationInterface = {
      datasource: { id: "ds_1", type: "snowflake", projects: [] },
    } as unknown as SourceIntegrationInterface,
  ) => {
    const context = makeContext();
    const model =
      await context.models.savedGroupWarehouseImports.getById("sgwimp_1");
    if (!model) throw new Error("Import not found");
    return new TestRunner(context, model, integration, false);
  };

  const findImport = () =>
    getCollection("savedgroupwarehouseimports").findOne({ id: "sgwimp_1" });

  // The query has returned and written its file
  const writtenMembers: QueryMap = new Map([
    [
      "populationMembers",
      { result: [{ memberCount: 1, bytes: 10 }] } as unknown as QueryInterface,
    ],
  ]);

  it("stops an import whose query never returns, and cancels the query", async () => {
    await insertImport("sgwimp_1", "grp_1", new Date(), 0);
    const integration = new Snowflake(makeContext(), {
      id: "ds_1",
      type: "snowflake",
      organization: "org_1",
      params: encryptParams({}),
      projects: [],
      settings: {},
    } as unknown as DataSourceInterface);
    jest
      .spyOn(integration, "getPopulationMembersQuery")
      .mockReturnValue("SELECT unit_id");
    let failQuery = (_: Error) => {};
    const registered = new Promise<void>((resolve) => {
      integration.streamQuery = async function* (_sql, setExternalId) {
        await setExternalId?.("query_1");
        const hung = new Promise<void>((_, reject) => {
          failQuery = reject;
        });
        resolve();
        await hung;
        yield [{ unit_id: "u_1" }];
        return undefined;
      };
    });
    const cancelQuery = jest.spyOn(integration, "cancelQuery");
    const cancelled = new Promise<void>((resolve) => {
      cancelQuery.mockImplementation(async () => {
        failQuery(new Error("Canceled"));
        resolve();
      });
    });
    const runner = await makeRunner(integration);
    await runner.startAnalysis({
      attributeKey: "user_id",
    } as SavedGroupWarehouseImportParams);
    await registered;

    passTimeLimit();
    // Rejects, or resolves if a refresh sees the failed import first
    const finished = runner.waitForResults().catch(() => undefined);
    runner.heartbeat();
    await Promise.all([finished, cancelled]);

    expect(await findImport()).toMatchObject({
      status: "error",
      error: timeLimitError,
    });
    expect(cancelQuery).toHaveBeenCalledWith("query_1", undefined);
    // The query's own record gives the same reason, not a cancel by a user
    expect(
      await getCollection("queries").findOne({ externalId: "query_1" }),
    ).toMatchObject({ status: "failed", error: timeLimitError });
  });

  it("doesn't publish an import whose query returned after the time limit", async () => {
    await insertImport("sgwimp_1", "grp_1", overTimeLimit(), 0);
    const runner = await makeRunner();
    const logInfo = jest.spyOn(logger, "info");
    trackedEvents.mockClear();

    await expect(runner.runAnalysis(writtenMembers)).rejects.toThrow();

    expect(trackedEvents).toHaveBeenCalledWith(
      expect.anything(),
      "Saved Group Import Ended",
      {
        outcome: "timeLimit",
        datasourceType: "snowflake",
        durationMs: expect.any(Number),
        members: null,
        bytes: null,
      },
    );

    expect(logInfo).toHaveBeenCalledWith(
      expect.objectContaining({
        event: "warehouse_import_ended",
        outcome: "timeLimit",
      }),
      expect.any(String),
    );

    expect(await findImport()).toMatchObject({
      status: "error",
      error: timeLimitError,
    });
    expect(await getCollection("savedgroupuploads").countDocuments({})).toBe(0);
    expect(deleteFile).toHaveBeenCalledWith(
      "org_1/remote-saved-groups/grp_1/staging/sgwimp_1.csv",
    );
  });

  it("doesn't apply the time limit once publishing has started", async () => {
    await insertImport("sgwimp_1", "grp_1", new Date(), 0);
    const runner = await makeRunner();
    // Its version is already recorded, so publishing returns it
    await getCollection("savedgroupuploads").insertOne({
      id: "sgu_1",
      organization: "org_1",
      savedGroupId: "grp_1",
      version: 4,
      sourceKey: "org_1/remote-saved-groups/grp_1/staging/sgwimp_1.csv",
      fileKey: "org_1/remote-saved-groups/grp_1/uploads/copy.csv",
      size: 10,
      createdBy: "u_1",
      status: { type: "valid", idCount: 1 },
      dateCreated: new Date(),
      dateUpdated: new Date(),
    });

    await runner.runAnalysis(writtenMembers);
    passTimeLimit();
    // The runner repeats this when it can't save the published version
    await expect(runner.runAnalysis(writtenMembers)).resolves.toMatchObject({
      uploadVersion: 4,
    });

    expect(await findImport()).toMatchObject({ status: "running" });
  });
});

describe("runWarehouseImport", () => {
  it("fails an import that waited in the queue past its limit, instead of running it", async () => {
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
  it("lets one job start a queued import, which then counts as dead on the running limit", async () => {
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
    expect(await imports.failIfDead("sgwimp_1")).toBeNull();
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
    expect(await imports.failIfDead("sgwimp_1")).toMatchObject({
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

  it("refuses a Population that isn't in every Project the group is in", async () => {
    await getCollection("savedgroups").updateOne(
      { id: "grp_1" },
      { $set: { projects: ["prj_a", "prj_b"] } },
    );
    await getCollection("populations").updateOne(
      { id: "pop_1" },
      { $set: { projects: ["prj_a"] } },
    );

    await expect(
      startWarehouseImport(makeContext(), "grp_1", {
        type: "population",
        populationId: "pop_1",
        unit: "user_id",
        dateRange: { predefined: "last30Days" },
      }),
    ).rejects.toThrow(
      "This Population isn't in every Project this Saved Group is in.",
    );
    expect(
      await getCollection("savedgroupwarehouseimports").countDocuments(),
    ).toBe(0);
  });

  it("refuses a Project-scoped Population for a group in all Projects", async () => {
    await getCollection("populations").updateOne(
      { id: "pop_1" },
      { $set: { projects: ["prj_a"] } },
    );

    await expect(
      startWarehouseImport(makeContext(), "grp_1", {
        type: "population",
        populationId: "pop_1",
        unit: "user_id",
        dateRange: { predefined: "last30Days" },
      }),
    ).rejects.toThrow(
      "This Population isn't in every Project this Saved Group is in.",
    );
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
  describe("from an experiment Population", () => {
    const start = () =>
      startWarehouseImport(makeContext(), "grp_1", {
        type: "population",
        populationId: "pop_1",
        unit: "user_id",
        dateRange: { predefined: "last30Days" },
      });
    const experimentStep = {
      source: { type: "experimentExposure", experimentId: "exp_1" },
      phase: 0,
    };
    const insertExperiment = (trackingKey = "checkout-layout") => {
      const now = new Date();
      return getCollection("experiments").insertOne({
        id: "exp_1",
        organization: "org_1",
        name: "Checkout layout",
        trackingKey,
        type: "standard",
        datasource: "ds_1",
        exposureQueryId: "user_id",
        phases: [
          {
            name: "Main",
            dateStarted: new Date("2026-01-01"),
          },
        ],
        variations: [],
        dateCreated: now,
        dateUpdated: now,
      });
    };

    beforeEach(async () => {
      const now = new Date();
      await getCollection("datasources").insertOne({
        id: "ds_1",
        organization: "org_1",
        name: "Warehouse",
        type: "postgres",
        params: encryptParams({}),
        projects: [],
        settings: {
          userIdTypes: [{ userIdType: "user_id", attributes: ["user_id"] }],
          queries: {
            exposure: [
              {
                id: "user_id",
                name: "Logged-in users",
                userIdType: "user_id",
                query:
                  "SELECT user_id, timestamp, experiment_id, variation_id FROM viewed",
                dimensions: [],
              },
            ],
          },
        },
        dateCreated: now,
        dateUpdated: now,
      });
      await getCollection("populations").updateOne(
        { id: "pop_1" },
        { $set: { steps: [experimentStep] } },
      );
    });

    it("queues an import of the step as it is now", async () => {
      await insertExperiment();

      const record = await start();

      expect(record.source.populationSnapshot).toEqual([
        { ...experimentStep, phaseStartDate: "2026-01-01T00:00:00.000Z" },
      ]);
      expect(queueWarehouseImport).toHaveBeenCalledWith("org_1", record.id);
    });

    // The job runs the import as the member who started it.
    const insertStarter = async () => {
      await getCollection("organizations").insertOne({
        ...makeContext().org,
      });
      await getCollection("users").insertOne({
        id: "u_1",
        email: "admin@example.com",
        name: "Admin",
      });
    };

    const runAndCaptureQuery = async () => {
      await insertStarter();
      const queried = jest
        .spyOn(Postgres.prototype, "runQuery")
        .mockRejectedValue(new Error("Stopped once the query was captured"));
      const record = await start();

      await runWarehouseImport("org_1", record.id);

      expect(
        (await getCollection("savedgroupwarehouseimports").findOne({}))?.error,
      ).toBe("Stopped once the query was captured");
      const [sql] = queried.mock.calls[0];
      return sql;
    };

    it("queries the units first exposed to the experiment in the import's dates", async () => {
      await insertExperiment();
      const sql = await runAndCaptureQuery();
      expect(sql).toContain("experiment_id = 'checkout-layout'");
      expect(sql).toMatch(
        /gb_member_entered_at >= .*\n?.*AND gb_member_entered_at <= /,
      );
      expect(sql).toContain("AS unit_id");
    });

    it("fails instead of importing another phase when the experiment's phases change while it waits", async () => {
      await insertExperiment();
      await insertStarter();
      const queried = jest.spyOn(Postgres.prototype, "runQuery");
      const record = await start();
      await getCollection("experiments").updateOne(
        { id: "exp_1" },
        {
          $push: {
            phases: {
              $each: [{ name: "Restart", dateStarted: new Date("2026-03-01") }],
              $position: 0,
            },
          },
        },
      );

      await runWarehouseImport("org_1", record.id);

      expect(
        (await getCollection("savedgroupwarehouseimports").findOne({}))?.error,
      ).toBe(
        "The phases of experiment exp_1 changed since this Population was copied, so it would now use another phase's members. Start a new import.",
      );
      expect(queried).not.toHaveBeenCalled();
    });

    it("keeps template syntax in a tracking key as text in the query", async () => {
      await insertExperiment("checkout-{{startDate}}");
      const sql = await runAndCaptureQuery();
      expect(sql).toContain("experiment_id = 'checkout-{{startDate}}'");
    });

    it("refuses an experiment the starter can't read", async () => {
      await expect(start()).rejects.toThrow("Experiment exp_1 not found.");
      expect(
        await getCollection("savedgroupwarehouseimports").countDocuments(),
      ).toBe(0);
    });
  });
});
