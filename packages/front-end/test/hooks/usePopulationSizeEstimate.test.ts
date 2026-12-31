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
    await waitFor(() =>
      expect(hook.result.current.estimate.type).toBe("calculating"),
    );

    hook.rerender({ config: sizeConfig() });
    await act(async () => finish(foundWith(120)));

    expect(hook.result.current.estimate).toMatchObject({
      type: "estimated",
      members: 120,
      recalculating: false,
    });
  });

  it("keeps a total after the draft moves to a query whose total is also cached", async () => {
    apiCall.mockResolvedValueOnce(foundWith(120));
    const hook = render();
    await waitFor(() => expect(hook.result.current.calculated).toHaveLength(1));
    const draftBeforeEdit = hook.result.current.calculated[0].sizeConfig;

    apiCall.mockResolvedValueOnce(foundWith(45));
    hook.rerender({
      config: {
        ...sizeConfig(),
        dataset: { type: "population", unit: "device_id", steps: [] },
      } as unknown as PopulationExplorationConfig,
    });
    await waitFor(() => expect(hook.result.current.calculated).toHaveLength(2));

    expect(
      hook.result.current.calculated.find(
        (calculated) => calculated.sizeConfig === draftBeforeEdit,
      )?.estimate.members,
    ).toBe(120);
  });

  it("keeps only the newest total for a size query the draft returns to", async () => {
    const deviceConfig = {
      ...sizeConfig(),
      dataset: { type: "population", unit: "device_id", steps: [] },
    } as unknown as PopulationExplorationConfig;
    apiCall.mockResolvedValueOnce(foundWith(120));
    const hook = render();
    await waitFor(() => expect(hook.result.current.calculated).toHaveLength(1));
    apiCall.mockResolvedValueOnce(foundWith(45));
    hook.rerender({ config: deviceConfig });
    await waitFor(() => expect(hook.result.current.calculated).toHaveLength(2));

    apiCall.mockResolvedValueOnce(foundWith(150));
    hook.rerender({ config: sizeConfig() });
    await waitFor(() =>
      expect(hook.result.current.estimate).toMatchObject({ members: 150 }),
    );

    expect(
      hook.result.current.calculated.map(({ estimate }) => estimate.members),
    ).toEqual([45, 150]);
  });

  it("is not calculated, rather than failed, when the cache read on load fails", async () => {
    apiCall.mockRejectedValueOnce(new Error("Network error"));
    const hook = render();
    await waitFor(() => expect(apiCall).toHaveBeenCalledTimes(1));
    await act(async () => {});

    expect(hook.result.current.estimate).toEqual({ type: "notCalculated" });
  });

  it("fails when a calculation that was asked for fails", async () => {
    apiCall.mockResolvedValueOnce(NOT_CACHED);
    const hook = render();
    await waitFor(() => expect(apiCall).toHaveBeenCalledTimes(1));
    apiCall.mockRejectedValueOnce(new Error("Warehouse error"));

    await act(async () => hook.result.current.calculate("preferred"));

    await waitFor(() =>
      expect(hook.result.current.estimate.type).toBe("failed"),
    );
  });
});
