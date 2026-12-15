import {
  ExperimentMetricInterface,
  expandDerivedMetricsInMap,
  getLatestPhaseVariations,
  getMetricSnapshotSettings,
  getNewMetricsUpdateRefusal,
  getPlannedCopiedMetricSettings,
  getResultsOutdatedReasons,
} from "shared/experiments";
import { SWITCHBACK_COMBINATION_NOT_SUPPORTED_MESSAGE } from "shared/validators";
import { getScopedSettings } from "shared/settings";
import { ExperimentInterface } from "shared/types/experiment";
import { DataSourceInterface } from "shared/types/datasource";
import { DimensionInterface } from "shared/types/dimension";
import {
  ExperimentSnapshotAnalysisSettings,
  ExperimentSnapshotInterface,
  ExperimentSnapshotSettings,
  MetricForSnapshot,
  SnapshotQueryRunnerKind,
} from "shared/types/experiment-snapshot";
import {
  ExperimentSnapshotReportInterface,
  LegacyExperimentReportArgs,
  MetricSnapshotSettings,
} from "shared/types/report";
import { MetricGroupInterface } from "shared/types/metric-groups";
import type { MetricPriorSettings } from "shared/types/fact-table";
import type { PValueCorrection } from "shared/types/stats";
import { ApiReqContext } from "back-end/types/api";
import {
  assertIncrementalRefreshPrerequisites,
  exploratoryOverallRequiresFullRefresh,
} from "back-end/src/enterprise/services/data-pipeline";
import {
  BadRequestError,
  ExperimentIncrementalPipelineRequiresFullRefreshError,
} from "back-end/src/util/errors";
import { orgHasPremiumFeature } from "back-end/src/enterprise";
import BigQuery from "back-end/src/integrations/BigQuery";
import {
  startExperimentResultsUpdate,
  getAdditionalExperimentAnalysisSettings,
  getDefaultExperimentAnalysisSettings,
  getSettingsForSnapshotMetrics,
  getSnapshotSettings,
  planExperimentResultsUpdate,
  planResultsUpdate,
  planUpdateSnapshots,
  replaceMainSnapshot,
  type PlannedResultsUpdate,
  type PlannedSnapshot,
} from "back-end/src/services/experiments";
import { planMetricFanOut } from "back-end/src/services/experimentQueries/planMetricFanOut";
import { getQueryableMetricsFromSnapshotSettings } from "back-end/src/services/experimentQueries/experimentQueries";
import {
  assertLegacyReportExperimentNotSwitchback,
  createReportSnapshot,
  getReportSnapshotSettings,
  getSnapshotSettingsFromReportArgs,
} from "back-end/src/services/reports";
import {
  getExperimentById,
  getExperimentsByTrackingKeys,
  updateExperiment,
} from "back-end/src/models/ExperimentModel";
import { getMetricMap } from "back-end/src/models/MetricModel";
import {
  createExperimentSnapshotModel,
  findLatestSuccessfulOverallSnapshot,
  findSnapshotById,
  getLatestSuccessfulSnapshot,
} from "back-end/src/models/ExperimentSnapshotModel";
import { getDataSourceById } from "back-end/src/models/DataSourceModel";
import { findDimensionsByIds } from "back-end/src/models/DimensionModel";
import { getQueriesByIds } from "back-end/src/models/QueryModel";
import { generateExperimentResultQuerySql } from "back-end/src/services/experimentResults/plan/newMetricsUpdateSqlIdentity";
import { getSourceIntegrationObject } from "back-end/src/services/datasource";
import { updateExperimentDashboards } from "back-end/src/enterprise/services/dashboards";
import {
  FactTableMap,
  getFactTableMap,
} from "back-end/src/models/FactTableModel";
import { factMetricFactory } from "../factories/FactMetric.factory";
import { factTableFactory } from "../factories/FactTable.factory";

jest.mock("back-end/src/models/ExperimentModel", () => ({
  updateExperiment: jest.fn(),
  getExperimentByTrackingKey: jest.fn(),
  getExperimentById: jest.fn(),
  getExperimentsByTrackingKeys: jest.fn(),
}));

jest.mock("back-end/src/models/ExperimentSnapshotModel", () => ({
  createExperimentSnapshotModel: jest.fn(),
  findLatestSuccessfulOverallSnapshot: jest.fn(),
  findSnapshotById: jest.fn(),
  getLatestSnapshotStatus: jest.fn(),
  getLatestSuccessfulSnapshot: jest.fn(),
}));

jest.mock("back-end/src/models/DataSourceModel", () => ({
  getDataSourceById: jest.fn(),
}));

jest.mock("back-end/src/models/QueryModel", () => ({
  ...jest.requireActual("back-end/src/models/QueryModel"),
  getQueriesByIds: jest.fn(),
}));

jest.mock(
  "back-end/src/services/experimentResults/plan/newMetricsUpdateSqlIdentity",
  () => ({
    ...jest.requireActual(
      "back-end/src/services/experimentResults/plan/newMetricsUpdateSqlIdentity",
    ),
    generateExperimentResultQuerySql: jest.fn(),
  }),
);

jest.mock("back-end/src/models/MetricModel", () => ({
  getMetricById: jest.fn(),
  getMetricMap: jest.fn(),
  getMetricsByIds: jest.fn(),
  insertMetric: jest.fn(),
}));

jest.mock("back-end/src/models/FactTableModel", () => ({
  getFactTableMap: jest.fn(),
}));

jest.mock("back-end/src/models/DimensionModel", () => ({
  findDimensionsByIds: jest.fn(),
  findDimensionsByOrganization: jest.fn().mockResolvedValue([]),
}));

jest.mock("back-end/src/services/datasource", () => ({
  getIntegrationFromDatasourceId: jest.fn(),
  getSourceIntegrationObject: jest.fn(),
}));

jest.mock("back-end/src/enterprise/services/dashboards", () => ({
  updateExperimentDashboards: jest.fn(),
}));

jest.mock("back-end/src/enterprise", () => ({
  orgHasPremiumFeature: jest.fn(),
}));

jest.mock("back-end/src/enterprise/services/data-pipeline", () => ({
  assertIncrementalRefreshPrerequisites: jest.fn(),
  exploratoryOverallRequiresFullRefresh: jest.fn(),
  legacyDocDescribesPhase: (
    args: Parameters<
      (typeof import("back-end/src/enterprise/services/data-pipeline"))["legacyDocDescribesPhase"]
    >[0],
  ) =>
    jest
      .requireActual<
        typeof import("back-end/src/enterprise/services/data-pipeline")
      >("back-end/src/enterprise/services/data-pipeline")
      .legacyDocDescribesPhase(args),
  getMetricSettingsHashesForIncrementalRefresh: (
    args: Parameters<
      (typeof import("back-end/src/enterprise/services/data-pipeline"))["getMetricSettingsHashesForIncrementalRefresh"]
    >[0],
  ) =>
    jest
      .requireActual<
        typeof import("back-end/src/enterprise/services/data-pipeline")
      >("back-end/src/enterprise/services/data-pipeline")
      .getMetricSettingsHashesForIncrementalRefresh(args),
}));

const {
  getExperimentSettingsHashForIncrementalRefresh,
  getFactTablesNeedingRebuild,
  getMetricSettingsHashForIncrementalRefresh,
} = jest.requireActual<
  typeof import("back-end/src/enterprise/services/data-pipeline")
>(
  "back-end/src/enterprise/services/data-pipeline",
) as typeof import("back-end/src/enterprise/services/data-pipeline");

const updateExperimentMock = updateExperiment as jest.MockedFunction<
  typeof updateExperiment
>;
const createExperimentSnapshotModelMock =
  createExperimentSnapshotModel as jest.MockedFunction<
    typeof createExperimentSnapshotModel
  >;
const findSnapshotByIdMock = findSnapshotById as jest.MockedFunction<
  typeof findSnapshotById
>;
const getLatestSuccessfulSnapshotMock =
  getLatestSuccessfulSnapshot as jest.MockedFunction<
    typeof getLatestSuccessfulSnapshot
  >;
const findLatestSuccessfulOverallSnapshotMock = jest.mocked(
  findLatestSuccessfulOverallSnapshot,
);
const getDataSourceByIdMock = getDataSourceById as jest.MockedFunction<
  typeof getDataSourceById
>;
const getMetricMapMock = getMetricMap as jest.MockedFunction<
  typeof getMetricMap
>;
const getFactTableMapMock = getFactTableMap as jest.MockedFunction<
  typeof getFactTableMap
>;
const getSourceIntegrationObjectMock =
  getSourceIntegrationObject as jest.MockedFunction<
    typeof getSourceIntegrationObject
  >;
const updateExperimentDashboardsMock =
  updateExperimentDashboards as jest.MockedFunction<
    typeof updateExperimentDashboards
  >;
const assertIncrementalRefreshPrerequisitesMock =
  assertIncrementalRefreshPrerequisites as jest.MockedFunction<
    typeof assertIncrementalRefreshPrerequisites
  >;
const exploratoryOverallRequiresFullRefreshMock =
  exploratoryOverallRequiresFullRefresh as jest.MockedFunction<
    typeof exploratoryOverallRequiresFullRefresh
  >;
const orgHasPremiumFeatureMock = orgHasPremiumFeature as jest.MockedFunction<
  typeof orgHasPremiumFeature
>;

function makeIncrementalDatasource(): DataSourceInterface {
  return makeDatasource({
    settings: {
      queries: {},
      pipelineSettings: {
        allowWriting: true,
        mode: "incremental",
      },
    },
  });
}

function wireIncrementalIntegration(datasource: DataSourceInterface): void {
  getDataSourceByIdMock.mockResolvedValue(datasource);
  getSourceIntegrationObjectMock.mockReturnValue({
    datasource,
    getSourceProperties: () => ({
      hasIncrementalRefresh: true,
      hasQuantileSketch: true,
    }),
  } as never);
}

function wireIncrementalRefreshState(
  context: ApiReqContext,
  {
    phaseDoc = null,
    legacyDoc = null,
  }: { phaseDoc?: unknown; legacyDoc?: unknown } = {},
): void {
  context.models.incrementalRefresh = {
    getByExperimentIdAndPhase: jest.fn().mockResolvedValue(phaseDoc),
    getLegacyByExperimentIdWithoutPhase: jest.fn().mockResolvedValue(legacyDoc),
  } as never;
}

function makeContext(): ApiReqContext {
  return {
    org: {
      id: "org_123",
      settings: {},
    },
    models: {
      metricGroups: {
        getAll: jest.fn().mockResolvedValue([]),
      },
    },
  } as unknown as ApiReqContext;
}

function makeDatasource(
  overrides: Partial<DataSourceInterface> = {},
): DataSourceInterface {
  return {
    id: "ds_123",
    type: "postgres",
    settings: {
      queries: {},
      ...overrides.settings,
    },
    ...overrides,
  } as unknown as DataSourceInterface;
}

function makeExperiment(
  overrides: Partial<ExperimentInterface> = {},
): ExperimentInterface {
  return {
    id: "exp_123",
    organization: "org_123",
    datasource: "ds_123",
    project: "",
    owner: "",
    tags: [],
    type: "standard",
    variations: [{ name: "Control" }, { name: "Treatment" }],
    phases: [
      {
        dateStarted: new Date("2025-01-01T00:00:00.000Z"),
        variationWeights: [0.5, 0.5],
      },
    ],
    goalMetrics: [],
    secondaryMetrics: [],
    guardrailMetrics: [],
    metricOverrides: {},
    ...overrides,
  } as unknown as ExperimentInterface;
}

function makeTwoPhaseExperiment(): ExperimentInterface {
  return makeExperiment({
    phases: [
      {
        dateStarted: new Date("2025-01-01T00:00:00.000Z"),
        variationWeights: [0.5, 0.5],
      },
      {
        dateStarted: new Date("2025-03-01T00:00:00.000Z"),
        variationWeights: [0.5, 0.5],
      },
    ],
  });
}

function settingsHashForPhase({
  experiment,
  datasource,
  phaseIndex,
}: {
  experiment: ExperimentInterface;
  datasource: DataSourceInterface;
  phaseIndex: number;
}): string {
  return getExperimentSettingsHashForIncrementalRefresh(
    getSnapshotSettings({
      experiment,
      phaseIndex,
      dimension: null,
      regressionAdjustmentEnabled: false,
      orgPriorSettings: undefined,
      settingsForSnapshotMetrics: [],
      metricMap: new Map<string, ExperimentMetricInterface>(),
      factTableMap: new Map() as FactTableMap,
      metricGroups: [],
      datasource,
    }),
    datasource.settings.queries?.exposure ?? [],
  );
}

function makeAnalysisSettings(
  overrides: Partial<ExperimentSnapshotAnalysisSettings> = {},
): ExperimentSnapshotAnalysisSettings {
  return {
    dimensions: [],
    statsEngine: "bayesian",
    numGoalMetrics: 1,
    numGuardrailMetrics: 0,
    differenceType: "relative",
    ...overrides,
  } as ExperimentSnapshotAnalysisSettings;
}

