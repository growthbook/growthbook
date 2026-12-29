import { ComponentProps } from "react";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { GrowthBook, GrowthBookProvider } from "@growthbook/growthbook-react";
import { Theme } from "@radix-ui/themes";
import { RouterContext } from "next/dist/shared/lib/router-context.shared-runtime";
import { FormProvider, useForm } from "react-hook-form";
import { Permissions } from "shared/permissions";
import { SWRConfig } from "swr";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import ContextualBanditDecisionMetricSettings from "@/components/ContextualBandit/ContextualBanditDecisionMetricSettings";
import { AuthContext } from "@/services/auth";
import {
  DefinitionsGuard,
  DefinitionsProvider,
} from "@/services/DefinitionsContext";
import { getDefaultFactMetricProps } from "@/services/metrics";
import { UserContext } from "@/services/UserContext";

const apiCall = vi.fn();
const fetchRaw = vi.fn();

function queriesResponse() {
  return Response.json({
    contextualBanditQueries: [
      {
        id: "cbq_1",
        dateCreated: "2026-01-01T00:00:00Z",
        dateUpdated: "2026-01-01T00:00:00Z",
        owner: "",
        datasourceId: "ds_1",
        name: "Devices",
        userIdType: "device_id",
        query: "SELECT 1",
        targetingAttributeColumns: [],
      },
    ],
  });
}

function mockDefinitions({
  factTables,
  factMetrics = [{ id: "fact__1", name: "Purchases", factTableId: "ft_user" }],
  identityJoins = [],
}: {
  factTables: { id: string; userIdTypes: string[] }[];
  factMetrics?: {
    id: string;
    name: string;
    factTableId: string;
    archived?: boolean;
  }[];
  identityJoins?: { ids: string[]; query: string }[];
}) {
  apiCall.mockResolvedValue({
    metrics: [],
    metricGroups: [],
    projects: [],
    tags: [],
    dimensions: [],
    segments: [],
    datasources: [
      {
        id: "ds_1",
        name: "Warehouse",
        type: "postgres",
        projects: [],
        settings: { queries: { exposure: [], identityJoins } },
      },
    ],
    factTables: factTables.map((t) => ({
      ...t,
      name: t.id,
      datasource: "ds_1",
      projects: [],
      columns: [],
      filters: [],
    })),
    factMetrics: factMetrics.map(({ factTableId, ...m }) => ({
      ...getDefaultFactMetricProps({
        datasources: [],
        settings: {},
        metricDefaults: {},
      }),
      ...m,
      datasource: "ds_1",
      metricType: "proportion",
      numerator: { factTableId, column: "$$distinctUsers", rowFilters: [] },
      denominator: null,
    })),
  });
}

const userContext = {
  organization: { id: "org_1" },
  settings: {},
  hasCommercialFeature: () => false,
  permissionsUtil: new Permissions({
    global: {
      permissions: { manageFactMetrics: true, manageFactTables: true },
      limitAccessByEnvironment: false,
      environments: [],
    },
    projects: {},
  }),
} as unknown as ComponentProps<typeof UserContext.Provider>["value"];

const authContext = {
  orgId: "org_1",
  apiCall,
  fetchRaw,
  ssoConnectionId: "",
} as unknown as ComponentProps<typeof AuthContext.Provider>["value"];

const router = {
  asPath: "/",
  query: {},
  push: vi.fn(),
} as unknown as ComponentProps<typeof RouterContext.Provider>["value"];

function Form({ decisionMetric }: { decisionMetric: string }) {
  const form = useForm({
    defaultValues: {
      datasource: "ds_1",
      exposureQueryId: "cbq_1",
      decisionMetric,
    },
  });
  return (
    <FormProvider {...form}>
      <ContextualBanditDecisionMetricSettings
        disableBanditConversionWindow={false}
        setDisableBanditConversionWindow={() => {}}
      />
    </FormProvider>
  );
}

function renderSettings({ decisionMetric = "" } = {}) {
  return render(
    <SWRConfig value={{ provider: () => new Map(), shouldRetryOnError: false }}>
      <RouterContext.Provider value={router}>
        <AuthContext.Provider value={authContext}>
          <UserContext.Provider value={userContext}>
            <GrowthBookProvider growthbook={new GrowthBook()}>
              <Theme>
                <DefinitionsProvider>
                  <DefinitionsGuard>
                    <Form decisionMetric={decisionMetric} />
                  </DefinitionsGuard>
                </DefinitionsProvider>
              </Theme>
            </GrowthBookProvider>
          </UserContext.Provider>
        </AuthContext.Provider>
      </RouterContext.Provider>
    </SWRConfig>,
  );
}

