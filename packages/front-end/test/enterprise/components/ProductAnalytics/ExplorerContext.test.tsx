import { act, render, screen } from "@testing-library/react";
import type {
  ExplorationConfig,
  ProductAnalyticsExploration,
} from "shared/validators";
import {
  ExplorerProvider,
  useExplorerContext,
} from "@/enterprise/components/ProductAnalytics/ExplorerContext";
import { useAuth } from "@/services/auth";

vi.mock("@/services/auth", () => ({ useAuth: vi.fn() }));

const config: ExplorationConfig = {
  type: "fact_table",
  datasource: "ds_1",
  dataset: {
    type: "fact_table",
    factTableId: "ft_events",
    values: [
      {
        type: "fact_table",
        name: "Count",
        rowFilters: [],
        valueType: "count",
        valueColumn: null,
        unit: null,
      },
    ],
  },
  dimensions: [],
  chartType: "bigNumber",
  dateRange: { predefined: "last7Days" },
};

function ShownResult() {
  const { exploration } = useExplorerContext();
  return <span data-testid="result">{exploration?.id ?? "none"}</span>;
}

describe("ExplorerProvider", () => {
  const apiCall = vi.fn();
  const runUrls = () =>
    apiCall.mock.calls
      .map(([url]) => url as string)
      .filter((url) => url.startsWith("/product-analytics/run"));
  let finishRuns: ((exploration: ProductAnalyticsExploration) => void)[];

  beforeEach(() => {
    apiCall.mockReset();
    finishRuns = [];
    apiCall.mockImplementation((url: string) => {
      if (!url.startsWith("/product-analytics/run")) {
        return Promise.resolve({ factTables: [] });
      }
      return new Promise((resolve) => {
        finishRuns.push((exploration) => resolve({ exploration, query: null }));
      });
    });
    vi.mocked(useAuth).mockReturnValue({
      apiCall,
      orgId: "org_1",
    } as unknown as ReturnType<typeof useAuth>);
  });

  // The dashboard editor re-renders with a new inline onRunComplete on every draft change.
  it("runs once and shows the result when the parent re-renders with a new onRunComplete", async () => {
    const renderProvider = () => (
      <ExplorerProvider initialConfig={config} onRunComplete={() => undefined}>
        <ShownResult />
      </ExplorerProvider>
    );
    const { rerender } = render(renderProvider());
    await act(async () => undefined);
    rerender(renderProvider());
    await act(async () => undefined);

    expect(runUrls()).toEqual(["/product-analytics/run?cache=preferred"]);

    await act(async () =>
      finishRuns[0]({
        id: "exp_1",
        status: "success",
        config,
        result: { rows: [] },
      } as unknown as ProductAnalyticsExploration),
    );
    expect(screen.getByTestId("result")).toHaveTextContent("exp_1");
  });
});