describe("snapshot planning", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    getDataSourceByIdMock.mockResolvedValue(makeDatasource());
    getMetricMapMock.mockResolvedValue(new Map());
    getFactTableMapMock.mockResolvedValue(new Map() as FactTableMap);
    getSourceIntegrationObjectMock.mockReturnValue({} as never);
    exploratoryOverallRequiresFullRefreshMock.mockReturnValue(false);
  });

  it("plans a draft snapshot without persisting or mutating experiment state", async () => {
    const { main: plan } = await planResultsUpdate({
      experiment: makeExperiment(),
      context: makeContext(),
      type: "standard",
      triggeredBy: "manual-dashboard",
      phaseIndex: 0,
      useCache: false,
      defaultAnalysisSettings: makeAnalysisSettings(),
      additionalAnalysisSettings: [],
      settingsForSnapshotMetrics: [],
      metricMap: new Map<string, ExperimentMetricInterface>(),
      factTableMap: new Map() as FactTableMap,
    });

    expect(plan.snapshot.runnerKind).toBe("results");
    // useCache: false → full refresh, with a free-form reason explaining why.
    expect(plan.fullRefresh).toBe(true);
    expect(plan.fullRefreshReason).toBe("Full refresh explicitly requested.");
    expect(plan.snapshot.status).toBe("running");
    expect(plan.snapshot.triggeredBy).toBe("manual-dashboard");
    expect(plan.snapshot.analyses).toHaveLength(1);
    expect(createExperimentSnapshotModelMock).not.toHaveBeenCalled();
    expect(updateExperimentMock).not.toHaveBeenCalled();
    expect(updateExperimentDashboardsMock).not.toHaveBeenCalled();
  });

  it.each([
    {
      through: "the lagged cutoff",
      type: "standard",
      lookbackStartHoursAgo: null,
      hasCutoff: true,
    },
    {
      through:
        "the run time when a holdout's analysis period starts after the cutoff",
      type: "holdout",
      lookbackStartHoursAgo: 1,
      hasCutoff: false,
    },
  ])(
    "analyzes a scheduled update through $through",
    async ({ type, lookbackStartHoursAgo, hasCutoff }) => {
      const hour = 60 * 60 * 1000;
      const context = makeContext();
      context.org.settings = {
        updateSchedule: {
          type: "stale",
          hours: 6,
          analysisEndDateMode: "lag",
          analysisEndDateLagHours: 3,
        },
      };
      const before = Date.now();

      const { main: plan } = await planResultsUpdate({
        experiment: makeExperiment({
          type: type as ExperimentInterface["type"],
          phases: [
            {
              dateStarted: new Date(before - 48 * hour),
              ...(lookbackStartHoursAgo === null
                ? {}
                : {
                    lookbackStartDate: new Date(
                      before - lookbackStartHoursAgo * hour,
                    ),
                  }),
              variationWeights: [0.5, 0.5],
            },
          ] as ExperimentInterface["phases"],
        }),
        context,
        type: "standard",
        triggeredBy: "schedule",
        phaseIndex: 0,
        useCache: false,
        defaultAnalysisSettings: makeAnalysisSettings(),
        additionalAnalysisSettings: [],
        settingsForSnapshotMetrics: [],
        metricMap: new Map<string, ExperimentMetricInterface>(),
        factTableMap: new Map() as FactTableMap,
      });

      const { settings } = plan.snapshot;
      if (hasCutoff) {
        expect(settings.endDateIsCutoff).toBe(true);
        expect(settings.endDate.getTime()).toBeGreaterThanOrEqual(
          before - 3 * hour,
        );
        expect(settings.endDate.getTime()).toBeLessThanOrEqual(
          Date.now() - 3 * hour,
        );
      } else {
        expect(settings).not.toHaveProperty("endDateIsCutoff");
        expect(settings.endDate.getTime()).toBeGreaterThanOrEqual(before);
      }
    },
  );

  // Exposure query identifies units by user_id; ft_joinable shares that id
  // type, ft_orphan does not and the datasource has no identity join for it.
  // Both metrics carry auto slices, so each expands into derived metrics.
  function makeJoinabilityFixture() {
    const datasource = makeDatasource({
      settings: {
        queries: {
          exposure: [
            {
              id: "exposure_user",
              name: "Users",
              userIdType: "user_id",
              query: "SELECT * FROM exposures",
              dimensions: [],
            },
          ],
        },
      } as unknown as DataSourceInterface["settings"],
    });
    const sliceColumn = {
      column: "country",
      datatype: "string" as const,
      name: "country",
      description: "",
      dateCreated: new Date(),
      dateUpdated: new Date(),
      numberFormat: "" as const,
      deleted: false,
      isAutoSliceColumn: true,
      autoSlices: ["us", "ca"],
    };
    const joinableTable = factTableFactory.build({
      id: "ft_joinable",
      userIdTypes: ["user_id"],
      columns: [sliceColumn],
    });
    const orphanTable = factTableFactory.build({
      id: "ft_orphan",
      userIdTypes: ["device_id"],
      columns: [sliceColumn],
    });
    const factTableMap = new Map([
      [joinableTable.id, joinableTable],
      [orphanTable.id, orphanTable],
    ]) as FactTableMap;
    const joinableMetric = factMetricFactory.build({
      id: "m_joinable",
      numerator: { factTableId: "ft_joinable", column: "$$count" },
      metricAutoSlices: ["country"],
    });
    const orphanMetric = factMetricFactory.build({
      id: "m_orphan",
      numerator: { factTableId: "ft_orphan", column: "$$count" },
      metricAutoSlices: ["country"],
    });
    const metricMap = new Map<string, ExperimentMetricInterface>([
      [joinableMetric.id, joinableMetric],
      [orphanMetric.id, orphanMetric],
    ]);
    const settingsForSnapshotMetrics = [joinableMetric, orphanMetric].map(
      (metric) =>
        getMetricSnapshotSettings({
          metric,
          denominatorMetrics: [],
          experimentRegressionAdjustmentEnabled: false,
        }).metricSnapshotSettings,
    );
    return { datasource, factTableMap, metricMap, settingsForSnapshotMetrics };
  }

  function expectOnlyJoinableMetricsAnalyzed(
    snapshotSettings: ExperimentSnapshotSettings,
    metricMap: Map<string, ExperimentMetricInterface>,
  ) {
    const analyzedIds = snapshotSettings.metricSettings.map((m) => m.id);
    expect(snapshotSettings.goalMetrics).toEqual(["m_joinable"]);
    expect(analyzedIds).toContain("m_joinable");
    expect(analyzedIds.some((id) => id.startsWith("m_joinable?dim:"))).toBe(
      true,
    );
    expect(analyzedIds.filter((id) => id.startsWith("m_orphan"))).toEqual([]);

    // The query runner selects metrics to query from these settings; the
    // orphan's slices would otherwise reach the SQL builder, which has no way
    // to join ft_orphan to the exposure units and fails the whole snapshot.
    const queried = getQueryableMetricsFromSnapshotSettings(
      snapshotSettings,
      metricMap,
    ).map((m) => m.id);
    expect(queried.some((id) => id.startsWith("m_joinable?dim:"))).toBe(true);
    expect(queried.filter((id) => id.startsWith("m_orphan"))).toEqual([]);
  }

  // Callers reach getSnapshotSettings both with a fresh metricMap and with one
  // that was already expanded from the full experiment (e.g. the map built in
  // startPlannedExperimentResultsUpdate is reused for dashboard snapshots), so
  // scrubbing must hold either way.
  describe.each([
    ["a fresh metricMap", false],
    ["a metricMap already expanded from the unscrubbed experiment", true],
  ])("snapshot settings with %s", (_label, preExpand) => {
    it("do not analyze unjoinable metrics or their slices", () => {
      const {
        datasource,
        factTableMap,
        metricMap,
        settingsForSnapshotMetrics,
      } = makeJoinabilityFixture();
      const experiment = makeExperiment({
        exposureQueryId: "exposure_user",
        goalMetrics: ["m_joinable", "m_orphan"],
        metricOverrides: [],
      });
      if (preExpand) {
        expandDerivedMetricsInMap({
          metricMap,
          factTableMap,
          experiment,
          metricGroups: [],
        });
      }

      const snapshotSettings = getSnapshotSettings({
        experiment,
        phaseIndex: 0,
        dimension: null,
        regressionAdjustmentEnabled: false,
        orgPriorSettings: undefined,
        settingsForSnapshotMetrics,
        metricMap,
        factTableMap,
        metricGroups: [],
        datasource,
      });

      expectOnlyJoinableMetricsAnalyzed(snapshotSettings, metricMap);
    });
  });

  it("sizes a holdout's analysis window from a lagged end date", () => {
    const { datasource, factTableMap, metricMap, settingsForSnapshotMetrics } =
      makeJoinabilityFixture();
    const experiment = makeExperiment({
      type: "holdout",
      exposureQueryId: "exposure_user",
      goalMetrics: ["m_joinable"],
      metricOverrides: [],
      phases: [
        {
          dateStarted: new Date("2025-01-01T00:00:00.000Z"),
          lookbackStartDate: new Date("2025-01-10T00:00:00.000Z"),
          variationWeights: [0.5, 0.5],
        },
      ] as ExperimentInterface["phases"],
    });

    const snapshotSettings = getSnapshotSettings({
      experiment,
      phaseIndex: 0,
      dimension: null,
      regressionAdjustmentEnabled: false,
      orgPriorSettings: undefined,
      settingsForSnapshotMetrics,
      metricMap,
      factTableMap,
      metricGroups: [],
      datasource,
      cutoff: new Date("2025-01-10T06:00:00.000Z"),
    });

    expect(snapshotSettings.endDate).toEqual(
      new Date("2025-01-10T06:00:00.000Z"),
    );
    expect(snapshotSettings.endDateIsCutoff).toBe(true);
    expect(
      snapshotSettings.metricSettings.find((m) => m.id === "m_joinable")
        ?.computedSettings?.windowSettings,
    ).toMatchObject({ type: "lookback", windowUnit: "hours", windowValue: 6 });
  });

  // Sizing it from the end date instead is a fix that changes results for
  // orgs without a lag, so it ships separately.
  it("still sizes a stopped holdout's analysis window from now", () => {
    jest.useFakeTimers().setSystemTime(new Date("2025-01-20T00:00:00.000Z"));
    try {
      const {
        datasource,
        factTableMap,
        metricMap,
        settingsForSnapshotMetrics,
      } = makeJoinabilityFixture();
      const dateEnded = new Date("2025-01-10T00:00:00.000Z");
      const experiment = makeExperiment({
        type: "holdout",
        exposureQueryId: "exposure_user",
        goalMetrics: ["m_joinable"],
        metricOverrides: [],
        phases: [
          {
            dateStarted: new Date("2025-01-01T00:00:00.000Z"),
            lookbackStartDate: new Date("2025-01-05T00:00:00.000Z"),
            dateEnded,
            variationWeights: [0.5, 0.5],
          },
        ] as ExperimentInterface["phases"],
      });

      const snapshotSettings = getSnapshotSettings({
        experiment,
        phaseIndex: 0,
        dimension: null,
        regressionAdjustmentEnabled: false,
        orgPriorSettings: undefined,
        settingsForSnapshotMetrics,
        metricMap,
        factTableMap,
        metricGroups: [],
        datasource,
      });

      expect(snapshotSettings.endDate).toEqual(dateEnded);
      expect(
        snapshotSettings.metricSettings.find((m) => m.id === "m_joinable")
          ?.computedSettings?.windowSettings,
      ).toMatchObject({
        type: "lookback",
        windowUnit: "hours",
        windowValue: 15 * 24,
      });
    } finally {
      jest.useRealTimers();
    }
  });

  it("analyzes an ended phase through its end date, not a cutoff", () => {
    const { datasource, factTableMap, metricMap, settingsForSnapshotMetrics } =
      makeJoinabilityFixture();
    const dateEnded = new Date("2025-01-10T00:00:00.000Z");
    const experiment = makeExperiment({
      exposureQueryId: "exposure_user",
      goalMetrics: ["m_joinable"],
      metricOverrides: [],
      phases: [
        {
          dateStarted: new Date("2025-01-01T00:00:00.000Z"),
          dateEnded,
          variationWeights: [0.5, 0.5],
        },
      ] as ExperimentInterface["phases"],
    });

    const snapshotSettings = getSnapshotSettings({
      experiment,
      phaseIndex: 0,
      dimension: null,
      regressionAdjustmentEnabled: false,
      orgPriorSettings: undefined,
      settingsForSnapshotMetrics,
      metricMap,
      factTableMap,
      metricGroups: [],
      datasource,
      cutoff: new Date("2025-01-09T06:00:00.000Z"),
    });

    expect(snapshotSettings.endDate).toEqual(dateEnded);
    expect(snapshotSettings).not.toHaveProperty("endDateIsCutoff");
  });

  it("report settings drop unjoinable metrics and their slices", () => {
    const { datasource, factTableMap, metricMap, settingsForSnapshotMetrics } =
      makeJoinabilityFixture();
    const experimentAnalysisSettings = {
      exposureQueryId: "exposure_user",
      goalMetrics: ["m_joinable", "m_orphan"],
      secondaryMetrics: [],
      guardrailMetrics: [],
      metricOverrides: [],
    };
    // Report generation expands derived metrics from the unscrubbed report
    // settings before building the snapshot settings.
    expandDerivedMetricsInMap({
      metricMap,
      factTableMap,
      experiment: experimentAnalysisSettings,
      metricGroups: [],
    });

    const snapshotSettings = getReportSnapshotSettings({
      report: {
        experimentAnalysisSettings,
        experimentMetadata: {
          phases: [{ variationWeights: [0.5, 0.5] }],
          variations: [{ key: "0" }, { key: "1" }],
        },
      } as unknown as ExperimentSnapshotReportInterface,
      analysisSettings: makeAnalysisSettings(),
      phaseIndex: 0,
      orgPriorSettings: undefined,
      settingsForSnapshotMetrics,
      metricMap,
      factTableMap,
      metricGroups: [],
      datasource,
    });

    expectOnlyJoinableMetricsAnalyzed(snapshotSettings, metricMap);
  });

  it("report settings analyze cluster-level metrics at the cluster grain", () => {
    // Cluster experiment: randomize on region_id (the cluster), analyze the
    // nested user_id sub-unit. A metric on a user-grain fact table is analyzed
    // per sub-unit and rolled up; a metric on a region-only fact table can only
    // be reached at the cluster grain, so it joins on region_id directly.
    const datasource = makeDatasource({
      settings: {
        queries: {
          exposure: [
            {
              id: "exposure_region",
              name: "Regions",
              userIdType: "region_id",
              userIdTypes: ["region_id", "user_id"],
              query: "SELECT * FROM exposures",
              dimensions: [],
            },
          ],
        },
      } as unknown as DataSourceInterface["settings"],
    });
    const subUnitTable = factTableFactory.build({
      id: "ft_subunit",
      userIdTypes: ["user_id"],
    });
    const clusterTable = factTableFactory.build({
      id: "ft_cluster",
      userIdTypes: ["region_id"],
    });
    const factTableMap = new Map([
      [subUnitTable.id, subUnitTable],
      [clusterTable.id, clusterTable],
    ]) as FactTableMap;
    const subUnitMetric = factMetricFactory.build({
      id: "m_subunit",
      numerator: { factTableId: "ft_subunit" },
    });
    const clusterMetric = factMetricFactory.build({
      id: "m_cluster",
      numerator: { factTableId: "ft_cluster" },
    });
    const metricMap = new Map<string, ExperimentMetricInterface>([
      [subUnitMetric.id, subUnitMetric],
      [clusterMetric.id, clusterMetric],
    ]);
    const settingsForSnapshotMetrics = [subUnitMetric, clusterMetric].map(
      (metric) =>
        getMetricSnapshotSettings({
          metric,
          denominatorMetrics: [],
          experimentRegressionAdjustmentEnabled: false,
        }).metricSnapshotSettings,
    );

    const experimentAnalysisSettings = {
      exposureQueryId: "exposure_region",
      exposureQueryIdentifierType: "region_id",
      isClusterExperiment: true,
      clusterSubUnitIdentifier: "user_id",
      goalMetrics: ["m_subunit", "m_cluster"],
      secondaryMetrics: [],
      guardrailMetrics: [],
      metricOverrides: [],
    };

    const snapshotSettings = getReportSnapshotSettings({
      report: {
        experimentAnalysisSettings,
        experimentMetadata: {
          phases: [{ variationWeights: [0.5, 0.5] }],
          variations: [{ key: "0" }, { key: "1" }],
        },
      } as unknown as ExperimentSnapshotReportInterface,
      analysisSettings: makeAnalysisSettings(),
      phaseIndex: 0,
      orgPriorSettings: undefined,
      settingsForSnapshotMetrics,
      metricMap,
      factTableMap,
      metricGroups: [],
      datasource,
    });

    // Per-metric scrub: the sub-unit metric joins on user_id, the cluster-level
    // metric on region_id. Before this fix the blanket sub-unit scrub dropped
    // the region-only metric.
    expect(snapshotSettings.goalMetrics).toEqual(["m_subunit", "m_cluster"]);
    // Only the region-only metric is analyzed with the cluster as the unit.
    expect(snapshotSettings.clusterLevelMetricIds).toEqual(["m_cluster"]);
    expect(snapshotSettings.isClusterExperiment).toBe(true);
    expect(snapshotSettings.clusterSubUnitIdentifier).toBe("user_id");
  });

  it("refuses to build a cluster report snapshot when the assignment query drops the sub-unit identifier", () => {
    // The report editor can swap the assignment query while keeping the stored
    // clusterSubUnitIdentifier. Switching to a query that declares only the
    // cluster id (region_id) but not the sub-unit id (user_id) must be refused
    // before the snapshot is inserted; otherwise every refresh fails reading the
    // missing e.user_id column.
    const datasource = makeDatasource({
      settings: {
        queries: {
          exposure: [
            {
              id: "exposure_region",
              name: "Regions",
              userIdType: "region_id",
              userIdTypes: ["region_id"],
              query: "SELECT * FROM exposures",
              dimensions: [],
            },
          ],
        },
      } as unknown as DataSourceInterface["settings"],
    });
    const subUnitTable = factTableFactory.build({
      id: "ft_subunit",
      userIdTypes: ["user_id"],
    });
    const factTableMap = new Map([
      [subUnitTable.id, subUnitTable],
    ]) as FactTableMap;
    const subUnitMetric = factMetricFactory.build({
      id: "m_subunit",
      numerator: { factTableId: "ft_subunit" },
    });
    const metricMap = new Map<string, ExperimentMetricInterface>([
      [subUnitMetric.id, subUnitMetric],
    ]);
    const settingsForSnapshotMetrics = [subUnitMetric].map(
      (metric) =>
        getMetricSnapshotSettings({
          metric,
          denominatorMetrics: [],
          experimentRegressionAdjustmentEnabled: false,
        }).metricSnapshotSettings,
    );

    const experimentAnalysisSettings = {
      exposureQueryId: "exposure_region",
      exposureQueryIdentifierType: "region_id",
      isClusterExperiment: true,
      clusterSubUnitIdentifier: "user_id",
      goalMetrics: ["m_subunit"],
      secondaryMetrics: [],
      guardrailMetrics: [],
      metricOverrides: [],
    };

    expect(() =>
      getReportSnapshotSettings({
        report: {
          experimentAnalysisSettings,
          experimentMetadata: {
            phases: [{ variationWeights: [0.5, 0.5] }],
            variations: [{ key: "0" }, { key: "1" }],
          },
        } as unknown as ExperimentSnapshotReportInterface,
        analysisSettings: makeAnalysisSettings(),
        phaseIndex: 0,
        orgPriorSettings: undefined,
        settingsForSnapshotMetrics,
        metricMap,
        factTableMap,
        metricGroups: [],
        datasource,
      }),
    ).toThrow(/subunit identifier type "user_id"/);
  });

  it("expands legacy report metric groups consistently", () => {
    const metricGroups = [
      { id: "mg_goal", metrics: ["m_goal_a", "m_goal_b"] },
      { id: "mg_secondary", metrics: ["m_secondary"] },
      { id: "mg_guardrail", metrics: ["m_guardrail_a", "m_guardrail_b"] },
    ].map(
      ({ id, metrics }): MetricGroupInterface => ({
        id,
        organization: "org_123",
        dateCreated: new Date(),
        dateUpdated: new Date(),
        owner: "",
        name: id,
        description: "",
        tags: [],
        projects: [],
        metrics,
        datasource: "ds_123",
        archived: false,
      }),
    );
    const metrics = metricGroups
      .flatMap((group) => group.metrics)
      .map((id) => factMetricFactory.build({ id }));
    const metricMap = new Map<string, ExperimentMetricInterface>(
      metrics.map((metric) => [metric.id, metric]),
    );
    const args: LegacyExperimentReportArgs = {
      trackingKey: "experiment",
      datasource: "ds_123",
      exposureQueryId: "exposure",
      startDate: new Date(),
      variations: [
        { id: "0", index: 0, name: "Control", weight: 0.5 },
        { id: "1", index: 1, name: "Treatment", weight: 0.5 },
      ],
      goalMetrics: ["mg_goal"],
      secondaryMetrics: ["mg_secondary"],
      guardrailMetrics: ["mg_guardrail"],
      decisionFrameworkSettings: {},
    };

    const { snapshotSettings, analysisSettings } =
      getSnapshotSettingsFromReportArgs(
        args,
        metricMap,
        undefined,
        undefined,
        metricGroups,
      );

    expect(snapshotSettings.metricSettings.map((metric) => metric.id)).toEqual([
      "m_goal_a",
      "m_goal_b",
      "m_secondary",
      "m_guardrail_a",
      "m_guardrail_b",
    ]);
    expect(snapshotSettings.goalMetrics).toEqual(["m_goal_a", "m_goal_b"]);
    expect(snapshotSettings.secondaryMetrics).toEqual(["m_secondary"]);
    expect(snapshotSettings.guardrailMetrics).toEqual([
      "m_guardrail_a",
      "m_guardrail_b",
    ]);
    expect(analysisSettings.numGoalMetrics).toBe(2);
    expect(analysisSettings.numGuardrailMetrics).toBe(2);
  });

  it("never enables cluster analysis for legacy reports, even for a cluster experiment", () => {
    const metric = factMetricFactory.build({ id: "m_goal" });
    const metricMap = new Map<string, ExperimentMetricInterface>([
      [metric.id, metric],
    ]);
    const args: LegacyExperimentReportArgs = {
      trackingKey: "experiment",
      datasource: "ds_123",
      exposureQueryId: "exposure",
      exposureQueryIdentifierType: "region_id",
      startDate: new Date(),
      variations: [
        { id: "0", index: 0, name: "Control", weight: 0.5 },
        { id: "1", index: 1, name: "Treatment", weight: 0.5 },
      ],
      goalMetrics: ["m_goal"],
      secondaryMetrics: [],
      guardrailMetrics: [],
      decisionFrameworkSettings: {},
    };

    // Even if the live experiment is cluster-randomized, legacy reports must
    // not enable cluster analysis (they can't compute clusterLevelMetricIds).
    const clusterExperiment = makeExperiment({
      isClusterExperiment: true,
      clusterSubUnitIdentifier: "user_id",
    });

    const { snapshotSettings } = getSnapshotSettingsFromReportArgs(
      args,
      metricMap,
      undefined,
      clusterExperiment,
    );

    expect(snapshotSettings.isClusterExperiment).toBe(false);
    expect(snapshotSettings.clusterSubUnitIdentifier).toBeUndefined();
    expect(snapshotSettings.clusterLevelMetricIds).toBeUndefined();
  });

  it("forces regression adjustment off for a switchback experiment snapshot", () => {
    const { datasource, factTableMap, metricMap, settingsForSnapshotMetrics } =
      makeJoinabilityFixture();
    const experiment = makeExperiment({
      exposureQueryId: "exposure_user",
      goalMetrics: ["m_joinable"],
      metricOverrides: [],
      isSwitchback: true,
      switchbackScheduleValue: 24,
      switchbackScheduleUnit: "hours",
      switchbackBurnInValue: 1,
      switchbackBurnInUnit: "hours",
      switchbackBurnOutValue: 1,
      switchbackBurnOutUnit: "hours",
    });

    const snapshotSettings = getSnapshotSettings({
      experiment,
      phaseIndex: 0,
      dimension: null,
      // CUPED requested at the org/experiment level, but a switchback never
      // uses it, so the snapshot must not enable it for the SQL/cache plan.
      regressionAdjustmentEnabled: true,
      orgPriorSettings: undefined,
      settingsForSnapshotMetrics,
      metricMap,
      factTableMap,
      metricGroups: [],
      datasource,
    });

    expect(snapshotSettings.switchbackSettings).toBeDefined();
    expect(snapshotSettings.regressionAdjustmentEnabled).toBe(false);
  });

  it("scrubs a switchback-ineligible metric from a user switchback snapshot", () => {
    const { datasource, factTableMap, metricMap, settingsForSnapshotMetrics } =
      makeJoinabilityFixture();
    // A quantile fact metric joins fine (so isJoinableMetric keeps it) but the
    // switchback estimator can't analyze it. Without the switchback eligibility
    // check it would be sent to the stats engine as a switchback statistic and
    // surface a per-metric error instead of being dropped.
    const quantileMetric = factMetricFactory.build({
      id: "m_quantile",
      numerator: { factTableId: "ft_joinable", column: "value" },
      metricType: "quantile",
      quantileSettings: { quantile: 0.9, type: "unit", ignoreZeros: false },
    });
    metricMap.set(quantileMetric.id, quantileMetric);

    const experiment = makeExperiment({
      exposureQueryId: "exposure_user",
      goalMetrics: ["m_joinable", "m_quantile"],
      metricOverrides: [],
      isSwitchback: true,
      switchbackScheduleValue: 24,
      switchbackScheduleUnit: "hours",
      switchbackBurnInValue: 1,
      switchbackBurnInUnit: "hours",
      switchbackBurnOutValue: 1,
      switchbackBurnOutUnit: "hours",
    });

    const snapshotSettings = getSnapshotSettings({
      experiment,
      phaseIndex: 0,
      dimension: null,
      regressionAdjustmentEnabled: false,
      orgPriorSettings: undefined,
      settingsForSnapshotMetrics,
      metricMap,
      factTableMap,
      metricGroups: [],
      datasource,
    });

    expect(snapshotSettings.switchbackSettings).toBeDefined();
    expect(snapshotSettings.goalMetrics).toEqual(["m_joinable"]);
    expect(snapshotSettings.metricSettings.map((m) => m.id)).not.toContain(
      "m_quantile",
    );
  });

  it("keeps the same metric for a non-switchback snapshot", () => {
    const { datasource, factTableMap, metricMap, settingsForSnapshotMetrics } =
      makeJoinabilityFixture();
    const quantileMetric = factMetricFactory.build({
      id: "m_quantile",
      numerator: { factTableId: "ft_joinable", column: "value" },
      metricType: "quantile",
      quantileSettings: { quantile: 0.9, type: "unit", ignoreZeros: false },
    });
    metricMap.set(quantileMetric.id, quantileMetric);

    const experiment = makeExperiment({
      exposureQueryId: "exposure_user",
      goalMetrics: ["m_joinable", "m_quantile"],
      metricOverrides: [],
    });

    const snapshotSettings = getSnapshotSettings({
      experiment,
      phaseIndex: 0,
      dimension: null,
      regressionAdjustmentEnabled: false,
      orgPriorSettings: undefined,
      settingsForSnapshotMetrics,
      metricMap,
      factTableMap,
      metricGroups: [],
      datasource,
    });

    // The eligibility gate is switchback-specific: a non-switchback analysis
    // still supports quantile metrics, so it must not be scrubbed.
    expect(snapshotSettings.switchbackSettings).toBeUndefined();
    expect(snapshotSettings.goalMetrics).toEqual(["m_joinable", "m_quantile"]);
  });

  // Defense in depth: even if a bad switchback state is persisted (legacy data,
  // or a write path that forgets the check), the snapshot must fail loudly
  // rather than silently produce wrong results.
  it("refuses to plan a switchback snapshot with more than 2 variations", () => {
    const { datasource, factTableMap, metricMap, settingsForSnapshotMetrics } =
      makeJoinabilityFixture();
    const experiment = makeExperiment({
      exposureQueryId: "exposure_user",
      goalMetrics: ["m_joinable"],
      metricOverrides: [],
      isSwitchback: true,
      variations: [{ name: "Control" }, { name: "A" }, { name: "B" }],
      switchbackScheduleValue: 24,
      switchbackScheduleUnit: "hours",
      switchbackBurnInValue: 1,
      switchbackBurnInUnit: "hours",
      switchbackBurnOutValue: 1,
      switchbackBurnOutUnit: "hours",
    });

    expect(() =>
      getSnapshotSettings({
        experiment,
        phaseIndex: 0,
        dimension: null,
        regressionAdjustmentEnabled: false,
        orgPriorSettings: undefined,
        settingsForSnapshotMetrics,
        metricMap,
        factTableMap,
        metricGroups: [],
        datasource,
      }),
    ).toThrow(/exactly 2 variations/);
  });

  it("refuses to plan a switchback snapshot on a bandit experiment", () => {
    const { datasource, factTableMap, metricMap, settingsForSnapshotMetrics } =
      makeJoinabilityFixture();
    const experiment = makeExperiment({
      exposureQueryId: "exposure_user",
      goalMetrics: ["m_joinable"],
      metricOverrides: [],
      isSwitchback: true,
      type: "multi-armed-bandit",
      switchbackScheduleValue: 24,
      switchbackScheduleUnit: "hours",
      switchbackBurnInValue: 1,
      switchbackBurnInUnit: "hours",
      switchbackBurnOutValue: 1,
      switchbackBurnOutUnit: "hours",
    });

    expect(() =>
      getSnapshotSettings({
        experiment,
        phaseIndex: 0,
        dimension: null,
        regressionAdjustmentEnabled: false,
        orgPriorSettings: undefined,
        settingsForSnapshotMetrics,
        metricMap,
        factTableMap,
        metricGroups: [],
        datasource,
      }),
    ).toThrow(SWITCHBACK_COMBINATION_NOT_SUPPORTED_MESSAGE);
  });

  describe("switchback report settings", () => {
    const switchbackScheduleOverrides = {
      isSwitchback: true,
      switchbackScheduleValue: 24,
      switchbackScheduleUnit: "hours" as const,
      switchbackBurnInValue: 1,
      switchbackBurnInUnit: "hours" as const,
      switchbackBurnOutValue: 1,
      switchbackBurnOutUnit: "hours" as const,
    };

    function makeUserSwitchbackFixture() {
      const datasource = makeDatasource({
        settings: {
          queries: {
            exposure: [
              {
                id: "exposure_user",
                name: "Users",
                userIdType: "user_id",
                query: "SELECT * FROM exposures",
                dimensions: [],
              },
            ],
          },
        } as unknown as DataSourceInterface["settings"],
      });
      const factTable = factTableFactory.build({
        id: "ft_user",
        userIdTypes: ["user_id"],
      });
      const factTableMap = new Map([[factTable.id, factTable]]) as FactTableMap;
      const metric = factMetricFactory.build({
        id: "m_goal",
        numerator: { factTableId: "ft_user" },
      });
      const metricMap = new Map<string, ExperimentMetricInterface>([
        [metric.id, metric],
      ]);
      const settingsForSnapshotMetrics = [
        getMetricSnapshotSettings({
          metric,
          denominatorMetrics: [],
          experimentRegressionAdjustmentEnabled: false,
        }).metricSnapshotSettings,
      ];
      return {
        datasource,
        factTableMap,
        metricMap,
        settingsForSnapshotMetrics,
      };
    }

    function buildUserSwitchbackReportSettings({
      experiment,
      dimensions = [],
    }: {
      experiment?: ExperimentInterface | null;
      dimensions?: string[];
    }) {
      const {
        datasource,
        factTableMap,
        metricMap,
        settingsForSnapshotMetrics,
      } = makeUserSwitchbackFixture();
      return getReportSnapshotSettings({
        report: {
          experimentAnalysisSettings: {
            exposureQueryId: "exposure_user",
            goalMetrics: ["m_goal"],
            secondaryMetrics: [],
            guardrailMetrics: [],
            metricOverrides: [],
          },
          experimentMetadata: {
            phases: [{ variationWeights: [0.5, 0.5] }],
            variations: [{ key: "0" }, { key: "1" }],
          },
        } as unknown as ExperimentSnapshotReportInterface,
        analysisSettings: makeAnalysisSettings({ dimensions }),
        phaseIndex: 0,
        orgPriorSettings: undefined,
        settingsForSnapshotMetrics,
        metricMap,
        factTableMap,
        metricGroups: [],
        datasource,
        experiment,
      });
    }

    it("carries user-level switchback settings so period SQL runs", () => {
      const snapshotSettings = buildUserSwitchbackReportSettings({
        experiment: makeExperiment(switchbackScheduleOverrides),
      });
      expect(snapshotSettings.switchbackSettings).toEqual({
        periodHours: 24,
        burnInHours: 1,
        burnOutHours: 1,
        randomizationUnit: "user",
      });
    });

    it("refuses an activation metric on a switchback report", () => {
      const {
        datasource,
        factTableMap,
        metricMap,
        settingsForSnapshotMetrics,
      } = makeUserSwitchbackFixture();
      expect(() =>
        getReportSnapshotSettings({
          report: {
            experimentAnalysisSettings: {
              exposureQueryId: "exposure_user",
              goalMetrics: ["m_goal"],
              secondaryMetrics: [],
              guardrailMetrics: [],
              metricOverrides: [],
              activationMetric: "m_activation",
            },
            experimentMetadata: {
              phases: [{ variationWeights: [0.5, 0.5] }],
              variations: [{ key: "0" }, { key: "1" }],
            },
          } as unknown as ExperimentSnapshotReportInterface,
          analysisSettings: makeAnalysisSettings(),
          phaseIndex: 0,
          orgPriorSettings: undefined,
          settingsForSnapshotMetrics,
          metricMap,
          factTableMap,
          metricGroups: [],
          datasource,
          experiment: makeExperiment(switchbackScheduleOverrides),
        }),
      ).toThrow(/Activation metrics aren't supported for switchback/);
    });

    it("scrubs a switchback-ineligible metric from a user switchback report", () => {
      const {
        datasource,
        factTableMap,
        metricMap,
        settingsForSnapshotMetrics,
      } = makeUserSwitchbackFixture();
      // Report metric lists are edited without re-running
      // assertValidSwitchbackExperimentConfig, so this joins fine but must be
      // dropped as the snapshot is built rather than queried as a switchback
      // statistic.
      const quantileMetric = factMetricFactory.build({
        id: "m_quantile",
        numerator: { factTableId: "ft_user", column: "value" },
        metricType: "quantile",
        quantileSettings: { quantile: 0.9, type: "unit", ignoreZeros: false },
      });
      metricMap.set(quantileMetric.id, quantileMetric);

      const snapshotSettings = getReportSnapshotSettings({
        report: {
          experimentAnalysisSettings: {
            exposureQueryId: "exposure_user",
            goalMetrics: ["m_goal", "m_quantile"],
            secondaryMetrics: [],
            guardrailMetrics: [],
            metricOverrides: [],
          },
          experimentMetadata: {
            phases: [{ variationWeights: [0.5, 0.5] }],
            variations: [{ key: "0" }, { key: "1" }],
          },
        } as unknown as ExperimentSnapshotReportInterface,
        analysisSettings: makeAnalysisSettings(),
        phaseIndex: 0,
        orgPriorSettings: undefined,
        settingsForSnapshotMetrics,
        metricMap,
        factTableMap,
        metricGroups: [],
        datasource,
        experiment: makeExperiment(switchbackScheduleOverrides),
      });

      expect(snapshotSettings.switchbackSettings).toBeDefined();
      expect(snapshotSettings.goalMetrics).toEqual(["m_goal"]);
    });

    it("forces regression adjustment off for a switchback report", () => {
      const {
        datasource,
        factTableMap,
        metricMap,
        settingsForSnapshotMetrics,
      } = makeUserSwitchbackFixture();
      const snapshotSettings = getReportSnapshotSettings({
        report: {
          experimentAnalysisSettings: {
            exposureQueryId: "exposure_user",
            goalMetrics: ["m_goal"],
            secondaryMetrics: [],
            guardrailMetrics: [],
            metricOverrides: [],
          },
          experimentMetadata: {
            phases: [{ variationWeights: [0.5, 0.5] }],
            variations: [{ key: "0" }, { key: "1" }],
          },
        } as unknown as ExperimentSnapshotReportInterface,
        // CUPED requested, but a switchback never uses it.
        analysisSettings: makeAnalysisSettings({ regressionAdjusted: true }),
        phaseIndex: 0,
        orgPriorSettings: undefined,
        settingsForSnapshotMetrics,
        metricMap,
        factTableMap,
        metricGroups: [],
        datasource,
        experiment: makeExperiment(switchbackScheduleOverrides),
      });
      expect(snapshotSettings.regressionAdjustmentEnabled).toBe(false);
    });

    it("leaves switchbackSettings off for a non-switchback experiment", () => {
      const snapshotSettings = buildUserSwitchbackReportSettings({
        experiment: makeExperiment(),
      });
      expect(snapshotSettings.switchbackSettings).toBeUndefined();
    });

    it("allows a unit-level dimension breakdown on a user switchback", () => {
      const snapshotSettings = buildUserSwitchbackReportSettings({
        experiment: makeExperiment(switchbackScheduleOverrides),
        dimensions: ["exp:country"],
      });
      expect(snapshotSettings.switchbackSettings?.randomizationUnit).toBe(
        "user",
      );
    });

    it("rejects a non-unit dimension breakdown on a switchback", () => {
      expect(() =>
        buildUserSwitchbackReportSettings({
          experiment: makeExperiment(switchbackScheduleOverrides),
          dimensions: ["pre:date"],
        }),
      ).toThrow(/unit-level dimension breakdowns/);
    });

    it("marks a cluster switchback as cluster-randomized", () => {
      const datasource = makeDatasource({
        settings: {
          queries: {
            exposure: [
              {
                id: "exposure_region",
                name: "Regions",
                userIdType: "region_id",
                userIdTypes: ["region_id", "user_id"],
                query: "SELECT * FROM exposures",
                dimensions: [],
              },
            ],
          },
        } as unknown as DataSourceInterface["settings"],
      });
      const factTable = factTableFactory.build({
        id: "ft_subunit",
        userIdTypes: ["user_id"],
      });
      const factTableMap = new Map([[factTable.id, factTable]]) as FactTableMap;
      const metric = factMetricFactory.build({
        id: "m_goal",
        numerator: { factTableId: "ft_subunit" },
      });
      const metricMap = new Map<string, ExperimentMetricInterface>([
        [metric.id, metric],
      ]);
      const settingsForSnapshotMetrics = [
        getMetricSnapshotSettings({
          metric,
          denominatorMetrics: [],
          experimentRegressionAdjustmentEnabled: false,
        }).metricSnapshotSettings,
      ];

      const snapshotSettings = getReportSnapshotSettings({
        report: {
          experimentAnalysisSettings: {
            exposureQueryId: "exposure_region",
            exposureQueryIdentifierType: "region_id",
            isClusterExperiment: true,
            clusterSubUnitIdentifier: "user_id",
            goalMetrics: ["m_goal"],
            secondaryMetrics: [],
            guardrailMetrics: [],
            metricOverrides: [],
          },
          experimentMetadata: {
            phases: [{ variationWeights: [0.5, 0.5] }],
            variations: [{ key: "0" }, { key: "1" }],
          },
        } as unknown as ExperimentSnapshotReportInterface,
        analysisSettings: makeAnalysisSettings(),
        phaseIndex: 0,
        orgPriorSettings: undefined,
        settingsForSnapshotMetrics,
        metricMap,
        factTableMap,
        metricGroups: [],
        datasource,
        experiment: makeExperiment(switchbackScheduleOverrides),
      });

      expect(snapshotSettings.switchbackSettings?.randomizationUnit).toBe(
        "cluster",
      );
    });

    it("refuses any dimension breakdown on a cluster switchback", () => {
      const datasource = makeDatasource({
        settings: {
          queries: {
            exposure: [
              {
                id: "exposure_region",
                name: "Regions",
                userIdType: "region_id",
                userIdTypes: ["region_id", "user_id"],
                query: "SELECT * FROM exposures",
                dimensions: [],
              },
            ],
          },
        } as unknown as DataSourceInterface["settings"],
      });
      const factTable = factTableFactory.build({
        id: "ft_subunit",
        userIdTypes: ["user_id"],
      });
      const factTableMap = new Map([[factTable.id, factTable]]) as FactTableMap;
      const metric = factMetricFactory.build({
        id: "m_goal",
        numerator: { factTableId: "ft_subunit" },
      });
      const metricMap = new Map<string, ExperimentMetricInterface>([
        [metric.id, metric],
      ]);
      const settingsForSnapshotMetrics = [
        getMetricSnapshotSettings({
          metric,
          denominatorMetrics: [],
          experimentRegressionAdjustmentEnabled: false,
        }).metricSnapshotSettings,
      ];

      expect(() =>
        getReportSnapshotSettings({
          report: {
            experimentAnalysisSettings: {
              exposureQueryId: "exposure_region",
              exposureQueryIdentifierType: "region_id",
              isClusterExperiment: true,
              clusterSubUnitIdentifier: "user_id",
              goalMetrics: ["m_goal"],
              secondaryMetrics: [],
              guardrailMetrics: [],
              metricOverrides: [],
            },
            experimentMetadata: {
              phases: [{ variationWeights: [0.5, 0.5] }],
              variations: [{ key: "0" }, { key: "1" }],
            },
          } as unknown as ExperimentSnapshotReportInterface,
          analysisSettings: makeAnalysisSettings({
            dimensions: ["exp:country"],
          }),
          phaseIndex: 0,
          orgPriorSettings: undefined,
          settingsForSnapshotMetrics,
          metricMap,
          factTableMap,
          metricGroups: [],
          datasource,
          experiment: makeExperiment(switchbackScheduleOverrides),
        }),
      ).toThrow(/don't support dimension breakdowns yet/);
    });

    it("refuses to build legacy report settings for a switchback experiment", () => {
      // Reports are disabled for switchbacks, including the legacy type.
      const metric = factMetricFactory.build({ id: "m_goal" });
      const metricMap = new Map<string, ExperimentMetricInterface>([
        [metric.id, metric],
      ]);
      const args: LegacyExperimentReportArgs = {
        trackingKey: "experiment",
        datasource: "ds_123",
        exposureQueryId: "exposure",
        startDate: new Date(),
        variations: [
          { id: "0", index: 0, name: "Control", weight: 0.5 },
          { id: "1", index: 1, name: "Treatment", weight: 0.5 },
        ],
        goalMetrics: ["m_goal"],
        secondaryMetrics: [],
        guardrailMetrics: [],
        decisionFrameworkSettings: {},
      };

      expect(() =>
        getSnapshotSettingsFromReportArgs(
          args,
          metricMap,
          undefined,
          makeExperiment(switchbackScheduleOverrides),
        ),
      ).toThrow(/Reports aren't supported for switchback experiments/);
    });

    it("still builds legacy report settings for a non-switchback experiment", () => {
      const metric = factMetricFactory.build({ id: "m_goal" });
      const metricMap = new Map<string, ExperimentMetricInterface>([
        [metric.id, metric],
      ]);
      const args: LegacyExperimentReportArgs = {
        trackingKey: "experiment",
        datasource: "ds_123",
        exposureQueryId: "exposure",
        startDate: new Date(),
        variations: [
          { id: "0", index: 0, name: "Control", weight: 0.5 },
          { id: "1", index: 1, name: "Treatment", weight: 0.5 },
        ],
        goalMetrics: ["m_goal"],
        secondaryMetrics: [],
        guardrailMetrics: [],
        decisionFrameworkSettings: {},
      };

      const { snapshotSettings } = getSnapshotSettingsFromReportArgs(
        args,
        metricMap,
        undefined,
        makeExperiment(),
      );

      expect(snapshotSettings.switchbackSettings).toBeUndefined();
    });

    // The production callers (report refresh, notebook export) can't pass the
    // experiment into getSnapshotSettingsFromReportArgs — legacy args don't
    // record isSwitchback and feeding the live experiment would change metric
    // expansion — so they resolve it here. Tracking keys are not unique, so
    // only the report's experiment, or the same data source and assignment
    // query, can make a legacy report fail.
    const legacyReport = (experimentId?: string) => ({
      experimentId,
      args: {
        trackingKey: "my-key",
        datasource: "ds_123",
        exposureQueryId: "exposure",
      },
    });
    const switchbackForReport = (
      overrides: { datasource?: string; exposureQueryId?: string } = {},
    ) =>
      makeExperiment({
        ...switchbackScheduleOverrides,
        datasource: "ds_123",
        exposureQueryId: "exposure",
        ...overrides,
      });

    it("refuses a legacy report whose experiment resolves to a switchback", async () => {
      jest
        .mocked(getExperimentsByTrackingKeys)
        .mockResolvedValue([switchbackForReport()]);

      await expect(
        assertLegacyReportExperimentNotSwitchback(
          makeContext(),
          legacyReport(),
        ),
      ).rejects.toThrow(/Reports aren't supported for switchback experiments/);
    });

    it("allows a legacy report whose experiment is not a switchback", async () => {
      jest.mocked(getExperimentsByTrackingKeys).mockResolvedValue([
        makeExperiment({
          datasource: "ds_123",
          exposureQueryId: "exposure",
        }),
      ]);

      await expect(
        assertLegacyReportExperimentNotSwitchback(
          makeContext(),
          legacyReport(),
        ),
      ).resolves.toBeUndefined();
    });

    it("allows a legacy report with no matching experiment", async () => {
      jest.mocked(getExperimentsByTrackingKeys).mockResolvedValue([]);

      await expect(
        assertLegacyReportExperimentNotSwitchback(
          makeContext(),
          legacyReport(),
        ),
      ).resolves.toBeUndefined();
    });

    it("allows a legacy report when a switchback shares only the tracking key", async () => {
      jest
        .mocked(getExperimentsByTrackingKeys)
        .mockResolvedValue([
          switchbackForReport({ datasource: "ds_other" }),
          switchbackForReport({ exposureQueryId: "other_query" }),
        ]);

      await expect(
        assertLegacyReportExperimentNotSwitchback(
          makeContext(),
          legacyReport(),
        ),
      ).resolves.toBeUndefined();
    });

    it("refuses a legacy report linked to a switchback experiment", async () => {
      jest
        .mocked(getExperimentById)
        .mockResolvedValue(switchbackForReport({ datasource: "ds_other" }));

      await expect(
        assertLegacyReportExperimentNotSwitchback(
          makeContext(),
          legacyReport("exp_123"),
        ),
      ).rejects.toThrow(/Reports aren't supported for switchback experiments/);
      expect(getExperimentsByTrackingKeys).not.toHaveBeenCalled();
    });

    it("allows a legacy report linked to a non-switchback with the same key", async () => {
      jest.mocked(getExperimentById).mockResolvedValue(
        makeExperiment({
          id: "exp_123",
          datasource: "ds_other",
          exposureQueryId: "other_query",
        }),
      );
      jest
        .mocked(getExperimentsByTrackingKeys)
        .mockResolvedValue([switchbackForReport()]);

      await expect(
        assertLegacyReportExperimentNotSwitchback(
          makeContext(),
          legacyReport("exp_123"),
        ),
      ).resolves.toBeUndefined();
    });
  });

  it("rejects a snapshot for an experiment with no metrics without persisting a record", async () => {
    await expect(
      startExperimentResultsUpdate({
        context: makeContext(),
        experiment: makeExperiment({
          goalMetrics: [],
          secondaryMetrics: [],
          guardrailMetrics: [],
        }),
        datasource: makeDatasource(),
        dimension: undefined,
        phase: 0,
        useCache: false,
      }),
    ).rejects.toThrow(BadRequestError);

    expect(createExperimentSnapshotModelMock).not.toHaveBeenCalled();
  });

  it("rejects a snapshot when none of the selected metrics can be resolved", async () => {
    await expect(
      startExperimentResultsUpdate({
        context: makeContext(),
        experiment: makeExperiment({
          goalMetrics: ["fact__deleted"],
          metricOverrides: [],
        }),
        datasource: makeDatasource(),
        dimension: undefined,
        phase: 0,
        useCache: false,
      }),
    ).rejects.toThrow(BadRequestError);

    expect(getMetricMapMock).toHaveBeenCalled();
    expect(createExperimentSnapshotModelMock).not.toHaveBeenCalled();
  });

  it("refuses to refresh a report for a switchback experiment", async () => {
    jest.mocked(getExperimentById).mockResolvedValueOnce(
      makeExperiment({
        isSwitchback: true,
      }),
    );

    await expect(
      createReportSnapshot({
        report: {
          id: "rep_123",
          experimentId: "exp_123",
          experimentAnalysisSettings: {
            datasource: "ds_123",
            exposureQueryId: "exposure_legacy",
            trackingKey: "exp_123",
            goalMetrics: [],
            secondaryMetrics: [],
            guardrailMetrics: [],
            metricOverrides: [],
          },
          experimentMetadata: {
            phases: [{ variationWeights: [0.5, 0.5] }],
            variations: [
              { key: "0", name: "Control" },
              { key: "1", name: "Treatment" },
            ],
          },
        } as unknown as ExperimentSnapshotReportInterface,
        previousSnapshot: {
          phase: 0,
          settings: { datasourceId: "ds_123" },
        } as unknown as ExperimentSnapshotInterface,
        context: makeContext(),
        metricMap: new Map<string, ExperimentMetricInterface>(),
        factTableMap: new Map() as FactTableMap,
      }),
    ).rejects.toThrow("Reports aren't supported for switchback experiments.");

    expect(createExperimentSnapshotModelMock).not.toHaveBeenCalled();
  });

  it("rejects a report snapshot whose query no longer declares its identifier without persisting a record", async () => {
    getDataSourceByIdMock.mockResolvedValue(
      makeDatasource({
        settings: {
          queries: {
            exposure: [
              {
                id: "exposure_legacy",
                name: "Legacy",
                userIdType: "anonymous_id",
                userIdTypes: ["user_id"],
                query: "",
                dimensions: [],
              },
            ],
          },
        },
      }),
    );

    await expect(
      createReportSnapshot({
        report: {
          id: "rep_123",
          experimentAnalysisSettings: {
            datasource: "ds_123",
            exposureQueryId: "exposure_legacy",
            trackingKey: "exp_123",
            goalMetrics: [],
            secondaryMetrics: [],
            guardrailMetrics: [],
            metricOverrides: [],
          },
          experimentMetadata: {
            phases: [{ variationWeights: [0.5, 0.5] }],
            variations: [
              { key: "0", name: "Control" },
              { key: "1", name: "Treatment" },
            ],
          },
        } as unknown as ExperimentSnapshotReportInterface,
        previousSnapshot: {
          phase: 0,
          settings: { datasourceId: "ds_123" },
        } as unknown as ExperimentSnapshotInterface,
        context: makeContext(),
        metricMap: new Map<string, ExperimentMetricInterface>(),
        factTableMap: new Map() as FactTableMap,
      }),
    ).rejects.toThrow(
      'Assignment query "Legacy" no longer declares the "anonymous_id" identifier type',
    );

    expect(createExperimentSnapshotModelMock).not.toHaveBeenCalled();
  });

  it("surfaces pipeline validation errors as incremental fallback reasons", async () => {
    getDataSourceByIdMock.mockResolvedValue(
      makeDatasource({
        settings: {
          queries: {},
          pipelineSettings: {
            allowWriting: true,
            mode: "incremental",
          },
        },
      }),
    );
    assertIncrementalRefreshPrerequisitesMock.mockRejectedValue(
      new Error("metric not compatible"),
    );

    const context = makeContext();
    wireIncrementalRefreshState(context, {
      phaseDoc: { unitsTableFullName: "db.schema.units_exp_123" },
    });

    const { main: plan } = await planResultsUpdate({
      experiment: makeExperiment(),
      context,
      type: "standard",
      triggeredBy: "manual-dashboard",
      phaseIndex: 0,
      useCache: true,
      defaultAnalysisSettings: makeAnalysisSettings(),
      additionalAnalysisSettings: [],
      settingsForSnapshotMetrics: [],
      metricMap: new Map<string, ExperimentMetricInterface>(),
      factTableMap: new Map() as FactTableMap,
    });

    expect(assertIncrementalRefreshPrerequisitesMock).toHaveBeenCalled();
    expect(plan.snapshot.runnerKind).toBe("results");
    expect(plan.incrementalFallbackReason).toBe("metric not compatible");
  });

  it("preserves the computed full refresh when using the incremental runner on a first run", async () => {
    getDataSourceByIdMock.mockResolvedValue(
      makeDatasource({
        settings: {
          queries: {},
          pipelineSettings: {
            allowWriting: true,
            mode: "incremental",
          },
        },
      }),
    );
    assertIncrementalRefreshPrerequisitesMock.mockResolvedValue(
      undefined as never,
    );

    const context = makeContext();
    // First run: no prior incremental state, so the warehouse units table
    // does not exist yet and a full refresh is required.
    wireIncrementalRefreshState(context, { phaseDoc: null });

    const { main: plan } = await planResultsUpdate({
      experiment: makeExperiment(),
      context,
      type: "standard",
      triggeredBy: "manual-dashboard",
      phaseIndex: 0,
      useCache: true,
      defaultAnalysisSettings: makeAnalysisSettings(),
      additionalAnalysisSettings: [],
      settingsForSnapshotMetrics: [],
      metricMap: new Map<string, ExperimentMetricInterface>(),
      factTableMap: new Map() as FactTableMap,
    });

    expect(plan.snapshot.runnerKind).toBe("incremental-full");
    // The incremental runner must not discard the computed full refresh, or it
    // would attempt an incremental update against a non-existent units table.
    expect(plan.fullRefresh).toBe(true);
    expect(plan.fullRefreshReason).toBe(
      "No prior Incremental Pipeline state for this experiment.",
    );
    expect(assertIncrementalRefreshPrerequisitesMock).toHaveBeenCalledWith(
      expect.objectContaining({ analysisType: "main-fullRefresh" }),
    );
  });

  it("claims a pre-phase document for the phase whose settings hash it matches, even when a newer phase exists", async () => {
    const datasource = makeIncrementalDatasource();
    wireIncrementalIntegration(datasource);
    assertIncrementalRefreshPrerequisitesMock.mockResolvedValue(
      undefined as never,
    );

    const experiment = makeTwoPhaseExperiment();
    const phaseZeroHash = settingsHashForPhase({
      experiment,
      datasource,
      phaseIndex: 0,
    });
    // The hash covers the phase start date, so a document can only be claimed by
    // one of these two phases. Equal hashes would make both tests vacuous.
    expect(phaseZeroHash).not.toEqual(
      settingsHashForPhase({ experiment, datasource, phaseIndex: 1 }),
    );

    const context = makeContext();
    wireIncrementalRefreshState(context, {
      legacyDoc: {
        unitsTableFullName: "db.schema.units_exp_123",
        experimentSettingsHash: phaseZeroHash,
      },
    });

    const { main: plan } = await planResultsUpdate({
      experiment,
      context,
      type: "standard",
      triggeredBy: "manual-dashboard",
      phaseIndex: 0,
      useCache: true,
      defaultAnalysisSettings: makeAnalysisSettings(),
      additionalAnalysisSettings: [],
      settingsForSnapshotMetrics: [],
      metricMap: new Map<string, ExperimentMetricInterface>(),
      factTableMap: new Map() as FactTableMap,
    });

    expect(
      context.models.incrementalRefresh.getLegacyByExperimentIdWithoutPhase,
    ).toHaveBeenCalledWith("exp_123");
    expect(plan.snapshot.runnerKind).toBe("incremental-update");
    expect(plan.fullRefresh).toBe(false);
    expect(plan.fullRefreshReason).toBeNull();
  });

  it("refuses a pre-phase document whose settings hash belongs to a different phase", async () => {
    const datasource = makeIncrementalDatasource();
    wireIncrementalIntegration(datasource);
    assertIncrementalRefreshPrerequisitesMock.mockResolvedValue(
      undefined as never,
    );

    const experiment = makeTwoPhaseExperiment();
    const phaseZeroHash = settingsHashForPhase({
      experiment,
      datasource,
      phaseIndex: 0,
    });
    expect(phaseZeroHash).not.toEqual(
      settingsHashForPhase({ experiment, datasource, phaseIndex: 1 }),
    );

    const context = makeContext();
    wireIncrementalRefreshState(context, {
      legacyDoc: {
        unitsTableFullName: "db.schema.units_exp_123",
        experimentSettingsHash: phaseZeroHash,
      },
    });

    const { main: plan } = await planResultsUpdate({
      experiment,
      context,
      type: "standard",
      triggeredBy: "manual-dashboard",
      phaseIndex: 1,
      useCache: true,
      defaultAnalysisSettings: makeAnalysisSettings(),
      additionalAnalysisSettings: [],
      settingsForSnapshotMetrics: [],
      metricMap: new Map<string, ExperimentMetricInterface>(),
      factTableMap: new Map() as FactTableMap,
    });

    expect(
      context.models.incrementalRefresh.getLegacyByExperimentIdWithoutPhase,
    ).toHaveBeenCalledWith("exp_123");
    expect(plan.snapshot.runnerKind).toBe("incremental-full");
    expect(plan.fullRefresh).toBe(true);
    expect(plan.fullRefreshReason).toBe(
      "No prior Incremental Pipeline state for this experiment.",
    );
  });

  it("keeps the incremental runner when only metric settings drift", async () => {
    orgHasPremiumFeatureMock.mockReturnValue(true);
    assertIncrementalRefreshPrerequisitesMock.mockImplementation(
      jest.requireActual<
        typeof import("back-end/src/enterprise/services/data-pipeline")
      >("back-end/src/enterprise/services/data-pipeline")
        .assertIncrementalRefreshPrerequisites,
    );

    const datasource = makeIncrementalDatasource();
    wireIncrementalIntegration(datasource);

    const factTable = factTableFactory.build({ id: "ft_a" });
    const factTableMap = new Map([[factTable.id, factTable]]) as FactTableMap;
    const metric = factMetricFactory.build({
      id: "m1",
      numerator: { factTableId: "ft_a", column: "amount" },
      windowSettings: {
        type: "conversion",
        windowValue: 14,
        windowUnit: "days",
        delayValue: 0,
        delayUnit: "hours",
      },
    });
    const metricMap = new Map<string, ExperimentMetricInterface>([
      [metric.id, metric],
    ]);
    const { metricSnapshotSettings } = getMetricSnapshotSettings({
      metric,
      denominatorMetrics: [],
      experimentRegressionAdjustmentEnabled: false,
    });
    const settingsForSnapshotMetrics: MetricSnapshotSettings[] = [
      metricSnapshotSettings,
    ];
    const experiment = makeExperiment({
      goalMetrics: ["m1"],
      metricOverrides: [],
    });

    const persistedMetricSources = [
      {
        groupId: "grp_a",
        factTableId: "ft_a",
        tableFullName: "db.schema.cache_a",
        maxTimestamp: null,
        metrics: [{ id: "m1", settingsHash: "placeholder" }],
      },
    ];
    const incrementalRefreshModel = {
      unitsTableFullName: "db.schema.units_exp_123",
      metricSources: persistedMetricSources,
    };

    const snapshotSettings = getSnapshotSettings({
      experiment,
      phaseIndex: 0,
      dimension: null,
      regressionAdjustmentEnabled: false,
      orgPriorSettings: undefined,
      settingsForSnapshotMetrics,
      metricMap,
      factTableMap,
      metricGroups: [],
      datasource,
    });

    const metricForSnapshot = snapshotSettings.metricSettings.find(
      (m) => m.id === "m1",
    )!;
    const currentMetricHash = getMetricSettingsHashForIncrementalRefresh({
      factMetric: metric,
      factTableMap,
      metricSettings: metricForSnapshot,
    });
    const staleMetricHash = getMetricSettingsHashForIncrementalRefresh({
      factMetric: metric,
      factTableMap,
      metricSettings: {
        ...metricForSnapshot,
        computedSettings: {
          ...metricForSnapshot.computedSettings!,
          windowSettings: {
            ...metricForSnapshot.computedSettings!.windowSettings,
            windowValue: 7,
          },
        },
      } as MetricForSnapshot,
    });
    expect(staleMetricHash).not.toEqual(currentMetricHash);

    const experimentSettingsHash =
      getExperimentSettingsHashForIncrementalRefresh(
        snapshotSettings,
        datasource.settings.queries?.exposure ?? [],
      );

    const context = makeContext();
    wireIncrementalRefreshState(context, {
      phaseDoc: {
        ...incrementalRefreshModel,
        experimentSettingsHash,
        metricSources: [
          {
            ...persistedMetricSources[0],
            metrics: [{ id: "m1", settingsHash: staleMetricHash }],
          },
        ],
      },
    });

    const { main: plan } = await planResultsUpdate({
      experiment,
      context,
      type: "standard",
      triggeredBy: "manual-dashboard",
      phaseIndex: 0,
      useCache: true,
      defaultAnalysisSettings: makeAnalysisSettings(),
      additionalAnalysisSettings: [],
      settingsForSnapshotMetrics,
      metricMap,
      factTableMap,
    });

    expect(assertIncrementalRefreshPrerequisitesMock).toHaveBeenCalledWith(
      expect.objectContaining({ analysisType: "main-update" }),
    );
    expect(plan.snapshot.runnerKind).toBe("incremental-update");
    expect(plan.fullRefresh).toBe(false);
    expect(plan.incrementalFallbackReason).toBeNull();

    const plannedMetric = plan.snapshot.settings.metricSettings.find(
      (m) => m.id === "m1",
    )!;
    const plannedCurrentHash = getMetricSettingsHashForIncrementalRefresh({
      factMetric: metric,
      factTableMap,
      metricSettings: plannedMetric,
    });
    expect(plannedCurrentHash).toEqual(currentMetricHash);
    expect(
      getFactTablesNeedingRebuild({
        restateOnAddedMetric: true,
        existingMetricSources: [
          {
            ...persistedMetricSources[0],
            metrics: [{ id: "m1", settingsHash: staleMetricHash }],
          },
        ],
        desiredFanOut: planMetricFanOut([metric]),
        currentMetricSettingsHashes: new Map([["m1", plannedCurrentHash]]),
      }),
    ).toEqual(new Set(["ft_a"]));
  });

  it("does not promote to full refresh when stale config is detected outside the scheduled job", async () => {
    getDataSourceByIdMock.mockResolvedValue(
      makeDatasource({
        settings: {
          queries: {},
          pipelineSettings: {
            allowWriting: true,
            mode: "incremental",
          },
        },
      }),
    );
    const staleConfigMessage =
      "The experiment configuration is outdated. Please run a Full Refresh.";
    assertIncrementalRefreshPrerequisitesMock.mockRejectedValue(
      new ExperimentIncrementalPipelineRequiresFullRefreshError(
        staleConfigMessage,
      ),
    );

    const context = makeContext();
    wireIncrementalRefreshState(context, {
      phaseDoc: {
        unitsTableFullName: "db.schema.units_exp_123",
        experimentSettingsHash: "stale_hash",
      },
    });

    const { main: plan } = await planResultsUpdate({
      experiment: makeExperiment(),
      context,
      type: "standard",
      triggeredBy: "manual-dashboard",
      phaseIndex: 0,
      useCache: true,
      defaultAnalysisSettings: makeAnalysisSettings(),
      additionalAnalysisSettings: [],
      settingsForSnapshotMetrics: [],
      metricMap: new Map<string, ExperimentMetricInterface>(),
      factTableMap: new Map() as FactTableMap,
    });

    expect(assertIncrementalRefreshPrerequisitesMock).toHaveBeenCalledTimes(1);
    expect(assertIncrementalRefreshPrerequisitesMock).toHaveBeenCalledWith(
      expect.objectContaining({ analysisType: "main-update" }),
    );
    expect(assertIncrementalRefreshPrerequisitesMock).not.toHaveBeenCalledWith(
      expect.objectContaining({ analysisType: "main-fullRefresh" }),
    );
    expect(plan.snapshot.runnerKind).toBe("results");
    expect(plan.incrementalFallbackReason).toBe(staleConfigMessage);
    expect(plan.fullRefresh).toBe(false);
    expect(plan.fullRefreshReason).toBeNull();
  });

  it("runs a scheduled incremental update when prerequisites pass", async () => {
    getDataSourceByIdMock.mockResolvedValue(
      makeDatasource({
        settings: {
          queries: {},
          pipelineSettings: {
            allowWriting: true,
            mode: "incremental",
          },
        },
      }),
    );
    assertIncrementalRefreshPrerequisitesMock.mockResolvedValue(
      undefined as never,
    );

    const context = makeContext();
    wireIncrementalRefreshState(context, {
      phaseDoc: {
        unitsTableFullName: "db.schema.units_exp_123",
        experimentSettingsHash: "current_hash",
      },
    });

    const { main: plan } = await planResultsUpdate({
      experiment: makeExperiment(),
      context,
      type: "standard",
      triggeredBy: "schedule",
      phaseIndex: 0,
      useCache: true,
      defaultAnalysisSettings: makeAnalysisSettings(),
      additionalAnalysisSettings: [],
      settingsForSnapshotMetrics: [],
      metricMap: new Map<string, ExperimentMetricInterface>(),
      factTableMap: new Map() as FactTableMap,
    });

    expect(assertIncrementalRefreshPrerequisitesMock).toHaveBeenCalledTimes(1);
    expect(assertIncrementalRefreshPrerequisitesMock).toHaveBeenCalledWith(
      expect.objectContaining({ analysisType: "main-update" }),
    );
    expect(plan.snapshot.runnerKind).toBe("incremental-update");
    expect(plan.fullRefresh).toBe(false);
    expect(plan.fullRefreshReason).toBeNull();
    expect(plan.incrementalFallbackReason).toBeNull();
  });

  it("plans the dimension lists once, limited to the units table only for an incremental update", async () => {
    getDataSourceByIdMock.mockResolvedValue(
      makeDatasource({
        settings: {
          queries: {
            exposure: [
              {
                id: "eq_1",
                name: "Exposure",
                userIdType: "user_id",
                query: "SELECT 1",
                dimensions: ["country", "browser", "device", "unsliced"],
                dimensionMetadata: [
                  { dimension: "country", specifiedSlices: ["US"] },
                  { dimension: "browser", specifiedSlices: ["chrome"] },
                  // Too many slices to fit the post-stratification cell limit
                  {
                    dimension: "device",
                    specifiedSlices: Array.from({ length: 300 }, (_, i) =>
                      String(i),
                    ),
                  },
                ],
                // Device is over the cell limit, so it is pre-computed only
                postStratificationDimensions: [
                  "exp:country",
                  "exp:browser",
                  "exp:device",
                ],
              },
            ],
          },
          exposureDimensionSettings: [
            { dimension: "exp:country", precompute: true },
            { dimension: "exp:browser", precompute: true },
            { dimension: "exp:device", precompute: true },
          ],
          exposureDimensionSettingsConfirmed: true,
          pipelineSettings: {
            allowWriting: true,
            mode: "incremental",
          },
        },
      }),
    );

    let queuedBreakdowns: PlannedResultsUpdate["queuedBreakdowns"] = [];
    const planWith = async (
      unitsTableFullName: string | null,
      type: "standard" | "exploratory" = "standard",
      cutoff?: Date,
    ) => {
      const context = makeContext();
      context.org.settings = {
        disablePrecomputedDimensions: false,
        runHealthTrafficQuery: true,
      };
      wireIncrementalRefreshState(context, {
        phaseDoc: {
          unitsTableFullName,
          unitsDimensions: ["country", "device", "unsliced"],
        },
      });
      const update = await planResultsUpdate({
        experiment: makeExperiment({
          exposureQueryId: "eq_1",
          precomputedUnitDimensionIds: ["dim_deleted", "dim_a", "dim_a"],
          overridePrecomputedUnitDimensions: true,
        }),
        context,
        type,
        triggeredBy: "manual-dashboard",
        phaseIndex: 0,
        useCache: true,
        defaultAnalysisSettings: makeAnalysisSettings(),
        additionalAnalysisSettings: [],
        settingsForSnapshotMetrics: [],
        metricMap: new Map<string, ExperimentMetricInterface>(),
        factTableMap: new Map() as FactTableMap,
        cutoff,
      });
      queuedBreakdowns = update.queuedBreakdowns;
      const plan = update.main;
      const { settings } = plan.snapshot;
      return {
        runnerKind: plan.snapshot.runnerKind,
        units: settings.exposureDimensions?.unitsQuery.map((d) => d.id),
        health: settings.exposureDimensions?.healthQuery?.map((d) => d.id),
        postStratification: settings.exposureDimensions?.postStratification,
        dimensions: settings.dimensions,
        queued: update.queuedBreakdowns.map((b) => b.dimension),
      };
    };
    const country = { id: "country", slices: ["US"] };
    const browser = { id: "browser", slices: ["chrome"] };
    const precomputed = (d: { id: string; slices: string[] }) => ({
      ...d,
      id: "precomputed:" + d.id,
    });
    getSourceIntegrationObjectMock.mockReturnValue({
      getSourceProperties: () => ({}),
    } as never);
    jest.mocked(findDimensionsByIds).mockResolvedValue([
      {
        id: "dim_a",
        datasource: "ds_123",
        userIdType: "user_id",
      } as DimensionInterface,
    ]);

    assertIncrementalRefreshPrerequisitesMock.mockResolvedValue(
      undefined as never,
    );
    const update = {
      runnerKind: "incremental-update",
      units: ["country", "device", "unsliced"],
      health: ["country", "device"],
      postStratification: [country],
      dimensions: [precomputed(country)],
      queued: ["exp:device", "dim_a"],
    };
    expect(await planWith("db.schema.units_exp_123")).toEqual(update);
    // A failed lookup queues no SQL dimension and the update is still planned
    jest.mocked(findDimensionsByIds).mockRejectedValueOnce(new Error("down"));
    expect(await planWith("db.schema.units_exp_123")).toEqual({
      ...update,
      queued: ["exp:device"],
    });
    // A dashboard update's dimensions are not expanded but it still
    // post-stratifies
    expect(await planWith("db.schema.units_exp_123", "exploratory")).toEqual({
      ...update,
      dimensions: [],
      queued: ["dim_a"],
    });

    const unlimited = {
      units: ["country", "browser", "device", "unsliced"],
      health: ["country", "browser", "device"],
      postStratification: [country, browser],
      dimensions: [precomputed(country), precomputed(browser)],
    };
    const cutoff = new Date("2025-02-03T00:00:00.000Z");
    expect(await planWith(null, "standard", cutoff)).toEqual({
      ...unlimited,
      runnerKind: "incremental-full",
      queued: ["exp:device", "dim_a"],
    });
    // Each analyzes what the update does, as of its cutoff, by one dimension
    expect(queuedBreakdowns.map((b) => b.snapshot.settings)).toMatchObject(
      ["exp:device", "dim_a"].map((dimension) => ({
        dimensions: [{ id: dimension }],
        endDate: cutoff,
        endDateIsCutoff: true,
        exposureQueryId: "eq_1",
      })),
    );
    // Grouped by its saved values, as the main update would
    expect(
      queuedBreakdowns[0].snapshot.settings.dimensions[0].slices,
    ).toHaveLength(300);

    assertIncrementalRefreshPrerequisitesMock.mockRejectedValue(
      new Error("unsupported"),
    );
    // The results runner's units query writes the snapshot's own dimensions,
    // which its health query is then split by
    expect(await planWith("db.schema.units_exp_123")).toEqual({
      ...unlimited,
      runnerKind: "results",
      units: [],
      health: ["country", "browser"],
      queued: [],
    });
  });

  it("promotes the scheduled job to a full refresh when incremental state is outdated", async () => {
    getDataSourceByIdMock.mockResolvedValue(
      makeDatasource({
        settings: {
          queries: {},
          pipelineSettings: {
            allowWriting: true,
            mode: "incremental",
          },
        },
      }),
    );
    const staleConfigMessage =
      "The experiment configuration is outdated. Please run a Full Refresh.";
    // First pass (main-update) rejects with the outdated-config error; the
    // full-refresh retry succeeds.
    assertIncrementalRefreshPrerequisitesMock
      .mockRejectedValueOnce(
        new ExperimentIncrementalPipelineRequiresFullRefreshError(
          staleConfigMessage,
        ),
      )
      .mockResolvedValueOnce(undefined as never);

    const context = makeContext();
    wireIncrementalRefreshState(context, {
      phaseDoc: {
        unitsTableFullName: "db.schema.units_exp_123",
        experimentSettingsHash: "stale_hash",
      },
    });

    const { main: plan } = await planResultsUpdate({
      experiment: makeExperiment(),
      context,
      type: "standard",
      triggeredBy: "schedule",
      phaseIndex: 0,
      useCache: true,
      defaultAnalysisSettings: makeAnalysisSettings(),
      additionalAnalysisSettings: [],
      settingsForSnapshotMetrics: [],
      metricMap: new Map<string, ExperimentMetricInterface>(),
      factTableMap: new Map() as FactTableMap,
    });

    expect(assertIncrementalRefreshPrerequisitesMock).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({ analysisType: "main-update" }),
    );
    expect(assertIncrementalRefreshPrerequisitesMock).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({ analysisType: "main-fullRefresh" }),
    );
    // The incremental runner is kept and promoted to a full refresh instead of
    // silently downgrading to the non-incremental results runner.
    expect(plan.snapshot.runnerKind).toBe("incremental-full");
    expect(plan.fullRefresh).toBe(true);
    expect(plan.fullRefreshReason).toBe(staleConfigMessage);
    expect(plan.incrementalFallbackReason).toBeNull();
  });

  it("falls back to results for the scheduled job when even a full refresh is unsupported", async () => {
    getDataSourceByIdMock.mockResolvedValue(
      makeDatasource({
        settings: {
          queries: {},
          pipelineSettings: {
            allowWriting: true,
            mode: "incremental",
          },
        },
      }),
    );
    assertIncrementalRefreshPrerequisitesMock
      .mockRejectedValueOnce(
        new ExperimentIncrementalPipelineRequiresFullRefreshError(
          "The experiment configuration is outdated. Please run a Full Refresh.",
        ),
      )
      .mockRejectedValueOnce(new Error("metric not compatible"));

    const context = makeContext();
    wireIncrementalRefreshState(context, {
      phaseDoc: {
        unitsTableFullName: "db.schema.units_exp_123",
        experimentSettingsHash: "stale_hash",
      },
    });

    const { main: plan } = await planResultsUpdate({
      experiment: makeExperiment(),
      context,
      type: "standard",
      triggeredBy: "schedule",
      phaseIndex: 0,
      useCache: true,
      defaultAnalysisSettings: makeAnalysisSettings(),
      additionalAnalysisSettings: [],
      settingsForSnapshotMetrics: [],
      metricMap: new Map<string, ExperimentMetricInterface>(),
      factTableMap: new Map() as FactTableMap,
    });

    expect(assertIncrementalRefreshPrerequisitesMock).toHaveBeenCalledTimes(2);
    expect(plan.snapshot.runnerKind).toBe("results");
    expect(plan.incrementalFallbackReason).toBe("metric not compatible");
    expect(plan.fullRefresh).toBe(false);
    expect(plan.fullRefreshReason).toBeNull();
  });

  it.each([
    {
      dataEnd: "its cutoff when it analyzed through one",
      endDateIsCutoff: true,
    },
    { dataEnd: "its run time otherwise", endDateIsCutoff: false },
  ])(
    "records exploratory provenance from materializedBySnapshotId, with the source data ending at $dataEnd",
    async ({ endDateIsCutoff }) => {
      wireIncrementalIntegration(makeIncrementalDatasource());
      assertIncrementalRefreshPrerequisitesMock.mockResolvedValue(
        undefined as never,
      );

      const materializedBySnapshotId = "snap_pipeline_producer";
      const producerDateCreated = new Date("2025-01-10T12:00:00.000Z");
      const producerEndDate = new Date("2025-01-10T06:00:00.000Z");
      findSnapshotByIdMock.mockResolvedValue({
        id: materializedBySnapshotId,
        dateCreated: producerDateCreated,
        settings: {
          endDate: producerEndDate,
          ...(endDateIsCutoff ? { endDateIsCutoff: true } : {}),
        },
      } as never);

      const context = makeContext();
      wireIncrementalRefreshState(context, {
        phaseDoc: {
          unitsTableFullName: "db.schema.units_exp_123",
          experimentSettingsHash: "current_hash",
          materializedBySnapshotId,
        },
      });

      const { main: plan } = await planResultsUpdate({
        experiment: makeExperiment(),
        context,
        type: "exploratory",
        triggeredBy: "manual-dashboard",
        phaseIndex: 0,
        useCache: true,
        defaultAnalysisSettings: makeAnalysisSettings({
          dimensions: ["dim_country"],
        }),
        additionalAnalysisSettings: [],
        settingsForSnapshotMetrics: [],
        metricMap: new Map<string, ExperimentMetricInterface>(),
        factTableMap: new Map() as FactTableMap,
      });

      expect(plan.snapshot.runnerKind).toBe("incremental-exploratory");
      expect(findSnapshotByIdMock).toHaveBeenCalledWith(
        context,
        materializedBySnapshotId,
      );
      expect(plan.snapshot.sourceSnapshotId).toBe(materializedBySnapshotId);
      expect(plan.snapshot.sourceSnapshotDateCreated).toBe(producerDateCreated);
      expect(plan.snapshot.sourceSnapshotEndDate).toBe(
        endDateIsCutoff ? producerEndDate : producerDateCreated,
      );
      // Rates and windows are sized from the end date, so a breakdown of a
      // cutoff analysis ends where its source's data does.
      if (endDateIsCutoff) {
        expect(plan.snapshot.settings.endDate).toEqual(producerEndDate);
        expect(plan.snapshot.settings.endDateIsCutoff).toBe(true);
      } else {
        expect(plan.snapshot.settings.endDate.getTime()).toBeGreaterThan(
          producerDateCreated.getTime(),
        );
        expect(plan.snapshot.settings).not.toHaveProperty("endDateIsCutoff");
      }
      expect(getLatestSuccessfulSnapshotMock).toHaveBeenCalled();
    },
  );

  it("leaves exploratory provenance unset when materializedBySnapshotId is null", async () => {
    wireIncrementalIntegration(makeIncrementalDatasource());
    assertIncrementalRefreshPrerequisitesMock.mockResolvedValue(
      undefined as never,
    );

    const context = makeContext();
    wireIncrementalRefreshState(context, {
      phaseDoc: {
        unitsTableFullName: "db.schema.units_exp_123",
        experimentSettingsHash: "current_hash",
        materializedBySnapshotId: null,
      },
    });

    const { main: plan } = await planResultsUpdate({
      experiment: makeExperiment(),
      context,
      type: "exploratory",
      triggeredBy: "manual-dashboard",
      phaseIndex: 0,
      useCache: true,
      defaultAnalysisSettings: makeAnalysisSettings({
        dimensions: ["dim_country"],
      }),
      additionalAnalysisSettings: [],
      settingsForSnapshotMetrics: [],
      metricMap: new Map<string, ExperimentMetricInterface>(),
      factTableMap: new Map() as FactTableMap,
    });

    expect(plan.snapshot.runnerKind).toBe("incremental-exploratory");
    expect(findSnapshotByIdMock).not.toHaveBeenCalled();
    expect(getLatestSuccessfulSnapshotMock).not.toHaveBeenCalled();
    expect(plan.snapshot.sourceSnapshotId).toBeUndefined();
    expect(plan.snapshot.sourceSnapshotDateCreated).toBeUndefined();
    expect(plan.snapshot.sourceSnapshotEndDate).toBeUndefined();
  });

  describe("getMetricSnapshotSettings read contract", () => {
    it("applies a positive override stddev", () => {
      const { metricSnapshotSettings } = getMetricSnapshotSettings({
        metric: factMetricFactory.build({ id: "m1" }),
        denominatorMetrics: [],
        experimentRegressionAdjustmentEnabled: false,
        metricOverrides: [
          { id: "m1", properPriorOverride: true, properPriorStdDev: 0.5 },
        ],
      });
      expect(metricSnapshotSettings.properPriorStdDev).toBe(0.5);
    });
  });

  it("rethrows ExperimentIncrementalPipelineRequiresFullRefreshError when outdated and prompting is enabled", async () => {
    getDataSourceByIdMock.mockResolvedValue(
      makeDatasource({
        settings: {
          queries: {},
          pipelineSettings: {
            allowWriting: true,
            mode: "incremental",
          },
        },
      }),
    );
    const staleConfigMessage =
      "The experiment configuration is outdated. Please run a Full Refresh.";
    assertIncrementalRefreshPrerequisitesMock.mockRejectedValue(
      new ExperimentIncrementalPipelineRequiresFullRefreshError(
        staleConfigMessage,
      ),
    );

    const context = makeContext();
    wireIncrementalRefreshState(context, {
      phaseDoc: {
        unitsTableFullName: "db.schema.units_exp_123",
        experimentSettingsHash: "stale_hash",
      },
    });

    await expect(
      planResultsUpdate({
        experiment: makeExperiment(),
        context,
        type: "standard",
        triggeredBy: "manual",
        phaseIndex: 0,
        useCache: true,
        defaultAnalysisSettings: makeAnalysisSettings(),
        additionalAnalysisSettings: [],
        settingsForSnapshotMetrics: [],
        metricMap: new Map<string, ExperimentMetricInterface>(),
        factTableMap: new Map() as FactTableMap,
      }),
    ).rejects.toThrow(ExperimentIncrementalPipelineRequiresFullRefreshError);
  });

  it("falls back instead of throwing when a non-outdated error occurs even if prompting is enabled", async () => {
    getDataSourceByIdMock.mockResolvedValue(
      makeDatasource({
        settings: {
          queries: {},
          pipelineSettings: {
            allowWriting: true,
            mode: "incremental",
          },
        },
      }),
    );
    assertIncrementalRefreshPrerequisitesMock.mockRejectedValue(
      new Error("metric not compatible"),
    );

    const context = makeContext();
    wireIncrementalRefreshState(context, {
      phaseDoc: {
        unitsTableFullName: "db.schema.units_exp_123",
        experimentSettingsHash: "stale_hash",
      },
    });

    const { main: plan } = await planResultsUpdate({
      experiment: makeExperiment(),
      context,
      type: "standard",
      triggeredBy: "manual",
      phaseIndex: 0,
      useCache: true,
      defaultAnalysisSettings: makeAnalysisSettings(),
      additionalAnalysisSettings: [],
      settingsForSnapshotMetrics: [],
      metricMap: new Map<string, ExperimentMetricInterface>(),
      factTableMap: new Map() as FactTableMap,
    });

    expect(plan.snapshot.runnerKind).toBe("results");
    expect(plan.incrementalFallbackReason).toBe("metric not compatible");
  });

  function makeExploratoryContext() {
    const context = makeContext();
    wireIncrementalRefreshState(context, {
      phaseDoc: {
        unitsTableFullName: "db.schema.units_exp_123",
        experimentSettingsHash: "hash_abc",
        metricSources: [],
      },
    });
    return context;
  }

  it("uses the incremental-exploratory runner when the Overall units table does not require a full refresh", async () => {
    wireIncrementalIntegration(makeIncrementalDatasource());
    assertIncrementalRefreshPrerequisitesMock.mockResolvedValue(
      undefined as never,
    );
    exploratoryOverallRequiresFullRefreshMock.mockReturnValue(false);

    const { main: plan } = await planResultsUpdate({
      experiment: makeExperiment(),
      context: makeExploratoryContext(),
      type: "exploratory",
      triggeredBy: "manual",
      phaseIndex: 0,
      useCache: true,
      defaultAnalysisSettings: makeAnalysisSettings({
        dimensions: ["exp:country"],
      }),
      additionalAnalysisSettings: [],
      settingsForSnapshotMetrics: [],
      metricMap: new Map<string, ExperimentMetricInterface>(),
      factTableMap: new Map() as FactTableMap,
    });

    expect(plan.snapshot.runnerKind).toBe("incremental-exploratory");
  });

  it.each([
    ["cutoff:2020-01-15T00:12:00.000Z"],
    ["combo:exp:country::dim_abc123"],
  ])(
    "plans an incremental-exploratory snapshot for custom dimension %s",
    async (dimension) => {
      wireIncrementalIntegration(makeIncrementalDatasource());
      assertIncrementalRefreshPrerequisitesMock.mockResolvedValue(
        undefined as never,
      );
      exploratoryOverallRequiresFullRefreshMock.mockReturnValue(false);

      const { main: plan } = await planResultsUpdate({
        experiment: makeExperiment(),
        context: makeExploratoryContext(),
        type: "exploratory",
        triggeredBy: "manual",
        phaseIndex: 0,
        useCache: true,
        defaultAnalysisSettings: makeAnalysisSettings({
          dimensions: [dimension],
        }),
        additionalAnalysisSettings: [],
        settingsForSnapshotMetrics: [],
        metricMap: new Map<string, ExperimentMetricInterface>(),
        factTableMap: new Map() as FactTableMap,
      });

      expect(plan.snapshot.runnerKind).toBe("incremental-exploratory");
      expect(plan.snapshot.dimension).toBe(dimension);
    },
  );

  it("throws ExperimentIncrementalPipelineRequiresFullRefreshError when the Overall units table requires a full refresh and prompting enabled", async () => {
    wireIncrementalIntegration(makeIncrementalDatasource());
    assertIncrementalRefreshPrerequisitesMock.mockResolvedValue(
      undefined as never,
    );
    exploratoryOverallRequiresFullRefreshMock.mockReturnValue(true);

    const planning = planResultsUpdate({
      experiment: makeExperiment(),
      context: makeExploratoryContext(),
      type: "exploratory",
      triggeredBy: "manual",
      phaseIndex: 0,
      useCache: true,
      defaultAnalysisSettings: makeAnalysisSettings({
        dimensions: ["exp:country"],
      }),
      additionalAnalysisSettings: [],
      settingsForSnapshotMetrics: [],
      metricMap: new Map<string, ExperimentMetricInterface>(),
      factTableMap: new Map() as FactTableMap,
    });

    await expect(planning).rejects.toThrow(
      ExperimentIncrementalPipelineRequiresFullRefreshError,
    );
    await expect(planning).rejects.toThrow(
      "Overall Results require a full refresh before Dimension Results can be updated.",
    );
  });

  it("falls back to results runner when the Overall units table requires a full refresh and triggered by a background job", async () => {
    wireIncrementalIntegration(makeIncrementalDatasource());
    assertIncrementalRefreshPrerequisitesMock.mockResolvedValue(
      undefined as never,
    );
    exploratoryOverallRequiresFullRefreshMock.mockReturnValue(true);

    const { main: plan } = await planResultsUpdate({
      experiment: makeExperiment(),
      context: makeExploratoryContext(),
      type: "exploratory",
      triggeredBy: "schedule",
      phaseIndex: 0,
      useCache: true,
      defaultAnalysisSettings: makeAnalysisSettings({
        dimensions: ["exp:country"],
      }),
      additionalAnalysisSettings: [],
      settingsForSnapshotMetrics: [],
      metricMap: new Map<string, ExperimentMetricInterface>(),
      factTableMap: new Map() as FactTableMap,
    });

    expect(plan.snapshot.runnerKind).toBe("results");
    expect(plan.incrementalFallbackReason).toBe(
      "Overall Results need a full refresh; running non-incremental update instead of reading stale data.",
    );
  });

  function makeNeverMaterializedContext() {
    const context = makeContext();
    context.models.incrementalRefresh = {
      getByExperimentIdAndPhase: jest.fn().mockResolvedValue(null),
      getLegacyByExperimentIdWithoutPhase: jest.fn().mockResolvedValue(null),
    } as never;
    return context;
  }

  function makeNonLatestPhaseExperiment(): ExperimentInterface {
    const experiment = makeExperiment();
    return {
      ...experiment,
      phases: [experiment.phases[0], { ...experiment.phases[0] }],
    };
  }

  function useRealIncrementalPrerequisites(): void {
    assertIncrementalRefreshPrerequisitesMock.mockImplementation(
      jest.requireActual<
        typeof import("back-end/src/enterprise/services/data-pipeline")
      >("back-end/src/enterprise/services/data-pipeline")
        .assertIncrementalRefreshPrerequisites,
    );
  }

  it("throws ExperimentIncrementalPipelineRequiresFullRefreshError for a manual dimension request when Overall Results were never materialized", async () => {
    wireIncrementalIntegration(makeIncrementalDatasource());

    const planning = planResultsUpdate({
      experiment: makeExperiment(),
      context: makeNeverMaterializedContext(),
      type: "exploratory",
      triggeredBy: "manual",
      phaseIndex: 0,
      useCache: true,
      defaultAnalysisSettings: makeAnalysisSettings({
        dimensions: ["exp:country"],
      }),
      additionalAnalysisSettings: [],
      settingsForSnapshotMetrics: [],
      metricMap: new Map<string, ExperimentMetricInterface>(),
      factTableMap: new Map() as FactTableMap,
    });

    await expect(planning).rejects.toThrow(
      ExperimentIncrementalPipelineRequiresFullRefreshError,
    );
    await expect(planning).rejects.toThrow(
      "Overall Results have not been computed yet, so there is no units table for a dimension breakdown to read.",
    );
  });

  it("does not block a dimensionless request on the Overall Results that request would itself materialize", async () => {
    wireIncrementalIntegration(makeIncrementalDatasource());
    assertIncrementalRefreshPrerequisitesMock.mockResolvedValue(
      undefined as never,
    );

    const { main: plan } = await planResultsUpdate({
      experiment: makeExperiment(),
      context: makeNeverMaterializedContext(),
      type: "exploratory",
      triggeredBy: "manual",
      phaseIndex: 0,
      useCache: true,
      defaultAnalysisSettings: makeAnalysisSettings(),
      additionalAnalysisSettings: [],
      settingsForSnapshotMetrics: [],
      metricMap: new Map<string, ExperimentMetricInterface>(),
      factTableMap: new Map() as FactTableMap,
    });

    expect(plan.snapshot.runnerKind).toBe("results");
    expect(plan.incrementalFallbackReason).toBe(
      "No materialized units table yet for Overall Results.",
    );
  });

  it("does not demand an Overall Results refresh the pipeline would reject for the same experiment", async () => {
    orgHasPremiumFeatureMock.mockReturnValue(true);
    wireIncrementalIntegration(makeIncrementalDatasource());
    useRealIncrementalPrerequisites();

    const { main: plan } = await planResultsUpdate({
      experiment: makeExperiment({ activationMetric: "fact_m1" }),
      context: makeNeverMaterializedContext(),
      type: "exploratory",
      triggeredBy: "manual",
      phaseIndex: 0,
      useCache: true,
      defaultAnalysisSettings: makeAnalysisSettings({
        dimensions: ["exp:country"],
      }),
      additionalAnalysisSettings: [],
      settingsForSnapshotMetrics: [],
      metricMap: new Map<string, ExperimentMetricInterface>(),
      factTableMap: new Map() as FactTableMap,
    });

    expect(assertIncrementalRefreshPrerequisitesMock).toHaveBeenCalledWith(
      expect.objectContaining({ analysisType: "main-fullRefresh" }),
    );
    expect(plan.snapshot.runnerKind).toBe("results");
    expect(plan.incrementalFallbackReason).toBe(
      "Activation metrics are not supported with Incremental Pipeline mode while in beta. Please remove the Activation Metric in the Analysis Settings.",
    );
  });

  it("does not demand an Overall Results refresh for a non-latest phase that would never materialize one", async () => {
    wireIncrementalIntegration(makeIncrementalDatasource());
    assertIncrementalRefreshPrerequisitesMock.mockResolvedValue(
      undefined as never,
    );

    const { main: plan } = await planResultsUpdate({
      experiment: makeNonLatestPhaseExperiment(),
      context: makeNeverMaterializedContext(),
      type: "exploratory",
      triggeredBy: "manual",
      phaseIndex: 0,
      useCache: true,
      defaultAnalysisSettings: makeAnalysisSettings({
        dimensions: ["exp:country"],
      }),
      additionalAnalysisSettings: [],
      settingsForSnapshotMetrics: [],
      metricMap: new Map<string, ExperimentMetricInterface>(),
      factTableMap: new Map() as FactTableMap,
    });

    expect(plan.snapshot.runnerKind).toBe("results");
    expect(plan.incrementalFallbackReason).toBe(
      "No materialized units table yet for Overall Results.",
    );
  });

  it("uses the phase-scoped units table for a non-latest phase when it is current", async () => {
    wireIncrementalIntegration(makeIncrementalDatasource());
    assertIncrementalRefreshPrerequisitesMock.mockResolvedValue(
      undefined as never,
    );
    exploratoryOverallRequiresFullRefreshMock.mockReturnValue(false);

    const { main: plan } = await planResultsUpdate({
      experiment: makeNonLatestPhaseExperiment(),
      context: makeExploratoryContext(),
      type: "exploratory",
      triggeredBy: "manual",
      phaseIndex: 0,
      useCache: true,
      defaultAnalysisSettings: makeAnalysisSettings({
        dimensions: ["exp:country"],
      }),
      additionalAnalysisSettings: [],
      settingsForSnapshotMetrics: [],
      metricMap: new Map<string, ExperimentMetricInterface>(),
      factTableMap: new Map() as FactTableMap,
    });

    expect(plan.snapshot.runnerKind).toBe("incremental-exploratory");
    expect(plan.incrementalFallbackReason).toBeNull();
  });

  it("does not demand an Overall Results refresh for a settings-drifted non-latest phase", async () => {
    wireIncrementalIntegration(makeIncrementalDatasource());
    assertIncrementalRefreshPrerequisitesMock.mockResolvedValue(
      undefined as never,
    );
    exploratoryOverallRequiresFullRefreshMock.mockReturnValue(true);

    const { main: plan } = await planResultsUpdate({
      experiment: makeNonLatestPhaseExperiment(),
      context: makeExploratoryContext(),
      type: "exploratory",
      triggeredBy: "manual",
      phaseIndex: 0,
      useCache: true,
      defaultAnalysisSettings: makeAnalysisSettings({
        dimensions: ["exp:country"],
      }),
      additionalAnalysisSettings: [],
      settingsForSnapshotMetrics: [],
      metricMap: new Map<string, ExperimentMetricInterface>(),
      factTableMap: new Map() as FactTableMap,
    });

    expect(exploratoryOverallRequiresFullRefreshMock).toHaveBeenCalledTimes(1);
    expect(plan.snapshot.runnerKind).toBe("results");
    expect(plan.incrementalFallbackReason).toBe(
      "The requested phase's materialized units table is stale; running a non-incremental update instead.",
    );
  });

  it("falls back to results for a scheduled dimension request when Overall Results were never materialized", async () => {
    wireIncrementalIntegration(makeIncrementalDatasource());

    const { main: plan } = await planResultsUpdate({
      experiment: makeExperiment(),
      context: makeNeverMaterializedContext(),
      type: "exploratory",
      triggeredBy: "schedule",
      phaseIndex: 0,
      useCache: true,
      defaultAnalysisSettings: makeAnalysisSettings({
        dimensions: ["exp:country"],
      }),
      additionalAnalysisSettings: [],
      settingsForSnapshotMetrics: [],
      metricMap: new Map<string, ExperimentMetricInterface>(),
      factTableMap: new Map() as FactTableMap,
    });

    expect(plan.snapshot.runnerKind).toBe("results");
    expect(plan.incrementalFallbackReason).toBe(
      "No materialized units table yet for Overall Results.",
    );
  });

  it("throws for a scheduled dimension request from a request path when Overall Results were never materialized", async () => {
    wireIncrementalIntegration(makeIncrementalDatasource());

    const planning = planResultsUpdate({
      experiment: makeExperiment(),
      context: makeNeverMaterializedContext(),
      type: "exploratory",
      triggeredBy: "schedule",
      phaseIndex: 0,
      useCache: true,
      throwIfRequiresFullRefresh: true,
      defaultAnalysisSettings: makeAnalysisSettings({
        dimensions: ["exp:country"],
      }),
      additionalAnalysisSettings: [],
      settingsForSnapshotMetrics: [],
      metricMap: new Map<string, ExperimentMetricInterface>(),
      factTableMap: new Map() as FactTableMap,
    });

    await expect(planning).rejects.toThrow(
      ExperimentIncrementalPipelineRequiresFullRefreshError,
    );
    await expect(planning).rejects.toThrow(
      "Overall Results have not been computed yet, so there is no units table for a dimension breakdown to read.",
    );
  });

  it("leaves a manual dimension request alone when the experiment is not covered by the Incremental Pipeline", async () => {
    getDataSourceByIdMock.mockResolvedValue(makeDatasource());
    getSourceIntegrationObjectMock.mockReturnValue({} as never);

    const { main: plan } = await planResultsUpdate({
      experiment: makeExperiment(),
      context: makeNeverMaterializedContext(),
      type: "exploratory",
      triggeredBy: "manual",
      phaseIndex: 0,
      useCache: true,
      defaultAnalysisSettings: makeAnalysisSettings({
        dimensions: ["exp:country"],
      }),
      additionalAnalysisSettings: [],
      settingsForSnapshotMetrics: [],
      metricMap: new Map<string, ExperimentMetricInterface>(),
      factTableMap: new Map() as FactTableMap,
    });

    expect(plan.snapshot.runnerKind).toBe("results");
    expect(plan.incrementalFallbackReason).toBeNull();
    expect(assertIncrementalRefreshPrerequisitesMock).not.toHaveBeenCalled();
  });
});

describe("planUpdateSnapshots", () => {
  const cutoff = new Date("2025-02-03T00:00:00.000Z");
  const dateCreated = new Date("2025-02-03T01:00:00.000Z");
  const settings = {
    endDate: cutoff,
    endDateIsCutoff: true,
  } as ExperimentSnapshotSettings;
  const analysisSettings = makeAnalysisSettings({ regressionAdjusted: true });
  const makeMainPlan = (): PlannedSnapshot => ({
    snapshot: {
      id: "snp_main",
      organization: "org_123",
      experiment: "exp_123",
      phase: 1,
      runStarted: dateCreated,
      dateCreated,
      error: "",
      queries: [],
      dimension: null,
      settings,
      type: "standard",
      triggeredBy: "schedule",
      unknownVariations: [],
      multipleExposures: 0,
      analyses: [
        {
          analysisKey: "an_main",
          dateCreated,
          results: [],
          settings: analysisSettings,
          status: "running",
        },
      ],
      status: "running",
      runnerKind: "incremental-update",
    },
    useCache: true,
    fullRefresh: false,
    settingsForSnapshotMetrics: [],
    incrementalFallbackReason: null,
    fullRefreshReason: null,
  });
  const planWith = (queuedDimensions: string[]) =>
    planUpdateSnapshots({
      main: makeMainPlan(),
      queuedDimensions: queuedDimensions.map((id) => ({ id })),
      queuedSettings: settings,
    });

  it("plans only the main snapshot when nothing is queued behind it", () => {
    const update = planWith([]);

    expect(update.main.snapshot.id).toBe("snp_main");
    expect(update.queuedBreakdowns).toEqual([]);
    expect(update.dag.nodes).toEqual([
      {
        id: "main",
        dependsOn: [],
        type: "experiment-snapshot",
        targetId: "snp_main",
        previousTargetIds: [],
        maxAttempts: 1,
      },
    ]);
  });

  it("plans each queued breakdown in full, behind a DAG the main snapshot starts", () => {
    const { queuedBreakdowns, dag } = planWith(["exp:device", "dim_a"]);
    const queuedSnapshots = queuedBreakdowns.map((b) => b.snapshot);

    expect(queuedBreakdowns.map((b) => b.dimension)).toEqual([
      "exp:device",
      "dim_a",
    ]);
    expect(queuedSnapshots).toMatchObject(
      ["exp:device", "dim_a"].map((dimension) => ({
        organization: "org_123",
        experiment: "exp_123",
        phase: 1,
        type: "exploratory",
        triggeredBy: "dag",
        runnerKind: "incremental-exploratory",
        status: "queued",
        runStarted: null,
        dimension,
        settings: { ...settings, dimensions: [{ id: dimension }] },
        sourceSnapshotId: "snp_main",
        sourceSnapshotDateCreated: dateCreated,
        sourceSnapshotEndDate: cutoff,
      })),
    );
    // The main snapshot's analysis settings, so the breakdown hashes to the
    // tables that snapshot builds
    expect(queuedSnapshots.map((s) => s.analyses[0].settings)).toEqual([
      { ...analysisSettings, dimensions: ["exp:device"] },
      { ...analysisSettings, dimensions: ["dim_a"] },
    ]);
    const node = { type: "experiment-snapshot", previousTargetIds: [] };
    expect(dag).toEqual({
      nodes: [
        {
          ...node,
          id: "main",
          targetId: "snp_main",
          dependsOn: [],
          maxAttempts: 1,
        },
        ...["exp:device", "dim_a"].map((id, i) => ({
          ...node,
          id,
          targetId: queuedSnapshots[i].id,
          dependsOn: ["main"],
          maxAttempts: 3,
        })),
      ],
    });
    expect(
      new Set(["snp_main", ...queuedSnapshots.map((s) => s.id)]).size,
    ).toBe(3);
  });

  it("dates the breakdowns of a new-metrics update as the results it adds metrics to", () => {
    const update = planWith(["dim_a"]);
    const baseDateCreated = new Date("2025-02-02T20:00:00.000Z");

    const { main, queuedBreakdowns, dag } = replaceMainSnapshot(update, {
      ...update.main.snapshot,
      updateScope: {
        kind: "new_metrics",
        parentSnapshotId: "snp_base",
        queriedMetricIds: ["met_new"],
        base: {
          dateCreated: baseDateCreated,
          runStarted: null,
          cutoffDate: cutoff,
        },
      },
    });

    expect(main.snapshot.updateScope?.kind).toBe("new_metrics");
    expect(dag).toBe(update.dag);

    expect(queuedBreakdowns).toMatchObject([
      {
        dimension: "dim_a",
        snapshot: {
          sourceSnapshotId: "snp_main",
          sourceSnapshotDateCreated: baseDateCreated,
          sourceSnapshotEndDate: cutoff,
        },
      },
    ]);
    expect(queuedBreakdowns[0].snapshot.updateScope).toBeUndefined();
  });
});

describe("planExperimentResultsUpdate", () => {
  const now = new Date("2025-02-15T12:00:00.000Z");

  beforeEach(() => {
    jest.resetAllMocks();
    orgHasPremiumFeatureMock.mockReturnValue(true);
    exploratoryOverallRequiresFullRefreshMock.mockReturnValue(false);
    jest.useFakeTimers({
      now,
      doNotFake: [
        "nextTick",
        "queueMicrotask",
        "setImmediate",
        "setInterval",
        "setTimeout",
      ],
    });
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  function makeFixture() {
    const datasource = makeDatasource({
      settings: {
        queries: {
          exposure: [
            {
              id: "exposure_user",
              name: "Users",
              userIdType: "user_id",
              query: "SELECT * FROM exposures",
              dimensions: ["country"],
            },
          ],
        },
      } as unknown as DataSourceInterface["settings"],
    });
    const eventsTable = factTableFactory.build({
      id: "ft_events",
      userIdTypes: ["user_id"],
      columns: [
        {
          column: "country",
          datatype: "string",
          name: "country",
          description: "",
          dateCreated: now,
          dateUpdated: now,
          numberFormat: "",
          deleted: false,
          isAutoSliceColumn: true,
          autoSlices: ["us", "ca"],
        },
      ],
    });
    const ordersTable = factTableFactory.build({
      id: "ft_orders",
      userIdTypes: ["user_id"],
    });
    const factMetric = (
      id: string,
      overrides: Parameters<typeof factMetricFactory.build>[0] = {},
    ) =>
      factMetricFactory.build({
        id,
        datasource: "ds_123",
        dateCreated: now,
        dateUpdated: now,
        ...overrides,
      });
    const legacyMetric = (id: string) =>
      ({
        id,
        organization: "org_123",
        owner: "",
        datasource: "ds_123",
        dateCreated: now,
        dateUpdated: now,
        name: id,
        description: "",
        type: "binomial",
        inverse: false,
        ignoreNulls: false,
        userIdTypes: ["user_id"],
        sql: "SELECT user_id, timestamp FROM conversions",
        cappingSettings: { type: "", value: 0 },
        windowSettings: {
          type: "conversion",
          delayValue: 0,
          delayUnit: "hours",
          windowValue: 72,
          windowUnit: "hours",
        },
        priorSettings: { override: false, proper: false, mean: 0, stddev: 1 },
        queries: [],
        runStarted: null,
      }) as unknown as ExperimentMetricInterface;

    const metrics: ExperimentMetricInterface[] = [
      factMetric("fact__revenue", {
        numerator: { factTableId: "ft_orders", column: "amount" },
        regressionAdjustmentEnabled: true,
      }),
      factMetric("fact__clicks", {
        numerator: { factTableId: "ft_events", column: "clicks" },
        metricAutoSlices: ["country"],
      } as Parameters<typeof factMetricFactory.build>[0]),
      factMetric("fact__aov", {
        metricType: "ratio",
        numerator: { factTableId: "ft_orders", column: "amount" },
        denominator: { factTableId: "ft_events", column: "$$count" },
      }),
      factMetric("fact__guard", {
        metricType: "proportion",
        numerator: { factTableId: "ft_events", column: "$$distinctUsers" },
      }),
      legacyMetric("met_signup"),
      legacyMetric("met_activation"),
    ];
    const metricGroup = {
      id: "mg_core",
      organization: "org_123",
      owner: "",
      name: "Core",
      description: "",
      tags: [],
      projects: [],
      metrics: ["fact__clicks", "met_signup"],
      datasource: "ds_123",
      archived: false,
      dateCreated: now,
      dateUpdated: now,
    } as unknown as MetricGroupInterface;

    const experiment = makeExperiment({
      goalMetrics: ["fact__revenue", "mg_core"],
      secondaryMetrics: ["fact__aov"],
      guardrailMetrics: ["fact__guard"],
      activationMetric: "met_activation",
      exposureQueryId: "exposure_user",
      regressionAdjustmentEnabled: true,
      metricOverrides: [
        { id: "fact__aov", windowType: "conversion", windowHours: 48 },
      ],
      phases: [
        {
          dateStarted: new Date("2025-01-01T00:00:00.000Z"),
          variationWeights: [0.5, 0.5],
          coverage: 1,
        },
      ] as ExperimentInterface["phases"],
    } as Partial<ExperimentInterface>);

    const context = makeContext();
    context.models.metricGroups.getAll = jest
      .fn()
      .mockResolvedValue([metricGroup]);
    wireIncrementalRefreshState(context);

    getDataSourceByIdMock.mockResolvedValue(datasource);
    getSourceIntegrationObjectMock.mockReturnValue({} as never);
    getMetricMapMock.mockImplementation(
      async () => new Map(metrics.map((m) => [m.id, m])),
    );
    getFactTableMapMock.mockImplementation(
      async () =>
        new Map([
          [eventsTable.id, eventsTable],
          [ordersTable.id, ordersTable],
        ]) as FactTableMap,
    );

    return { context, experiment, datasource };
  }

  describe("with new metrics only", () => {
    const refreshTime = new Date("2025-02-15T15:00:00.000Z");

    function asParent(snapshot: ExperimentSnapshotInterface) {
      return {
        ...snapshot,
        id: "snp_parent",
        status: "success",
        queries: [
          { name: "group_0", query: "qry_group_0", status: "succeeded" },
        ],
        analyses: snapshot.analyses.map((a) => ({ ...a, status: "success" })),
      } as ExperimentSnapshotInterface;
    }

    async function planRefresh(
      { context, datasource }: ReturnType<typeof makeFixture>,
      experiment: ExperimentInterface,
      parent: ExperimentSnapshotInterface,
    ) {
      findLatestSuccessfulOverallSnapshotMock.mockResolvedValue(parent);
      // The parent's copied query would be generated with the SQL it stored.
      jest
        .mocked(getQueriesByIds)
        .mockResolvedValue([
          { id: "qry_group_0", query: "SELECT group_0" },
        ] as Awaited<ReturnType<typeof getQueriesByIds>>);
      jest
        .mocked(generateExperimentResultQuerySql)
        .mockResolvedValue(new Map([["group_0", "SELECT group_0"]]));
      getSourceIntegrationObjectMock.mockReturnValue({
        getSourceProperties: () => ({ separateExperimentResultQueries: true }),
      } as never);
      jest.setSystemTime(refreshTime);
      return planExperimentResultsUpdate({
        context: context as never,
        experiment,
        datasource,
        dimension: undefined,
        phase: 0,
        updateScope: { kind: "new_metrics", window: null, onRefusal: "fail" },
      });
    }

    // What the app decides: its Outdated reasons against the parent, and the
    // shared rule with the plan predicted from today's definitions.
    async function appRefusal({
      context,
      datasource,
      experiment,
      parent,
      plannedRunnerKind,
    }: Pick<ReturnType<typeof makeFixture>, "context" | "datasource"> & {
      experiment: ExperimentInterface;
      parent: ExperimentSnapshotInterface;
      plannedRunnerKind: SnapshotQueryRunnerKind;
    }) {
      const { settings: scoped } = getScopedSettings({
        organization: context.org,
        experiment,
      });
      const metricGroups = await context.models.metricGroups.getAll();
      const outdatedReasons = getResultsOutdatedReasons({
        experiment,
        snapshot: parent,
        metricGroups,
        orgSettings: context.org.settings ?? {},
        pValueThreshold: scoped.pValueThreshold.value,
        statsEngine: scoped.statsEngine.value,
        features: {
          regressionAdjustment: true,
          postStratification: true,
          sequentialTesting: true,
        },
        phase: 0,
        exposureQueries: datasource.settings.queries?.exposure ?? [],
        unjoinableMetricIds: new Set(),
        conversionWindowMetricIds: new Set(),
        newerOverallResultsAvailable: false,
        resultsUpdateDisabled: false,
      });
      const todaysMetrics = await getMetricMapMock(context);
      const refusal = getNewMetricsUpdateRefusal({
        experiment,
        phase: 0,
        separateExperimentResultQueries: true,
        parent,
        outdatedReasons,
        window: { windowHours: 4, now: refreshTime },
        planned: {
          runnerKind: plannedRunnerKind,
          settings: getPlannedCopiedMetricSettings({
            parentSettings: parent.settings,
            experiment,
            metricGroups,
            organizationSettings: context.org.settings ?? {},
            getMetricById: (id) => todaysMetrics.get(id),
          }),
        },
      });
      return { outdatedReasons, refusal };
    }

    // The experiment adjusts with CUPED but its one metric opts out, where the
    // scheduled job once stored CUPED as off.
    it("accepts a parent the scheduled update planned, and the app offers it", async () => {
      const fixture = makeFixture();
      const { context } = fixture;
      const base: ExperimentInterface = {
        ...fixture.experiment,
        variations: [
          { id: "var_0", key: "0", name: "Control" },
          { id: "var_1", key: "1", name: "Treatment" },
        ] as ExperimentInterface["variations"],
        goalMetrics: ["fact__guard"],
        secondaryMetrics: [],
        guardrailMetrics: [],
      };
      const { settings: scopedSettings } = getScopedSettings({
        organization: context.org,
        experiment: base,
      });
      const { regressionAdjustmentEnabled, settingsForSnapshotMetrics } =
        await getSettingsForSnapshotMetrics(context, base);
      const analysisSettings = getDefaultExperimentAnalysisSettings({
        statsEngine: base.statsEngine || scopedSettings.statsEngine.value,
        experiment: base,
        organization: context.org,
        regressionAdjustmentEnabled,
        postStratificationEnabled:
          scopedSettings.postStratificationEnabled.value,
        pValueThreshold: scopedSettings.pValueThreshold.value,
        metricGroups: await context.models.metricGroups.getAll(),
      });
      const { main: scheduled } = await planResultsUpdate({
        experiment: base,
        context,
        phaseIndex: 0,
        useCache: true,
        defaultAnalysisSettings: analysisSettings,
        additionalAnalysisSettings:
          getAdditionalExperimentAnalysisSettings(analysisSettings),
        settingsForSnapshotMetrics,
        metricMap: await getMetricMapMock(context),
        factTableMap: await getFactTableMapMock(context),
        type: "standard",
        triggeredBy: "schedule",
        cutoff: null,
      });

      const refresh = { ...base, secondaryMetrics: ["fact__aov"] };
      const parent = asParent(scheduled.snapshot);
      const plan = await planRefresh(fixture, refresh, parent);

      expect(plan.main.snapshot.updateScope?.queriedMetricIds).toEqual([
        "fact__aov",
      ]);
      await expect(
        appRefusal({
          ...fixture,
          experiment: refresh,
          parent,
          plannedRunnerKind: "results",
        }),
      ).resolves.toEqual({
        outdatedReasons: expect.arrayContaining(["cuped", "metrics_changed"]),
        refusal: null,
      });
    });

    // The planner refuses on the app's Outdated reasons, so only the settings
    // it also compares could refuse an update the app offers.
    describe("agrees with the app's Outdated reasons", () => {
      const { generateExperimentResultQuerySql: generateSql } =
        jest.requireActual<
          typeof import("back-end/src/services/experimentResults/plan/newMetricsUpdateSqlIdentity")
        >(
          "back-end/src/services/experimentResults/plan/newMetricsUpdateSqlIdentity",
        );

      async function outdatedRefresh(
        fixture: ReturnType<typeof makeFixture>,
        {
          base: baseChanges = {},
          refresh: refreshChanges = {},
          editMetric,
          orgPrior,
          correction,
          pipeline,
        }: {
          base?: Partial<ExperimentInterface>;
          refresh?: Partial<ExperimentInterface>;
          // A definition edited after the base update.
          editMetric?: { id: string; changes: object };
          // The organization's default prior at the base update, then today.
          orgPrior?: {
            base: MetricPriorSettings;
            refresh: MetricPriorSettings;
          };
          // Frequentist, with the organization's correction method at the
          // base update, then today. A legacy parent recorded no method.
          correction?: {
            base: PValueCorrection;
            refresh: PValueCorrection;
            legacyParent?: boolean;
          };
          pipeline: "standard" | "incremental";
        },
      ) {
        const { context, datasource } = fixture;
        const setOrgPrior = (
          priorSettings: MetricPriorSettings | undefined,
        ) => {
          context.org.settings = {
            ...context.org.settings,
            metricDefaults: priorSettings ? { priorSettings } : undefined,
          };
        };
        setOrgPrior(orgPrior?.base);
        const setOrgCorrection = (pValueCorrection: PValueCorrection) => {
          context.org.settings = {
            ...context.org.settings,
            statsEngine: "frequentist",
            pValueCorrection,
          };
        };
        if (correction) setOrgCorrection(correction.base);
        const exposure = datasource.settings.queries?.exposure ?? [];
        if (pipeline === "incremental") {
          datasource.settings.pipelineSettings = {
            allowWriting: true,
            mode: "incremental",
          } as DataSourceInterface["settings"]["pipelineSettings"];
          assertIncrementalRefreshPrerequisitesMock.mockResolvedValue(
            undefined as never,
          );
        }
        context.logger = { warn: jest.fn() } as never;
        // @ts-expect-error -- the integration only reads `.datasource` here
        const integration = new BigQuery("", {
          type: "bigquery",
          settings: datasource.settings,
        });
        getSourceIntegrationObjectMock.mockReturnValue(integration);

        const variations = [
          { id: "var_0", key: "0", name: "Control" },
          { id: "var_1", key: "1", name: "Treatment" },
        ] as ExperimentInterface["variations"];
        const base = {
          ...fixture.experiment,
          variations,
          guardrailMetrics: [],
          ...baseChanges,
        };
        const parentPlan = await planExperimentResultsUpdate({
          context: context as never,
          experiment: base,
          datasource,
          dimension: undefined,
          phase: 0,
        });
        // The base update's run generates its SQL with the slices expanded.
        const metricMap = await getMetricMapMock(context);
        const factTableMap = await getFactTableMapMock(context);
        expandDerivedMetricsInMap({
          metricMap,
          factTableMap,
          experiment: base,
          metricGroups: await context.models.metricGroups.getAll(),
        });
        const sqlFor = (settings: ExperimentSnapshotSettings) =>
          generateSql(
            context,
            {
              snapshotType: "standard",
              snapshotSettings: settings,
              variationNames: getLatestPhaseVariations(base).map((v) => v.name),
              metricMap,
              factTableMap,
              queryParentId: "snp_parent",
              experimentQueryMetadata: null,
            },
            integration,
          );
        const storedSql = await sqlFor(parentPlan.main.snapshot.settings);
        const planned = asParent(parentPlan.main.snapshot);
        const parent = {
          ...planned,
          ...(correction?.legacyParent
            ? {
                analyses: planned.analyses.map((a) => ({
                  ...a,
                  settings: { ...a.settings, pValueCorrection: undefined },
                })),
              }
            : {}),
          ...(pipeline === "incremental"
            ? { runnerKind: "incremental-update" as const }
            : {}),
          queries: [...storedSql.keys()].map((name) => ({
            name,
            query: `qry_${name}`,
            status: "succeeded" as const,
          })),
        };
        findLatestSuccessfulOverallSnapshotMock.mockResolvedValue(parent);
        // Today's SQL is the SQL the base stored.
        jest
          .mocked(generateExperimentResultQuerySql)
          .mockResolvedValue(new Map(storedSql));
        if (pipeline === "incremental") {
          // The tables the parent left, with no metric cache yet.
          wireIncrementalRefreshState(context, {
            phaseDoc: {
              unitsTableFullName: "db.schema.units_exp_123",
              unitsMaxTimestamp: parent.settings.endDate,
              materializedBySnapshotId: parent.id,
              experimentSettingsHash:
                getExperimentSettingsHashForIncrementalRefresh(
                  parent.settings,
                  exposure,
                ),
              metricSources: [],
            },
          });
        }
        jest.mocked(getQueriesByIds).mockResolvedValue(
          [...storedSql].map(([name, query]) => ({
            id: `qry_${name}`,
            query,
          })) as Awaited<ReturnType<typeof getQueriesByIds>>,
        );

        if (editMetric) {
          const edited = new Map(
            [...(await getMetricMapMock(context))].map(([id, m]) => [
              id,
              id === editMetric.id
                ? ({ ...m, ...editMetric.changes } as ExperimentMetricInterface)
                : m,
            ]),
          );
          getMetricMapMock.mockImplementation(async () => new Map(edited));
        }
        setOrgPrior(orgPrior?.refresh);
        if (correction) setOrgCorrection(correction.refresh);

        jest.setSystemTime(refreshTime);
        const experiment = {
          ...fixture.experiment,
          variations,
          ...baseChanges,
          ...refreshChanges,
        };
        // The app reads today's definitions, not the planner's settings.
        const { outdatedReasons: reasons, refusal } = await appRefusal({
          context,
          datasource,
          experiment,
          parent,
          plannedRunnerKind:
            pipeline === "incremental" ? "incremental-update" : "results",
        });
        const offered = refusal === null;
        const plan = planExperimentResultsUpdate({
          context: context as never,
          experiment,
          datasource,
          dimension: undefined,
          phase: 0,
          updateScope: {
            kind: "new_metrics" as const,
            window: null,
            onRefusal: "fail",
          },
        });
        // Asserted by the caller, after the reasons.
        plan.catch(() => undefined);
        return { reasons, offered, plan };
      }

      // The pipeline can't run legacy metrics, so its base has none.
      describe.each<{
        pipeline: "standard" | "incremental";
        pipelineBase: Partial<ExperimentInterface>;
        runnerKind: string;
      }>([
        { pipeline: "standard", pipelineBase: {}, runnerKind: "results" },
        {
          pipeline: "incremental",
          pipelineBase: {
            goalMetrics: ["fact__revenue"],
            activationMetric: "",
          },
          runnerKind: "incremental-update",
        },
      ])(
        "on the $pipeline pipeline",
        ({ pipeline, pipelineBase, runnerKind }) => {
          it("plans a new-metrics update when added metrics are the only reason", async () => {
            const { reasons, offered, plan } = await outdatedRefresh(
              makeFixture(),
              { base: pipelineBase, pipeline },
            );

            expect(reasons).toEqual(["metrics_changed"]);
            expect(offered).toBe(true);
            await expect(plan).resolves.toMatchObject({
              main: {
                snapshot: {
                  runnerKind,
                  updateScope: { queriedMetricIds: ["fact__guard"] },
                },
              },
            });
          });

          it("refuses, and the app doesn't offer it, when CUPED is turned on for adjustable copied metrics", async () => {
            const { reasons, offered, plan } = await outdatedRefresh(
              makeFixture(),
              {
                base: { ...pipelineBase, regressionAdjustmentEnabled: false },
                refresh: { ...pipelineBase, regressionAdjustmentEnabled: true },
                pipeline,
              },
            );

            expect(reasons).toEqual(
              expect.arrayContaining(["metrics_changed", "cuped"]),
            );
            expect(offered).toBe(false);
            await expect(plan).rejects.toMatchObject({
              details: { reason: "settings_changed" },
            });
          });

          // Snapshots don't store a metric's direction, so this edit goes
          // unseen and the copied results keep the old one.
          it("plans it, and the app offers it, after an edit to a copied metric's direction", async () => {
            const { reasons, offered, plan } = await outdatedRefresh(
              makeFixture(),
              {
                base: pipelineBase,
                editMetric: { id: "fact__revenue", changes: { inverse: true } },
                pipeline,
              },
            );

            expect(reasons).toEqual(["metrics_changed"]);
            expect(offered).toBe(true);
            await expect(plan).resolves.toMatchObject({
              main: {
                snapshot: {
                  updateScope: { queriedMetricIds: ["fact__guard"] },
                },
              },
            });
          });

          // None of these edits reaches the SQL or the settings hash.
          it.each<{
            name: string;
            refresh?: Partial<ExperimentInterface>;
            editMetric?: { id: string; changes: object };
          }>([
            {
              name: "a copied metric's prior",
              editMetric: {
                id: "fact__revenue",
                changes: {
                  priorSettings: {
                    override: true,
                    proper: true,
                    mean: 0.1,
                    stddev: 0.2,
                  },
                },
              },
            },
            {
              name: "a copied metric's prior override in the experiment",
              refresh: {
                metricOverrides: [
                  {
                    id: "fact__revenue",
                    properPriorOverride: true,
                    properPriorEnabled: true,
                    properPriorMean: 0.1,
                    properPriorStdDev: 0.2,
                  },
                ],
              },
            },
            {
              name: "a copied metric's target MDE",
              refresh: {
                decisionFrameworkSettings: {
                  decisionFrameworkMetricOverrides: [
                    { id: "fact__revenue", targetMDE: 0.3 },
                  ],
                },
              },
            },
          ])(
            "refuses, and the app doesn't offer it, after an edit to $name",
            async ({ refresh, editMetric }) => {
              const { reasons, offered, plan } = await outdatedRefresh(
                makeFixture(),
                {
                  base: pipelineBase,
                  refresh: { ...pipelineBase, ...refresh },
                  editMetric,
                  pipeline,
                },
              );

              expect(reasons).toEqual(["metrics_changed"]);
              expect(offered).toBe(false);
              await expect(plan).rejects.toMatchObject({
                details: { reason: "settings_changed" },
              });
            },
          );

          // The stats engine reads each metric's prior resolved from the
          // organization's default, its definition and the experiment, which
          // both sides compare. The default reaches no other number.
          describe("after a change to the organization's default prior", () => {
            const orgPrior = {
              base: { override: false, proper: true, mean: 0, stddev: 0.444 },
              refresh: { override: false, proper: true, mean: 0, stddev: 0.3 },
            };
            const copiedMetricIds =
              pipeline === "standard"
                ? ["fact__revenue", "fact__clicks", "met_signup", "fact__aov"]
                : ["fact__revenue", "fact__aov"];
            const overridingPriors = (ids: string[]) => ({
              metricOverrides: ids.map((id) => ({
                id,
                // The fixture's own override of this metric's window.
                ...(id === "fact__aov"
                  ? { windowType: "conversion" as const, windowHours: 48 }
                  : {}),
                properPriorOverride: true,
                properPriorEnabled: true,
                properPriorMean: 0,
                properPriorStdDev: 0.5,
              })),
            });

            it("plans it, and the app offers it, when every copied metric overrides its prior in the experiment", async () => {
              const changes = {
                ...pipelineBase,
                ...overridingPriors(copiedMetricIds),
              };
              const { reasons, offered, plan } = await outdatedRefresh(
                makeFixture(),
                { base: changes, refresh: changes, orgPrior, pipeline },
              );

              expect(reasons).toEqual(["metrics_changed"]);
              expect(offered).toBe(true);
              await expect(plan).resolves.toMatchObject({
                main: {
                  snapshot: {
                    runnerKind,
                    updateScope: { queriedMetricIds: ["fact__guard"] },
                  },
                },
              });
            });

            // A fact metric on either pipeline, and a legacy one on the
            // standard pipeline, which can't run them incrementally.
            it.each(
              pipeline === "standard"
                ? ["fact__revenue", "met_signup"]
                : ["fact__revenue"],
            )(
              "refuses, and the app doesn't offer it, when %s follows the default",
              async (followerId) => {
                const changes = {
                  ...pipelineBase,
                  ...overridingPriors(
                    copiedMetricIds.filter((id) => id !== followerId),
                  ),
                };
                const { reasons, offered, plan } = await outdatedRefresh(
                  makeFixture(),
                  { base: changes, refresh: changes, orgPrior, pipeline },
                );

                expect(reasons).toEqual(["metrics_changed"]);
                expect(offered).toBe(false);
                await expect(plan).rejects.toMatchObject({
                  details: { reason: "settings_changed" },
                });
              },
            );
          });
        },
      );

      // The update corrects copied and new goal metrics together with the
      // method the parent recorded. A parent saved before methods were
      // recorded can't be extended.
      describe("with a frequentist correction method", () => {
        it("refuses, and the app doesn't offer it, when the parent's method was turned off", async () => {
          const { reasons, offered, plan } = await outdatedRefresh(
            makeFixture(),
            {
              correction: { base: "holm-bonferroni", refresh: null },
              pipeline: "standard",
            },
          );

          expect(reasons).toEqual(["metrics_changed", "p_value_correction"]);
          expect(offered).toBe(false);
          await expect(plan).rejects.toMatchObject({
            details: { reason: "settings_changed" },
          });
        });

        // No Outdated reason covers it: a method that was never recorded is
        // never out of date.
        it.each<{ name: string; refresh: PValueCorrection }>([
          { name: "while a correction applies", refresh: "holm-bonferroni" },
          { name: "while none applies", refresh: null },
        ])(
          "refuses, and the app doesn't offer it, for a parent that recorded no method, $name",
          async ({ refresh }) => {
            const { reasons, offered, plan } = await outdatedRefresh(
              makeFixture(),
              {
                correction: { base: null, refresh, legacyParent: true },
                pipeline: "standard",
              },
            );

            expect(reasons).toEqual(["metrics_changed"]);
            expect(offered).toBe(false);
            await expect(plan).rejects.toMatchObject({
              details: { reason: "settings_changed" },
            });
          },
        );
      });
    });
  });
});
