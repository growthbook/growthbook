import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { Theme } from "@radix-ui/themes";
import { FormProvider, useForm } from "react-hook-form";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import ContextualBanditDecisionMetricSettings from "@/components/ContextualBandit/ContextualBanditDecisionMetricSettings";

const mocks = vi.hoisted(() => ({
  queries: vi.fn(),
  definitions: vi.fn(),
  selector: vi.fn(),
  createButton: vi.fn(),
}));

vi.mock("@/hooks/useContextualBanditQueries", () => ({
  useContextualBanditQueries: mocks.queries,
}));
vi.mock("@/services/DefinitionsContext", () => ({
  useDefinitions: mocks.definitions,
}));
vi.mock("@/components/Experiment/ExperimentMetricsSelector", () => ({
  default: (props: unknown) => {
    mocks.selector(props);
    return null;
  },
}));
vi.mock("@/hooks/useFactMetricFlow", () => ({
  default: () => ({
    creation: () => ({ disabledReason: null }),
    createButton: mocks.createButton,
    modal: null,
  }),
}));

const loadedQueries = {
  loading: false,
  error: undefined,
  contextualBanditQueriesMap: new Map([
    ["cbq_1", { id: "cbq_1", userIdType: "device_id" }],
  ]),
};

function mockDefinitions({
  factTables,
  identityJoins = [],
}: {
  factTables: { id: string; userIdTypes: string[] }[];
  identityJoins?: { ids: string[]; query: string }[];
}) {
  const tables = factTables.map((t) => ({
    ...t,
    datasource: "ds_1",
    projects: [],
  }));
  mocks.definitions.mockReturnValue({
    factTables: tables,
    factMetrics: [
      {
        id: "fact__1",
        datasource: "ds_1",
        projects: [],
        metricType: "proportion",
        numerator: { factTableId: "ft_user", column: "$$distinctUsers" },
        denominator: null,
      },
    ],
    getFactTableById: (id: string) => tables.find((t) => t.id === id) ?? null,
    getDatasourceById: () => ({ settings: { queries: { identityJoins } } }),
    getExperimentMetricById: () => null,
  });
}

function Harness() {
  const form = useForm({
    defaultValues: { datasource: "ds_1", exposureQueryId: "cbq_1" },
  });
  return (
    <Theme>
      <FormProvider {...form}>
        <ContextualBanditDecisionMetricSettings
          disableBanditConversionWindow={false}
          setDisableBanditConversionWindow={() => {}}
        />
      </FormProvider>
    </Theme>
  );
}

describe("ContextualBanditDecisionMetricSettings", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.createButton.mockReturnValue(null);
    mocks.queries.mockReturnValue(loadedQueries);
  });
  afterEach(cleanup);

  it("disables the picker until the queries load", () => {
    mockDefinitions({ factTables: [{ id: "ft_user", userIdTypes: ["id"] }] });
    mocks.queries.mockReturnValue({
      loading: true,
      contextualBanditQueriesMap: new Map(),
    });
    render(<Harness />);

    expect(mocks.selector).toHaveBeenLastCalledWith(
      expect.objectContaining({ disabled: true }),
    );
  });

  it("disables the picker and offers a retry when the queries fail to load", async () => {
    const mutate = vi.fn().mockResolvedValue(undefined);
    mockDefinitions({ factTables: [{ id: "ft_user", userIdTypes: ["id"] }] });
    mocks.queries.mockReturnValue({
      loading: false,
      error: new Error("Network down"),
      mutate,
      contextualBanditQueriesMap: new Map(),
    });
    render(<Harness />);

    expect(mocks.selector).toHaveBeenLastCalledWith(
      expect.objectContaining({ disabled: true }),
    );
    expect(screen.getByText(/Network down/)).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    await waitFor(() => expect(mutate).toHaveBeenCalledOnce());
  });

  it("offers metrics that reach the query's identifier through an identity join", () => {
    mockDefinitions({
      factTables: [{ id: "ft_user", userIdTypes: ["user_id"] }],
      identityJoins: [{ ids: ["user_id", "device_id"], query: "" }],
    });
    render(<Harness />);

    expect(mocks.selector).toHaveBeenLastCalledWith(
      expect.objectContaining({
        disabled: false,
        unitIdentifierType: "device_id",
      }),
    );
  });

  it("offers to add a metric on a joinable Fact Table when no metric can join", () => {
    mockDefinitions({
      factTables: [
        { id: "ft_user", userIdTypes: ["user_id"] },
        { id: "ft_device", userIdTypes: ["device_id"] },
      ],
    });
    render(<Harness />);

    expect(mocks.selector).not.toHaveBeenCalled();
    expect(mocks.createButton).toHaveBeenCalledWith(
      expect.objectContaining({ factTable: "ft_device" }),
      expect.anything(),
    );
  });

  it("points to Fact Tables when none can join", () => {
    mockDefinitions({
      factTables: [{ id: "ft_user", userIdTypes: ["user_id"] }],
    });
    render(<Harness />);

    expect(mocks.selector).not.toHaveBeenCalled();
    expect(mocks.createButton).not.toHaveBeenCalled();
    expect(screen.getByText("View Fact Tables")).toBeTruthy();
  });
});
