import { ExperimentInterfaceStringDates } from "shared/types/experiment";
import { PowerCalculationWithRun } from "shared/types/power-calculation";
import {
  describeOutOfSync,
  getDaysToPower,
  getOutOfSyncRows,
  hasOverrides,
  getPowerResults,
  parseDraft,
  parseNumberInput,
  toDraft,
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
} as unknown as PowerCalculationWithRun;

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

  it("reads a calculation into the settings draft", () => {
    expect(toDraft(calc)).toEqual({
      effectSizes: { conv: "5" },
      coverage: "100",
      weights: ["50", "50"],
    });
  });

  it("saves all three settings together, keeping stored numbers the user did not retype", () => {
    const thirds = {
      ...calc,
      variationWeights: [1 / 3, 1 / 3, 1 / 3],
    } as PowerCalculationWithRun;
    const changed = parseDraft(thirds, {
      ...toDraft(thirds),
      effectSizes: { conv: "7" },
    });
    expect(changed.body).toEqual({
      metrics: { conv: { effectSize: 0.07 } },
      coverage: 1,
      variationWeights: [1 / 3, 1 / 3, 1 / 3],
    });
    expect(changed.edits.metrics.conv.effectSize).toBe(0.07);

    expect(
      parseDraft(calc, {
        effectSizes: { conv: "7" },
        coverage: "50",
        weights: ["60", "40"],
      }).body,
    ).toEqual({
      metrics: { conv: { effectSize: 0.07 } },
      coverage: 0.5,
      variationWeights: [0.6, 0.4],
    });
  });

  it("keeps the stored split while the typed one is invalid", () => {
    const empty = parseDraft(calc, { ...toDraft(calc), weights: ["50", ""] });
    expect(empty.weightsError).toMatch(/above 0%/);
    expect(empty.body).toBeNull();
    expect(empty.edits.variationWeights).toEqual([0.5, 0.5]);

    const off = parseDraft(calc, { ...toDraft(calc), weights: ["60", "60"] });
    expect(off.weightsError).toMatch(/add up to 100%/);
    expect(off.body).toBeNull();
  });

  it("names the variation fields a weights error is about", () => {
    const over = parseDraft(calc, { ...toDraft(calc), weights: ["209", "50"] });
    expect(over.weightsError).toMatch(/below 100%/);
    expect(over.invalidWeights).toEqual([0]);
    expect(over.edits.variationWeights).toEqual([0.5, 0.5]);

    const short = parseDraft(calc, { ...toDraft(calc), weights: ["10", "50"] });
    expect(short.weightsError).toMatch(/add up to 60%/);
    expect(short.invalidWeights).toEqual([0, 1]);

    expect(parseDraft(calc, toDraft(calc)).invalidWeights).toEqual([]);
  });

  it("reports an effect size or coverage that cannot be saved, keeping the stored one", () => {
    const valid = parseDraft(calc, toDraft(calc));
    expect(valid.invalidEffectSizes).toEqual([]);
    expect(valid.coverageError).toBeNull();

    const zero = parseDraft(calc, {
      ...toDraft(calc),
      effectSizes: { conv: "0" },
    });
    expect(zero.invalidEffectSizes).toEqual(["conv"]);
    expect(zero.body).toBeNull();
    expect(zero.edits.metrics.conv.effectSize).toBe(0.05);

    const blank = parseDraft(calc, {
      ...toDraft(calc),
      effectSizes: { conv: "" },
    });
    expect(blank.invalidEffectSizes).toEqual(["conv"]);

    const over = parseDraft(calc, { ...toDraft(calc), coverage: "150" });
    expect(over.coverageError).toMatch(/at most 100%/);
    expect(over.body).toBeNull();
    expect(over.edits.coverage).toBe(1);
  });

  it("lists what differs from the experiment, and how to resolve it", () => {
    const experiment = {
      phases: [{ coverage: 1, variationWeights: [0.5, 0.5] }],
    } as unknown as ExperimentInterfaceStringDates;
    const inSync = {
      unmeasuredMetricIds: [],
      variationCountDiffers: false,
      weightsDiffer: false,
      coverageDiffers: false,
      identifierMismatch: null,
      targetMDEChanges: [],
      attached: true,
    };
    expect(getOutOfSyncRows(null, calc, experiment)).toEqual([]);
    expect(getOutOfSyncRows(inSync, calc, experiment)).toEqual([]);

    const rows = getOutOfSyncRows(
      {
        ...inSync,
        unmeasuredMetricIds: ["conv"],
        coverageDiffers: true,
        variationCountDiffers: true,
        weightsDiffer: true,
      },
      { ...calc, coverage: 0.8, variationWeights: [0.4, 0.3, 0.3] },
      experiment,
    );
    expect(rows).toEqual([
      {
        setting: "Goal metrics",
        analysis: "Not measured: Conversion",
        experiment: "1 goal metric",
        resolve: "rerun",
      },
      {
        setting: "Traffic included",
        analysis: "80%",
        experiment: "100%",
        resolve: "experiment",
      },
      {
        setting: "Variations",
        analysis: "3",
        experiment: "2",
        resolve: "experiment",
      },
    ]);

    const split = getOutOfSyncRows(
      { ...inSync, weightsDiffer: true },
      { ...calc, variationWeights: [0.6, 0.4] },
      experiment,
    );
    expect(split).toEqual([
      {
        setting: "Traffic split",
        analysis: "60 / 40",
        experiment: "50 / 50",
        resolve: "experiment",
      },
    ]);

    const close = getOutOfSyncRows(
      { ...inSync, weightsDiffer: true, coverageDiffers: true },
      { ...calc, coverage: 0.999, variationWeights: [0.502, 0.498] },
      experiment,
    );
    expect(close.map((r) => [r.analysis, r.experiment])).toEqual([
      ["99.9%", "100%"],
      ["50.2 / 49.8", "50 / 50"],
    ]);
  });

  it("lists an identifier type that differs, resolved through the inputs", () => {
    const status = {
      unmeasuredMetricIds: [],
      variationCountDiffers: false,
      weightsDiffer: false,
      coverageDiffers: false,
      identifierMismatch: { analysis: "region_id", experiment: "user_id" },
      targetMDEChanges: [],
      attached: true,
    };
    const rows = getOutOfSyncRows(status, calc, { phases: [] });
    expect(rows).toEqual([
      {
        setting: "Identifier type",
        analysis: "region_id",
        experiment: "user_id",
        resolve: "inputs",
      },
    ]);
    expect(describeOutOfSync(rows, true)).toMatchObject({
      needsRerun: false,
      needsExperiment: false,
      needsInputs: true,
    });
    expect(describeOutOfSync(rows, true).advice).toMatch(/New calculation/);
    expect(describeOutOfSync(rows, false).advice).toBe("");
  });

  it("says how to resolve what differs", () => {
    const rerun = {
      setting: "Goal metrics",
      analysis: "1",
      experiment: "2",
      resolve: "rerun" as const,
    };
    const reset = {
      setting: "Variations",
      analysis: "3",
      experiment: "2",
      resolve: "experiment" as const,
    };
    expect(describeOutOfSync([rerun], true).advice).toMatch(
      /Run the analysis again/,
    );
    expect(describeOutOfSync([reset], true).advice).toMatch(/reset/);
    expect(describeOutOfSync([rerun, reset], true)).toMatchObject({
      needsRerun: true,
      needsExperiment: true,
    });
  });

  it("knows when measured values were overridden", () => {
    expect(hasOverrides(calc)).toBe(true);
    expect(hasOverrides({ overrides: {} })).toBe(false);
    expect(hasOverrides({ overrides: { metrics: {} } })).toBe(false);
  });
});
