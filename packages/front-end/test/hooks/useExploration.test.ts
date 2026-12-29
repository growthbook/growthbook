import { act, renderHook, waitFor } from "@testing-library/react";
import type {
  ExplorationConfig,
  ProductAnalyticsExploration,
} from "shared/validators";
import useExploration from "@/enterprise/components/ProductAnalytics/useExploration";

const { apiCall } = vi.hoisted(() => ({ apiCall: vi.fn() }));
vi.mock("@/services/auth", () => ({ useAuth: () => ({ apiCall }) }));

function configFor(unit: string): ExplorationConfig {
  return {
    datasource: "ds_main",
    dataset: { type: "population", unit, steps: [] },
    dimensions: [],
  } as unknown as ExplorationConfig;
}

function found(id: string) {
  return {
    exploration: { id, status: "success" } as ProductAnalyticsExploration,
    query: null,
  };
}
const NOT_CACHED = { exploration: null, query: null };

function runRequest(config: ExplorationConfig, cache: string) {
  return [
    `/product-analytics/run?cache=${cache}`,
    { method: "POST", body: JSON.stringify({ config }) },
  ];
}

function render(initial: ExplorationConfig | null) {
  return renderHook(
    ({ config }: { config: ExplorationConfig | null }) =>
      useExploration(config),
    { initialProps: { config: initial } },
  );
}

async function startUnfinishedRun(hook: ReturnType<typeof render>) {
  let finish: (result: ReturnType<typeof found>) => void = () => {};
  apiCall.mockReturnValueOnce(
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
    apiCall.mockReset();
  });

  it("keeps its result when an equal config arrives in a new object", async () => {
    apiCall.mockResolvedValue(found("exp_1"));
    const hook = render(configFor("user_id"));
    await waitFor(() => expect(hook.result.current.data?.id).toBe("exp_1"));

    hook.rerender({ config: configFor("user_id") });

    expect(hook.result.current.data?.id).toBe("exp_1");
    expect(apiCall).toHaveBeenCalledTimes(1);
  });

  it("shows a run's result when an equal config arrives mid-run", async () => {
    apiCall.mockResolvedValueOnce(NOT_CACHED);
    const hook = render(configFor("user_id"));
    await waitFor(() => expect(hook.result.current.checked).toBe(true));
    const finish = await startUnfinishedRun(hook);

    hook.rerender({ config: configFor("user_id") });
    await act(async () => finish(found("exp_run")));

    expect(hook.result.current.data?.id).toBe("exp_run");
    expect(hook.result.current.loading).toBe(false);
  });

  it("reads the cache for a changed config only after the run in flight finishes", async () => {
    apiCall.mockResolvedValueOnce(NOT_CACHED);
    const hook = render(configFor("user_id"));
    await waitFor(() => expect(hook.result.current.checked).toBe(true));
    const finish = await startUnfinishedRun(hook);

    hook.rerender({ config: configFor("device_id") });
    expect(apiCall).toHaveBeenCalledTimes(2);

    apiCall.mockResolvedValueOnce(found("exp_device"));
    await act(async () => finish(found("exp_user")));

    await waitFor(() =>
      expect(hook.result.current.data?.id).toBe("exp_device"),
    );
    expect(apiCall).toHaveBeenLastCalledWith(
      ...runRequest(configFor("device_id"), "required"),
    );
  });

  it("is not loading for a changed config while another config's run is in flight", async () => {
    apiCall.mockResolvedValueOnce(NOT_CACHED);
    const hook = render(configFor("user_id"));
    await waitFor(() => expect(hook.result.current.checked).toBe(true));
    const finish = await startUnfinishedRun(hook);

    hook.rerender({ config: configFor("device_id") });

    expect(hook.result.current.loading).toBe(false);
    apiCall.mockResolvedValueOnce(NOT_CACHED);
    await act(async () => finish(found("exp_user")));
  });

  it("stops loading when its config is taken away mid-run", async () => {
    apiCall.mockResolvedValueOnce(NOT_CACHED);
    const hook = render(configFor("user_id"));
    await waitFor(() => expect(hook.result.current.checked).toBe(true));
    const finish = await startUnfinishedRun(hook);

    hook.rerender({ config: null });
    await act(async () => finish(found("exp_user")));

    await waitFor(() => expect(hook.result.current.loading).toBe(false));
    expect(hook.result.current.data).toBeNull();
  });
});
