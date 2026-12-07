import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { MetricDrilldownPrior } from "@/components/MetricDrilldown/MetricDrilldownPrior";

it("attributes an applied fit and a skipped fit to the correct variations", () => {
  const html = renderToStaticMarkup(
    <MetricDrilldownPrior
      fittedPrior={{
        prior: {
          type: "normalMixture",
          version: "2026-11-02",
          components: [{ weight: 1, mean: 0, stddev: 0.125 }],
        },
        label: "November fit",
      }}
      names={["Control", "Blue", "Green"]}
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
  );
  expect(html).toContain("November fit");
  expect(html).toContain("0.125");
  expect(html).toContain("Blue");
  expect(html).toContain("2026-11-02");
  expect(html).toContain("0.003");
  expect(html).toContain("Green");
  expect(html).toContain("relative standard error");
  expect(html).not.toContain("Control");
});
