import { once } from "node:events";
import { setTimeout as delay } from "node:timers/promises";
import Agenda, { Job } from "agenda";
import mongoose from "mongoose";
import { CommandStartedEvent } from "mongodb";
import {
  createAgenda,
  drainAgenda,
  onJobFailure,
  getAgendaJobs as jobs,
} from "back-end/src/services/queueing";
import { disconnectTestMongo, testMongoUri } from "../test-helpers";

let worker: Agenda;
let replacement: Agenda;

beforeAll(async () => {
  await mongoose.connect(testMongoUri(), { monitorCommands: true });
}, 60000);

beforeEach(() => {
  worker = createAgenda();
  replacement = createAgenda();
});

afterEach(async () => {
  await Promise.all([worker.stop(), replacement.stop()]);
  await jobs().deleteMany({});
});

afterAll(disconnectTestMongo);

it("polls existing jobs using a single sort field supported by Cosmos DB", async () => {
  const sorts: unknown[] = [];
  function capture({ commandName, command }: CommandStartedEvent) {
    if (
      commandName === "findAndModify" &&
      command.findAndModify === "agendaJobs" &&
      command.sort
    ) {
      sorts.push(
        command.sort instanceof Map
          ? Object.fromEntries(command.sort)
          : command.sort,
      );
    }
  }
  const client = mongoose.connection.getClient();
  client.on("commandStarted", capture);
  try {
    worker.define("poll", async () => {});
    await replacement.now("poll", {});
    const done = once(worker, "complete:poll");
    await worker.start();
    await done;
    expect(sorts.length).toBeGreaterThan(0);
    for (const sort of sorts) expect(sort).toEqual({ nextRunAt: 1 });
  } finally {
    client.off("commandStarted", capture);
  }
});

it("finishes a running job and hands prefetched work to the next worker once", async () => {
  const finish = Promise.withResolvers<void>();
  const runs: string[] = [];
  type PushJob = Job<{ id: number }>;
  worker.define("push", { concurrency: 1 }, async (job: PushJob) => {
    runs.push("first:" + job.attrs.data.id);
    await finish.promise;
  });
  replacement.define("push", async (job: PushJob) => {
    runs.push("second:" + job.attrs.data.id);
  });
  await worker.schedule(new Date(Date.now() - 2000), "push", { id: 1 });
  await worker.schedule(new Date(Date.now() - 1000), "push", { id: 2 });
  const started = once(worker, "start:push");
  await worker.start();
  await started;
  const done = once(worker, "complete:push");
  const draining = drainAgenda(worker, 3000);
  const newJobDone = once(replacement, "complete:push");
  let delivered: Promise<unknown[]>;
  try {
    await replacement.now("push", { id: 3 });
    replacement.processEvery("0.1 seconds");
    await replacement.start();
    await newJobDone;
    delivered = once(replacement, "complete:push");
    expect(runs).toEqual(["first:1", "second:3"]);
    expect(await jobs().countDocuments({ lockedAt: { $ne: null } })).toBe(2);
  } finally {
    finish.resolve();
    await done;
  }
  expect(await draining).toBe(true);
  await delivered;
  expect(runs).toEqual(["first:1", "second:3", "second:2"]);
  expect(
    await jobs().countDocuments({
      lastFinishedAt: { $type: "date" },
      lockedAt: null,
    }),
  ).toBe(3);
});

it("preserves a renewed lock through timeout and recovers the interrupted job after expiry", async () => {
  const finish = Promise.withResolvers<void>();
  const renewed = Promise.withResolvers<Date>();
  worker.define("slow", async (job: Job) => {
    await job.touch();
    if (!job.attrs.lockedAt) throw new Error("Missing renewed lock");
    renewed.resolve(job.attrs.lockedAt);
    await finish.promise;
  });
  await worker.now("slow", {});
  await worker.start();
  const renewedAt = await renewed.promise;
  const done = once(worker, "complete:slow");
  try {
    expect(await drainAgenda(worker, 40)).toBe(false);
    const interrupted = await jobs().findOne({ name: "slow" });
    expect(renewedAt).toBeInstanceOf(Date);
    expect(interrupted?.lockedAt).toEqual(renewedAt);
    expect(interrupted?.nextRunAt).toBeNull();
    await jobs().updateOne(
      { name: "slow" },
      { $set: { lockedAt: new Date(0) } },
    );
    replacement.define("slow", async () => {});
    const recovered = once(replacement, "complete:slow");
    await replacement.start();
    await recovered;
    expect(await jobs().findOne({ name: "slow" })).toMatchObject({
      lockedAt: null,
      lastFinishedAt: expect.any(Date),
    });
  } finally {
    finish.resolve();
    await done;
  }
});

it("finishes a recurring job after a failed heartbeat and preserves its next run on restart", async () => {
  const finish = Promise.withResolvers<void>();
  worker.define("sweep", async () => finish.promise);
  await worker.every("1 hour", "sweep");
  const started = once(worker, "start:sweep");
  await worker.start();
  const [job] = await started;
  const before = await jobs().findOne({ name: "sweep" });
  const draining = drainAgenda(worker, 3000);
  const done = once(worker, "complete:sweep");
  try {
    // Reject lock renewals in MongoDB while still allowing the final unlock.
    await mongoose.connection.db.command({
      collMod: "agendaJobs",
      validator: { lockedAt: null },
    });
    await expect(job.touch()).rejects.toMatchObject({ code: 121 });
    expect(await Promise.race([draining, delay(50, "waiting")])).toBe(
      "waiting",
    );
  } finally {
    finish.resolve();
    await done;
    await mongoose.connection.db.command({
      collMod: "agendaJobs",
      validator: {},
    });
  }
  expect(await draining).toBe(true);
  expect(await jobs().findOne({ name: "sweep" })).toMatchObject({
    lockedAt: null,
    lastFinishedAt: expect.any(Date),
  });
  replacement.define("sweep", async () => {});
  await replacement.every("1 hour", "sweep");
  expect(await jobs().find({ name: "sweep" }).toArray()).toEqual([
    expect.objectContaining({
      _id: before?._id,
      nextRunAt: before?.nextRunAt,
      lastFinishedAt: expect.any(Date),
    }),
  ]);
});

it("waits for an asynchronous failure handler to save a retry before restart", async () => {
  const save = Promise.withResolvers<void>();
  worker.define("retry", async () => {
    throw new Error("temporary failure");
  });
  onJobFailure(worker, "retry", async (job) => {
    await save.promise;
    job.schedule(new Date());
    await job.save();
  });
  const failed = once(worker, "fail:retry");
  await worker.now("retry", {});
  await worker.start();
  await failed;
  const draining = drainAgenda(worker, 3000);
  try {
    expect(await Promise.race([draining, delay(50, "waiting")])).toBe(
      "waiting",
    );
  } finally {
    save.resolve();
  }
  expect(await draining).toBe(true);
  replacement.define("retry", async () => {});
  const retried = once(replacement, "complete:retry");
  await replacement.start();
  await retried;
  expect(await jobs().findOne({ name: "retry" })).toMatchObject({
    failCount: 1,
    lastFinishedAt: expect.any(Date),
    nextRunAt: null,
  });
});
