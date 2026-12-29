import { setPolyfills } from "@growthbook/growthbook";
import { PRICING_PHASE_1_FLAG_KEY } from "shared/enterprise";
import { getStampedOrgLimits } from "back-end/src/services/plan-limits";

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
