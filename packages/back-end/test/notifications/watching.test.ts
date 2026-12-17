import mongoose from "mongoose";
import { MongoMemoryServer } from "mongodb-memory-server";
import type { EventInterface } from "shared/types/events/event";
import type { WatchedEntityType, WatchTopic } from "shared/validators";
import { ReqContextClass } from "back-end/src/services/context";
import { waitForIndexes } from "back-end/src/models/BaseModel";
import { getCollection } from "back-end/src/util/mongo.util";
import { notificationsEventHandler } from "back-end/src/notifications/eventHandler";
import { toItemEvent } from "back-end/src/notifications/itemEvent";
import { listNotifications } from "back-end/src/notifications/list";
import { getWatchLevel, setWatchLevel } from "back-end/src/services/watching";
import {
  ORG,
  dashboardUser,
  featurePayload,
  guy,
  nextEventId,
  storedEvent,
} from "./fixtures";

let mockCenterOn = true;
jest.mock("back-end/src/services/growthbook", () => ({
  ...jest.requireActual("back-end/src/services/growthbook"),
  getBackendFeatureValue: (key: string, fallback: unknown) =>
    key === "notification-center" ? mockCenterOn : fallback,
}));

let mongo: MongoMemoryServer;
const org = {
  id: ORG,
  name: "Org",
  ownerEmail: "admin@example.com",
  url: "",
  dateCreated: new Date(),
  members: [
    { id: "u_priya", role: "admin", teams: [] },
    { id: "u_guy", role: "admin", teams: [] },
    { id: "u_ana", role: "admin", teams: [] },
    // Reads one project only, through a team.
    { id: "u_bryce", role: "noaccess", teams: ["team_growth"] },
  ],
};
const asUser = (id: string) =>
  new ReqContextClass({
    org: org as unknown as ConstructorParameters<
      typeof ReqContextClass
    >[0]["org"],
    user: { id, email: `${id}@example.com` },
    auditUser: { ...dashboardUser(id) },
    teams: [],
  });
const system = () =>
  new ReqContextClass({
    org: asUser("u_priya").org,
    auditUser: null,
    role: "admin",
  });

beforeAll(async () => {
  mongo = await MongoMemoryServer.create();
  await mongoose.connect(mongo.getUri());
  expect(asUser("u_priya").models.watch).toBeDefined();
  await waitForIndexes();
}, 30000);
afterAll(async () => {
  await waitForIndexes();
  await mongoose.disconnect();
  await mongo?.stop();
});
beforeEach(async () => {
  mockCenterOn = true;
  for (const c of [
    "notifications",
    "agendaJobs",
    "events",
    "watches",
    "features",
    "experiments",
    "teams",
    "usernotificationsettings",
  ]) {
    await getCollection(c).deleteMany({});
  }
});

function itemEvent(
  name: string,
  object: Record<string, unknown>,
  {
    before,
    actor = "u_priya",
    projects = [],
    at = new Date(),
  }: {
    before?: Record<string, unknown>;
    actor?: string | null;
    projects?: string[];
    at?: Date;
  } = {},
): EventInterface {
  const added = Object.keys(before ?? {});
  return {
    id: nextEventId(),
    version: 1,
    event: name,
    objectId: object.experimentId ?? object.id,
    dateCreated: at,
    organizationId: ORG,
    data: {
      event: name,
      object: name.split(".")[0],
      data: {
        object,
        ...(before
          ? {
              previous_attributes: before,
              changes: {
                added: {},
                removed: {},
                modified: added.map((key) => ({
                  key,
                  oldValue: before[key],
                  newValue: object[key],
                })),
              },
            }
          : {}),
      },
      projects,
      tags: [],
      environments: [],
      containsSecrets: false,
      user: actor ? dashboardUser(actor) : { type: "system" },
    },
  } as unknown as EventInterface;
}

async function emit(event: EventInterface) {
  await getCollection("events").insertOne({ ...event });
  await notificationsEventHandler(event, system());
}
const watch = (
  userId: string,
  type: WatchedEntityType,
  id: string,
  topics?: WatchTopic[],
) => {
  const ctx = asUser(userId);
  const mine = {
    userId,
    type: type === "feature" ? ("features" as const) : ("experiments" as const),
    item: id,
  };
  return ctx.models.watch
    .upsertWatch(mine)
    .then(() => ctx.models.watch.setTopics(mine, topics ?? null));
};
const told = async () =>
  (await getCollection("notifications").find({}).toArray())
    .map((r) => `${r.recipient.userId ?? r.recipient.teamId} ${r.type}`)
    .sort();
