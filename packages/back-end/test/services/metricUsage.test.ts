import { getMetricUsageFromExperiments } from "back-end/src/services/metricUsage";

describe("getMetricUsageFromExperiments", () => {
  it("counts direct, secondary, legacy and Metric Group usage", () => {
    const usage = getMetricUsageFromExperiments(
      [
        { id: "exp_a", goalMetrics: ["met_1"] },
        { id: "exp_b", secondaryMetrics: ["met_1"] },
        { id: "exp_c", guardrailMetrics: ["mg_1"] },
        // Legacy fields, as stored before `upgradeExperimentDoc`
        { id: "exp_d", metrics: ["met_1"] },
        { id: "exp_e", goalMetrics: ["met_2"] },
      ],
      [{ id: "mg_1", metrics: ["met_1", "met_2"] }],
    );
    expect(usage.get("met_1")?.usageCount).toBe(4);
    expect(usage.get("met_2")?.usageCount).toBe(2);
  });

  it("counts an experiment once when it uses a metric directly and through a group", () => {
    const usage = getMetricUsageFromExperiments(
      [
        {
          id: "exp_a",
          goalMetrics: ["met_1", "mg_1"],
          guardrails: ["met_1"],
          guardrailMetrics: ["met_1"],
        },
      ],
      [{ id: "mg_1", metrics: ["met_1"] }],
    );
    expect(usage.get("met_1")?.usageCount).toBe(1);
  });

  it("ignores stale legacy fields once the new metric fields are set", () => {
    const usage = getMetricUsageFromExperiments(
      [
        {
          id: "exp_a",
          goalMetrics: [],
          metrics: ["met_1"],
          guardrailMetrics: [],
          guardrails: ["met_2"],
        },
      ],
      [],
    );
    expect(usage.get("met_1")).toBeUndefined();
    expect(usage.get("met_2")).toBeUndefined();
  });

  it("counts an activation-metric-only experiment", () => {
    const usage = getMetricUsageFromExperiments(
      [{ id: "exp_a", activationMetric: "met_1" }],
      [],
    );
    expect(usage.get("met_1")?.usageCount).toBe(1);
  });

  it("returns the latest snapshot attempt as lastUsed, or null when there is none", () => {
    const usage = getMetricUsageFromExperiments(
      [
        {
          id: "exp_a",
          goalMetrics: ["met_1"],
          lastSnapshotAttempt: new Date("2026-01-01"),
        },
        {
          id: "exp_b",
          goalMetrics: ["met_1"],
          lastSnapshotAttempt: new Date("2026-03-01"),
        },
        { id: "exp_c", goalMetrics: ["met_1", "met_2"] },
      ],
      [],
    );
    expect(usage.get("met_1")?.lastUsed).toEqual(new Date("2026-03-01"));
    expect(usage.get("met_2")?.lastUsed).toBeNull();
  });

  it("counts each experiment once under every Metric Group it references", () => {
    const usage = getMetricUsageFromExperiments(
      [
        {
          id: "exp_a",
          goalMetrics: ["mg_1"],
          guardrailMetrics: ["mg_1"],
          lastSnapshotAttempt: new Date("2026-02-01"),
        },
        { id: "exp_b", secondaryMetrics: ["mg_1", "mg_2"] },
      ],
      [
        { id: "mg_1", metrics: ["met_1"] },
        { id: "mg_2", metrics: ["met_2"] },
      ],
    );
    expect(usage.get("mg_1")).toEqual({
      usageCount: 2,
      lastUsed: new Date("2026-02-01"),
    });
    expect(usage.get("mg_2")?.usageCount).toBe(1);
  });

  it("does not report unused metrics or groups the viewer can't read", () => {
    const usage = getMetricUsageFromExperiments(
      [{ id: "exp_a", goalMetrics: ["mg_1", "mg_hidden"] }],
      [
        { id: "mg_1", metrics: ["met_1"] },
        { id: "mg_2", metrics: ["met_2"] },
      ],
    );
    expect([...usage.keys()].sort()).toEqual(["met_1", "mg_1"]);
  });
});
