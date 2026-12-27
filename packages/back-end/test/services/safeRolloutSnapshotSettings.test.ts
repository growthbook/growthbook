import { ExperimentSnapshotAnalysisSettings } from "shared/types/experiment-snapshot";
import { DataSourceInterface } from "shared/types/datasource";
import {
  SafeRolloutInterface,
  SafeRolloutSnapshotInterface,
} from "shared/types/safe-rollout";
import { ReqContext } from "back-end/types/request";
import {
  _createSafeRolloutSnapshot,
  getSafeRolloutSnapshotSettings,
  getSnapshotSettingsFromSafeRolloutArgs,
} from "back-end/src/services/safeRolloutSnapshots";
import { getFeature } from "back-end/src/models/FeatureModel";
import { getDataSourceById } from "back-end/src/models/DataSourceModel";

jest.mock("back-end/src/models/FeatureModel", () => ({
  getFeature: jest.fn(),
}));

jest.mock("back-end/src/models/DataSourceModel", () => ({
  getDataSourceById: jest.fn(),
}));

// Helper to construct a minimal SafeRollout suitable for snapshot-settings
// generation. The function under test only reads a small slice of the
// SafeRollout shape, so we deliberately cast through `unknown` rather than
// fabricate every persisted field.
function makeSafeRollout(
  overrides: Partial<SafeRolloutInterface> = {},
): SafeRolloutInterface {
  return {
    id: "sr_1",
    organization: "org_1",
    dateCreated: new Date("2026-01-01T00:00:00Z"),
    dateUpdated: new Date("2026-01-01T00:00:00Z"),
    featureId: "feat_1",
    datasourceId: "ds_1",
    exposureQueryId: "exposure_1",
    guardrailMetricIds: [],
    autoRollback: true,
    autoSnapshots: true,
    status: "running",
    maxDuration: { amount: 7, unit: "days" },
    rampUpSchedule: {
      enabled: false,
      step: 0,
      steps: [],
      rampUpCompleted: false,
    },
    startedAt: new Date("2026-01-02T00:00:00Z"),
    ...overrides,
  } as SafeRolloutInterface;
}

const defaultAnalysisSettings: ExperimentSnapshotAnalysisSettings = {
  statsEngine: "frequentist",
  dimensions: [],
  regressionAdjusted: false,
  baselineVariationIndex: 0,
  differenceType: "absolute",
  pValueThreshold: 0.05,
  numGoalMetrics: 0,
  numGuardrailMetrics: 0,
  sequentialTesting: false,
  sequentialTestingTuningParameter: 0.05,
  postStratificationEnabled: false,
};

const datasource = {
  id: "ds_1",
  settings: { queries: { exposure: [] } },
} as DataSourceInterface;

describe("getSafeRolloutSnapshotSettings — variation arm mapping", () => {
  it("v1 safe rollout: variation_id '0' is baseline, '1' is treatment", () => {
    // v1 safe rollouts have no linked rampScheduleId. The SDK emits
    // variation_id '0' for users assigned controlValue and '1' for users
    // assigned variationValue, so the snapshot keeps the natural order.
    const settings = getSafeRolloutSnapshotSettings({
      safeRollout: makeSafeRollout({ rampScheduleId: undefined }),
      trackingKey: "feat_1",
      settings: defaultAnalysisSettings,
      orgPriorSettings: undefined,
      settingsForSnapshotMetrics: [],
      metricMap: new Map(),
      factTableMap: new Map(),
      metricGroups: [],
      datasource,
    });

    expect(settings.variations).toEqual([
      { id: "0", weight: 0.5 },
      { id: "1", weight: 0.5 },
    ]);
  });

  it("v2 monitored ramp: variation_id '1' (passthrough) is baseline, '0' (rollout value) is treatment", () => {
    // v2 monitored rollout rules emit variation_id '0' for users who receive
    // the new rollout value and '1' for users in the passthrough/control arm.
    // The downstream analysis pipeline treats `variations[0]` as the baseline
    // arm everywhere (computeResultsStatus, /status endpoint, results UI),
    // so we place id '1' first to keep positional indexing aligned with
    // semantic roles. Without this swap, guardrail directionality would be
    // inverted for monitored ramps.
    const settings = getSafeRolloutSnapshotSettings({
      safeRollout: makeSafeRollout({ rampScheduleId: "rs_1" }),
      trackingKey: "feat_1",
      settings: defaultAnalysisSettings,
      orgPriorSettings: undefined,
      settingsForSnapshotMetrics: [],
      metricMap: new Map(),
      factTableMap: new Map(),
      metricGroups: [],
      datasource,
    });

    expect(settings.variations).toEqual([
      { id: "1", weight: 0.5 },
      { id: "0", weight: 0.5 },
    ]);
  });

  it("uses the provided tracking key as the experimentId regardless of mode", () => {
    const v1 = getSafeRolloutSnapshotSettings({
      safeRollout: makeSafeRollout(),
      trackingKey: "my-tracking-key",
      settings: defaultAnalysisSettings,
      orgPriorSettings: undefined,
      settingsForSnapshotMetrics: [],
      metricMap: new Map(),
      factTableMap: new Map(),
      metricGroups: [],
      datasource,
    });
    const v2 = getSafeRolloutSnapshotSettings({
      safeRollout: makeSafeRollout({ rampScheduleId: "rs_1" }),
      trackingKey: "ramp_rs_1",
      settings: defaultAnalysisSettings,
      orgPriorSettings: undefined,
      settingsForSnapshotMetrics: [],
      metricMap: new Map(),
      factTableMap: new Map(),
      metricGroups: [],
      datasource,
    });

    expect(v1.experimentId).toBe("my-tracking-key");
    expect(v2.experimentId).toBe("ramp_rs_1");
  });
});