const reads = async (userId: string) =>
  (
    await listNotifications(asUser(userId), {
      cursor: null,
      limit: 30,
      all: false,
      important: false,
      types: null,
      entityTypes: null,
      recipients: null,
      text: "",
      oldestFirst: false,
      repeats: false,
    })
  ).notifications.map((n) => [n.title, n.detail]);

const phase = {
  name: "Main",
  seed: "s",
  coverage: 1,
  trafficSplit: [
    { variationId: "a", weight: 0.5 },
    { variationId: "b", weight: 0.5 },
  ],
  targetingCondition: "",
};
const experiment = {
  id: "exp_1",
  name: "Checkout",
  type: "standard",
  status: "running",
  archived: false,
  phases: [phase],
};

describe("what counts as news about an item", () => {
  const says = (event: EventInterface) => {
    const item = toItemEvent(event);
    return item && [item.topic, item.says.active, item.says.detail];
  };
  const edit = (
    over: Record<string, unknown>,
    before: Record<string, unknown>,
  ) =>
    says(
      itemEvent("experiment.updated", { ...experiment, ...over }, { before }),
    );
  const narrowed = { ...phase, coverage: 0.5, targetingCondition: '{"a":1}' };

  test.each<[string, () => unknown, unknown]>([
    [
      "targeting and traffic of a running experiment",
      () => edit({ phases: [narrowed] }, { phases: [phase] }),
      ["watched.rollout", "changed the rollout of", "Traffic, Targeting"],
    ],
    [
      "the same edit before it starts serves nothing",
      () => edit({ status: "draft", phases: [narrowed] }, { phases: [phase] }),
      null,
    ],
    [
      "its metrics",
      () => edit({ settings: { goals: ["m"] } }, { settings: { goals: [] } }),
      ["watched.details", "edited", "Metrics and analysis settings"],
    ],
    [
      "a variation's name alone",
      () =>
        edit(
          { variations: [{ variationId: "a", key: "0", name: "New" }] },
          { variations: [{ variationId: "a", key: "0", name: "Old" }] },
        ),
      null,
    ],
    [
      "a bandit reweighting itself",
      () =>
        edit(
          {
            type: "multi-armed-bandit",
            phases: [{ ...phase, trafficSplit: [] }],
          },
          { phases: [phase] },
        ),
      null,
    ],
    [
      "a results refresh",
      () => edit({ dateUpdated: "2" }, { dateUpdated: "1" }),
      null,
    ],
    [
      "a status change, which has its own event",
      () => edit({}, { status: "draft", phases: [narrowed] }),
      null,
    ],
    [
      "an archive",
      () => edit({ archived: true }, { archived: false }),
      ["watched.lifecycle", "archived", null],
    ],
    [
      "a flag's owner",
      () =>
        says(
          itemEvent(
            "feature.updated",
            { id: "feat_x", owner: "b" },
            { before: { owner: "a" } },
          ),
        ),
      ["watched.details", "edited", "Owner"],
    ],
    [
      "a flag update that a publish made",
      () =>
        says(
          itemEvent(
            "feature.updated",
            { id: "feat_x", defaultValue: "b", description: "b" },
            { before: { defaultValue: "a", description: "a", revision: {} } },
          ),
        ),
      null,
    ],
  ])("%s", (_, run, expected) => {
    expect(run()).toEqual(expected);
  });
});

