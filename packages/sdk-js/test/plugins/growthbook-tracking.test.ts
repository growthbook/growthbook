import { TextEncoder as NodeTextEncoder } from "util";
import {
  EVENT_EXPERIMENT_VIEWED,
  EVENT_FEATURE_EVALUATED,
  Experiment,
  GrowthBook,
  GrowthBookClient,
} from "../../src";
import {
  growthbookTrackingPlugin,
  GrowthBookTrackingOptions,
  TrackingEventData,
} from "../../src/plugins/growthbook-tracking";

const FLUSH_MS = 100;
const PAGE_URL = "http://localhost/";
const TRACK_URL = "https://us-east-1.gb-ingest.com/track?client_key=test-key";

const originalEvents = Object.getOwnPropertyDescriptor(window, "gbEvents");
const originalFetch = Object.getOwnPropertyDescriptor(globalThis, "fetch");
const originalTextEncoder = Object.getOwnPropertyDescriptor(
  globalThis,
  "TextEncoder",
);
const originalSendBeacon = Object.getOwnPropertyDescriptor(
  navigator,
  "sendBeacon",
);

function restoreProperty(
  target: object,
  key: string,
  descriptor: PropertyDescriptor | undefined,
) {
  Reflect.deleteProperty(target, key);
  if (descriptor) Object.defineProperty(target, key, descriptor);
}

const fetchMock = jest.fn<Promise<Response>, Parameters<typeof fetch>>();
const beaconMock = jest.fn<boolean, Parameters<Navigator["sendBeacon"]>>();
const instances: (GrowthBook | GrowthBookClient)[] = [];

function installBeacon(accepted: boolean) {
  beaconMock.mockReturnValue(accepted);
  Object.defineProperty(navigator, "sendBeacon", {
    configurable: true,
    value: beaconMock,
  });
}

function setTextEncoder(value: typeof NodeTextEncoder | undefined) {
  Object.defineProperty(globalThis, "TextEncoder", {
    configurable: true,
    value,
  });
}

function createGrowthBook({
  clientKey = "test-key",
  attributes = {},
  url = PAGE_URL,
  plugin = growthbookTrackingPlugin(),
}: {
  clientKey?: string;
  attributes?: Record<string, unknown>;
  url?: string;
  plugin?: ReturnType<typeof growthbookTrackingPlugin>;
} = {}) {
  const gb = new GrowthBook({ clientKey, attributes, url, plugins: [plugin] });
  instances.push(gb);
  return gb;
}

function createClient(options?: GrowthBookTrackingOptions) {
  const client = new GrowthBookClient({
    clientKey: "test-key",
    plugins: [growthbookTrackingPlugin(options)],
  });
  instances.push(client);
  return client;
}

function payload(
  eventName: string,
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    event_name: eventName,
    properties_json: {},
    sdk_language: "js",
    sdk_version: "",
    url: PAGE_URL,
    context_json: {},
    user_id: null,
    device_id: null,
    page_id: null,
    session_id: null,
    ...overrides,
  };
}

function parseEvents(body: unknown): unknown {
  if (typeof body !== "string") throw new Error("Expected a string body");
  return JSON.parse(body);
}

function fetchedBatches() {
  return fetchMock.mock.calls.map(([, init]) => parseEvents(init?.body));
}

function readBlob(blob: Blob): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(reader.error);
    reader.readAsText(blob);
  });
}

async function expectSingleBeacon(events: unknown[]) {
  expect(beaconMock).toHaveBeenCalledTimes(1);
  const [endpoint, body] = beaconMock.mock.calls[0];
  expect(endpoint).toBe(TRACK_URL);
  if (!(body instanceof Blob)) throw new Error("Expected a Blob body");
  expect(body.type).toBe("text/plain");
  expect(parseEvents(await readBlob(body))).toEqual(events);
}

const flush = () => jest.advanceTimersByTimeAsync(FLUSH_MS);

