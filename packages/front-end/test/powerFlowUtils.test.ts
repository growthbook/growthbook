import { PowerCalculationInterface } from "shared/types/power-calculation";
import {
  getDaysToPower,
  getPowerResults,
  getStatisticsLabel,
  parseNumberInput,
  toPercentInput,
} from "@/components/PowerCalculation/Flow/powerFlowUtils";

const calc = {
  status: "success",
  population: { type: "manual" },
  metrics: {
    conv: {
      name: "Conversion",
      type: "binomial",
      effectSize: 0.05,
      overrideMetricLevelSettings: false,
      overrideProper: false,
      overridePriorLiftMean: 0,
      overridePriorLiftStandardDeviation: 0.3,
      metricProper: false,
      metricPriorLiftMean: 0,
      metricPriorLiftStandardDeviation: 0.3,
    },
  },
  variationWeights: [0.5, 0.5],
  coverage: 1,
  overrides: {
    usersPerWeek: 40000,
    metrics: { conv: { conversionRate: 0.1 } },
  },
  statsEngineSettings: { type: "frequentist", sequentialTesting: false },
  alpha: 0.05,
} as unknown as PowerCalculationInterface;

describe("powerFlowUtils", () => {
  it("reads numbers typed into an input", () => {
    expect(parseNumberInput("")).toBeNull();
    expect(parseNumberInput("  ")).toBeNull();
    expect(parseNumberInput("abc")).toBeNull();
    expect(parseNumberInput("5")).toBe(5);
    expect(parseNumberInput("0.25")).toBe(0.25);
  });

  it("shows a fraction as a percent without float noise", () => {
    expect(toPercentInput(0.05)).toBe("5");
    expect(toPercentInput(0.07)).toBe("7");
    expect(toPercentInput(1 / 3)).toBe("33.3333");
  });

  it("turns the first powered week into days", () => {
    const results = getPowerResults(calc);
    expect(results?.type).toBe("success");
    const days = getDaysToPower(results);
    expect(days).not.toBeNull();
    expect((days ?? 0) % 7).toBe(0);
  });

  it("needs longer with less traffic, and previews an unsaved edit", () => {
    const full = getDaysToPower(getPowerResults(calc)) ?? Infinity;
    const tenth = getPowerResults(calc, { coverage: 0.1 });
    expect(getDaysToPower(tenth) ?? Infinity).toBeGreaterThan(full);
  });

  it("has no results until the calculation has finished", () => {
    expect(getPowerResults(null)).toBeNull();
    expect(getPowerResults({ ...calc, status: "running" })).toBeNull();
    expect(getDaysToPower(null)).toBeNull();
  });

  it("describes the inherited statistics", () => {
    expect(getStatisticsLabel(calc)).toContain("Frequentist");
    expect(
      getStatisticsLabel({
        statsEngineSettings: { type: "bayesian", sequentialTesting: false },
        alpha: 0.05,
      }),
    ).toBe("Bayesian · 95% chance to win");
  });
});
