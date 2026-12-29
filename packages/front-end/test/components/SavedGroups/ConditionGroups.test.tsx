import { Theme } from "@radix-ui/themes";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SavedGroupWithoutValues } from "shared/types/saved-group";
import ConditionGroups from "@/components/SavedGroups/ConditionGroups";

vi.mock("next/router", () => ({
  useRouter: () => ({
    query: {},
    pathname: "/saved-groups",
    asPath: "/saved-groups",
    replace: vi.fn(),
  }),
}));

vi.mock("@/services/auth", () => ({
  useAuth: () => ({ apiCall: vi.fn() }),
}));

vi.mock("@/services/DefinitionsContext", () => ({
  useDefinitions: () => ({
    project: "",
    projects: [],
    savedGroups: [],
    getProjectById: () => undefined,
    getSavedGroupById: () => undefined,
  }),
}));

vi.mock("@/services/UserContext", () => ({
  useUser: () => ({
    getOwnerDisplay: (owner: string) => owner,
    users: new Map(),
    organization: { id: "org_1", settings: {} },
    settings: {},
  }),
}));

vi.mock("@/hooks/usePermissionsUtils", () => ({
  default: () => ({
    canViewSavedGroupModal: () => true,
  }),
}));

vi.mock("@/hooks/useSavedGroupDraftStates", () => ({
  useSavedGroupDraftStates: () => ({
    draftStates: {},
    fetchAll: vi.fn(),
  }),
}));

vi.mock("@/hooks/useOrgSettings", () => ({
  default: () => ({
    attributeSchema: [],
  }),
}));

afterEach(cleanup);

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

describe("ConditionGroups table layout", () => {
  it("uses a fixed table layout with a minimum width so long regex patterns wrap cleanly", () => {
    const { container } = render(
      <Theme>
        <ConditionGroups groups={[longRegexGroup]} mutate={vi.fn()} />
      </Theme>,
    );

    const table = screen.getByRole("table");
    // jsdom does not load Table.module.scss, where `overflow-wrap: anywhere`
    // is applied under `.rt-r-tl-fixed`.
    expect(table).toHaveClass("rt-r-tl-fixed");

    const wrapper = container.querySelector<HTMLElement>("[data-table-list]");
    expect(wrapper?.style.getPropertyValue("--table-min-width")).toBe("1020px");

    const headers = screen.getAllByRole("columnheader");
    expect(headers).toHaveLength(5);
    expect(headers[0].style.width).toBe("200px");
    expect(headers[1].style.width).toBe("");
    expect(headers[2].style.width).toBe("200px");
    expect(headers[3].style.width).toBe("140px");
    expect(headers[4].style.width).toBe("140px");

    expect(screen.getByText("Product pages")).toBeInTheDocument();
  });
});
