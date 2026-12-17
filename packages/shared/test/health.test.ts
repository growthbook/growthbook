import {
  ExperimentSnapshotInterface,
  ExperimentSnapshotTraffic,
} from "shared/types/experiment-snapshot";
import {
  getClusterReliabilityHealthData,
  getClusterIssueHealthData,
  getBanditSRMValue,
  getExperimentSRMValue,
  getExperimentSRMVariationUnits,
  getExperimentVariationUnitsFromHealth,
} from "../src/health/health";

const snapshot = (
  overrides: Partial<ExperimentSnapshotInterface>,
): ExperimentSnapshotInterface =>
  ({ type: "standard", ...overrides }) as ExperimentSnapshotInterface;

const standardAnalyses = [
  {
    results: [
      {
        name: "",
        srm: 0.02,
        variations: [{ users: 600 }, { users: 400 }],
      },
    ],
  },
] as unknown as ExperimentSnapshotInterface["analyses"];

describe("getExperimentVariationUnitsFromHealth", () => {
  it("prefers the health traffic query", () => {
    expect(
      getExperimentVariationUnitsFromHealth(
        snapshot({
          health: { traffic: { overall: { variationUnits: [6200, 3800] } } },
          analyses: standardAnalyses,
        } as unknown as Partial<ExperimentSnapshotInterface>),
      ),
    ).toEqual([6200, 3800]);
  });

  it("falls through empty health units to the overall result", () => {
    expect(
      getExperimentVariationUnitsFromHealth(
        snapshot({
          health: { traffic: { overall: { variationUnits: [] } } },
          analyses: standardAnalyses,
        } as unknown as Partial<ExperimentSnapshotInterface>),
      ),
    ).toEqual([600, 400]);
  });

  it("returns undefined for non-standard snapshots without health traffic", () => {
    expect(
      getExperimentVariationUnitsFromHealth(
        snapshot({ type: "holdout", analyses: standardAnalyses }),
      ),
    ).toBeUndefined();
  });

  it("returns undefined when the analysis is dimension split", () => {
    expect(
      getExperimentVariationUnitsFromHealth(
        snapshot({
          analyses: [
            {
              results: [
                { name: "us", variations: [{ users: 10 }] },
                { name: "ca", variations: [{ users: 20 }] },
              ],
            },
          ] as unknown as ExperimentSnapshotInterface["analyses"],
        }),
      ),
    ).toBeUndefined();
  });

  it("returns undefined when there is no traffic or analysis data", () => {
    expect(getExperimentVariationUnitsFromHealth(snapshot({}))).toBeUndefined();
  });
});

describe("getExperimentSRMValue", () => {
  it("prefers the health traffic query", () => {
    expect(
      getExperimentSRMValue(
        snapshot({
          health: { traffic: { overall: { srm: 0.0004 } } },
          analyses: standardAnalyses,
        } as unknown as Partial<ExperimentSnapshotInterface>),
      ),
    ).toBe(0.0004);
  });

  it("falls back to the overall result for standard snapshots", () => {
    expect(
      getExperimentSRMValue(snapshot({ analyses: standardAnalyses })),
    ).toBe(0.02);
  });

  it("returns undefined for holdouts without health traffic", () => {
    expect(
      getExperimentSRMValue(
        snapshot({ type: "holdout", analyses: standardAnalyses }),
      ),
    ).toBeUndefined();
  });
});

describe("failed traffic query", () => {
  // What analyzeExperimentTraffic stores when the query fails.
  const failed = (analyses?: ExperimentSnapshotInterface["analyses"]) =>
    snapshot({
      health: {
        traffic: {
          overall: { srm: 1, variationUnits: [0, 0] },
          error: "TOO_MANY_ROWS",
        },
      },
      ...(analyses ? { analyses } : {}),
    } as unknown as Partial<ExperimentSnapshotInterface>);

  it("falls back to the overall result instead of the placeholders", () => {
    const s = failed(standardAnalyses);
    expect(getExperimentSRMValue(s)).toBe(0.02);
    expect(getExperimentSRMVariationUnits(s)).toEqual([600, 400]);
    expect(getExperimentVariationUnitsFromHealth(s)).toEqual([600, 400]);
  });

  it("reports nothing when there is no result to fall back on", () => {
    expect(getExperimentSRMValue(failed())).toBeUndefined();
    expect(getExperimentSRMVariationUnits(failed())).toBeUndefined();
    expect(getExperimentVariationUnitsFromHealth(failed())).toBeUndefined();
    expect(getBanditSRMValue(failed())).toBeUndefined();
  });
});

