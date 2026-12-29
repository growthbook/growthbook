import { TextEncoder } from "util";
import { growthbookTrackingPlugin } from "../../src/plugins/growthbook-tracking";
import {
  EVENT_EXPERIMENT_VIEWED,
  EVENT_FEATURE_EVALUATED,
  Experiment,
  GrowthBook,
  GrowthBookClient,
} from "../../src";

const flush = () => jest.advanceTimersByTimeAsync(100);

describe("growthbookTrackingPlugin", () => {
  const originalFetch = global.fetch;
  const originalEncoder = Object.getOwnPropertyDescriptor(
    global,
    "TextEncoder",
  );
  const originalEvents = window.gbEvents;
  const originalBeacon = Object.getOwnPropertyDescriptor(
    navigator,
    "sendBeacon",
  );
  let fetchMock: jest.SpyInstance;
  let windowListeners: jest.SpyInstance;
  let documentListeners: jest.SpyInstance;

  beforeEach(() => {
    jest.useFakeTimers();
    windowListeners = jest.spyOn(window, "addEventListener");
    documentListeners = jest.spyOn(document, "addEventListener");
    Reflect.deleteProperty(navigator, "sendBeacon");
    fetchMock = global.fetch = jest.fn();
  });

  afterEach(() => {
    // GrowthBookClient has no onDestroy hook for its page listeners.
    for (const [type, listener] of windowListeners.mock.calls) {
      if (type === "pagehide") window.removeEventListener(type, listener);
    }
    for (const [type, listener] of documentListeners.mock.calls) {
      if (type === "visibilitychange")
        document.removeEventListener(type, listener);
    }
    jest.useRealTimers();
    jest.restoreAllMocks();
    if (originalFetch) global.fetch = originalFetch;
    else Reflect.deleteProperty(global, "fetch");
    if (originalEncoder)
      Object.defineProperty(global, "TextEncoder", originalEncoder);
    else Reflect.deleteProperty(global, "TextEncoder");
    if (originalEvents) window.gbEvents = originalEvents;
    else delete window.gbEvents;
    if (originalBeacon)
      Object.defineProperty(navigator, "sendBeacon", originalBeacon);
    else Reflect.deleteProperty(navigator, "sendBeacon");
  });

  it("sends both events 100 ms after the first one", async () => {
    const plugin = growthbookTrackingPlugin();

    const gb = new GrowthBook({
      clientKey: "test",
      plugins: [plugin],
      attributes: {
        hello: "world",
        id: "123",
        user_id: "456",
        page_id: "a",
        session_id: "789",
      },
      url: "http://localhost:3000",
    });

    gb.logEvent("test");
    await jest.advanceTimersByTimeAsync(50);

    gb.updateAttributes({
      page_id: "b",
    });
    gb.logEvent("another");

    await jest.advanceTimersByTimeAsync(49);
    expect(fetchMock).not.toHaveBeenCalled();

    await jest.advanceTimersByTimeAsync(1);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    expect(fetchMock).toHaveBeenCalledWith(
      `https://us-east-1.gb-ingest.com/track?client_key=test`,
      {
        method: "POST",
        headers: {
          Accept: "application/json",
          "Content-Type": "text/plain",
        },
        body: JSON.stringify([
          {
            event_name: "test",
            properties_json: {},
            user_id: "456",
            device_id: "123",
            page_id: "a",
            session_id: "789",
            sdk_language: "js",
            sdk_version: "",
            url: "http://localhost:3000",
            context_json: { hello: "world" },
          },
          {
            event_name: "another",
            properties_json: {},
            user_id: "456",
            device_id: "123",
            page_id: "b",
            session_id: "789",
            sdk_language: "js",
            sdk_version: "",
            url: "http://localhost:3000",
            context_json: { hello: "world" },
          },
        ]),
        credentials: "omit",
        keepalive: true,
      },
    );

    gb.destroy();
  });

  it("sends a second batch while the first request is pending", async () => {
    fetchMock.mockImplementationOnce(
      () => new Promise((resolve) => setTimeout(resolve, 45)),
    );
    const gb = new GrowthBook({
      clientKey: "test",
      plugins: [growthbookTrackingPlugin({ queueFlushInterval: 30 })],
    });

    const first = gb.logEvent("first");
    await jest.advanceTimersByTimeAsync(30);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    const second = gb.logEvent("second");
    await jest.advanceTimersByTimeAsync(29);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    await jest.advanceTimersByTimeAsync(1);
    expect(
      fetchMock.mock.calls.map(([, init]) => JSON.parse(init.body)),
    ).toEqual([
      [expect.objectContaining({ event_name: "first" })],
      [expect.objectContaining({ event_name: "second" })],
    ]);

    await jest.advanceTimersByTimeAsync(15);
    await Promise.all([first, second]);
    gb.destroy();
  });

  it("Can be disabled and debugged", async () => {
    const plugin = growthbookTrackingPlugin({
      debug: true,
      enable: false,
    });

    const gb = new GrowthBook({
      clientKey: "test",
      plugins: [plugin],
      url: "http://localhost:3000",
      attributes: {
        id: "123",
        foo: "bar",
      },
    });

    // Mock console.log
    const log = jest.spyOn(console, "log").mockImplementation(() => {});

    gb.logEvent("test", { bar: "baz" });

    // Should have been logged to console
    expect(log).toHaveBeenCalledWith("Logging event to GrowthBook", {
      context_json: { foo: "bar" },
      device_id: "123",
      event_name: "test",
      page_id: null,
      properties_json: { bar: "baz" },
      sdk_language: "js",
      sdk_version: "",
      session_id: null,
      url: "http://localhost:3000",
      user_id: null,
    });

    // Should NOT have been sent to the server
    await flush();
    expect(fetchMock).not.toHaveBeenCalled();

    gb.destroy();
  });

  it("can disable feature usage events independently", async () => {
    const eventFilter = jest.fn(() => true);
    const gb = new GrowthBookClient({
      clientKey: "test",
      plugins: [
        growthbookTrackingPlugin({
          enableFeatureUsageEvents: false,
          eventFilter,
        }),
      ],
    });
    gb.initSync({
      payload: {
        features: {
          feature: { defaultValue: true },
        },
      },
    });

    const user = gb.createScopedInstance({ attributes: { user_id: "1" } });
    user.evalFeature("feature");
    user.runInlineExperiment({
      key: "my-experiment",
      variations: [false, true],
      hashAttribute: "user_id",
      hashVersion: 2,
    });
    user.logEvent("Custom Event");

    await flush();
    const body = JSON.parse(fetchMock.mock.calls[0][1].body);
    expect(
      body.map((event: { event_name: string }) => event.event_name),
    ).toEqual([EVENT_EXPERIMENT_VIEWED, "Custom Event"]);
    expect(eventFilter.mock.calls).toEqual([
      [expect.objectContaining({ eventName: EVENT_EXPERIMENT_VIEWED })],
      [expect.objectContaining({ eventName: "Custom Event" })],
    ]);

    gb.destroy();
  });

  it("deduplicates feature evaluations and experiment views separately", async () => {
    const plugin = growthbookTrackingPlugin();

    const gb = new GrowthBook({
      clientKey: "test",
      plugins: [plugin],
      url: "http://localhost:3000",
      attributes: {
        foo: "bar",
      },
    });

    // Skips feature evaluated events with the same properties
    gb.logEvent(EVENT_FEATURE_EVALUATED, { foo: "bar" });
    gb.logEvent(EVENT_FEATURE_EVALUATED, { foo: "bar" });
    gb.logEvent(EVENT_FEATURE_EVALUATED, { foo: "baz" });

    await flush();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    let body = JSON.parse(fetchMock.mock.calls[0][1].body);
    expect(body.length).toBe(2);
    expect(body[0].event_name).toBe(EVENT_FEATURE_EVALUATED);
    expect(body[1].event_name).toBe(EVENT_FEATURE_EVALUATED);
    expect(body[0].properties_json).toEqual({ foo: "bar" });
    expect(body[1].properties_json).toEqual({ foo: "baz" });

    // Also skips experiment viewed events with the same properties
    gb.logEvent(EVENT_EXPERIMENT_VIEWED, { foo: "bar" });
    gb.logEvent(EVENT_EXPERIMENT_VIEWED, { foo: "bar" });
    gb.logEvent(EVENT_EXPERIMENT_VIEWED, { foo: "baz" });

    await flush();
    expect(fetchMock).toHaveBeenCalledTimes(2);
    body = JSON.parse(fetchMock.mock.calls[1][1].body);
    expect(body.length).toBe(2);
    expect(body[0].event_name).toBe(EVENT_EXPERIMENT_VIEWED);
    expect(body[1].event_name).toBe(EVENT_EXPERIMENT_VIEWED);
    expect(body[0].properties_json).toEqual({ foo: "bar" });
    expect(body[1].properties_json).toEqual({ foo: "baz" });

    // Skips the fetch entirely if there are no new events to log
    gb.logEvent(EVENT_FEATURE_EVALUATED, { foo: "bar" });
    gb.logEvent(EVENT_EXPERIMENT_VIEWED, { foo: "bar" });
    await flush();
    expect(fetchMock).toHaveBeenCalledTimes(2);

    // De-dupe ignores url and attribute changes by default
    gb.updateAttributes({ foo: "baz" });
    gb.setURL("http://localhost:3001");
    gb.logEvent(EVENT_FEATURE_EVALUATED, { foo: "bar" });
    gb.logEvent(EVENT_EXPERIMENT_VIEWED, { foo: "bar" });
    await flush();
    expect(fetchMock).toHaveBeenCalledTimes(2);

    gb.destroy();
  });

  it.each([EVENT_FEATURE_EVALUATED, EVENT_EXPERIMENT_VIEWED])(
    "uses key attributes when de-duping %s",
    async (kind) => {
      const plugin = growthbookTrackingPlugin({
        dedupeKeyAttributes: ["foo"],
      });

      const gb = new GrowthBook({
        clientKey: "test",
        plugins: [plugin],
        url: "http://localhost:3000",
        attributes: {
          foo: "bar",
          bar: "baz",
        },
      });

      gb.logEvent(kind);
      await flush();
      expect(fetchMock).toHaveBeenCalledTimes(1);

      // If a key attribute changes, it should not be considered a duplicate
      gb.updateAttributes({ foo: "baz" });
      gb.logEvent(kind);
      await flush();
      expect(fetchMock).toHaveBeenCalledTimes(2);

      // If a non-key attribute changes, it should be considered a duplicate
      gb.updateAttributes({ bar: "qux" });
      gb.logEvent(kind);
      await flush();
      expect(fetchMock).toHaveBeenCalledTimes(2);

      // If a key attribute changes back, it should be considered a duplicate again
      gb.updateAttributes({ foo: "bar" });
      gb.logEvent(kind);
      await flush();
      expect(fetchMock).toHaveBeenCalledTimes(2);

      gb.destroy();
    },
  );

  it("Picks up events logged to window.gbEvents", async () => {
    // Events logged before the plugin
    window.gbEvents = [];
    window.gbEvents.push("test");
    window.gbEvents.push({
      eventName: "test2",
      properties: { hello: "world" },
    });

    const plugin = growthbookTrackingPlugin();

    const gb = new GrowthBook({
      clientKey: "test",
      plugins: [plugin],
      url: "http://localhost:3000",
      attributes: {
        foo: "bar",
      },
    });

    await flush();
    const body = JSON.parse(fetchMock.mock.calls[0][1].body);
    expect(body.length).toBe(2);
    expect(body[0].event_name).toBe("test");
    expect(body[1].event_name).toBe("test2");
    expect(body[1].properties_json).toEqual({ hello: "world" });

    // Picks up events after the plugin is initialized
    window.gbEvents.push("test3");
    await flush();
    const body2 = JSON.parse(fetchMock.mock.calls[1][1].body);
    expect(body2.length).toBe(1);
    expect(body2[0].event_name).toBe("test3");

    // A new GrowthBook instance does not pick up the events that have already been fired
    const gb2 = new GrowthBook({
      clientKey: "test2",
      plugins: [plugin],
      url: "http://localhost:3000",
      attributes: {
        foo: "bar",
      },
    });

    await flush();
    expect(fetchMock).toHaveBeenCalledTimes(2);

    // New events will now be routed to the new instance
    // De-duped by plugin instance, so same event name should still be fired
    window.gbEvents.push("test");
    await flush();

    expect(fetchMock.mock.calls[2][0]).toBe(
      "https://us-east-1.gb-ingest.com/track?client_key=test2",
    );
    const body3 = JSON.parse(fetchMock.mock.calls[2][1].body);
    expect(body3.length).toBe(1);
    expect(body3[0].event_name).toBe("test");

    gb.destroy();
    gb2.destroy();
  });

  it("does not de-dupe custom events", async () => {
    const plugin = growthbookTrackingPlugin();

    const gb = new GrowthBook({
      clientKey: "test",
      plugins: [plugin],
      url: "http://localhost:3000",
      attributes: {
        foo: "bar",
      },
    });

    gb.logEvent("custom");
    gb.logEvent("custom");
    gb.logEvent("custom", { foo: "bar" });
    gb.logEvent("custom", { foo: "bar" });

    await flush();
    const body = JSON.parse(fetchMock.mock.calls[0][1].body);
    expect(body.length).toBe(4);

    gb.destroy();
  });

  it.each([
    { label: "with TextEncoder", encoder: TextEncoder },
    { label: "without TextEncoder", encoder: undefined },
  ])("limits keepalive by body bytes $label", async ({ encoder }) => {
    Object.defineProperty(global, "TextEncoder", {
      configurable: true,
      value: encoder,
    });
    const gb = new GrowthBook({
      clientKey: "test",
      plugins: [growthbookTrackingPlugin()],
    });

    for (const data of ["small", "x".repeat(70000), "あ".repeat(25000)]) {
      gb.logEvent("custom", { data });
      await flush();
    }
    expect(fetchMock.mock.calls.map(([, init]) => init.keepalive)).toEqual([
      true,
      false,
      false,
    ]);
    gb.destroy();
  });

  it("keeps flushing on the timer after an unload flush", async () => {
    const gb = new GrowthBook({
      clientKey: "test",
      plugins: [growthbookTrackingPlugin()],
    });

    gb.logEvent("a");
    // Unload flush fires before the 100ms timer would have
    window.dispatchEvent(new Event("pagehide"));
    await jest.advanceTimersByTimeAsync(0);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // Later events must still be flushed by the normal timer
    gb.logEvent("b");
    await flush();
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(JSON.parse(fetchMock.mock.calls[1][1].body)[0].event_name).toBe("b");

    gb.destroy();
  });

  it("removes unload listeners on destroy", () => {
    const removeWin = jest.spyOn(window, "removeEventListener");
    const removeDoc = jest.spyOn(document, "removeEventListener");
    const gb = new GrowthBook({
      clientKey: "test",
      plugins: [growthbookTrackingPlugin()],
    });
    const pageHide = windowListeners.mock.calls.find(
      ([type]) => type === "pagehide",
    );
    const visibility = documentListeners.mock.calls.find(
      ([type]) => type === "visibilitychange",
    );
    expect(pageHide).toBeDefined();
    expect(visibility).toBeDefined();
    gb.destroy();
    expect(removeWin.mock.calls).toContainEqual(pageHide);
    expect(removeDoc.mock.calls).toContainEqual(visibility);
  });

  describe("transport", () => {
    let sendBeaconMock: jest.Mock;
    const installBeacon = (returnValue: boolean) => {
      sendBeaconMock = jest.fn(() => returnValue);
      Object.defineProperty(global.navigator, "sendBeacon", {
        value: sendBeaconMock,
        configurable: true,
        writable: true,
      });
    };

    it("flushes with sendBeacon on pagehide before the timer fires", async () => {
      installBeacon(true);
      const gb = new GrowthBook({
        clientKey: "test",
        plugins: [growthbookTrackingPlugin()],
      });

      gb.logEvent("test");
      window.dispatchEvent(new Event("pagehide"));
      await jest.advanceTimersByTimeAsync(0);

      expect(sendBeaconMock).toHaveBeenCalledTimes(1);
      const [url, blob] = sendBeaconMock.mock.calls[0];
      expect(url).toBe("https://us-east-1.gb-ingest.com/track?client_key=test");
      // jsdom's Blob has no .text() - read via FileReader
      const text = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result as string);
        reader.onerror = () => reject(reader.error);
        reader.readAsText(blob as Blob);
      });
      const body = JSON.parse(text);
      expect(body.length).toBe(1);
      expect(body[0].event_name).toBe("test");
      expect(fetchMock).not.toHaveBeenCalled();

      // Queue was drained - the flush timer must not re-send
      await flush();
      expect(sendBeaconMock).toHaveBeenCalledTimes(1);
      expect(fetchMock).not.toHaveBeenCalled();

      gb.destroy();
    });

    it("flushes with sendBeacon when the page becomes hidden", async () => {
      installBeacon(true);
      const gb = new GrowthBook({
        clientKey: "test",
        plugins: [growthbookTrackingPlugin()],
      });

      gb.logEvent("test");
      const visibilityState = jest
        .spyOn(document, "visibilityState", "get")
        .mockReturnValue("hidden");
      document.dispatchEvent(new Event("visibilitychange"));
      await jest.advanceTimersByTimeAsync(0);
      visibilityState.mockRestore();

      expect(sendBeaconMock).toHaveBeenCalledTimes(1);
      expect(fetchMock).not.toHaveBeenCalled();

      gb.destroy();
    });

    it("falls back to keepalive fetch when sendBeacon is rejected", async () => {
      installBeacon(false);
      const gb = new GrowthBook({
        clientKey: "test",
        plugins: [growthbookTrackingPlugin()],
      });

      gb.logEvent("test");
      window.dispatchEvent(new Event("pagehide"));
      await jest.advanceTimersByTimeAsync(0);

      expect(sendBeaconMock).toHaveBeenCalledTimes(1);
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(fetchMock.mock.calls[0][1].keepalive).toBe(true);

      gb.destroy();
    });

    it("never uses sendBeacon with transport 'fetch'", async () => {
      installBeacon(true);
      const gb = new GrowthBook({
        clientKey: "test",
        plugins: [growthbookTrackingPlugin({ transport: "fetch" })],
      });

      gb.logEvent("test");
      window.dispatchEvent(new Event("pagehide"));
      await jest.advanceTimersByTimeAsync(0);

      expect(sendBeaconMock).not.toHaveBeenCalled();
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(fetchMock.mock.calls[0][1].keepalive).toBe(true);

      gb.destroy();
    });

    it("prefers sendBeacon on regular flushes with transport 'beacon'", async () => {
      installBeacon(true);
      const gb = new GrowthBook({
        clientKey: "test",
        plugins: [growthbookTrackingPlugin({ transport: "beacon" })],
      });

      gb.logEvent("test");
      await flush();

      expect(sendBeaconMock).toHaveBeenCalledTimes(1);
      expect(fetchMock).not.toHaveBeenCalled();

      gb.destroy();
    });
  });

  it("works for GrowthBookClient and user-scoped instances", async () => {
    const plugin = growthbookTrackingPlugin({
      dedupeKeyAttributes: ["id"],
    });

    const gb = new GrowthBookClient({
      clientKey: "test",
      plugins: [plugin],
    });

    const userContext = { attributes: { id: "123" } };

    // Global logged event with user context
    gb.logEvent(EVENT_FEATURE_EVALUATED, {}, userContext);

    await flush();
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // De-dupe
    gb.logEvent(EVENT_FEATURE_EVALUATED, {}, userContext);
    await flush();
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // User-scoped logged event
    const gb2 = gb.createScopedInstance({ attributes: { id: "456" } });
    gb2.logEvent(EVENT_FEATURE_EVALUATED);

    await flush();
    expect(fetchMock).toHaveBeenCalledTimes(2);

    // De-dupe
    gb2.logEvent(EVENT_FEATURE_EVALUATED);
    await flush();
    expect(fetchMock).toHaveBeenCalledTimes(2);

    gb.destroy();
  });

  it("logs automatic events from GrowthBookClient evaluations", async () => {
    const gb = new GrowthBookClient({
      clientKey: "test",
      plugins: [growthbookTrackingPlugin()],
    });
    gb.initSync({
      payload: {
        features: {
          feature: { defaultValue: true },
        },
      },
    });

    const experiment: Experiment<boolean> = {
      key: "my-experiment",
      variations: [false, true],
      hashAttribute: "user_id",
      hashVersion: 2,
    };

    const user1 = gb.createScopedInstance({ attributes: { user_id: "1" } });
    user1.evalFeature("feature");
    user1.runInlineExperiment(experiment);

    await flush();
    let body = JSON.parse(fetchMock.mock.calls[0][1].body);
    expect(body.map((e: { event_name: string }) => e.event_name)).toEqual([
      EVENT_FEATURE_EVALUATED,
      EVENT_EXPERIMENT_VIEWED,
    ]);
    expect(body[0].user_id).toBe("1");
    expect(body[1].user_id).toBe("1");

    // Identical evaluations by a different user are not duplicates
    const user2 = gb.createScopedInstance({ attributes: { user_id: "2" } });
    user2.evalFeature("feature");
    user2.runInlineExperiment(experiment);

    await flush();
    body = JSON.parse(fetchMock.mock.calls[1][1].body);
    expect(body.map((e: { event_name: string }) => e.event_name)).toEqual([
      EVENT_FEATURE_EVALUATED,
      EVENT_EXPERIMENT_VIEWED,
    ]);
    expect(body[0].user_id).toBe("2");
    expect(body[1].user_id).toBe("2");

    // Repeat evaluations by the same user are still de-duped
    user1.evalFeature("feature");
    user1.runInlineExperiment(experiment);
    await flush();
    expect(fetchMock).toHaveBeenCalledTimes(2);

    gb.destroy();
  });

  it("de-dupes feature usage per user for any bucketing unit", async () => {
    const gb = new GrowthBookClient({
      clientKey: "test",
      plugins: [growthbookTrackingPlugin()],
    });
    gb.initSync({
      payload: {
        features: {
          feature: { defaultValue: true },
        },
      },
    });

    // Bucketing unit is none of the payload's known identity fields
    for (const spaceId of ["a", "b"]) {
      gb.createScopedInstance({ attributes: { spaceId } }).evalFeature(
        "feature",
      );
    }

    await flush();
    const body = JSON.parse(fetchMock.mock.calls[0][1].body);
    expect(
      body.map((e: { context_json: { spaceId: string } }) => e.context_json),
    ).toEqual([{ spaceId: "a" }, { spaceId: "b" }]);

    // A later request for a unit already seen is still a duplicate
    gb.createScopedInstance({ attributes: { spaceId: "a" } }).evalFeature(
      "feature",
    );
    await flush();
    expect(fetchMock).toHaveBeenCalledTimes(1);

    gb.destroy();
  });

  it("counts one exposure per bucketing unit, not per user", async () => {
    const gb = new GrowthBookClient({
      clientKey: "test",
      plugins: [growthbookTrackingPlugin()],
    });
    gb.initSync({
      payload: {
        features: {
          feature: { defaultValue: true },
        },
      },
    });

    const experiment: Experiment<boolean> = {
      key: "my-experiment",
      variations: [false, true],
      hashAttribute: "company_id",
      hashVersion: 2,
    };

    // Two users in the same account bucket into the experiment together
    const attributes = (user_id: string) => ({ user_id, company_id: "acme" });
    for (const user of ["1", "2"]) {
      const scoped = gb.createScopedInstance({ attributes: attributes(user) });
      scoped.evalFeature("feature");
      scoped.runInlineExperiment(experiment);
    }

    await flush();
    const body = JSON.parse(fetchMock.mock.calls[0][1].body);

    // One exposure for the account, but feature usage for each user
    expect(
      body.filter(
        (e: { event_name: string }) => e.event_name === EVENT_EXPERIMENT_VIEWED,
      ),
    ).toHaveLength(1);
    expect(
      body
        .filter(
          (e: { event_name: string }) =>
            e.event_name === EVENT_FEATURE_EVALUATED,
        )
        .map((e: { user_id: string }) => e.user_id),
    ).toEqual(["1", "2"]);

    gb.destroy();
  });
});
