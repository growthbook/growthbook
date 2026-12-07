import React from "react";
import { TooltipProvider } from "@radix-ui/react-tooltip";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { expect, it } from "vitest";
import { MetricDrilldownPrior } from "@/components/MetricDrilldown/MetricDrilldownPrior";

it("attributes an applied fit and a skipped fit to the correct variations", () => {
  render(
    <MetricDrilldownPrior
      fittedPrior={{
        prior: {
          type: "normalMixture",
          version: "2026-11-02",
          components: [{ weight: 1, mean: 0, stddev: 0.125 }],
        },
        label: "November fit",
      }}
      variations={[
        { name: "Green", index: 2 },
        { name: "Control", index: 0 },
        { name: "Blue", index: 1 },
      ]}
      results={[
        { users: 100, cr: 1, value: 100 },
        {
          users: 100,
          cr: 1,
          value: 100,
          realizedSettings: {
            postStratificationApplied: false,
            customPriorVersion: "2026-11-02",
          },
          posteriorComponents: [{ weight: 1, mean: 0.002, stddev: 0.003 }],
        },
        {
          users: 100,
          cr: 1,
          value: 100,
          realizedSettings: {
            postStratificationApplied: false,
            customPriorSkipped: "maxStandardError",
          },
        },
      ]}
    />,
    { wrapper: TooltipProvider },
  );
  fireEvent.click(screen.getByText("Fitted prior details"));

  const fitted = screen.getByRole("table", {
    name: "Fitted prior 2026-11-02 (November fit), relative lift",
  });
  expect(within(fitted).getByRole("cell", { name: "0.125" })).toBeVisible();

  const blue = within(screen.getByRole("group", { name: "Blue" }));
  expect(blue.getByText("Blue")).toBeVisible();
  expect(blue.getByText("Applied version 2026-11-02")).toBeVisible();
  expect(blue.getByRole("cell", { name: "0.003" })).toBeVisible();

  const green = within(screen.getByRole("group", { name: "Green" }));
  expect(green.getByText("Green")).toBeVisible();
  expect(green.getByText("2")).toBeVisible();
  expect(
    green.getByText("The relative standard error exceeds the fitted limit"),
  ).toBeVisible();
  expect(screen.queryByText("Control")).not.toBeInTheDocument();
});
