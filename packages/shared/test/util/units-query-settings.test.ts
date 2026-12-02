import {
  buildUnitsQuerySettingsFromCb,
  buildUnitsQuerySettingsFromSnapshot,
} from "shared/util";
import { ExperimentSnapshotSettings } from "shared/types/experiment-snapshot";
import { ContextualBanditSnapshotSettings } from "../../src/validators/contextual-bandit-snapshot";

function buildCbSettings(
  overrides: Partial<ContextualBanditSnapshotSettings> = {},
): ContextualBanditSnapshotSettings {
  return {
    experimentId: "exp_1",
    trackingKey: "exp_1",
    contextualBanditId: "cb_1",
    datasourceId: "ds_1",
    contextualBanditQueryId: "cbq_1",
    query: "SELECT user_id, timestamp, experiment_id, variation_id FROM t",
    userIdType: "user_id",
    contextualAttributes: ["country"],
    decisionMetric: "met_g1",
    metricSettings: {},
    variations: [
      { id: "0", weight: 0.5 },
      { id: "1", weight: 0.5 },
    ],
    minUsersPerLeaf: 100,
    maxLeaves: 8,
    banditModelVersion: 1,
    startDate: new Date("2025-01-01T00:00:00Z"),
    endDate: null,
    reweight: true,
    banditWeightsSeed: 0,
    ...overrides,
  };
}

describe("buildUnitsQuerySettingsFromCb exposure model mapping", () => {
  it("maps exposureModel 'eachExposure' to perExposure and passes exposureAttribution through", () => {
    const settings = buildUnitsQuerySettingsFromCb(
      buildCbSettings({
        exposureModel: "eachExposure",
        exposureAttribution: "allPreceding",
      }),
      '"',
    );
    expect(settings.perExposure).toBe(true);
    expect(settings.exposureAttribution).toBe("allPreceding");
  });

  it("maps exposureModel 'firstExposure' to perExposure false", () => {
    expect(
      buildUnitsQuerySettingsFromCb(
        buildCbSettings({
          exposureModel: "firstExposure",
          exposureAttribution: "mostRecentPreceding",
        }),
        '"',
      ).perExposure,
    ).toBe(false);
  });

  it("treats an unset exposureModel as first exposure (perExposure false)", () => {
    expect(
      buildUnitsQuerySettingsFromCb(buildCbSettings(), '"').perExposure,
    ).toBe(false);
  });
});

describe("buildUnitsQuerySettingsFromSnapshot", () => {
  it("uses the exposure query exactly as given, ignoring the snapshot's stored identifier", () => {
    const exposureQuery = {
      query: "SELECT user_id, anonymous_id FROM experiment_viewed",
      identifierType: "user_id",
    };
    expect(
      buildUnitsQuerySettingsFromSnapshot(
        {
          experimentId: "experiment",
          startDate: new Date("2026-01-01"),
          endDate: new Date("2026-01-02"),
          skipPartialData: false,
          attributionModel: "firstExposure",
          queryFilter: "",
          variations: [],
          metricSettings: [],
          exposureQueryIdentifierType: "anonymous_id",
        } as ExperimentSnapshotSettings,
        exposureQuery,
      ).exposureQuery,
    ).toEqual(exposureQuery);
  });
});
