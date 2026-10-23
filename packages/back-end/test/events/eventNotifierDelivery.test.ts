import fs from "node:fs";
import path from "node:path";
import type { Job } from "agenda";
import { EventNotifier } from "back-end/src/events/notifiers/EventNotifier";
import {
  createEventWithPayload,
  EventModel,
} from "back-end/src/models/EventModel";
import { webHooksEventHandler } from "back-end/src/events/handlers/webhooks/webHooksEventHandler";
import { slackEventHandler } from "back-end/src/events/handlers/slack/slackEventHandler";
import {
  hasEventListener,
  registerEventListener,
} from "back-end/src/events/listeners";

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
const handle = jest.fn(async () => undefined);
const failing = jest.fn(async () => {
  throw new Error("boom");
});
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

const run = (data: { eventId: string; deliver?: boolean }) =>
  EventNotifier.jobHandler({ attrs: { data } } as unknown as Job<{
    eventId: string;
    deliver?: boolean;
  }>);

beforeEach(() => {
  jest.clearAllMocks();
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

  it("runs every listener and never fails the job when one throws", async () => {
    await expect(run({ eventId: "event-1" })).resolves.toBeUndefined();
    expect(failing).toHaveBeenCalledTimes(1);
    expect(handle).toHaveBeenCalledTimes(1);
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

it("keeps notification code out of the event model", () => {
  const source = fs.readFileSync(
    path.join(__dirname, "../../src/models/EventModel.ts"),
    "utf8",
  );
  expect(source).not.toMatch(/src\/notifications/);
});