async function findPicker() {
  await screen.findByText("Decision Metric");
  return screen.getAllByRole<HTMLInputElement>("combobox", {
    hidden: true,
  })[0];
}

describe("ContextualBanditDecisionMetricSettings", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    fetchRaw.mockImplementation(async () => queriesResponse());
  });
  afterEach(cleanup);

  it("disables the picker until the queries load", async () => {
    mockDefinitions({
      factTables: [{ id: "ft_user", userIdTypes: ["device_id"] }],
    });
    let respond = (_: Response) => {};
    fetchRaw.mockReturnValue(new Promise<Response>((r) => (respond = r)));
    renderSettings();

    expect((await findPicker()).disabled).toBe(true);

    respond(queriesResponse());
    await waitFor(async () =>
      expect((await findPicker()).disabled).toBe(false),
    );
  });

  it("disables the picker until a retry loads the queries", async () => {
    mockDefinitions({
      factTables: [{ id: "ft_user", userIdTypes: ["device_id"] }],
    });
    fetchRaw.mockResolvedValueOnce(
      Response.json({ message: "Network down" }, { status: 500 }),
    );
    renderSettings();

    await screen.findByText(/Network down/);
    expect((await findPicker()).disabled).toBe(true);

    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    await waitFor(async () =>
      expect((await findPicker()).disabled).toBe(false),
    );
    expect(screen.queryByText(/Network down/)).toBeNull();
  });

  it("offers only metrics that can reach the query's identifier", async () => {
    mockDefinitions({
      factTables: [
        { id: "ft_user", userIdTypes: ["user_id"] },
        { id: "ft_account", userIdTypes: ["account_id"] },
      ],
      factMetrics: [
        { id: "fact__1", name: "Purchases", factTableId: "ft_user" },
        { id: "fact__2", name: "Renewals", factTableId: "ft_account" },
      ],
      identityJoins: [{ ids: ["user_id", "device_id"], query: "" }],
    });
    renderSettings();

    await waitFor(async () =>
      expect((await findPicker()).disabled).toBe(false),
    );
    fireEvent.keyDown(await findPicker(), { key: "ArrowDown" });

    expect(await screen.findByText("Purchases")).toBeTruthy();
    expect(screen.queryByText("Renewals")).toBeNull();
  });

  it("keeps a selected archived metric when no active metric can join", async () => {
    mockDefinitions({
      factTables: [
        { id: "ft_user", userIdTypes: ["user_id"] },
        { id: "ft_device", userIdTypes: ["device_id"] },
      ],
      factMetrics: [
        { id: "fact__1", name: "Purchases", factTableId: "ft_user" },
        {
          id: "fact__2",
          name: "Installs",
          factTableId: "ft_device",
          archived: true,
        },
      ],
    });
    renderSettings({ decisionMetric: "fact__2" });

    await waitFor(async () =>
      expect((await findPicker()).disabled).toBe(false),
    );
    expect(screen.getByText("Installs")).toBeTruthy();
    expect(screen.getByText("Conversion Window")).toBeTruthy();
  });

  it("offers to add a metric on a joinable Fact Table when no metric can join", async () => {
    mockDefinitions({
      factTables: [
        { id: "ft_user", userIdTypes: ["user_id"] },
        { id: "ft_device", userIdTypes: ["device_id"] },
      ],
    });
    renderSettings();

    fireEvent.click(
      await screen.findByRole("button", { name: "Add Fact Metric" }),
    );
    const modal = await screen.findByRole("dialog");
    expect(within(modal).getByText("ft_device")).toBeTruthy();
    expect(within(modal).queryByText("ft_user")).toBeNull();
  });

  it("points to Fact Tables when none can join", async () => {
    mockDefinitions({
      factTables: [{ id: "ft_user", userIdTypes: ["user_id"] }],
    });
    renderSettings();

    expect(await screen.findByText("View Fact Tables")).toBeTruthy();
    expect(screen.queryByText("Decision Metric")).toBeNull();
    expect(
      screen.queryByRole("button", { name: "Add Fact Metric" }),
    ).toBeNull();
  });
});
