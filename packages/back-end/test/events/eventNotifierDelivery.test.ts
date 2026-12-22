import fs from "node:fs";
import path from "node:path";
import type { Job } from "agenda";
import { EventNotifier } from "back-end/src/events/notifiers/EventNotifier";
import {
  createEvent,
  createEventWithPayload,
  EventModel,
} from "back-end/src/models/EventModel";
import { webHooksEventHandler } from "back-end/src/events/handlers/webhooks/webHooksEventHandler";
import { slackEventHandler } from "back-end/src/events/handlers/slack/slackEventHandler";
import {
  hasEventListener,
  registerEventListener,
} from "back-end/src/events/listeners";
import { getContextForAgendaJobByOrgId } from "back-end/src/services/organizations";

jest.mock("back-end/src/events/handlers/webhooks/webHooksEventHandler", () => ({
  webHooksEventHandler: jest.fn(),
}));
jest.mock("back-end/src/events/handlers/slack/slackEventHandler", () => ({
  slackEventHandler: jest.fn(),
}));
jest.mock("back-end/src/services/organizations", () => ({
  getContextForAgendaJobByOrgId: jest.fn(async () => ({
    org: { id: "org_1" },
  })),
}));

const heard = "feature.revision.reviewersChanged";
const handle = jest.fn(async (): Promise<void> => undefined);
const failing = jest.fn(async (): Promise<void> => undefined);
registerEventListener({ name: "test", events: [heard], handle });
registerEventListener({
  name: "test-failing",
  events: (name) => name === heard,
  handle: failing,
});

const event = {
  id: "event-1",
  organizationId: "org_1",
  version: 1,
  data: { event: heard },
};

type Data = {
  eventId: string;
  deliver?: boolean;
  listeners?: string[];
  attempt?: number;
};

const jobOf = (data: Data) => ({
  attrs: { data, nextRunAt: null as Date | null },
  save: jest.fn(async () => undefined),
});

const run = (data: Data, job = jobOf(data)) =>
  EventNotifier.jobHandler(job as unknown as Job<Data>);

const boom = async (): Promise<void> => {
  throw new Error("boom");
};

beforeEach(() => {
  jest.clearAllMocks();
  failing.mockImplementation(async () => undefined);
  jest
    .spyOn(EventModel, "findOne")
    .mockResolvedValue({ toJSON: () => event } as never);
});

describe("event listeners", () => {
  it("match by name list or predicate", () => {
    expect(hasEventListener(heard)).toBe(true);
    expect(hasEventListener("experiment.info.significance")).toBe(false);
  });

  it("refuse a duplicate name", () => {
    expect(() =>
      registerEventListener({ name: "test", events: [], handle }),
    ).toThrow();
  });
});

