import { setPolyfills } from "@growthbook/growthbook";
import { PRICING_PHASE_1_FLAG_KEY } from "shared/enterprise";
import { getStampedOrgLimits } from "back-end/src/services/plan-limits";

it("loads empty flags and keeps telemetry offline by default", async () => {
  // The SDK captures fetch when its module loads.
  jest.resetModules();
  const fetch = jest
    .spyOn(globalThis, "fetch")
    .mockImplementation(async () => Response.json({ features: {} }));
  try {
    const {
      initializeGrowthBookClient,
      getGrowthBookClient,
      trackSystemEvent,
    } = await import("back-end/src/services/growthbook");
    jest.useFakeTimers();
    await initializeGrowthBookClient();
    trackSystemEvent("Experiment Stopped", { source: "test" });
    await jest.runOnlyPendingTimersAsync();

    expect(getGrowthBookClient()?.getPayload()).toEqual({ features: {} });
    expect(fetch).not.toHaveBeenCalled();
  } finally {
    jest.useRealTimers();
    fetch.mockRestore();
  }
});

it("loads organization limits without opening an SDK stream in Jest", async () => {
  const EventSource = jest.fn(() => new EventTarget());
  setPolyfills({
    EventSource,
    fetch: async () =>
      Response.json(
        {
          features: {
            [PRICING_PHASE_1_FLAG_KEY]: { defaultValue: { maxProjects: 7 } },
          },
        },
        { headers: { "x-sse-support": "enabled" } },
      ),
  });

  await expect(getStampedOrgLimits()).resolves.toMatchObject({
    maxProjects: 7,
  });
  expect(EventSource).not.toHaveBeenCalled();
});
