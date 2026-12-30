import partition from "lodash/partition";
import pick from "lodash/pick";
import mongoose from "mongoose";
import { MongoMemoryServer } from "mongodb-memory-server";
import type { EventInterface } from "shared/types/events/event";
import {
  WATCH_LISTS,
  type WatchedEntityType,
  type WatchTopic,
} from "shared/validators";
import { ReqContextClass } from "back-end/src/services/context";
import { waitForIndexes } from "back-end/src/models/BaseModel";
import { getCollection } from "back-end/src/util/mongo.util";
import { notificationsEventHandler } from "back-end/src/notifications/eventHandler";
import { toItemEvent } from "back-end/src/notifications/itemEvent";
import { listNotifications } from "back-end/src/notifications/list";
import {
  changeMutes,
  forgetWatchers,
  getWatchLevel,
  setWatchLevel,
  watchCreatedItem,
  watchEditedExperiment,
} from "back-end/src/services/watching";
import { runSendJob } from "back-end/src/notifications/job";
import "back-end/src/notifications/channels/email";
import { sendNotificationEmail } from "back-end/src/services/email";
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
jest.mock("back-end/src/services/email", () => ({
  ...jest.requireActual("back-end/src/services/email"),
  isEmailEnabled: () => true,
  sendNotificationEmail: jest.fn(async () => undefined),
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
  jest.mocked(sendNotificationEmail).mockClear();
  for (const c of [
    "featurerevisions",
    "organizations",
    "users",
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
  // A field's first value is stored as added, and not among the previous ones.
  const [modified, added] = partition(
    Object.keys(before ?? {}),
    (key) => before?.[key] !== undefined,
  );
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
              previous_attributes: pick(before, modified),
              changes: {
                added: pick(object, added),
                removed: {},
                modified: modified.map((key) => ({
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
async function watch(
  userId: string,
  type: WatchedEntityType,
  id: string,
  topics?: WatchTopic[],
) {
  const { watch } = asUser(userId).models;
  const mine = { userId, type: WATCH_LISTS[type], item: id };
  await watch.upsertWatch(mine);
  await watch.setTopics(mine, topics ?? null);
}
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

// As stored after a publish took the flag from version 5 to 6.
const flagPublish = (
  rule: Record<string, unknown>,
  actor: string | null = "u_priya",
) => {
  const flag = (version: number, rules: unknown[]) => ({
    environments: { production: { enabled: true, rules } },
    revision: { version },
  });
  return itemEvent(
    "feature.updated",
    { id: "feat_x", ...flag(6, [{ id: "r", ...rule }]) },
    { before: flag(5, [{ id: "r" }]), actor },
  );
};
const configPublish = (proposedChanges: unknown[]) =>
  storedEvent(
    "published",
    {
      ...featurePayload({ feature: undefined }),
      id: "rev_1",
      config: { id: "cfg_1" },
      proposedChanges,
    },
    { resource: "config" },
  );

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
      "a description it never had",
      () => edit({ description: "New" }, { description: undefined }),
      ["watched.details", "edited", "Description"],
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
      "a flag's rules, whatever published them",
      () => says(flagPublish({ coverage: 0.5 })),
      ["watched.rollout", "published changes to", "Rules"],
    ],
    [
      "a publish that changes only a flag's details",
      () =>
        says(
          itemEvent(
            "feature.updated",
            { id: "feat_x", tags: ["a"], revision: { version: 6 } },
            { before: { tags: [], revision: { version: 5 } } },
          ),
        ),
      ["watched.details", "edited", "Tags"],
    ],
    [
      "the publish event some flag publishes also have",
      () => says(storedEvent("published", featurePayload())),
      null,
    ],
    [
      "a published Config",
      () => says(configPublish([{ op: "replace", path: "/value", value: {} }])),
      ["watched.rollout", "published changes to", null],
    ],
    [
      "a publish that only archives a Config",
      () =>
        says(configPublish([{ op: "add", path: "/archived", value: true }])),
      ["watched.lifecycle", "archived", null],
    ],
    [
      "the update behind a Config's publish",
      () =>
        says(
          itemEvent(
            "config.updated",
            { id: "cfg_1", archived: true },
            { before: { archived: false } },
          ),
        ),
      null,
    ],
    [
      "an experiment going back to draft",
      () => edit({ status: "draft" }, { status: "running" }),
      ["watched.lifecycle", "changed the status of", "Back to draft"],
    ],
    [
      "the end of a temporary rollout",
      () =>
        edit(
          {
            status: "stopped",
            resultSummary: {
              releasedVariationId: "b",
              excludeFromPayload: true,
            },
          },
          {
            resultSummary: {
              releasedVariationId: "b",
              excludeFromPayload: false,
            },
          },
        ),
      ["watched.rollout", "changed the rollout of", "Temporary rollout"],
    ],
    [
      "a scheduled start that will be tried again",
      () =>
        says(
          itemEvent("experiment.warning", {
            type: "scheduled-status-update-failed",
            experimentId: "exp_1",
            experimentName: "Checkout",
            scheduledStatusUpdateType: "start",
            attempts: 1,
            maxAttempts: 3,
            willRetry: true,
            reason: "No data source",
          }),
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

  test("a publish reaches each person once, and a watching reviewer as important", async () => {
    for (const u of ["u_priya", "u_guy", "u_ana"]) {
      await watch(u, "feature", "feat_x");
    }
    await getCollection("featurerevisions").insertOne({
      organization: ORG,
      featureId: "feat_x",
      version: 6,
      createdBy: dashboardUser("u_priya"),
      requestedReviewers: [guy],
    });
    await emit(flagPublish({ coverage: 0.5 }, "u_bryce"));
    await emit(
      storedEvent(
        "published",
        featurePayload({ version: 6, requestedReviewers: [guy] }),
        { actor: "u_bryce" },
      ),
    );
    expect(await told()).toEqual([
      "u_ana watched.rollout",
      "u_guy reviews.published",
      "u_priya reviews.published",
    ]);
    expect(
      await getCollection("notifications").countDocuments({
        priority: "important",
      }),
    ).toBe(3);
  });

  test("whoever refreshed the results that found a problem", async () => {
    await watch("u_ana", "experiment", "exp_1");
    await emit(
      itemEvent(
        "experiment.warning",
        {
          type: "srm",
          experimentId: "exp_1",
          experimentName: "Checkout",
          threshold: 0.001,
        },
        { actor: "u_ana" },
      ),
    );
    expect(await told()).toEqual(["u_ana watched.health"]);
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
    // Without a project, an experiment is only for people who can read them all.
    await watch("u_bryce", "experiment", "exp_1");
    await emit(itemEvent("experiment.deleted", experiment));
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

test("with notifications off, the delete itself clears the watchers and nobody is told", async () => {
  const item = { type: "feature" as const, id: "feat_x" };
  const ana = asUser("u_ana");
  const watchers = () => ana.models.watch.getWatchers("features", "feat_x");
  await watch("u_ana", "feature", "feat_x");
  await forgetWatchers(ana, item);
  expect(await watchers()).toHaveLength(1);
  mockCenterOn = false;
  await forgetWatchers(ana, item);
  expect(await watchers()).toEqual([]);
  await watch("u_ana", "feature", "feat_x");
  await emit(itemEvent("feature.deleted", { id: "feat_x" }));
  expect(await told()).toEqual([]);
});

test("creating watches with notifications on, editing only with them off", async () => {
  const ana = asUser("u_ana");
  const watched = async () => {
    const mine = await ana.models.watch.getWatchedByUser("u_ana");
    return [...(mine?.configs ?? []), ...(mine?.experiments ?? [])];
  };
  await watchEditedExperiment(ana, "u_ana", "exp_1");
  expect(await watched()).toEqual([]);
  await watchCreatedItem(ana, { type: "config", id: "cfg_1" });
  expect(await watched()).toEqual(["cfg_1"]);
  mockCenterOn = false;
  await watchCreatedItem(ana, { type: "config", id: "cfg_2" });
  await watchEditedExperiment(ana, "u_ana", "exp_1");
  expect(await watched()).toEqual(["cfg_1", "exp_1"]);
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

  // The decision comes last and takes the row, so it names the metrics too.
  await emit(
    itemEvent(
      "experiment.decision.ship",
      {
        experimentId: "exp_1",
        experimentName: "Checkout",
        decisionDescription: "All goals are met",
        source: "analysis",
      },
      { actor: null, at: new Date(now + 5) },
    ),
  );
  await getCollection("organizations").insertOne({ ...org, settings: {} });
  await getCollection("users").insertOne({
    id: "u_ana",
    email: "ana@example.com",
    name: "Ana",
    verified: true,
  });
  const jobs = await getCollection("agendaJobs").find({}).toArray();
  for (const { data } of jobs) {
    await runSendJob({ attrs: { data } } as Parameters<typeof runSendJob>[0]);
  }
  expect(jest.mocked(sendNotificationEmail).mock.calls).toEqual([
    [
      expect.objectContaining({
        to: "ana@example.com",
        title: "Checkout is ready to ship",
        body: [
          "All goals are met",
          "Also has significant results: Revenue: Blue is beating the baseline, Signups: Blue is beating the baseline",
        ].join("\n"),
        url: expect.stringMatching(/\/experiment\/exp_1#results$/),
      }),
    ],
  ]);
});

test("no email about an item its watcher can't see any more", async () => {
  await watch("u_ana", "experiment", "exp_gone");
  await emit(
    itemEvent(
      "experiment.decision.ship",
      { experimentId: "exp_gone", experimentName: "Gone", source: "analysis" },
      { actor: null },
    ),
  );
  await getCollection("organizations").insertOne({ ...org, settings: {} });
  await getCollection("users").insertOne({
    id: "u_ana",
    email: "ana@example.com",
    name: "Ana",
    verified: true,
  });
  const jobs = await getCollection("agendaJobs").find({}).toArray();
  expect(jobs).toHaveLength(1);
  for (const { data } of jobs) {
    await runSendJob({ attrs: { data } } as Parameters<typeof runSendJob>[0]);
  }
  expect(sendNotificationEmail).not.toHaveBeenCalled();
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
  // Muted from the settings page instead, along with something else.
  const other = { type: "config" as const, id: "cfg_1" };
  await changeMutes(asUser("u_ana"), { add: [item, other], remove: [] });
  expect(await level()).toEqual({ level: "muted", watcherIds: [] });
  await set("involved");
  expect(await level()).toEqual({ level: "involved", watcherIds: [] });
  expect(
    (await asUser("u_ana").models.userNotificationSettings.getMine()).muted,
  ).toEqual([other]);
  await expect(
    setWatchLevel(asUser("u_ana"), { ...item, id: "nope", level: "watching" }),
  ).rejects.toThrow("Could not find");
});