describe("eventCreated job", () => {
  it("runs webhooks, Slack and listeners for a delivered event", async () => {
    await run({ eventId: "event-1" });
    expect(webHooksEventHandler).toHaveBeenCalledTimes(1);
    expect(slackEventHandler).toHaveBeenCalledTimes(1);
    expect(handle).toHaveBeenCalledTimes(1);
  });

  it("skips only webhooks and Slack for an event saved with notify: false", async () => {
    await run({ eventId: "event-1", deliver: false });
    expect(webHooksEventHandler).not.toHaveBeenCalled();
    expect(slackEventHandler).not.toHaveBeenCalled();
    expect(handle).toHaveBeenCalledTimes(1);
  });

  it("runs every listener, then schedules a retry of only the one that threw", async () => {
    failing.mockImplementation(boom);
    const job = jobOf({ eventId: "event-1" });
    const before = Date.now();
    await expect(run(job.attrs.data, job)).rejects.toThrow("test-failing");
    expect(handle).toHaveBeenCalledTimes(1);
    expect(failing).toHaveBeenCalledTimes(1);
    expect(job.attrs.data).toMatchObject({
      listeners: ["test-failing"],
      attempt: 1,
    });
    expect(job.attrs.nextRunAt?.getTime()).toBeGreaterThanOrEqual(
      before + 30_000,
    );
    expect(job.save).toHaveBeenCalledTimes(1);
  });

  it("runs only the listeners a retry names, without webhooks or Slack", async () => {
    await run({ eventId: "event-1", listeners: ["test-failing"], attempt: 1 });
    expect(webHooksEventHandler).not.toHaveBeenCalled();
    expect(slackEventHandler).not.toHaveBeenCalled();
    expect(handle).not.toHaveBeenCalled();
    expect(failing).toHaveBeenCalledTimes(1);
  });

  it("records the failure without another retry after the last attempt", async () => {
    failing.mockImplementation(boom);
    const job = jobOf({
      eventId: "event-1",
      listeners: ["test-failing"],
      attempt: 2,
    });
    await expect(run(job.attrs.data, job)).rejects.toThrow("test-failing");
    expect(job.save).not.toHaveBeenCalled();
    expect(job.attrs.nextRunAt).toBe(null);
  });

  const nothingRan = () => {
    expect(webHooksEventHandler).not.toHaveBeenCalled();
    expect(slackEventHandler).not.toHaveBeenCalled();
    expect(handle).not.toHaveBeenCalled();
    expect(failing).not.toHaveBeenCalled();
  };

  it("runs the whole job again when the event cannot be loaded", async () => {
    jest
      .spyOn(EventModel, "findOne")
      .mockRejectedValueOnce(new Error("database down"));
    const job = jobOf({ eventId: "event-1" });
    const before = Date.now();
    await expect(run(job.attrs.data, job)).rejects.toThrow("database down");
    nothingRan();
    expect(job.attrs.data).toEqual({ eventId: "event-1", attempt: 1 });
    expect(job.attrs.nextRunAt?.getTime()).toBeGreaterThanOrEqual(
      before + 30_000,
    );
    expect(job.save).toHaveBeenCalledTimes(1);

    await run(job.attrs.data, job);
    expect(webHooksEventHandler).toHaveBeenCalledTimes(1);
    expect(slackEventHandler).toHaveBeenCalledTimes(1);
    expect(handle).toHaveBeenCalledTimes(1);
  });

  it("runs the whole job again when the organization cannot be loaded", async () => {
    jest
      .mocked(getContextForAgendaJobByOrgId)
      .mockRejectedValueOnce(new Error("database down"));
    const job = jobOf({ eventId: "event-1" });
    await expect(run(job.attrs.data, job)).rejects.toThrow("database down");
    nothingRan();
    expect(job.attrs.data).toEqual({ eventId: "event-1", attempt: 1 });
    expect(job.save).toHaveBeenCalledTimes(1);
  });

  it("keeps a listener retry to its listeners when its load fails", async () => {
    jest
      .spyOn(EventModel, "findOne")
      .mockRejectedValueOnce(new Error("database down"));
    const job = jobOf({
      eventId: "event-1",
      listeners: ["test-failing"],
      attempt: 1,
    });
    await expect(run(job.attrs.data, job)).rejects.toThrow("database down");
    nothingRan();
    expect(job.attrs.data).toEqual({
      eventId: "event-1",
      listeners: ["test-failing"],
      attempt: 2,
    });
    expect(job.save).toHaveBeenCalledTimes(1);
  });

  it("records a load failure without another retry after the last attempt", async () => {
    jest
      .spyOn(EventModel, "findOne")
      .mockRejectedValueOnce(new Error("database down"));
    const job = jobOf({ eventId: "event-1", attempt: 2 });
    await expect(run(job.attrs.data, job)).rejects.toThrow("database down");
    expect(job.save).not.toHaveBeenCalled();
    expect(job.attrs.nextRunAt).toBe(null);
  });
});

describe("createEventWithPayload with notify: false", () => {
  const saved: Record<string, unknown>[] = [];
  beforeEach(() => {
    saved.length = 0;
    jest.spyOn(EventModel, "create").mockImplementation((async (
      doc: Record<string, unknown>,
    ) => ({
      toJSON: () => doc,
    })) as never);
    jest
      .spyOn(EventNotifier.prototype, "perform")
      .mockImplementation(async function (this: EventNotifier) {
        saved.push({ ...(this as unknown as Record<string, unknown>) });
      });
  });

  const create = (event: string) =>
    createEventWithPayload({
      payload: {
        event,
        object: event.split(".")[0],
        data: { object: {} },
        projects: [],
        tags: [],
        environments: [],
        containsSecrets: false,
        user: { type: "system" },
      } as never,
      organizationId: "org_1",
      notify: false,
    });

  it("still enqueues an event a listener hears, without delivery", async () => {
    await create(heard);
    expect(saved).toHaveLength(1);
    expect(saved[0]).toMatchObject({ deliver: false });
  });

  it("enqueues nothing for an event no one would receive", async () => {
    await create("experiment.info.significance");
    expect(saved).toHaveLength(0);
  });
});

it("keeps a reaction in the app, though listeners hear it", async () => {
  jest.spyOn(EventModel, "create").mockImplementation((async (
    doc: Record<string, unknown>,
  ) => ({
    toJSON: () => doc,
  })) as never);
  const delivered: unknown[] = [];
  jest
    .spyOn(EventNotifier.prototype, "perform")
    .mockImplementation(async function (this: EventNotifier) {
      delivered.push((this as unknown as { deliver: boolean }).deliver);
    });
  for (const anchor of [
    { type: "comment", id: "c1" },
    { type: "comment", id: "c1", reaction: true },
  ]) {
    await createEvent({
      context: { org: { id: "org_1" } },
      object: "feature",
      event: "revision.reviewersChanged",
      data: { object: { anchor } },
      projects: [],
      tags: [],
      environments: [],
      containsSecrets: false,
    } as never);
  }
  expect(delivered).toEqual([true, false]);
});

it("keeps notification code out of the event model", () => {
  const source = fs.readFileSync(
    path.join(__dirname, "../../src/models/EventModel.ts"),
    "utf8",
  );
  expect(source).not.toMatch(/src\/notifications/);
});
