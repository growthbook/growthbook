import React from "react";
import { render } from "@testing-library/react";
import { expect, it } from "vitest";
import AlignedGraph from "@/components/Experiment/AlignedGraph";

it("renders a finite interval when the uplift has no spread", () => {
  const { container } = render(
    <AlignedGraph
      id="zero-spread"
      domain={[-0.1, 0.1]}
      ci={[-0.02, 0.02]}
      barType="violin"
      uplift={{ dist: "normal", mean: 0, stddev: 0 }}
      significant={false}
    />,
  );

  const interval = container.querySelector(".hover-target");
  expect(interval).not.toBeNull();
  expect(interval?.outerHTML).not.toMatch(/NaN|Infinity/);
});
