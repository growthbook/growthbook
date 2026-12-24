import React from "react";
import { render, screen, waitFor, fireEvent } from "@testing-library/react";
import { describe, it, vi, expect } from "vitest";
import { TooltipProvider } from "@radix-ui/react-tooltip";
import type { CustomMetricSlice } from "shared/validators";
import type {
  FactMetricInterface,
  FactTableDefinition,
} from "shared/types/fact-table";
import CustomMetricSlicesSelector from "@/components/Experiment/CustomMetricSlicesSelector";
import {
  DefinitionsContext,
  useDefinitions,
} from "@/services/DefinitionsContext";
import { RadixTheme } from "@/services/RadixTheme";
import { UserContext, useUser } from "@/services/UserContext";

const factMetric = {
  id: "fact__purchases",
  metricType: "mean",
  numerator: { factTableId: "ftb_events" },
} as FactMetricInterface;

const factTable = {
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
} as FactTableDefinition;

const existingSlice: CustomMetricSlice = {
  slices: [{ column: "country", levels: ["US"] }],
};

function Providers({ children }: { children: React.ReactNode }) {
  const user = useUser();
  const definitions = useDefinitions();
  return (
    <UserContext.Provider
      value={{
        ...user,
        hasCommercialFeature: (feature) => feature === "metric-slices",
      }}
    >
      <DefinitionsContext.Provider
        value={{
          ...definitions,
          factMetrics: [factMetric],
          factTables: [factTable],
        }}
      >
        <RadixTheme>
          <TooltipProvider>{children}</TooltipProvider>
        </RadixTheme>
      </DefinitionsContext.Provider>
    </UserContext.Provider>
  );
}

function renderInForm(setCustomMetricSlices: (s: CustomMetricSlice[]) => void) {
  const onSubmit = vi.fn((e: React.FormEvent) => e.preventDefault());
  render(
    <form onSubmit={onSubmit}>
      <CustomMetricSlicesSelector
        goalMetrics={[factMetric.id]}
        secondaryMetrics={[]}
        guardrailMetrics={[]}
        customMetricSlices={[existingSlice]}
        setCustomMetricSlices={setCustomMetricSlices}
      />
    </form>,
    { wrapper: Providers },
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
