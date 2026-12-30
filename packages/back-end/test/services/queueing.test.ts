import { fork } from "node:child_process";
import path from "node:path";
import { once } from "node:events";
import { setTimeout as delay } from "node:timers/promises";
import Agenda, { Job } from "agenda";
import mongoose from "mongoose";
import type { CommandStartedEvent } from "mongodb";
import {
  createAgenda,
  drainAgenda,
  getAgendaJobs as jobs,
} from "back-end/src/services/queueing";
import { disconnectTestMongo, testMongoUri } from "../test-helpers";

let mongoUri: string;
let worker: Agenda;
let replacement: Agenda;

beforeAll(async () => {
  mongoUri = testMongoUri();
  await mongoose.connect(mongoUri, { monitorCommands: true });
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

it("hands prefetched work to the replacement while a running job drains", async () => {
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
  const draining = drainAgenda(worker, AbortSignal.timeout(3000));
  try {
    const delivered = once(replacement, "complete:push");
    replacement.processEvery("0.1 seconds");
    await replacement.start();
    expect(
      await Promise.race([draining, delivered.then(() => "delivered")]),
    ).toBe("delivered");
    expect(runs).toEqual(["first:1", "second:2"]);
    expect(await jobs().countDocuments({ lockedAt: { $ne: null } })).toBe(1);
  } finally {
    finish.resolve();
    await done;
  }
  expect(await draining).toBe(true);
  expect(
    await jobs().countDocuments({
      lastFinishedAt: { $type: "date" },
      lockedAt: null,
    }),
  ).toBe(2);
});

it("releases a lock acquired by a poll already in flight at shutdown", async () => {
  worker.define("poll", async () => {});
  await worker.now("poll", {});
  const client = mongoose.connection.getClient();
  const drained = Promise.withResolvers<boolean>();
  function onCommand({ command }: CommandStartedEvent) {
    if (command.findAndModify !== "agendaJobs") return;
    client.off("commandStarted", onCommand);
    drained.resolve(drainAgenda(worker, AbortSignal.timeout(3000)));
  }
  client.on("commandStarted", onCommand);
  try {
    await worker.start();
    expect(await drained.promise).toBe(true);
    expect(await jobs().findOne({ name: "poll" })).toMatchObject({
      lockedAt: null,
      nextRunAt: expect.any(Date),
    });
  } finally {
    client.off("commandStarted", onCommand);
  }
});

it("leaves a prefetched job alone if another worker has already reclaimed its lock", async () => {
  const finish = Promise.withResolvers<void>();
  worker.define("push", { concurrency: 1 }, async () => finish.promise);
  await worker.schedule(new Date(Date.now() - 2000), "push", { id: 1 });
  await worker.schedule(new Date(Date.now() - 1000), "push", { id: 2 });
  const started = once(worker, "start:push");
  await worker.start();
  await started;
  const done = once(worker, "complete:push");
  const reclaimedAt = new Date(Date.now() + 1000);
  try {
    const claimed = await jobs().updateOne(
      { "data.id": 2, lockedAt: { $ne: null } },
      { $set: { lockedAt: reclaimedAt } },
    );
    expect(claimed.matchedCount).toBe(1);
    const draining = drainAgenda(worker, AbortSignal.timeout(3000));
    finish.resolve();
    expect(await draining).toBe(true);
    expect(await jobs().findOne({ "data.id": 2 })).toMatchObject({
      lockedAt: reclaimedAt,
    });
  } finally {
    finish.resolve();
    await done;
  }
});

it("preserves a renewed lock through timeout and recovers the interrupted job after expiry", async () => {
  const finish = Promise.withResolvers<void>();
  const renewed = Promise.withResolvers<Date>();
  worker.define("slow", { concurrency: 1 }, async (job: Job) => {
    await job.touch();
    if (!job.attrs.lockedAt) throw new Error("Missing renewed lock");
    renewed.resolve(job.attrs.lockedAt);
    await finish.promise;
  });
  await worker.schedule(new Date(Date.now() - 1000), "slow", { id: 1 });
  await worker.now("slow", { id: 2 });
  await worker.start();
  const renewedAt = await renewed.promise;
  const done = once(worker, "complete:slow");
  try {
    expect(await jobs().countDocuments({ lockedAt: { $ne: null } })).toBe(2);
    expect(await drainAgenda(worker, AbortSignal.timeout(150))).toBe(false);
    expect(await jobs().findOne({ "data.id": 2 })).toMatchObject({
      lockedAt: null,
    });
    const interrupted = await jobs().findOne({ "data.id": 1 });
    expect(renewedAt).toBeInstanceOf(Date);
    expect(interrupted?.lockedAt).toEqual(renewedAt);
    expect(interrupted?.nextRunAt).toBeNull();
    replacement.define("slow", async () => {});
    replacement.processEvery("0.1 seconds");
    const queued = once(replacement, "complete:slow");
    await replacement.start();
    const [delivered] = await queued;
    expect(delivered.attrs.data.id).toBe(2);
    const recovered = once(replacement, "complete:slow");
    await jobs().updateOne(
      { "data.id": 1 },
      { $set: { lockedAt: new Date(0) } },
    );
    const [retried] = await recovered;
    expect(retried.attrs.data.id).toBe(1);
    expect(await jobs().findOne({ "data.id": 1 })).toMatchObject({
      lockedAt: null,
      lastFinishedAt: expect.any(Date),
    });
  } finally {
    finish.resolve();
    await done;
  }
});

it("keeps an interrupted one-off recoverable when the worker that reclaimed it shuts down before starting it", async () => {
  const finish = Promise.withResolvers<void>();
  worker.define("push", { concurrency: 1 }, async () => finish.promise);
  await worker.schedule(new Date(Date.now() - 1000), "push", { id: 1 });
  await worker.now("push", { id: 2 });
  await jobs().updateOne(
    { "data.id": 2 },
    { $set: { nextRunAt: null, lockedAt: new Date(0) } },
  );
  worker.processEvery("0.1 seconds");
  const started = once(worker, "start:push");
  await worker.start();
  await started;
  const done = once(worker, "complete:push");
  const reclaimed = { "data.id": 2, lockedAt: { $gt: new Date(0) } };
  try {
    while (!(await jobs().countDocuments(reclaimed))) await delay(10);
    expect(await drainAgenda(worker, AbortSignal.timeout(150))).toBe(false);
    expect(await jobs().findOne({ "data.id": 2 })).toMatchObject({
      nextRunAt: null,
      lockedAt: expect.any(Date),
    });
    await jobs().updateOne(
      { "data.id": 2 },
      { $set: { lockedAt: new Date(0) } },
    );
    replacement.define("push", async () => {});
    replacement.processEvery("0.1 seconds");
    const recovered = once(replacement, "complete:push");
    await replacement.start();
    const [job] = await recovered;
    expect(job.attrs.data.id).toBe(2);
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
  const draining = drainAgenda(worker, AbortSignal.timeout(3000));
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

async function stopWorker(
  mode: "blocked" | "retry",
  signal: "SIGTERM" | "SIGUSR2",
) {
  const child = fork(
    path.join(__dirname, "fixtures/agendaShutdown.ts"),
    [mode, signal],
    {
      silent: true,
      cwd: __dirname,
      execArgv: ["--no-node-snapshot", "--require", require.resolve("tsx/cjs")],
      env: {
        NODE_ENV: "test",
        BACKEND_PORT: "0",
        MONGO_URL: mongoUri,
        DISABLE_PYTHON_MONITOR: "true",
        GB_STATS_ENGINE_MIN_POOL_SIZE: "0",
        SHUTDOWN_DRAIN_TIMEOUT_MS:
          mode === "retry" ? "12000" : signal === "SIGTERM" ? "200" : "110000",
        DISABLE_TELEMETRY: "true",
        LOG_LEVEL: "info",
      },
      timeout: 45000,
      killSignal: "SIGKILL",
    },
  );
  let output = "";
  child.stdout?.on("data", (chunk) => (output += chunk));
  child.stderr?.on("data", (chunk) => (output += chunk));
  child.on("message", (message) => {
    if (message === "running") child.kill(signal);
  });
  const [code, exitSignal] = await once(child, "close");
  if (code !== 0 || exitSignal)
    throw new Error(`Worker exit ${code}/${exitSignal}: ${output}`);
  const completions = output
    .split("\n")
    .filter((line) => line.includes("app_shutdown_completed"));
  expect(completions).toHaveLength(1);
  const summary: unknown = JSON.parse(completions[0]);
  expect(summary).toMatchObject({ event: "app_shutdown_completed", signal });
  return summary;
}

it.each(["SIGTERM", "SIGUSR2"] as const)(
  "bounds a stuck request and keeps the running job locked on %s",
  async (signal) => {
    const summary = await stopWorker("blocked", signal);
    expect(summary).toMatchObject({
      outcome: "timeout",
      httpPending: true,
      runningJobs: ["blocked"],
      timeoutMs: signal === "SIGTERM" ? 200 : 3000,
    });
    expect(await jobs().findOne({ name: "blocked" })).toMatchObject({
      lockedAt: expect.any(Date),
      nextRunAt: null,
    });
  },
  60000,
);

it.each(["SIGTERM", "SIGUSR2"] as const)(
  "persists all webhook and proxy retries before exiting on %s",
  async (signal) => {
    const summary = await stopWorker("retry", signal);
    expect(summary).toMatchObject({ outcome: "drained" });
    const retries = await jobs().find().toArray();
    expect(retries).toHaveLength(3);
    for (const retry of retries) {
      expect(retry).toMatchObject({
        data: { retryCount: 1 },
        nextRunAt: expect.any(Date),
        lockedAt: null,
      });
    }
  },
  60000,
);
