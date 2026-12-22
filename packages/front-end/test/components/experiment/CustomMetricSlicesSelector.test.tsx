import React from "react";
import { render, screen, waitFor, fireEvent } from "@testing-library/react";
import { describe, it, beforeEach, vi, expect } from "vitest";
import { TooltipProvider } from "@radix-ui/react-tooltip";
import type { CustomMetricSlice } from "shared/validators";
import CustomMetricSlicesSelector from "@/components/Experiment/CustomMetricSlicesSelector";
import { useDefinitions } from "@/services/DefinitionsContext";
import { RadixTheme } from "@/services/RadixTheme";

vi.mock("@/services/DefinitionsContext", () => ({
  useDefinitions: vi.fn(),
}));

vi.mock("@/services/UserContext", () => ({
  useUser: () => ({ hasCommercialFeature: () => true }),
}));

const existingSlice: CustomMetricSlice = {
  slices: [{ column: "country", levels: ["US"] }],
};

function renderInForm(setCustomMetricSlices: (s: CustomMetricSlice[]) => void) {
  const onSubmit = vi.fn((e: React.FormEvent) => e.preventDefault());
  render(
    <RadixTheme>
      <TooltipProvider>
        <form onSubmit={onSubmit}>
          <CustomMetricSlicesSelector
            goalMetrics={["fact__purchases"]}
            secondaryMetrics={[]}
            guardrailMetrics={[]}
            customMetricSlices={[existingSlice]}
            setCustomMetricSlices={setCustomMetricSlices}
          />
        </form>
      </TooltipProvider>
    </RadixTheme>,
  );
  return onSubmit;
}

async function startSliceOn(column: string) {
  fireEvent.click(screen.getByText("Add custom slice"));
  const columnPicker = screen.getByRole("combobox");
  fireEvent.focus(columnPicker);
  fireEvent.keyDown(columnPicker, { key: "ArrowDown", code: "ArrowDown" });
  await waitFor(() => fireEvent.click(screen.getByText(column)));
}

describe("CustomMetricSlicesSelector Enter key", () => {
  beforeEach(() => {
    // @ts-expect-error - partial mock
    vi.mocked(useDefinitions).mockReturnValue({
      metricGroups: [],
      factMetrics: [
        {
          id: "fact__purchases",
          metricType: "mean",
          numerator: { factTableId: "ftb_events" },
        },
      ],
      factTables: [
        {
          id: "ftb_events",
          userIdTypes: ["user_id"],
          columns: [
            { column: "country", name: "Country", datatype: "string" },
            {
              column: "browser",
              name: "Browser",
              datatype: "string",
              topValues: ["Chrome", "Safari"],
            },
          ],
        },
      ],
    });
  });

  it("saves a typed value instead of submitting the form around it", async () => {
    const setCustomMetricSlices = vi.fn();
    const onSubmit = renderInForm(setCustomMetricSlices);
    await startSliceOn("Country");

    const value = screen.getByPlaceholderText("Column value...");
    fireEvent.change(value, { target: { value: "AU" } });
    const notPrevented = fireEvent.keyDown(value, { key: "Enter" });

    // A prevented Enter is one the browser won't use to submit the form.
    expect(notPrevented).toBe(false);
    expect(onSubmit).not.toHaveBeenCalled();
    expect(setCustomMetricSlices).toHaveBeenCalledWith([
      existingSlice,
      { slices: [{ column: "country", levels: ["AU"] }] },
    ]);
  });

  it("saves with the same Enter that picks the value from a dropdown", async () => {
    const setCustomMetricSlices = vi.fn();
    renderInForm(setCustomMetricSlices);
    await startSliceOn("Browser");

    const value = screen.getAllByRole("combobox").at(-1)!;
    fireEvent.change(value, { target: { value: "Chrome" } });
    fireEvent.keyDown(value, { key: "Enter", code: "Enter" });

    await waitFor(() =>
      expect(setCustomMetricSlices).toHaveBeenCalledWith([
        existingSlice,
        { slices: [{ column: "browser", levels: ["Chrome"] }] },
      ]),
    );
  });

  it("keeps an unfinished slice open without submitting the form", async () => {
    const setCustomMetricSlices = vi.fn();
    renderInForm(setCustomMetricSlices);
    await startSliceOn("Country");

    const value = screen.getByPlaceholderText("Column value...");
    expect(fireEvent.keyDown(value, { key: "Enter" })).toBe(false);
    expect(setCustomMetricSlices).not.toHaveBeenCalled();
    expect(screen.getByText("Done")).toBeInTheDocument();
  });
});
