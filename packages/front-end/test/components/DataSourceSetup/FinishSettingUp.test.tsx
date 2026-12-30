import { Theme } from "@radix-ui/themes";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DataSourceInterfaceWithParams } from "shared/types/datasource";
import FinishSettingUp from "@/components/DataSourceSetup/FinishSettingUp";

const apiCall = vi.fn();

vi.mock("next/router", () => ({
  useRouter: () => ({ query: {}, pathname: "/datasources/[did]", asPath: "" }),
}));
vi.mock("@/services/track");
vi.mock("@/services/auth", () => ({
  useAuth: () => ({ apiCall, orgId: "org_1" }),
}));
vi.mock("@/services/UserContext", () => ({
  useUser: () => ({
    organization: { id: "org_1", settings: {} },
    settings: {},
    refreshOrganization: async () => {},
    hasCommercialFeature: () => true,
  }),
}));
vi.mock("@/services/DefinitionsContext", () => ({
  useDefinitions: () => ({
    project: "",
    projects: [],
    datasources: [],
    tags: [],
    getProjectById: () => null,
  }),
}));
vi.mock("@/hooks/useOrgSettings", () => ({ default: () => ({}) }));
vi.mock("@/hooks/useAttributeReferences", () => ({
  useAttributeReferences: () => ({ references: {} }),
}));
vi.mock("@/hooks/useReconciledCustomFields", () => ({
  useReconciledCustomFields: () => ({ availableFields: [], value: {} }),
}));
vi.mock("@/hooks/useProjectOptions", () => ({ default: () => [] }));
vi.mock("@/hooks/usePermissionsUtils", () => ({
  default: () => ({
    canCreateAttribute: () => true,
    canUpdateAttribute: () => true,
    canCreateFactTable: () => true,
  }),
}));
vi.mock("@/components/SyntaxHighlighting/Snippets/AddAttributeSnippet", () => ({
  default: () => null,
}));
vi.mock("@/components/Tags/TagsInput", () => ({ default: () => null }));

const dataSource = {
  id: "ds_1",
  name: "Warehouse",
  type: "postgres",
  settings: { userIdTypes: [], queries: { exposure: [] } },
} as unknown as DataSourceInterfaceWithParams;

// jsdom has neither.
Element.prototype.scrollTo = vi.fn();
Element.prototype.scrollIntoView = vi.fn();

beforeEach(() => {
  apiCall.mockReset().mockResolvedValue({ status: 200 });
  render(
    <Theme>
      <FinishSettingUp
        dataSource={dataSource}
        factTableCount={0}
        canEdit
        onSave={async () => {}}
        exposureQuerySkipped={false}
        onSkipExposureQuery={() => {}}
        onRefresh={async () => {}}
      />
    </Theme>,
  );
  fireEvent.click(screen.getByRole("button", { name: "Add identifier type" }));
});
afterEach(cleanup);

async function openDataTypes() {
  // Data type comes first, before Format and Projects.
  const [dataType] = await screen.findAllByRole("combobox");
  fireEvent.keyDown(dataType, { key: "Enter" });
  await screen.findByRole("option", { name: "Number" });
}

describe("Add identifier type", () => {
  it("only offers data types that can be an identifier", async () => {
    await openDataTypes();
    expect(
      screen.getAllByRole("option").map((option) => option.textContent),
    ).toEqual(["Number", "String", "Secure string"]);
  });

  it("saves the attribute as an identifier", async () => {
    fireEvent.change(await screen.findByPlaceholderText("e.g. country"), {
      target: { value: "accountId" },
    });
    await openDataTypes();
    fireEvent.keyDown(screen.getByRole("option", { name: "Number" }), {
      key: "Enter",
    });
    fireEvent.click(
      await screen.findByRole("button", { name: "Add Identifier" }),
    );
    await waitFor(() => expect(apiCall).toHaveBeenCalled());
    const [url, { body }] = apiCall.mock.calls[0];
    expect(url).toBe("/attribute");
    expect(JSON.parse(body)).toMatchObject({
      property: "accountId",
      datatype: "number",
      hashAttribute: true,
    });
  });
});
