import { act, render, screen, waitFor } from "@testing-library/react";
import type { ExperimentMetricDefinition } from "shared/experiments";
import ResultsTable from "@/components/Experiment/ResultsTable";
import type { ExperimentTableRow } from "@/services/experiments";
import { RadixTheme } from "@/services/RadixTheme";

function metricRow(id: string): ExperimentTableRow {
  return {
    metric: { id, name: id, type: "binomial" } as ExperimentMetricDefinition,
    label: id,
    metricOverrideFields: [],
    resultGroup: "goal",
    variations: [0, 1].map(() => ({ users: 1000, value: 100, cr: 0.1 })),
  };
}

function table(
  rows: ExperimentTableRow[],
  dimension = false,
  sortDirection?: "asc" | "desc",
) {
  return (
    <RadixTheme>
      <ResultsTable
        id="table"
        experimentId="experiment"
        rows={rows}
        variations={["Control", "Treatment"].map((name, index) => ({
          name,
          id: name,
          index,
          weight: 0.5,
        }))}
        significanceThresholds={{
          pValueThreshold: 0.05,
          bayesianConfidenceLevels: {
            ciLower: 0.05,
            ciUpper: 0.95,
            ciLowerDisplay: "5%",
            ciUpperDisplay: "95%",
          },
        }}
        isLatestPhase
        phase={0}
        dateCreated={new Date("2026-02-01")}
        startDate="2026-01-01"
        endDate=""
        isTabActive
        tableRowAxis={dimension ? "dimension" : "metric"}
        redesign={dimension || sortDirection ? { showValue: true } : undefined}
        sortBy={sortDirection ? "significance" : null}
        sortDirection={sortDirection}
        labelHeader="Metric"
        columnsFilter={["Metric & Variation Names", "CI Graph"]}
        renderLabelColumn={({ label }) => <button>{label}</button>}
        statsEngine="frequentist"
        differenceType="relative"
      />
    </RadixTheme>
  );
}

it("preserves focus on a metric action when filtering out earlier rows", () => {
  const first = metricRow("met_first");
  const second = metricRow("met_second");
  const { rerender } = render(table([first, second]));
  screen.getByRole("button", { name: second.metric.id }).focus();
  rerender(table([second]));
  expect(screen.getByRole("button", { name: second.metric.id })).toHaveFocus();
});

it("restores native column widths for deferred metrics sorted into view", () => {
  const rows = Array.from({ length: 120 }, (_, i) => metricRow("met_" + i));
  const { container, rerender } = render(table(rows, false, "asc"));
  act(() => {
    window.dispatchEvent(new Event("beforeprint"));
  });
  const bodies = container.getElementsByTagName("tbody");
  const incoming = bodies[119];
  const distant = bodies[90];
  for (const body of [incoming, distant]) {
    body.dataset.deferredLayout = "50";
    body.getBoundingClientRect = () => {
      const top = Array.from(bodies).indexOf(body) * 200;
      return { top, bottom: top + 50 } as DOMRect;
    };
  }

  rerender(table(rows.slice().reverse(), false, "desc"));

  expect(bodies[0]).toBe(incoming);
  expect(incoming).not.toHaveAttribute("data-deferred-layout");
  expect(distant).toHaveAttribute("data-deferred-layout", "50");
});

it("keeps SVG mask IDs attached to their metrics when sorting", () => {
  const first = metricRow("met_first");
  const second = metricRow("met_second");
  for (const row of [first, second]) {
    row.variations.forEach((stats) => {
      stats.value = 200;
      stats.cr = 0.2;
    });
    row.variations[1].ci = [-0.1, Infinity];
    row.variations[1].expected = 0.01;
  }
  const { container, rerender } = render(table([first, second]));
  const maskIds = () =>
    Array.from(container.querySelectorAll("tbody mask"), (mask) => mask.id);
  const original = maskIds();
  expect(new Set(original).size).toBe(2);
  rerender(table([second, first]));
  expect(maskIds()).toEqual(original.reverse());
});

it("keeps a focused metric mounted as a large filtered list fills in", async () => {
  const rows = Array.from({ length: 120 }, (_, i) => metricRow("met_" + i));
  const { container, rerender } = render(table([rows[119]]));
  const button = screen.getByRole("button", { name: "met_119" });
  button.focus();
  rerender(table(rows));
  expect(button).toHaveFocus();
  const bodies = container.getElementsByTagName("tbody");
  expect(bodies.length).toBeLessThan(rows.length);
  rerender(table(rows.slice().reverse()));
  await waitFor(() => expect(bodies).toHaveLength(rows.length));
  expect(bodies[0]).toContainElement(button);
  expect(bodies[119]).toHaveTextContent("met_0");
});

it("mounts complete dimension groups and includes pending values when printing", () => {
  const rows = Array.from({ length: 25 }, (_, i) => {
    const row = metricRow("met_" + i);
    return [
      { ...row, labelOnly: true, variations: [] },
      ...["US", "UK", "CA", "AU"].map((value) => ({
        ...row,
        label: value,
        dimensionValue: value,
      })),
    ];
  });
  const { container } = render(table(rows.flat(), true));
  const bodies = container.getElementsByTagName("tbody");
  expect(bodies.length).toBeLessThan(rows.length);
  expect(bodies[0].rows).toHaveLength(4);
  expect(bodies[0].rows[0].cells[0].rowSpan).toBe(4);
  act(() => {
    window.dispatchEvent(new Event("beforeprint"));
  });
  expect(bodies).toHaveLength(rows.length);
  expect(bodies[24]).toHaveTextContent("met_24");
  expect(bodies[24].rows[3]).toHaveTextContent("AU");
});

it("shows when metrics are still loading and finishes the table before printing", () => {
  const rows = Array.from({ length: 120 }, (_, i) => metricRow("met_" + i));
  render(table(rows));
  const results = screen.getByRole("table");
  expect(results).toHaveAttribute("aria-busy", "true");
  expect(screen.getByRole("status")).toHaveTextContent(/loading more results/i);
  expect(results).not.toHaveTextContent("met_119");

  act(() => {
    window.dispatchEvent(new Event("beforeprint"));
    expect(results).toHaveTextContent("met_119");
    expect(results).not.toHaveAttribute("aria-busy", "true");
    expect(screen.queryByRole("status")).toBeNull();
  });
});
