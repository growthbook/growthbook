import { Agenda, Job } from "agenda";
import { MongoBackend } from "@agendajs/mongo-backend";
import { Collection, ObjectId } from "mongodb";
import mongoose from "mongoose";
import addRefreshFactTableColumnsJob, {
  queueFactTableColumnsRefresh,
  queueFactTableColumnsRefreshAt,
  queueScheduledFactTableColumnsRefreshes,
} from "back-end/src/jobs/refreshFactTableColumns";
import { getMongoDb } from "back-end/src/util/mongo.util";
import { factTableFactory } from "back-end/test/factories/FactTable.factory";
import { connectTestMongo, disconnectTestMongo } from "../test-helpers";

const DAY_MS = 24 * 60 * 60 * 1000;
const factTable = { id: "ftb_1", organization: "org_1" };

let agenda: Agenda;
const agendaJobs = () => getMongoDb().collection("agendaJobs");
const firstJob = async (name: string) =>
  new Job(agenda, (await agenda.queryJobs({ name })).jobs[0]);

beforeAll(async () => {
  await connectTestMongo();
}, 60000);

afterAll(async () => {
  await disconnectTestMongo();
});

beforeEach(async () => {
  agenda = new Agenda({
    backend: new MongoBackend({ mongo: getMongoDb(), ensureIndex: false }),
  });
  await agenda.ready;
});

afterEach(async () => {
  await agenda.stop();
  await getMongoDb().dropDatabase();
});

describe("the weekly fact table refresh sweep", () => {
  const sweepJobs = () =>
    agendaJobs()
      .find({ name: "queueScheduledFactTableColumnsRefreshes" })
      .toArray();

  it("keeps its next run when the server restarts", async () => {
    await addRefreshFactTableColumnsJob(agenda);
    const nextRunAt = new Date(Date.now() + 3 * DAY_MS);
    await agendaJobs().updateMany(
      { name: "queueScheduledFactTableColumnsRefreshes" },
      { $set: { nextRunAt } },
    );

    await addRefreshFactTableColumnsJob(agenda);

    const jobs = await sweepJobs();
    expect(jobs).toHaveLength(1);
    expect(jobs[0].nextRunAt).toEqual(nextRunAt);
  });

  it("keeps one sweep when another instance inserted it too", async () => {
    await addRefreshFactTableColumnsJob(agenda);
    const [sweep] = await sweepJobs();
    // A later id; ids made in the same second don't sort by creation
    await agendaJobs().insertOne({
      ...sweep,
      _id: ObjectId.createFromTime(
        sweep._id.getTimestamp().getTime() / 1000 + 1,
      ),
    });

    await addRefreshFactTableColumnsJob(agenda);

    expect((await sweepJobs()).map((j) => j._id)).toEqual([sweep._id]);
  });

  it("uses a changed refresh interval", async () => {
    await addRefreshFactTableColumnsJob(agenda, 168);
    await addRefreshFactTableColumnsJob(agenda, 24);

    const jobs = await sweepJobs();
    expect(jobs.map((j) => j.repeatInterval)).toEqual(["24 hours"]);
  });
});

describe("queueFactTableColumnsRefreshAt", () => {
  const refreshJobs = () =>
    agendaJobs().find({ name: "refreshFactTableColumns" }).toArray();

  beforeEach(async () => {
    await addRefreshFactTableColumnsJob(agenda);
  });

  // Event forwarder syncs push the refresh out until the warehouse has the
  // new columns
  it("moves a pending refresh to the latest runAt", async () => {
    const sooner = new Date(Date.now() + DAY_MS);
    const later = new Date(Date.now() + 3 * DAY_MS);
    await queueFactTableColumnsRefreshAt(factTable, sooner);
    await queueFactTableColumnsRefreshAt(factTable, later);

    expect((await refreshJobs()).map((j) => j.nextRunAt)).toEqual([later]);
  });

  it("schedules a refresh that already ran or is due later", async () => {
    await queueFactTableColumnsRefresh(factTable);
    await agendaJobs().updateMany(
      { name: "refreshFactTableColumns" },
      { $set: { nextRunAt: null } },
    );
    const runAt = new Date(Date.now() + 3 * DAY_MS);
    await queueFactTableColumnsRefreshAt(factTable, runAt);
    expect((await refreshJobs()).map((j) => j.nextRunAt)).toEqual([runAt]);

    const sooner = new Date(Date.now() + DAY_MS);
    await queueFactTableColumnsRefreshAt(factTable, sooner);
    expect((await refreshJobs()).map((j) => j.nextRunAt)).toEqual([sooner]);
  });
});

