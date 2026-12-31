import { act, renderHook } from "@testing-library/react";
import { PowerCalculationWithRun } from "shared/types/power-calculation";
import useRailDraft from "@/components/PowerCalculation/Flow/useRailDraft";

const metric = {
  name: "Conversion",
  type: "binomial" as const,
  effectSize: 0.05,
  overrideMetricLevelSettings: false,
  overrideProper: false,
  overridePriorLiftMean: 0,
  overridePriorLiftStandardDeviation: 0.3,
  metricProper: false,
  metricPriorLiftMean: 0,
  metricPriorLiftStandardDeviation: 0.3,
};

const calc = {
  status: "success",
  population: { type: "manual" },
  metrics: { conv: metric, rev: { ...metric, name: "Revenue" } },
  variationWeights: [0.5, 0.5],
  coverage: 1,
  overrides: {
    usersPerWeek: 40000,
    metrics: {
      conv: { conversionRate: 0.1 },
      rev: { conversionRate: 0.2 },
    },
  },
  statsEngineSettings: { type: "frequentist", sequentialTesting: false },
  alpha: 0.05,
} as unknown as PowerCalculationWithRun;

function setup() {
  const update = vi.fn().mockResolvedValue(undefined);
  const hook = renderHook(
    ({ calc }) => useRailDraft(calc, update, () => undefined),
    { initialProps: { calc } },
  );
  return { update, ...hook };
}

describe("useRailDraft", () => {
  it("shows newer saved settings in fields the user has not touched", () => {
    const { result, rerender } = setup();
    act(() =>
      result.current.setDraft({ ...result.current.draft, coverage: "50" }),
    );
    rerender({
      calc: {
        ...calc,
        metrics: { ...calc.metrics, conv: { ...metric, effectSize: 0.08 } },
      },
    });
    expect(result.current.draft.effectSizes.conv).toBe("8");
    expect(result.current.draft.coverage).toBe("50");
  });

  it("resets the split against the metrics the analysis has now", async () => {
    const { result, rerender, update } = setup();
    act(() =>
      result.current.commit({
        ...result.current.draft,
        effectSizes: { ...result.current.draft.effectSizes, rev: "10" },
      }),
    );
    await act(async () => undefined);
    rerender({ calc: { ...calc, metrics: { conv: metric } } });

    act(() => result.current.resetTo(1, [0.9, 0.1]));
    expect(update).toHaveBeenLastCalledWith({
      metrics: { conv: { effectSize: 0.05 } },
      coverage: 1,
      variationWeights: [0.9, 0.1],
    });
  });
});
