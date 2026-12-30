import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { TooltipProvider } from "@radix-ui/react-tooltip";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import AddMetricToGroupsModal from "@/components/Metrics/AddMetricToGroupsModal";
import { RadixTheme } from "@/services/RadixTheme";

const { apiCall, mutateDefinitions } = vi.hoisted(() => ({
  apiCall: vi.fn(),
  mutateDefinitions: vi.fn(),
}));

const metric = {
  id: "metric-1",
  datasource: "warehouse",
  projects: [],
  archived: false,
};
const validGroup = {
  datasource: "warehouse",
  archived: false,
  projects: [],
  metrics: [] as string[],
};
const groups = [
  { ...validGroup, id: "alpha", name: "Alpha" },
  { ...validGroup, id: "beta", name: "Beta" },
  { ...validGroup, id: "other", name: "Other warehouse", datasource: "other" },
  {
    ...validGroup,
    id: "present",
    name: "Already present",
    metrics: [metric.id],
  },
];

vi.mock("@/services/auth", () => ({ useAuth: () => ({ apiCall }) }));
vi.mock("@/services/DefinitionsContext", () => ({
  useDefinitions: () => ({ metricGroups: groups, mutateDefinitions }),
}));

function renderModal(datasource = metric.datasource) {
  const close = vi.fn();
  render(
    <RadixTheme>
      <TooltipProvider>
        <AddMetricToGroupsModal
          metric={{ ...metric, datasource }}
          close={close}
        />
      </TooltipProvider>
    </RadixTheme>,
  );
  return close;
}

describe("Add metric to groups", () => {
  const originalScrollTo = HTMLElement.prototype.scrollTo;

  beforeEach(() => {
    // jsdom does not implement the modal's error-scroll target.
    HTMLElement.prototype.scrollTo ??= vi.fn();
    apiCall.mockReset();
    mutateDefinitions.mockReset().mockResolvedValue(undefined);
  });

  afterEach(() => {
    if (!originalScrollTo)
      Reflect.deleteProperty(HTMLElement.prototype, "scrollTo");
  });

  it("does not submit when no groups are eligible", () => {
    renderModal("unused");
    expect(
      screen.getByText("No eligible Metric Groups to add this metric to."),
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Add metric" })).toBeDisabled();
    expect(apiCall).not.toHaveBeenCalled();
  });

  it("only retries failed groups after a partial update", async () => {
    const close = renderModal();
    const submit = screen.getByRole("button", { name: "Add metric" });
    expect(submit).toBeDisabled();

    const clipboardData = {
      getData: () => '["alpha","beta","other","present"]',
    };
    fireEvent.paste(screen.getByRole("combobox"), { clipboardData });
    await waitFor(() => expect(submit).toBeEnabled());

    apiCall
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new Error("Please retry"))
      .mockResolvedValueOnce(undefined);

    fireEvent.click(submit);
    expect(
      await screen.findByText("Couldn't add the metric to: Beta. Try again."),
    ).toBeInTheDocument();
    expect(close).not.toHaveBeenCalled();
    await waitFor(() => expect(submit).toBeEnabled());

    fireEvent.click(submit);
    await waitFor(() => expect(close).toHaveBeenCalledTimes(1));
    expect(apiCall.mock.calls).toEqual([
      ["/metric-group/alpha/add/metric-1", { method: "PUT" }],
      ["/metric-group/beta/add/metric-1", { method: "PUT" }],
      ["/metric-group/beta/add/metric-1", { method: "PUT" }],
    ]);
    expect(mutateDefinitions).toHaveBeenCalledTimes(2);
  });
});