describe("getSafeRolloutSnapshotSettings — metric joinability", () => {
  it("scrubs metrics against the chosen identifier, not the query's first", () => {
    const multiIdDatasource = {
      id: "ds_1",
      settings: {
        queries: {
          exposure: [
            {
              id: "exposure_1",
              name: "Multi",
              userIdType: "anonymous_id",
              userIdTypes: ["anonymous_id", "user_id"],
              query: "",
              dimensions: [],
            },
          ],
        },
      },
    } as unknown as DataSourceInterface;
    const metricMap = new Map(
      [
        { id: "met_user", userIdTypes: ["user_id"] },
        { id: "met_anon", userIdTypes: ["anonymous_id"] },
      ].map((m) => [
        m.id,
        {
          ...m,
          datasource: "ds_1",
          type: "binomial",
          cappingSettings: { type: "", value: 0 },
          windowSettings: {},
        } as never,
      ]),
    );

    const settings = getSafeRolloutSnapshotSettings({
      safeRollout: makeSafeRollout({
        exposureQueryIdentifierType: "user_id",
        guardrailMetricIds: ["met_user", "met_anon"],
      }),
      trackingKey: "feat_1",
      settings: defaultAnalysisSettings,
      orgPriorSettings: undefined,
      settingsForSnapshotMetrics: [],
      metricMap,
      factTableMap: new Map(),
      metricGroups: [],
      datasource: multiIdDatasource,
    });

    expect(settings.guardrailMetrics).toEqual(["met_user"]);
    expect(settings.exposureQueryIdentifierType).toBe("user_id");
  });
});

describe("getSafeRolloutSnapshotSettings — units and health query dimensions", () => {
  it.each([
    {
      runHealthTrafficQuery: true,
      health: [{ id: "country", slices: ["US"] }],
    },
    { runHealthTrafficQuery: false, health: null },
    { runHealthTrafficQuery: undefined, health: null },
  ])(
    "stores the assignment query's dimensions that have slices, for the queries to run on: %o",
    ({ runHealthTrafficQuery, health }) => {
      const settings = getSafeRolloutSnapshotSettings({
        safeRollout: makeSafeRollout(),
        trackingKey: "feat_1",
        settings: defaultAnalysisSettings,
        orgPriorSettings: undefined,
        runHealthTrafficQuery,
        settingsForSnapshotMetrics: [],
        metricMap: new Map(),
        factTableMap: new Map(),
        metricGroups: [],
        datasource: {
          id: "ds_1",
          settings: {
            queries: {
              exposure: [
                {
                  id: "exposure_1",
                  name: "Exposure",
                  userIdType: "user_id",
                  query: "",
                  dimensions: ["country", "browser"],
                  dimensionMetadata: [
                    { dimension: "country", specifiedSlices: ["US"] },
                    { dimension: "browser", specifiedSlices: [] },
                  ],
                },
              ],
            },
          },
        } as unknown as DataSourceInterface,
      });

      const planned = {
        exposureDimensions: {
          unitsQuery: [{ id: "country", slices: ["US"] }],
          healthQuery: health,
          postStratification: [],
        },
      };
      expect(settings).toMatchObject(planned);
      expect(
        getSnapshotSettingsFromSafeRolloutArgs({
          settings,
          analyses: [{ settings: {} }],
        } as unknown as SafeRolloutSnapshotInterface).snapshotSettings,
      ).toMatchObject(planned);
    },
  );
});

