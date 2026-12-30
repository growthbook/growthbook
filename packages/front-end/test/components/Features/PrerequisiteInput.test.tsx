import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { TooltipProvider } from "@radix-ui/react-tooltip";
import { SWRConfig } from "swr";
import PrerequisiteInput from "@/components/Features/PrerequisiteInput";
import { useAuth } from "@/services/auth";
import { useDefinitions } from "@/services/DefinitionsContext";
import { useUser } from "@/services/UserContext";
import { RadixTheme } from "@/services/RadixTheme";

vi.mock("@/services/auth", () => ({ useAuth: vi.fn() }));
vi.mock("@/services/DefinitionsContext", () => ({ useDefinitions: vi.fn() }));
vi.mock("@/services/UserContext", () => ({ useUser: vi.fn() }));

const parent = {
  id: "parent",
  project: "",
  archived: false,
  valueType: "json",
  defaultValue: "{}",
};

describe("PrerequisiteInput", () => {
  let loadFeatures: () => void;

  beforeEach(() => {
    const features = new Promise((resolve) => {
      loadFeatures = () => resolve({ features: [parent] });
    });
    // @ts-expect-error - partial mock
    vi.mocked(useAuth).mockReturnValue({
      orgId: "org",
      apiCall: vi.fn((path: string) =>
        path.startsWith("/features/meta-info")
          ? features
          : Promise.resolve({ connections: [], results: {} }),
      ) as ReturnType<typeof useAuth>["apiCall"],
    });
    // @ts-expect-error - partial mock
    vi.mocked(useDefinitions).mockReturnValue({ projects: [] });
    // @ts-expect-error - partial mock
    vi.mocked(useUser).mockReturnValue({ hasCommercialFeature: () => true });
  });

  it("opens in the simple editor when the flags load after it does", async () => {
    render(
      <SWRConfig value={{ provider: () => new Map() }}>
        <RadixTheme>
          <TooltipProvider>
            <PrerequisiteInput
              value={[
                { id: "parent", condition: '{"value": {"$exists": true}}' },
              ]}
              setValue={vi.fn()}
              environments={["production"]}
              setPrerequisiteTargetingSdkIssues={vi.fn()}
            />
          </TooltipProvider>
        </RadixTheme>
      </SWRConfig>,
    );
    expect(screen.queryByRole("switch")).not.toBeInTheDocument();

    loadFeatures();

    expect(await screen.findByRole("switch")).not.toBeChecked();
    expect(screen.getByText("is live")).toBeInTheDocument();
  });
});
