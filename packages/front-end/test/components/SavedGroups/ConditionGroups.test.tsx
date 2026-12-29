import { ComponentProps } from "react";
import { GrowthBook, GrowthBookProvider } from "@growthbook/growthbook-react";
import { Theme } from "@radix-ui/themes";
import { cleanup, render, screen } from "@testing-library/react";
import { RouterContext } from "next/dist/shared/lib/router-context.shared-runtime";
import { Permissions } from "shared/permissions";
import { SavedGroupWithoutValues } from "shared/types/saved-group";
import { SWRConfig } from "swr";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import ConditionGroups from "@/components/SavedGroups/ConditionGroups";
import { AuthContext } from "@/services/auth";
import {
  DefinitionsGuard,
  DefinitionsProvider,
} from "@/services/DefinitionsContext";
import { UserContext } from "@/services/UserContext";

const apiCall = vi.fn();

const authContext = {
  orgId: "org_1",
  apiCall,
  fetchRaw: vi.fn(),
  ssoConnectionId: "",
} as unknown as ComponentProps<typeof AuthContext.Provider>["value"];

const userContext = {
  organization: { id: "org_1", settings: {} },
  settings: {},
  users: new Map(),
  getOwnerDisplay: (owner: string) => owner,
  hasCommercialFeature: () => false,
  permissionsUtil: new Permissions({
    global: {
      permissions: { manageTargetingAttributes: true },
      limitAccessByEnvironment: false,
      environments: [],
    },
    projects: {},
  }),
} as unknown as ComponentProps<typeof UserContext.Provider>["value"];

const router = {
  pathname: "/saved-groups",
  asPath: "/saved-groups",
  query: {},
  push: vi.fn(),
  replace: vi.fn(),
} as unknown as ComponentProps<typeof RouterContext.Provider>["value"];

beforeEach(() => {
  apiCall.mockImplementation(async (path: string) => {
    if (path === "/organization/definitions") {
      return {
        metrics: [],
        metricGroups: [],
        projects: [],
        tags: [],
        dimensions: [],
        segments: [],
        datasources: [],
        factTables: [],
        factMetrics: [],
        savedGroups: [],
      };
    }
    if (path === "/saved-groups/draft-states") {
      return { groups: {} };
    }
    return {};
  });
});

afterEach(() => {
  cleanup();
  apiCall.mockReset();
});

const longRegex = `\\b(?:${Array.from({ length: 200 }, (_, i) => 77000000 + i).join("|")})\\b`;

const longRegexGroup: SavedGroupWithoutValues = {
  id: "grp_1",
  organization: "org_1",
  groupName: "Product pages",
  owner: "u_1",
  type: "condition",
  condition: JSON.stringify({ url: { $regex: longRegex } }),
  description: "Long regex pattern targeting product IDs",
  projects: [],
  dateCreated: new Date("2026-01-01T00:00:00Z"),
  dateUpdated: new Date("2026-01-02T00:00:00Z"),
};

function renderConditionGroups(groups: SavedGroupWithoutValues[]) {
  return render(
    <SWRConfig value={{ provider: () => new Map(), shouldRetryOnError: false }}>
      <RouterContext.Provider value={router}>
        <AuthContext.Provider value={authContext}>
          <UserContext.Provider value={userContext}>
            <GrowthBookProvider growthbook={new GrowthBook()}>
              <Theme>
                <DefinitionsProvider>
                  <DefinitionsGuard>
                    <ConditionGroups groups={groups} mutate={vi.fn()} />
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

describe("ConditionGroups table layout", () => {
  it("uses a fixed table layout with a minimum width so long regex patterns wrap cleanly", async () => {
    const { container } = renderConditionGroups([longRegexGroup]);

    const table = await screen.findByRole("table");
    // jsdom does not load Table.module.scss, where `overflow-wrap: anywhere`
    // is applied under `.rt-r-tl-fixed`.
    expect(table).toHaveClass("rt-r-tl-fixed");

    const wrapper = container.querySelector<HTMLElement>("[data-table-list]");
    expect(wrapper?.style.getPropertyValue("--table-min-width")).toBe("1020px");
    expect(screen.getAllByRole("columnheader")).toHaveLength(5);
    expect(screen.getByText("Product pages")).toBeInTheDocument();
  });
});