describe("getSnapshotSettingsFromSafeRolloutArgs", () => {
  it("passes the stored identifier to the settings the queries run on", () => {
    const { snapshotSettings } = getSnapshotSettingsFromSafeRolloutArgs({
      settings: {
        datasourceId: "ds_1",
        exposureQueryId: "exposure_1",
        exposureQueryIdentifierType: "user_id",
        experimentId: "sr_1",
        startDate: new Date("2026-01-02T00:00:00Z"),
        metricSettings: [],
        guardrailMetrics: [],
        variations: [],
      },
      analyses: [{ settings: {} }],
    } as unknown as SafeRolloutSnapshotInterface);

    expect(snapshotSettings.exposureQueryIdentifierType).toBe("user_id");
  });
});

describe("_createSafeRolloutSnapshot", () => {
  it("refuses an identifier the query no longer declares without inserting a snapshot", async () => {
    (getFeature as jest.Mock).mockResolvedValue({
      id: "feat_1",
      environmentSettings: {},
      rules: [],
    });
    (getDataSourceById as jest.Mock).mockResolvedValue({
      id: "ds_1",
      settings: {
        queries: {
          exposure: [
            {
              id: "exposure_1",
              name: "Legacy",
              userIdType: "anonymous_id",
              userIdTypes: ["user_id"],
              query: "",
              dimensions: [],
            },
          ],
        },
      },
    });
    const update = jest.fn();
    const create = jest.fn();
    const context = {
      org: { id: "org_1", settings: {} },
      permissions: { canCreateExperimentSnapshot: () => true },
      models: {
        metricGroups: { getAll: jest.fn().mockResolvedValue([]) },
        safeRollout: { update },
        safeRolloutSnapshots: { create },
      },
    } as unknown as ReqContext;

    await expect(
      _createSafeRolloutSnapshot({
        context,
        safeRollout: makeSafeRollout({ trackingKey: "feat_1" }),
        triggeredBy: "schedule",
        defaultAnalysisSettings,
        settingsForSnapshotMetrics: [],
        metricMap: new Map(),
        factTableMap: new Map(),
      }),
    ).rejects.toThrow(
      'Assignment query "Legacy" no longer declares the "anonymous_id" identifier type',
    );

    expect(create).not.toHaveBeenCalled();
    // The schedule still advances, so the job retries next window, not next minute.
    expect(update).toHaveBeenCalledWith(
      expect.objectContaining({ id: "sr_1" }),
      expect.objectContaining({ nextSnapshotAttempt: expect.any(Date) }),
    );
  });

  it("leaves the schedule alone when the caller can't run queries", async () => {
    (getFeature as jest.Mock).mockResolvedValue({
      id: "feat_1",
      environmentSettings: {},
      rules: [],
    });
    (getDataSourceById as jest.Mock).mockResolvedValue(datasource);
    const update = jest.fn();
    const create = jest.fn();
    const context = {
      org: { id: "org_1", settings: {} },
      permissions: {
        canCreateExperimentSnapshot: () => false,
        throwPermissionError: () => {
          throw new Error("permission denied");
        },
      },
      models: {
        metricGroups: { getAll: jest.fn().mockResolvedValue([]) },
        safeRollout: { update },
        safeRolloutSnapshots: { create },
      },
    } as unknown as ReqContext;

    await expect(
      _createSafeRolloutSnapshot({
        context,
        safeRollout: makeSafeRollout({ trackingKey: "feat_1" }),
        triggeredBy: "manual",
        defaultAnalysisSettings,
        settingsForSnapshotMetrics: [],
        metricMap: new Map(),
        factTableMap: new Map(),
      }),
    ).rejects.toThrow("permission denied");
    expect(update).not.toHaveBeenCalled();
    expect(create).not.toHaveBeenCalled();
  });
});
