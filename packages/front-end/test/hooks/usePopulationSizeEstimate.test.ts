import { act, renderHook, waitFor } from "@testing-library/react";
import type {
  PopulationExplorationConfig,
  ProductAnalyticsExploration,
} from "shared/validators";
import usePopulationSizeEstimate from "@/components/Populations/usePopulationSizeEstimate";

const { apiCall } = vi.hoisted(() => ({ apiCall: vi.fn() }));
vi.mock("@/services/auth", () => ({ useAuth: () => ({ apiCall }) }));

// A refetched Population builds this again: equal contents, another object.
function sizeConfig(): PopulationExplorationConfig {
  return {
    datasource: "ds_main",
    dataset: { type: "population", unit: "user_id", steps: [] },
    dimensions: [],
  } as unknown as PopulationExplorationConfig;
}

function foundWith(members: number) {
  return {
    exploration: {
      id: "exp_1",
      status: "success",
      dateStart: "2026-11-30T00:00:00Z",
      dateEnd: "2026-12-29T00:00:00Z",
      dateUpdated: new Date("2026-12-29T10:00:00Z"),
      result: { rows: [{ values: [{ numerator: members }] }] },
    } as unknown as ProductAnalyticsExploration,
    query: null,
  };
}
const NOT_CACHED = { exploration: null, query: null };

function render() {
  return renderHook(
    ({ config }: { config: PopulationExplorationConfig }) =>
      usePopulationSizeEstimate(config),
    { initialProps: { config: sizeConfig() } },
  );
}

describe("usePopulationSizeEstimate", () => {
  beforeEach(() => {
    apiCall.mockReset();
  });

  it("keeps its estimate when a refetch rebuilds an equal config", async () => {
    apiCall.mockResolvedValue(foundWith(120));
    const hook = render();
    await waitFor(() =>
      expect(hook.result.current.estimate.type).toBe("estimated"),
    );

    hook.rerender({ config: sizeConfig() });

    expect(hook.result.current.estimate.type).toBe("estimated");
    expect(apiCall).toHaveBeenCalledTimes(1);
  });

  it("shows a calculation's result when a refetch rebuilds an equal config mid-run", async () => {
    apiCall.mockResolvedValueOnce(NOT_CACHED);
    const hook = render();
    await waitFor(() => expect(apiCall).toHaveBeenCalledTimes(1));
    let finish: (result: ReturnType<typeof foundWith>) => void = () => {};
    apiCall.mockReturnValueOnce(
      new Promise((resolve) => {
        finish = resolve;
      }),
    );
    act(() => {
      hook.result.current.calculate("preferred");
    });
    await waitFor(() => expect(hook.result.current.calculating).toBe(true));

    hook.rerender({ config: sizeConfig() });
    await act(async () => finish(foundWith(120)));

    expect(hook.result.current.estimate).toMatchObject({
      type: "estimated",
      members: 120,
    });
    expect(hook.result.current.calculating).toBe(false);
  });
});
