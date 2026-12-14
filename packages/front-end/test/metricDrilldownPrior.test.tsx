import React from "react";
import { TooltipProvider } from "@radix-ui/react-tooltip";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { MetricDrilldownPrior } from "@/components/MetricDrilldown/MetricDrilldownPrior";

beforeAll(() => {
  vi.stubGlobal("matchMedia", (media: string) =>
    Object.assign(new EventTarget(), { media, matches: false }),
  );
});
afterAll(() => vi.unstubAllGlobals());

it.each(["relative", "absolute"] as const)(
  "attributes %s lift in its displayed units to the correct variations",
  (differenceType) => {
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
        differenceType={differenceType}
        priorSettings={{
          properPrior: true,
          properPriorMean: 0.02,
          properPriorStdDev: 0.17,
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
            uplift: { dist: "normal" },
          },
        ]}
      />,
      { wrapper: TooltipProvider },
    );
    const trigger = screen.getByRole("button", {
      name: "Fitted prior details",
      expanded: false,
    });
    expect(screen.queryByRole("table")).not.toBeInTheDocument();
    fireEvent.click(trigger);
    expect(trigger).toHaveAttribute("aria-expanded", "true");

    const fitted = screen.getByRole("table", {
      name: "Fitted prior 2026-11-02 (November fit), relative lift",
    });
    expect(within(fitted).getByRole("cell", { name: "0.125" })).toBeVisible();

    const blue = within(screen.getByRole("group", { name: "Blue" }));
    expect(blue.getByText("Blue")).toBeVisible();
    expect(blue.getByText("Applied version 2026-11-02")).toBeVisible();
    const posterior = blue.getByRole("table", {
      name: `Posterior components, ${differenceType} lift`,
    });
    expect(
      within(posterior).getByRole("cell", { name: "0.003" }),
    ).toBeVisible();

    const green = within(screen.getByRole("group", { name: "Green" }));
    expect(green.getByText("Green")).toBeVisible();
    expect(green.getByText("2")).toBeVisible();
    expect(
      green.getByText("The relative standard error exceeds the fitted limit"),
    ).toBeVisible();
    const gaussian =
      "Used a Gaussian prior on relative lift (mean 0.02, standard deviation 0.17)";
    expect(green.getByText(gaussian)).toBeVisible();
    expect(blue.queryByText(gaussian)).not.toBeInTheDocument();
    expect(screen.queryByText("Control")).not.toBeInTheDocument();
  },
);

it("shows the flat prior only for variations with a fallback estimate", () => {
  const skipped = {
    users: 100,
    cr: 1,
    value: 100,
    uplift: { dist: "normal" },
    realizedSettings: {
      postStratificationApplied: false,
      customPriorSkipped: "zeroControlMean",
    },
  };
  render(
    <MetricDrilldownPrior
      differenceType="absolute"
      priorSettings={{
        properPrior: false,
        properPriorMean: 0,
        properPriorStdDev: 0.3,
      }}
      variations={[
        { index: 1, name: "Blue" },
        { index: 2, name: "Green" },
      ]}
      results={[
        { users: 100, cr: 0, value: 0 },
        skipped,
        { ...skipped, errorMessage: "No data" },
      ]}
    />,
    { wrapper: TooltipProvider },
  );
  fireEvent.click(screen.getByRole("button", { name: "Fitted prior details" }));
  const blue = within(screen.getByRole("group", { name: "Blue" }));
  const green = within(screen.getByRole("group", { name: "Green" }));
  expect(blue.getByText("Used a flat prior")).toBeVisible();
  expect(green.getByText("The control mean is zero")).toBeVisible();
  expect(green.queryByText("Used a flat prior")).not.toBeInTheDocument();
});
