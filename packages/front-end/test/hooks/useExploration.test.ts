import { act, renderHook, waitFor } from "@testing-library/react";
import type {
  ExplorationConfig,
  ProductAnalyticsExploration,
} from "shared/validators";
import useExploration from "@/enterprise/components/ProductAnalytics/useExploration";

const { fetchData, fetchExplorationById } = vi.hoisted(() => ({
  fetchData: vi.fn(),
  fetchExplorationById: vi.fn(),
}));
vi.mock("@/enterprise/components/ProductAnalytics/useExploreData", () => ({
  useExploreData: () => ({ fetchData, fetchExplorationById }),
}));

function configFor(unit: string): ExplorationConfig {
  return {
    datasource: "ds_main",
    dataset: { type: "population", unit, steps: [] },
    dimensions: [],
  } as unknown as ExplorationConfig;
}

function found(id: string) {
  return {
    data: { id, status: "success" } as ProductAnalyticsExploration,
    query: null,
    comparison: null,
    error: null,
  };
}
const NOT_CACHED = { data: null, query: null, comparison: null, error: null };

function render(initial: ExplorationConfig | null) {
  return renderHook(
    ({ config }: { config: ExplorationConfig | null }) =>
      useExploration(config),
    { initialProps: { config: initial } },
  );
}

// Starts a warehouse run whose result the test delivers later.
async function startRun(hook: ReturnType<typeof render>) {
  let finish: (result: ReturnType<typeof found>) => void = () => {};
  fetchData.mockReturnValueOnce(
    new Promise((resolve) => {
      finish = resolve;
    }),
  );
  act(() => {
    hook.result.current.refresh("preferred");
  });
  await waitFor(() => expect(hook.result.current.loading).toBe(true));
  return finish;
}

describe("useExploration", () => {
  beforeEach(() => {
    fetchData.mockReset();
  });

  it("keeps its result when an equal config arrives in a new object", async () => {
    fetchData.mockResolvedValue(found("exp_1"));
    const hook = render(configFor("user_id"));
    await waitFor(() => expect(hook.result.current.data?.id).toBe("exp_1"));

    hook.rerender({ config: configFor("user_id") });

    expect(hook.result.current.data?.id).toBe("exp_1");
    expect(fetchData).toHaveBeenCalledTimes(1);
  });

  it("shows a run's result when an equal config arrives mid-run", async () => {
    fetchData.mockResolvedValueOnce(NOT_CACHED);
    const hook = render(configFor("user_id"));
    await waitFor(() => expect(hook.result.current.checked).toBe(true));
    const finish = await startRun(hook);

    hook.rerender({ config: configFor("user_id") });
    await act(async () => finish(found("exp_run")));

    expect(hook.result.current.data?.id).toBe("exp_run");
    expect(hook.result.current.loading).toBe(false);
  });

  it("reads the cache for a changed config only after the run in flight finishes", async () => {
    fetchData.mockResolvedValueOnce(NOT_CACHED);
    const hook = render(configFor("user_id"));
    await waitFor(() => expect(hook.result.current.checked).toBe(true));
    const finish = await startRun(hook);

    hook.rerender({ config: configFor("device_id") });
    expect(fetchData).toHaveBeenCalledTimes(2);

    fetchData.mockResolvedValueOnce(found("exp_device"));
    await act(async () => finish(found("exp_user")));

    await waitFor(() =>
      expect(hook.result.current.data?.id).toBe("exp_device"),
    );
    expect(fetchData).toHaveBeenLastCalledWith(configFor("device_id"), {
      cache: "required",
    });
  });

  it("stops loading when its config is taken away mid-run", async () => {
    fetchData.mockResolvedValueOnce(NOT_CACHED);
    const hook = render(configFor("user_id"));
    await waitFor(() => expect(hook.result.current.checked).toBe(true));
    const finish = await startRun(hook);

    hook.rerender({ config: null });
    await act(async () => finish(found("exp_user")));

    await waitFor(() => expect(hook.result.current.loading).toBe(false));
    expect(hook.result.current.data).toBeNull();
  });
});