describe("who is told", () => {
  test("a watcher of the item, but not whoever did it", async () => {
    await watch("u_ana", "experiment", "exp_1");
    await watch("u_priya", "experiment", "exp_1");
    await watch("u_guy", "experiment", "exp_other");
    await emit(
      itemEvent("experiment.status.started", {
        type: "started",
        experimentId: "exp_1",
        experimentName: "Checkout",
      }),
    );
    expect(await told()).toEqual(["u_ana watched.lifecycle"]);
  });

  test("a publish reaches each person once: its author as author, a watching reviewer as a watcher", async () => {
    for (const u of ["u_priya", "u_guy", "u_ana"]) {
      await watch(u, "feature", "feat_x");
    }
    await emit(
      storedEvent("published", featurePayload({ requestedReviewers: [guy] }), {
        actor: "u_bryce",
      }),
    );
    expect(await told()).toEqual([
      "u_ana watched.rollout",
      "u_guy watched.rollout",
      "u_priya reviews.published",
    ]);
  });

  test("only the topics picked for that item", async () => {
    await watch("u_ana", "experiment", "exp_1", ["watched.results"]);
    await emit(
      itemEvent(
        "experiment.updated",
        { ...experiment, phases: [{ ...phase, coverage: 0.1 }] },
        { before: { phases: [phase] } },
      ),
    );
    expect(await told()).toEqual([]);
    await emit(
      itemEvent(
        "experiment.decision.ship",
        {
          experimentId: "exp_1",
          experimentName: "Checkout",
          source: "analysis",
        },
        { actor: null },
      ),
    );
    expect(await told()).toEqual(["u_ana watched.results"]);
  });

  test("nobody who can't read the item's project, with access through a team counted", async () => {
    await getCollection("teams").insertOne({
      id: "team_growth",
      organization: ORG,
      name: "Growth",
      role: "noaccess",
      projectRoles: [{ project: "prj_growth", role: "readonly" }],
    });
    await watch("u_bryce", "feature", "feat_x");
    const archive = (projects: string[]) =>
      emit(
        itemEvent(
          "feature.updated",
          { id: "feat_x", archived: true },
          { before: { archived: false }, projects },
        ),
      );
    await archive(["prj_secret"]);
    expect(await told()).toEqual([]);
    await archive(["prj_growth"]);
    expect(await told()).toEqual(["u_bryce watched.lifecycle"]);
  });
});

test("a deletion names the item, then nobody watches it", async () => {
  await getCollection("users").insertOne({
    id: "u_priya",
    email: "p@example.com",
    name: "Priya",
  });
  await watch("u_ana", "feature", "feat_x");
  await emit(itemEvent("feature.deleted", { id: "feat_x" }));
  expect(await reads("u_ana")).toEqual([["Priya deleted feat_x", null]]);
  expect(
    await asUser("u_ana").models.watch.getWatchers("features", "feat_x"),
  ).toEqual([]);
});

test("with notifications off a deletion still clears its watchers, and tells nobody", async () => {
  mockCenterOn = false;
  await watch("u_ana", "feature", "feat_x");
  await emit(itemEvent("feature.deleted", { id: "feat_x" }));
  expect(await told()).toEqual([]);
  expect(
    await asUser("u_ana").models.watch.getWatchers("features", "feat_x"),
  ).toEqual([]);
});

test("one analysis is one notification and one email, naming every metric", async () => {
  await getCollection("experiments").insertOne({
    ...experiment,
    organization: ORG,
    variations: [],
  });
  await watch("u_ana", "experiment", "exp_1");
  const significant = (metricName: string, at: Date) =>
    emit(
      itemEvent(
        "experiment.info.significance",
        {
          experimentId: "exp_1",
          experimentName: "Checkout",
          variationId: "b",
          variationName: "Blue",
          metricName,
          metricId: metricName,
          statsEngine: "bayesian",
          criticalValue: 0.98,
          winning: true,
        },
        { actor: null, at },
      ),
    );
  const now = Date.now();
  await significant("Last week", new Date(now - 7 * 86_400_000));
  await getCollection("agendaJobs").deleteMany({});
  await significant("Revenue", new Date(now - 5));
  await significant("Signups", new Date(now));
  expect(await reads("u_ana")).toEqual([
    [
      "Checkout has significant results",
      "Revenue: Blue is beating the baseline · Signups: Blue is beating the baseline",
    ],
  ]);
  const jobs = await getCollection("agendaJobs").find({}).toArray();
  expect(jobs.map((j) => [j.data.userId, j.data.channel])).toEqual([
    ["u_ana", "email"],
  ]);
});

test("watching, muting and going back to the default replace each other", async () => {
  await getCollection("features").insertOne({
    id: "feat_x",
    organization: ORG,
    environmentSettings: {},
    version: 1,
  });
  const item = { type: "feature" as const, id: "feat_x" };
  const set = (level: "watching" | "involved" | "muted") =>
    setWatchLevel(asUser("u_ana"), { ...item, level });
  const level = () => getWatchLevel(asUser("u_ana"), item);
  expect(await level()).toEqual({ level: "involved", watcherIds: [] });
  await set("watching");
  expect(await level()).toEqual({ level: "watching", watcherIds: ["u_ana"] });
  await set("muted");
  expect(await level()).toEqual({ level: "muted", watcherIds: [] });
  await set("watching");
  expect(await level()).toEqual({ level: "watching", watcherIds: ["u_ana"] });
  await set("involved");
  expect(await level()).toEqual({ level: "involved", watcherIds: [] });
  await expect(
    setWatchLevel(asUser("u_ana"), { ...item, id: "nope", level: "watching" }),
  ).rejects.toThrow("Could not find");
});