describe("queueScheduledFactTableColumnsRefreshes", () => {
  const refreshJobs = async () =>
    new Map(
      (
        await agendaJobs().find({ name: "refreshFactTableColumns" }).toArray()
      ).map((j) => [j.factTableId, j.nextRunAt]),
    );

  beforeEach(async () => {
    await addRefreshFactTableColumnsJob(agenda);
  });

  it("spreads refreshes over the period, keeps pending ones, and skips archived tables", async () => {
    await mongoose.connection
      .db!.collection("facttables")
      .insertMany([
        factTableFactory.build({ id: "ftb_new" }),
        factTableFactory.build({ id: "ftb_later" }),
        factTableFactory.build({ id: "ftb_due" }),
        factTableFactory.build({ id: "ftb_new_2" }),
        factTableFactory.build({ id: "ftb_archived", archived: true }),
      ]);
    // An event forwarder sync waiting for the warehouse
    const later = new Date(Date.now() + 30 * DAY_MS);
    await queueFactTableColumnsRefreshAt(
      { id: "ftb_later", organization: "org_1" },
      later,
    );
    await queueFactTableColumnsRefresh({
      id: "ftb_due",
      organization: "org_1",
    });
    const due = (await refreshJobs()).get("ftb_due");

    await queueScheduledFactTableColumnsRefreshes();

    const jobs = await refreshJobs();
    expect([...jobs.keys()].sort()).toEqual([
      "ftb_due",
      "ftb_later",
      "ftb_new",
      "ftb_new_2",
    ]);
    expect(jobs.get("ftb_due")).toEqual(due);
    expect(jobs.get("ftb_later")).toEqual(later);
    const first = jobs.get("ftb_new").getTime();
    const last = jobs.get("ftb_new_2").getTime();
    expect(last).toBeGreaterThan(first);
    expect(last - first).toBeLessThan(7 * DAY_MS);
  });

  it("schedules nothing that a refresh running during the sweep overwrites when it finishes", async () => {
    await mongoose.connection
      .db!.collection("facttables")
      .insertOne(factTableFactory.build({ id: "ftb_running" }));
    await queueFactTableColumnsRefresh({
      id: "ftb_running",
      organization: "org_1",
    });
    await agendaJobs().updateMany(
      { name: "refreshFactTableColumns" },
      { $set: { lockedAt: new Date() } },
    );
    const job = await firstJob("refreshFactTableColumns");
    const stored = async () => {
      const j = await agendaJobs().findOne({
        name: "refreshFactTableColumns",
      });
      return { nextRunAt: j!.nextRunAt, scheduled: j!.data.scheduled };
    };
    let afterSweep: Awaited<ReturnType<typeof stored>> | null = null;
    agenda.definitions.refreshFactTableColumns.fn = async () => {
      await queueScheduledFactTableColumnsRefreshes();
      afterSweep = await stored();
    };

    await job.run();

    expect(await stored()).toEqual(afterSweep);
  });

  it("recreates a refresh that was cleaned up after it ran", async () => {
    await mongoose.connection
      .db!.collection("facttables")
      .insertOne(factTableFactory.build({ id: "ftb_ran" }));
    await queueFactTableColumnsRefresh({
      id: "ftb_ran",
      organization: "org_1",
    });
    await agendaJobs().updateMany(
      { name: "refreshFactTableColumns" },
      { $set: { nextRunAt: null } },
    );
    // Old job cleanup deletes the finished job after the sweep has read it
    const collection = agendaJobs();
    const bulkWrite = collection.bulkWrite.bind(collection);
    jest
      .spyOn(Collection.prototype, "bulkWrite")
      .mockImplementationOnce(async (...args) => {
        await collection.deleteMany({
          name: "refreshFactTableColumns",
        });
        return bulkWrite(...args);
      });
    const before = Date.now();

    await queueScheduledFactTableColumnsRefreshes();

    const jobs = await agendaJobs()
      .find({ name: "refreshFactTableColumns" })
      .toArray();
    expect(jobs).toHaveLength(1);
    expect(jobs[0].data).toMatchObject({ scheduled: true });
    expect(jobs[0].nextRunAt.getTime()).toBeGreaterThanOrEqual(before);
    expect(jobs[0].nextRunAt.getTime()).toBeLessThanOrEqual(Date.now());
  });
});