describe("cluster experiment SRM", () => {
  const clusterSnapshot = (clusterTrafficError?: string) =>
    snapshot({
      settings: { isClusterExperiment: true },
      health: {
        traffic: { overall: { srm: 0.0001, variationUnits: [6200, 3800] } },
        clusterTraffic: {
          overall: { srm: 0.6, variationUnits: [13, 12] },
          ...(clusterTrafficError ? { error: clusterTrafficError } : {}),
        },
      },
    } as unknown as Partial<ExperimentSnapshotInterface>);

  it("tests SRM on cluster counts", () => {
    expect(getExperimentSRMValue(clusterSnapshot())).toBe(0.6);
    expect(getExperimentSRMVariationUnits(clusterSnapshot())).toEqual([13, 12]);
  });

  it("never falls back to sub-unit traffic when the cluster query errored", () => {
    expect(getExperimentSRMValue(clusterSnapshot("boom"))).toBeUndefined();
    expect(
      getExperimentSRMVariationUnits(clusterSnapshot("boom")),
    ).toBeUndefined();
  });

  it("falls back to the cluster-grain analysis result", () => {
    const s = {
      ...clusterSnapshot("boom"),
      analyses: standardAnalyses,
    };
    expect(getExperimentSRMValue(s)).toBe(0.02);
    expect(getExperimentSRMVariationUnits(s)).toEqual([600, 400]);
  });
});

describe("getClusterIssueHealthData", () => {
  it("warns once the affected share reaches the threshold", () => {
    expect(
      getClusterIssueHealthData({
        affectedCount: 1,
        totalCount: 100,
        minPercentThreshold: 0.01,
      }),
    ).toEqual({ status: "unhealthy", rawDecimal: 0.01 });
    expect(
      getClusterIssueHealthData({
        affectedCount: 1,
        totalCount: 101,
        minPercentThreshold: 0.01,
      }).status,
    ).toBe("healthy");
  });

  it("stays healthy with nothing removed, even at a 0% threshold", () => {
    expect(
      getClusterIssueHealthData({
        affectedCount: 0,
        totalCount: 25,
        minPercentThreshold: 0,
      }).status,
    ).toBe("healthy");
  });

  it("has no verdict without any clusters or units", () => {
    expect(
      getClusterIssueHealthData({
        affectedCount: 0,
        totalCount: 0,
        minPercentThreshold: 0.01,
      }).status,
    ).toBe("not-enough-traffic");
  });
});

describe("getClusterReliabilityHealthData", () => {
  const traffic = (variationUnits: number[]) =>
    ({ overall: { variationUnits } }) as unknown as ExperimentSnapshotTraffic;
  const units = (pcts: number[]) => ({
    clusters: pcts.map((pct, i) => ({
      id: `c${i}`,
      variation: 0,
      units: 1,
      pct,
    })),
  });
  const check = (variationUnits: number[], pcts: number[]) =>
    getClusterReliabilityHealthData({
      clusterTraffic: traffic(variationUnits),
      clusterUnits: units(pcts),
      minClustersPerVariation: 20,
      maxClusterShare: 0.2,
    });

  it("flags the variation with the fewest clusters below the minimum", () => {
    expect(check([25, 19], [0.05]).tooFewClusters).toEqual({
      variationIndex: 1,
      count: 19,
    });
    expect(check([20, 20], [0.05]).status).toBe("healthy");
  });

  it("flags a cluster holding at least the maximum share", () => {
    const result = check([20, 20], [0.1, 0.2]);
    expect(result.status).toBe("unhealthy");
    expect(result.oversizedCluster).toEqual({ id: "c1", pct: 0.2 });
  });

  it("skips the size check when a large share is unavoidable", () => {
    const result = check([3, 2], [0.4]);
    expect(result.sizeChecked).toBe(false);
    expect(result.oversizedCluster).toBeNull();
    expect(check([3, 3], [0.4]).oversizedCluster).toEqual({
      id: "c0",
      pct: 0.4,
    });
  });

  it("uses the larger arm as the switchback cluster count for the size check", () => {
    const result = getClusterReliabilityHealthData({
      clusterTraffic: traffic([3, 3]),
      clusterUnits: units([0.5, 0.5]),
      minClustersPerVariation: 20,
      maxClusterShare: 0.2,
      switchback: true,
    });
    // Three clusters, each on both arms. A 50% share is unavoidable, and each
    // arm still has only three clusters.
    expect(result.sizeChecked).toBe(false);
    expect(result.oversizedCluster).toBeNull();
    expect(result.tooFewClusters).toEqual({ variationIndex: 0, count: 3 });
  });

  it("has no verdict before any clusters are exposed", () => {
    expect(check([0, 0], []).status).toBe("not-enough-traffic");
  });
});
