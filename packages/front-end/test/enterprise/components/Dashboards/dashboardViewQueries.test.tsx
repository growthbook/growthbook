import { ComponentProps, ReactNode } from "react";
import { Theme } from "@radix-ui/themes";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import useApi from "@/hooks/useApi";
import { TooltipProvider } from "@/ui/Tooltip";
import DashboardSnapshotProvider from "@/enterprise/components/Dashboards/DashboardSnapshotProvider";
import DashboardsTabMoreMenu from "@/enterprise/components/Dashboards/DashboardsTabMoreMenu";
import DashboardViewQueriesButton from "@/enterprise/components/Dashboards/DashboardEditor/DashboardViewQueriesButton";

vi.mock("@/hooks/useApi", () => ({ default: vi.fn() }));
vi.mock("@/hooks/useOrgSettings", () => ({ default: () => ({}) }));
vi.mock("@/services/auth", () => ({ useAuth: () => ({ apiCall: vi.fn() }) }));
vi.mock("@/services/track");

const HIDDEN_REASON =
  "You can't access these queries, so their details are hidden.";

function renderWithExplorationQueries(ids: string[], children: ReactNode) {
  vi.mocked(useApi).mockImplementation(((path: string) => ({
    data: path.startsWith("/dashboards/")
      ? {
          explorations: ids.map((query, i) => ({
            id: `exp_${i}`,
            queries: [{ name: "main", query, status: "succeeded" }],
          })),
        }
      : undefined,
    mutate: vi.fn(),
  })) as unknown as typeof useApi);
  const dashboard = { id: "dash_1", blocks: [] } as unknown as ComponentProps<
    typeof DashboardSnapshotProvider
  >["dashboard"];
  render(
    <Theme>
      <TooltipProvider>
        <DashboardSnapshotProvider
          dashboard={dashboard}
          mutateDefinitions={vi.fn()}
        >
          {children}
        </DashboardSnapshotProvider>
      </TooltipProvider>
    </Theme>,
  );
}

function openMoreMenu() {
  fireEvent.keyDown(screen.getByRole("button"), { key: "Enter" });
}

const moreMenu = (
  <DashboardsTabMoreMenu
    {...({
      dashboard: { id: "dash_1" },
      copySupported: true,
    } as unknown as ComponentProps<typeof DashboardsTabMoreMenu>)}
  />
);

const requestedQueryPaths = () =>
  vi
    .mocked(useApi)
    .mock.calls.map(([path]) => path)
    .filter((path) => path.startsWith("/queries/"));

describe("dashboard queries the user can't read", () => {
  afterEach(() => {
    cleanup();
    vi.mocked(useApi).mockReset();
  });

  it("lists only readable queries in the experiment dashboard menu", () => {
    renderWithExplorationQueries(["qry_1", ""], moreMenu);
    openMoreMenu();
    const item = screen.getByRole("menuitem", { name: /View queries/ });
    expect(item.textContent).toBe("View queries1");

    fireEvent.click(item);
    expect(new Set(requestedQueryPaths())).toEqual(new Set(["/queries/qry_1"]));
  });

  it("offers no queries in the experiment dashboard menu when all are hidden", () => {
    renderWithExplorationQueries([""], moreMenu);
    openMoreMenu();
    expect(screen.getByRole("menuitem", { name: "Share" })).toBeTruthy();
    expect(screen.queryByRole("menuitem", { name: /View queries/ })).toBeNull();
  });

  it("says why the button is disabled when every query is hidden", () => {
    renderWithExplorationQueries([""], <DashboardViewQueriesButton iconOnly />);
    const trigger = screen.getByLabelText(HIDDEN_REASON);
    act(() => trigger.focus());
    expect(document.activeElement).toBe(trigger);
    expect(screen.getByRole("tooltip").textContent).toBe(HIDDEN_REASON);
  });

  it("leaves the button enabled while some queries are readable", () => {
    renderWithExplorationQueries(
      ["qry_1", ""],
      <DashboardViewQueriesButton iconOnly />,
    );
    const button = screen.getByRole("button", { name: "View queries" });
    expect(button).toHaveProperty("disabled", false);
    expect(screen.queryByLabelText(HIDDEN_REASON)).toBeNull();
  });
});