describe("a queued refresh of an archived fact table", () => {
  const facttables = () => mongoose.connection.db!.collection("facttables");
  // Runs the queued job; the table's datasource is gone, so a run that isn't
  // skipped clears the pending status with an error
  async function runQueuedRefresh(factTableId: string) {
    const job = await agendaJobs().findOne({
      name: "refreshFactTableColumns",
      factTableId,
    });
    await agenda.definitions.refreshFactTableColumns.fn(
      new Job(agenda, {
        name: "refreshFactTableColumns",
        type: "normal",
        data: job!.data,
      }),
      () => undefined,
    );
    return facttables().findOne({ id: factTableId });
  }

  beforeEach(async () => {
    await addRefreshFactTableColumnsJob(agenda);
    await mongoose.connection.db!.collection("organizations").insertOne({
      id: "org_1",
      name: "Org",
      ownerEmail: "",
      url: "",
      dateCreated: new Date(),
      members: [],
      invites: [],
      settings: {},
    });
  });

  it("still runs when a user asked for it, so the table isn't left pending", async () => {
    await facttables().insertOne(
      factTableFactory.build({
        id: "ftb_archived",
        archived: true,
        columnRefreshPending: true,
      }),
    );
    await queueFactTableColumnsRefresh({
      id: "ftb_archived",
      organization: "org_1",
    });

    expect(await runQueuedRefresh("ftb_archived")).toMatchObject({
      columnRefreshPending: false,
      columnsError: "Datasource not found",
    });
  });

  it("is skipped when the sweep queued it", async () => {
    await facttables().insertMany([
      factTableFactory.build({ id: "ftb_swept" }),
      factTableFactory.build({ id: "ftb_ran" }),
    ]);
    // A refresh a user asked for earlier, which already ran
    await queueFactTableColumnsRefresh({
      id: "ftb_ran",
      organization: "org_1",
    });
    await agendaJobs().updateOne(
      { name: "refreshFactTableColumns", factTableId: "ftb_ran" },
      { $set: { nextRunAt: null } },
    );
    await queueScheduledFactTableColumnsRefreshes();
    await facttables().updateMany({}, { $set: { archived: true } });

    for (const id of ["ftb_swept", "ftb_ran"]) {
      expect((await runQueuedRefresh(id))?.columnsError).toBeUndefined();
    }
  });
});

describe("a finished refresh", () => {
  const HOUR_MS = 60 * 60 * 1000;
  const facttables = () => mongoose.connection.db!.collection("facttables");
  const storedJob = async () =>
    (await agendaJobs().findOne({ name: "refreshFactTableColumns" }))!;

  beforeEach(async () => {
    await addRefreshFactTableColumnsJob(agenda, 24);
    await mongoose.connection.db!.collection("organizations").insertOne({
      id: "org_1",
      name: "Org",
      ownerEmail: "",
      url: "",
      dateCreated: new Date(),
      members: [],
      invites: [],
      settings: {},
    });
    // Its detection query fails, so a run finishes without a warehouse
    await mongoose.connection.db!.collection("datasources").insertOne({
      id: "test-datasource",
      organization: "org_1",
      type: "unknown",
      params: "",
      settings: {},
      dateCreated: new Date(),
      dateUpdated: new Date(),
    });
    await facttables().insertOne(factTableFactory.build({ id: "ftb_1" }));
  });

  it("keeps a swept table's slot for the next period", async () => {
    await queueScheduledFactTableColumnsRefreshes(24);
    const job = await firstJob("refreshFactTableColumns");

    await job.run();

    const stored = await storedJob();
    expect(stored.data.scheduled).toBe(true);
    expect(stored.nextRunAt.getTime() - stored.lastRunAt.getTime()).toBe(
      24 * HOUR_MS,
    );
  });

  it("keeps a refresh queued while it ran", async () => {
    await queueScheduledFactTableColumnsRefreshes(24);
    const job = await firstJob("refreshFactTableColumns");
    const definition = agenda.definitions.refreshFactTableColumns;
    const refresh = definition.fn;
    const queuedAt = new Date(Date.now() + HOUR_MS);
    definition.fn = async (j: typeof job) => {
      // An event forwarder sync
      await queueFactTableColumnsRefreshAt(factTable, queuedAt);
      await refresh(j);
    };

    await job.run();

    const stored = await storedJob();
    expect(stored.nextRunAt).toEqual(queuedAt);
    expect(stored.data.scheduled).toBeUndefined();
  });
});