const firePageHide = () => window.dispatchEvent(new Event("pagehide"));

function changeVisibility(state: DocumentVisibilityState) {
  jest.spyOn(document, "visibilityState", "get").mockReturnValue(state);
  document.dispatchEvent(new Event("visibilitychange"));
}

describe("growthbookTrackingPlugin", () => {
  let windowListeners: jest.SpyInstance;
  let documentListeners: jest.SpyInstance;

  beforeEach(() => {
    jest.useFakeTimers();
    windowListeners = jest.spyOn(window, "addEventListener");
    documentListeners = jest.spyOn(document, "addEventListener");
    fetchMock.mockReset().mockResolvedValue({ ok: true } as Response);
    beaconMock.mockReset();
    Object.defineProperty(globalThis, "fetch", {
      configurable: true,
      value: fetchMock,
    });
    Reflect.deleteProperty(navigator, "sendBeacon");
    delete window.gbEvents;
  });

  afterEach(() => {
    instances.splice(0).forEach((instance) => instance.destroy());
    // GrowthBookClient has no destroy hook, so its page listeners outlive it
    for (const [type, listener] of windowListeners.mock.calls) {
      if (type === "pagehide") window.removeEventListener(type, listener);
    }
    for (const [type, listener] of documentListeners.mock.calls) {
      if (type === "visibilitychange")
        document.removeEventListener(type, listener);
    }
    jest.clearAllTimers();
    jest.useRealTimers();
    jest.restoreAllMocks();
    restoreProperty(globalThis, "fetch", originalFetch);
    restoreProperty(globalThis, "TextEncoder", originalTextEncoder);
    restoreProperty(navigator, "sendBeacon", originalSendBeacon);
    restoreProperty(window, "gbEvents", originalEvents);
  });

  describe("browser tracking", () => {
    it("batches events on the first event's deadline with complete payloads", async () => {
      const url = "http://localhost/products?color=red";
      const gb = createGrowthBook({
        url,
        attributes: {
          user_id: "user-1",
          device_id: "device-1",
          id: "ignored-fallback",
          session_id: "session-1",
          page_id: "page-1",
          plan: "pro",
        },
      });

      gb.logEvent("first", { amount: 12 });
      await jest.advanceTimersByTimeAsync(50);
      gb.updateAttributes({ page_id: "page-2" });
      gb.logEvent("second");
      gb.updateAttributes({ page_id: "page-3" });

      await jest.advanceTimersByTimeAsync(49);
      expect(fetchMock).not.toHaveBeenCalled();
      await jest.advanceTimersByTimeAsync(1);

      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(fetchMock).toHaveBeenCalledWith(TRACK_URL, {
        method: "POST",
        body: expect.any(String),
        headers: { Accept: "application/json", "Content-Type": "text/plain" },
        credentials: "omit",
        keepalive: true,
      });
      const shared = {
        url,
        user_id: "user-1",
        device_id: "device-1",
        session_id: "session-1",
        context_json: { plan: "pro" },
      };
      expect(fetchedBatches()).toEqual([
        [
          payload("first", {
            ...shared,
            page_id: "page-1",
            properties_json: { amount: 12 },
          }),
          payload("second", { ...shared, page_id: "page-2" }),
        ],
      ]);

      await flush();
      expect(fetchMock).toHaveBeenCalledTimes(1);
    });

    it("sends an event logged during a pending request in its own request", async () => {
      fetchMock.mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            setTimeout(() => resolve({ ok: true } as Response), 45);
          }),
      );
      const gb = createGrowthBook({
        plugin: growthbookTrackingPlugin({ queueFlushInterval: 30 }),
      });

      const first = gb.logEvent("first");
      await jest.advanceTimersByTimeAsync(29);
      expect(fetchMock).not.toHaveBeenCalled();
      await jest.advanceTimersByTimeAsync(1);
      expect(fetchedBatches()).toEqual([[payload("first")]]);

      const second = gb.logEvent("second");
      await jest.advanceTimersByTimeAsync(29);
      expect(fetchMock).toHaveBeenCalledTimes(1);
      await jest.advanceTimersByTimeAsync(1);
      expect(fetchedBatches()).toEqual([
        [payload("first")],
        [payload("second")],
      ]);

      await flush();
      expect(fetchMock).toHaveBeenCalledTimes(2);
      await Promise.all([first, second]);
    });

    it("logs the payload without sending it when disabled in debug mode", async () => {
      const log = jest.spyOn(console, "log").mockImplementation(() => {});
      const gb = createGrowthBook({
        attributes: { id: "device-from-id", plan: "pro" },
        plugin: growthbookTrackingPlugin({ enable: false, debug: true }),
      });

      gb.logEvent("purchase", { amount: 12 });

      expect(log.mock.calls).toEqual([
        [
          "Logging event to GrowthBook",
          payload("purchase", {
            properties_json: { amount: 12 },
            device_id: "device-from-id",
            context_json: { plan: "pro" },
          }),
        ],
      ]);
      await flush();
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it.each([
      [EVENT_FEATURE_EVALUATED, EVENT_EXPERIMENT_VIEWED],
      [EVENT_EXPERIMENT_VIEWED, EVENT_FEATURE_EVALUATED],
    ])(
      "deduplicates %s by kind and properties across flushes",
      async (kind, otherKind) => {
        const gb = createGrowthBook({ attributes: { plan: "free" } });
        gb.logEvent(kind, { key: "a" });
        gb.logEvent(kind, { key: "a" });
        gb.logEvent(kind, { key: "b" });
        await flush();

        const context = { context_json: { plan: "free" } };
        const firstBatch = [
          payload(kind, { ...context, properties_json: { key: "a" } }),
          payload(kind, { ...context, properties_json: { key: "b" } }),
        ];
        expect(fetchedBatches()).toEqual([firstBatch]);

        gb.setURL("http://localhost/next");
        gb.updateAttributes({ plan: "pro" });
        gb.logEvent(kind, { key: "a" });
        gb.logEvent(kind, { key: "b" });
        await flush();
        expect(fetchMock).toHaveBeenCalledTimes(1);

        gb.logEvent(otherKind, { key: "a" });
        await flush();
        expect(fetchedBatches()).toEqual([
          firstBatch,
          [
            payload(otherKind, {
              properties_json: { key: "a" },
              url: "http://localhost/next",
              context_json: { plan: "pro" },
            }),
          ],
        ]);
      },
    );

    it.each([EVENT_FEATURE_EVALUATED, EVENT_EXPERIMENT_VIEWED])(
      "uses only explicit attributes to deduplicate %s",
      async (kind) => {
        const gb = createGrowthBook({
          attributes: { id: "1", plan: "free" },
          plugin: growthbookTrackingPlugin({ dedupeKeyAttributes: ["id"] }),
        });
        const logView = () => gb.logEvent(kind, { key: "a" });
        const view = (id: string, plan: string) =>
          payload(kind, {
            properties_json: { key: "a" },
            device_id: id,
            context_json: { plan },
          });

        logView();
        await flush();
        expect(fetchedBatches()).toEqual([[view("1", "free")]]);

        gb.updateAttributes({ plan: "pro" });
        logView();
        await flush();
        expect(fetchMock).toHaveBeenCalledTimes(1);

        gb.updateAttributes({ id: "2" });
        logView();
        await flush();
        expect(fetchedBatches()).toEqual([
          [view("1", "free")],
          [view("2", "pro")],
        ]);

        gb.updateAttributes({ id: "1" });
        logView();
        await flush();
        expect(fetchMock).toHaveBeenCalledTimes(2);
      },
    );

    it("keeps repeated custom events", async () => {
      const gb = createGrowthBook();
      gb.logEvent("custom");
      gb.logEvent("custom");
      gb.logEvent("custom", { amount: 12 });
      gb.logEvent("custom", { amount: 12 });
      await flush();

      const withProperties = payload("custom", {
        properties_json: { amount: 12 },
      });
      expect(fetchedBatches()).toEqual([
        [payload("custom"), payload("custom"), withProperties, withProperties],
      ]);
    });

    it("delivers window.gbEvents to the current instance without replay", async () => {
      window.gbEvents = [
        "queued",
        { eventName: "queued object", properties: { amount: 12 } },
      ];
      const plugin = growthbookTrackingPlugin();
      createGrowthBook({ plugin });
      await flush();
      window.gbEvents.push("later");
      window.gbEvents.push({
        eventName: "later object",
        properties: { amount: 24 },
      });
      await flush();

      const firstBatch = [
        payload("queued"),
        payload("queued object", { properties_json: { amount: 12 } }),
      ];
      const laterBatch = [
        payload("later"),
        payload("later object", { properties_json: { amount: 24 } }),
      ];
      expect(fetchedBatches()).toEqual([firstBatch, laterBatch]);

      createGrowthBook({ clientKey: "second-key", plugin });
      await flush();
      expect(fetchMock).toHaveBeenCalledTimes(2);

      window.gbEvents.push("queued");
      window.gbEvents.push({ eventName: "new", properties: { amount: 36 } });
      await flush();
      expect(fetchedBatches()).toEqual([
        firstBatch,
        laterBatch,
        [
          payload("queued"),
          payload("new", { properties_json: { amount: 36 } }),
        ],
      ]);
      expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([
        TRACK_URL,
        TRACK_URL,
        "https://us-east-1.gb-ingest.com/track?client_key=second-key",
      ]);
    });
  });

  describe("delivery and lifecycle", () => {
    it.each([
      ["with TextEncoder", NodeTextEncoder],
      ["without TextEncoder", undefined],
    ])("limits keepalive by body bytes %s", async (_, encoder) => {
      setTextEncoder(encoder);
      const gb = createGrowthBook();
      const texts = ["small", "a".repeat(70_000), "\u20ac".repeat(25_000)];
      for (const text of texts) {
        gb.logEvent("custom", { text });
        await flush();
      }

      expect(fetchedBatches()).toEqual(
        texts.map((text) => [payload("custom", { properties_json: { text } })]),
      );
      expect(fetchMock.mock.calls.map(([, init]) => init?.keepalive)).toEqual([
        true,
        false,
        false,
      ]);
    });

    it("keeps flushing on the timer after a pagehide flush", async () => {
      const gb = createGrowthBook();
      gb.logEvent("first");
      firePageHide();
      expect(fetchedBatches()).toEqual([[payload("first")]]);

      gb.logEvent("second");
      await jest.advanceTimersByTimeAsync(FLUSH_MS - 1);
      expect(fetchMock).toHaveBeenCalledTimes(1);
      await jest.advanceTimersByTimeAsync(1);
      expect(fetchedBatches()).toEqual([
        [payload("first")],
        [payload("second")],
      ]);
    });

    it("removes its page listeners on destroy", () => {
      const removeFromWindow = jest.spyOn(window, "removeEventListener");
      const removeFromDocument = jest.spyOn(document, "removeEventListener");
      const gb = createGrowthBook();
      const added = (spy: jest.SpyInstance, type: string) =>
        spy.mock.calls.filter(([addedType]) => addedType === type);
      const pageHide = added(windowListeners, "pagehide");
      const visibility = added(documentListeners, "visibilitychange");
      expect(pageHide).toHaveLength(1);
      expect(visibility).toHaveLength(1);

      gb.destroy();

      expect(added(removeFromWindow, "pagehide")).toEqual(pageHide);
      expect(added(removeFromDocument, "visibilitychange")).toEqual(visibility);
    });

    it("sends one beacon on pagehide and nothing on the later timer", async () => {
      installBeacon(true);
      const gb = createGrowthBook();
      gb.logEvent("first", { amount: 12 });
      await jest.advanceTimersByTimeAsync(FLUSH_MS - 1);
      expect(beaconMock).not.toHaveBeenCalled();

      firePageHide();
      const events = [payload("first", { properties_json: { amount: 12 } })];
      await expectSingleBeacon(events);

      await flush();
      expect(beaconMock).toHaveBeenCalledTimes(1);
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it("sends a beacon as soon as the page is hidden", async () => {
      installBeacon(true);
      const gb = createGrowthBook();
      gb.logEvent("first");

      changeVisibility("visible");
      expect(beaconMock).not.toHaveBeenCalled();
      changeVisibility("hidden");
      await expectSingleBeacon([payload("first")]);

      await flush();
      expect(beaconMock).toHaveBeenCalledTimes(1);
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it("falls back to one keepalive fetch when the beacon is rejected", async () => {
      installBeacon(false);
      const gb = createGrowthBook();
      gb.logEvent("first");
      firePageHide();

      expect(beaconMock).toHaveBeenCalledTimes(1);
      expect(fetchedBatches()).toEqual([[payload("first")]]);
      expect(fetchMock.mock.calls[0][1]?.keepalive).toBe(true);

      await flush();
      expect(beaconMock).toHaveBeenCalledTimes(1);
      expect(fetchMock).toHaveBeenCalledTimes(1);
    });

    it("never uses an available beacon with the fetch transport", async () => {
      installBeacon(true);
      const gb = createGrowthBook({
        plugin: growthbookTrackingPlugin({ transport: "fetch" }),
      });
      gb.logEvent("first");
      firePageHide();

      expect(fetchedBatches()).toEqual([[payload("first")]]);
      expect(fetchMock.mock.calls[0][1]?.keepalive).toBe(true);
      await flush();
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(beaconMock).not.toHaveBeenCalled();
    });

    it("uses the beacon for timed flushes with the beacon transport", async () => {
      installBeacon(true);
      const gb = createGrowthBook({
        plugin: growthbookTrackingPlugin({ transport: "beacon" }),
      });
      gb.logEvent("first");
      await jest.advanceTimersByTimeAsync(FLUSH_MS - 1);
      expect(beaconMock).not.toHaveBeenCalled();
      await jest.advanceTimersByTimeAsync(1);

      await expectSingleBeacon([payload("first")]);
      expect(fetchMock).not.toHaveBeenCalled();
    });
  });

  describe("multi-user tracking", () => {
    const experiment = (hashAttribute: string): Experiment<boolean> => ({
      key: "checkout",
      variations: [false, true],
      weights: [0, 1],
      hashVersion: 2,
      hashAttribute,
    });
    const features = { flag: { defaultValue: true } };
    const featureEvent = (overrides: Record<string, unknown>) =>
      payload(EVENT_FEATURE_EVALUATED, {
        properties_json: {
          feature: "flag",
          source: "defaultValue",
          value: true,
          ruleId: "$default",
          variationId: "",
        },
        ...overrides,
      });
    const exposureEvent = (
      hashAttribute: string,
      hashValue: string,
      overrides: Record<string, unknown>,
    ) =>
      payload(EVENT_EXPERIMENT_VIEWED, {
        properties_json: {
          experimentId: "checkout",
          variationId: "1",
          hashAttribute,
          hashValue,
        },
        ...overrides,
      });

    it("drops feature usage before the event filter when it is disabled", async () => {
      const eventFilter = jest.fn<boolean, [TrackingEventData]>(() => true);
      const client = createClient({
        enableFeatureUsageEvents: false,
        eventFilter,
      });
      client.initSync({
        payload: {
          features: {
            flag: { defaultValue: false, rules: [experiment("id")] },
          },
        },
      });
      const user = { attributes: { id: "1" }, url: PAGE_URL };

      expect(client.isOn("flag", user)).toBe(true);
      client.logEvent("custom", { amount: 12 }, user);
      await flush();

      const exposure = exposureEvent("id", "1", { device_id: "1" });
      expect(eventFilter.mock.calls).toEqual([
        [
          {
            eventName: EVENT_EXPERIMENT_VIEWED,
            properties: exposure.properties_json,
            ...user,
          },
        ],
        [{ eventName: "custom", properties: { amount: 12 }, ...user }],
      ]);
      expect(fetchedBatches()).toEqual([
        [
          exposure,
          payload("custom", {
            properties_json: { amount: 12 },
            device_id: "1",
          }),
        ],
      ]);
    });

    it("deduplicates client and scoped events by explicit id", async () => {
      const client = createClient({ dedupeKeyAttributes: ["id"] });
      const logForBothUsers = (plan: string) => {
        client.logEvent(
          EVENT_FEATURE_EVALUATED,
          { feature: "flag" },
          { attributes: { id: "1", plan }, url: PAGE_URL },
        );
        client
          .createScopedInstance({
            attributes: { id: "2", plan },
            url: PAGE_URL,
          })
          .logEvent(EVENT_FEATURE_EVALUATED, { feature: "flag" });
      };

      logForBothUsers("free");
      await flush();
      const expected = ["1", "2"].map((id) =>
        payload(EVENT_FEATURE_EVALUATED, {
          properties_json: { feature: "flag" },
          device_id: id,
          context_json: { plan: "free" },
        }),
      );
      expect(fetchedBatches()).toEqual([expected]);

      logForBothUsers("pro");
      await flush();
      expect(fetchMock).toHaveBeenCalledTimes(1);
    });

    it("tracks real evaluations once per user", async () => {
      const client = createClient().initSync({ payload: { features } });
      const evaluate = (userId: string) => {
        const scope = client.createScopedInstance({
          attributes: { user_id: userId },
          url: PAGE_URL,
        });
        scope.isOn("flag");
        scope.runInlineExperiment(experiment("user_id"));
      };

      evaluate("user-1");
      await flush();
      evaluate("user-2");
      await flush();
      expect(fetchedBatches()).toEqual(
        ["user-1", "user-2"].map((userId) => [
          featureEvent({ user_id: userId }),
          exposureEvent("user_id", userId, { user_id: userId }),
        ]),
      );

      evaluate("user-1");
      await flush();
      expect(fetchMock).toHaveBeenCalledTimes(2);
    });

    it("tells scopes apart by an arbitrary attribute", async () => {
      const client = createClient().initSync({ payload: { features } });
      const evaluate = (spaceId: string) =>
        client
          .createScopedInstance({ attributes: { spaceId }, url: PAGE_URL })
          .isOn("flag");

      evaluate("space-1");
      evaluate("space-2");
      await flush();
      expect(fetchedBatches()).toEqual([
        [
          featureEvent({ context_json: { spaceId: "space-1" } }),
          featureEvent({ context_json: { spaceId: "space-2" } }),
        ],
      ]);

      evaluate("space-1");
      await flush();
      expect(fetchMock).toHaveBeenCalledTimes(1);
    });

    it("tracks one exposure for users sharing a company hash", async () => {
      const client = createClient().initSync({ payload: { features } });
      for (const userId of ["user-1", "user-2"]) {
        const scope = client.createScopedInstance({
          attributes: { user_id: userId, company_id: "company-1" },
          url: PAGE_URL,
        });
        scope.isOn("flag");
        scope.runInlineExperiment(experiment("company_id"));
      }
      await flush();

      const identity = (userId: string) => ({
        user_id: userId,
        context_json: { company_id: "company-1" },
      });
      expect(fetchedBatches()).toEqual([
        [
          featureEvent(identity("user-1")),
          exposureEvent("company_id", "company-1", identity("user-1")),
          featureEvent(identity("user-2")),
        ],
      ]);
    });
  });
});
