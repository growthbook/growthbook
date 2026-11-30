import { ExperimentMetricInterface } from "shared/experiments";
import { DataSourceInterface } from "shared/types/datasource";
import { DimensionInterface } from "shared/types/dimension";
import { ExperimentInterface } from "shared/types/experiment";
import {
  ExperimentSnapshotAnalysisSettings,
  ExperimentSnapshotInterface,
  ExperimentSnapshotSettings,
  SnapshotQueryRunnerKind,
} from "shared/types/experiment-snapshot";
import { buildAnalysisKey } from "shared/snapshot-analysis-chunks";
import { MetricSnapshotSettings } from "shared/types/report";
import { ApiReqContext } from "back-end/types/api";
import {
  createSnapshotFromPlan,
  PlannedExperimentSnapshot,
  startQueuedBreakdown,
} from "back-end/src/services/experiments";
import { updateExperiment } from "back-end/src/models/ExperimentModel";
import {
  createExperimentSnapshotModel,
  findQueuedSnapshotId,
  startQueuedSnapshot,
} from "back-end/src/models/ExperimentSnapshotModel";
import { getDataSourceById } from "back-end/src/models/DataSourceModel";
import { getSourceIntegrationObject } from "back-end/src/services/datasource";
import { updateExperimentDashboards } from "back-end/src/enterprise/services/dashboards";
import { interruptIncrementalReaders } from "back-end/src/services/snapshotCancellation";
import { ExperimentResultsQueryRunner } from "back-end/src/queryRunners/ExperimentResultsQueryRunner";
import { ExperimentIncrementalRefreshQueryRunner } from "back-end/src/queryRunners/ExperimentIncrementalRefreshQueryRunner";
import { ExperimentIncrementalRefreshExploratoryQueryRunner } from "back-end/src/queryRunners/ExperimentIncrementalRefreshExploratoryQueryRunner";
import { FactTableMap } from "back-end/src/models/FactTableModel";
import { resolvePrecomputedUnitDimensions } from "back-end/src/services/dimensions";
import {
  QueuedSnapshotSupersededError,
  SnapshotInProgressError,
} from "back-end/src/util/errors";

jest.mock("back-end/src/models/ExperimentModel", () => ({
  updateExperiment: jest.fn(),
}));

jest.mock("back-end/src/models/ExperimentSnapshotModel", () => ({
  createExperimentSnapshotModel: jest.fn(),
  deleteQueuedSnapshots: jest.fn(),
  findQueuedSnapshotId: jest.fn(),
  startQueuedSnapshot: jest.fn(),
  updateSnapshot: jest.fn(),
}));

jest.mock("back-end/src/models/DataSourceModel", () => ({
  getDataSourceById: jest.fn(),
}));

jest.mock("back-end/src/models/MetricModel", () => ({
  getMetricMap: jest.fn().mockResolvedValue(new Map()),
}));

jest.mock("back-end/src/models/FactTableModel", () => ({
  getFactTableMap: jest.fn().mockResolvedValue(new Map()),
}));

jest.mock("back-end/src/services/dimensions", () => ({
  ...jest.requireActual("back-end/src/services/dimensions"),
  resolvePrecomputedUnitDimensions: jest.fn(),
}));

jest.mock("back-end/src/services/datasource", () => ({
  getIntegrationFromDatasourceId: jest.fn(),
  getSourceIntegrationObject: jest.fn(),
}));

jest.mock("back-end/src/enterprise/services/dashboards", () => ({
  updateExperimentDashboards: jest.fn(),
}));

jest.mock("back-end/src/services/snapshotCancellation", () => ({
  interruptIncrementalReaders: jest.fn(),
}));

jest.mock("back-end/src/queryRunners/ExperimentResultsQueryRunner", () => ({
  ExperimentResultsQueryRunner: jest
    .fn()
    .mockImplementation((ctx, snapshot) => ({
      model: snapshot,
      startAnalysis: jest.fn(),
      setExperimentUpdateExecutionLogger: jest.fn(),
    })),
}));

jest.mock(
  "back-end/src/queryRunners/ExperimentIncrementalRefreshQueryRunner",
  () => ({
    ExperimentIncrementalRefreshQueryRunner: jest
      .fn()
      .mockImplementation((ctx, snapshot) => ({
        model: snapshot,
        startAnalysis: jest.fn(),
        setExperimentUpdateExecutionLogger: jest.fn(),
      })),
  }),
);

jest.mock(
  "back-end/src/queryRunners/ExperimentIncrementalRefreshExploratoryQueryRunner",
  () => ({
    ExperimentIncrementalRefreshExploratoryQueryRunner: jest
      .fn()
      .mockImplementation((ctx, snapshot) => ({
        model: snapshot,
        startAnalysis: jest.fn(),
        setExperimentUpdateExecutionLogger: jest.fn(),
      })),
  }),
);

const updateExperimentMock = updateExperiment as jest.MockedFunction<
  typeof updateExperiment
>;
const createExperimentSnapshotModelMock =
  createExperimentSnapshotModel as jest.MockedFunction<
    typeof createExperimentSnapshotModel
  >;
const findQueuedSnapshotIdMock = findQueuedSnapshotId as jest.MockedFunction<
  typeof findQueuedSnapshotId
>;
const startQueuedSnapshotMock = startQueuedSnapshot as jest.MockedFunction<
  typeof startQueuedSnapshot
>;
const resolvePrecomputedUnitDimensionsMock =
  resolvePrecomputedUnitDimensions as jest.MockedFunction<
    typeof resolvePrecomputedUnitDimensions
  >;
const getDataSourceByIdMock = getDataSourceById as jest.MockedFunction<
  typeof getDataSourceById
>;
const getSourceIntegrationObjectMock =
  getSourceIntegrationObject as jest.MockedFunction<
    typeof getSourceIntegrationObject
  >;
const updateExperimentDashboardsMock =
  updateExperimentDashboards as jest.MockedFunction<
    typeof updateExperimentDashboards
  >;

const interruptIncrementalReadersMock =
  interruptIncrementalReaders as jest.MockedFunction<
    typeof interruptIncrementalReaders
  >;

const resultsQueryRunnerMock =
  ExperimentResultsQueryRunner as unknown as jest.Mock;
const incrementalQueryRunnerMock =
  ExperimentIncrementalRefreshQueryRunner as unknown as jest.Mock;
const exploratoryQueryRunnerMock =
  ExperimentIncrementalRefreshExploratoryQueryRunner as unknown as jest.Mock;

function makeContext(): ApiReqContext {
  return {
    org: {
      id: "org_123",
      settings: {},
    },
    logger: {
      info: jest.fn(),
      warn: jest.fn(),
      error: jest.fn(),
      debug: jest.fn(),
    },
    models: {
      metricGroups: {
        getAll: jest.fn().mockResolvedValue([]),
      },
      incrementalRefresh: {
        acquireLock: jest.fn().mockResolvedValue(true),
        acquireReaderLock: jest.fn().mockResolvedValue(true),
        releaseLock: jest.fn().mockResolvedValue(undefined),
        getByExperimentIdAndPhase: jest.fn().mockResolvedValue(null),
        getLegacyByExperimentIdWithoutPhase: jest.fn().mockResolvedValue(null),
      },
      dags: {
        create: jest.fn().mockResolvedValue(undefined),
      },
      experimentSignals: {
        create: jest.fn().mockResolvedValue(undefined),
        deleteQueued: jest.fn().mockResolvedValue(undefined),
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

type MakePlanOverrides = Omit<
  Partial<PlannedExperimentSnapshot>,
  "snapshot"
> & {
  runnerKind?: SnapshotQueryRunnerKind;
  snapshot?: Partial<PlannedExperimentSnapshot["snapshot"]>;
};

function makePlan({
  runnerKind = "results",
  snapshot: snapshotOverrides,
  ...overrides
}: MakePlanOverrides = {}): PlannedExperimentSnapshot {
  const defaultAnalysisSettings = makeAnalysisSettings();
  return {
    snapshot: {
      id: "snp_123",
      organization: "org_123",
      experiment: "exp_123",
      runStarted: new Date("2025-02-01T00:00:00.000Z"),
      error: "",
      dateCreated: new Date("2025-02-01T00:00:00.000Z"),
      phase: 0,
      queries: [],
      dimension: null,
      settings: {} as ExperimentSnapshotSettings,
      type: "standard",
      triggeredBy: "manual",
      unknownVariations: [],
      multipleExposures: 0,
      analyses: [
        {
          analysisKey: buildAnalysisKey(),
          dateCreated: new Date("2025-02-01T00:00:00.000Z"),
          results: [],
          settings: defaultAnalysisSettings,
          status: "running",
        },
      ],
      status: "running",
      ...snapshotOverrides,
      runnerKind,
    },
    useCache: true,
    fullRefresh: false,
    settingsForSnapshotMetrics: [] as MetricSnapshotSettings[],
    incrementalFallbackReason: null,
    fullRefreshReason: null,
    ...overrides,
  };
}

describe("snapshot lifecycle", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    getDataSourceByIdMock.mockResolvedValue(makeDatasource());
    getSourceIntegrationObjectMock.mockReturnValue({} as never);
    createExperimentSnapshotModelMock.mockImplementation(
      async ({ data }) => data as ExperimentSnapshotInterface,
    );
    findQueuedSnapshotIdMock.mockResolvedValue(null);
    resolvePrecomputedUnitDimensionsMock.mockImplementation(
      async ({ dimensionIds }) => ({
        dimensions: dimensionIds.map((id) => ({ id }) as DimensionInterface),
        skipped: [],
      }),
    );
  });

  it("creates a standard snapshot, starts analysis, and refreshes dashboards", async () => {
    const context = makeContext();
    const experiment = makeExperiment();
    const plan = makePlan();
    const metricMap = new Map<string, ExperimentMetricInterface>();
    const factTableMap = new Map() as FactTableMap;

    await createSnapshotFromPlan({
      plan,
      context,
      experiment,
      metricMap,
      factTableMap,
    });

    expect(updateExperimentMock).toHaveBeenCalledWith({
      context,
      experiment,
      changes: expect.objectContaining({
        lastSnapshotAttempt: expect.any(Date),
        nextSnapshotAttempt: expect.any(Date),
        autoSnapshots: true,
      }),
    });
    expect(createExperimentSnapshotModelMock).toHaveBeenCalledWith({
      context,
      data: plan.snapshot,
    });
    expect(resultsQueryRunnerMock).toHaveBeenCalledWith(
      context,
      plan.snapshot,
      expect.any(Object),
      true,
    );

    const queryRunner = resultsQueryRunnerMock.mock.results[0].value;
    expect(queryRunner.setExperimentUpdateExecutionLogger).toHaveBeenCalledWith(
      expect.objectContaining({
        plan: expect.objectContaining({ runnerKind: "results" }),
      }),
    );
    expect(queryRunner.startAnalysis).toHaveBeenCalledWith(
      expect.objectContaining({
        snapshotType: "standard",
        snapshotSettings: plan.snapshot.settings,
        metricMap,
        factTableMap,
        queryParentId: plan.snapshot.id,
      }),
    );
    expect(updateExperimentDashboardsMock).toHaveBeenCalledWith(
      expect.objectContaining({
        context,
        experiment,
        mainSnapshot: plan.snapshot,
        metricMap,
        factTableMap,
      }),
    );
  });

  it("does not refresh dashboards for manual dashboard snapshots", async () => {
    const context = makeContext();
    const experiment = makeExperiment();
    const plan = makePlan({
      snapshot: {
        ...makePlan().snapshot,
        triggeredBy: "manual-dashboard",
      },
    });

    await createSnapshotFromPlan({
      plan,
      context,
      experiment,
      metricMap: new Map<string, ExperimentMetricInterface>(),
      factTableMap: new Map() as FactTableMap,
    });

    expect(updateExperimentDashboardsMock).not.toHaveBeenCalled();
  });

  it.each([
    ["incremental-full", false, "full"],
    ["incremental-update", true, "update"],
  ] as const)(
    "uses the shared incremental runner for %s and derives the run mode from the kind",
    async (runnerKind, plannedFullRefresh, expectedMode) => {
      const context = makeContext();
      const experiment = makeExperiment();
      const plan = makePlan({
        runnerKind,
        fullRefresh: plannedFullRefresh,
      });

      await createSnapshotFromPlan({
        plan,
        context,
        experiment,
        metricMap: new Map<string, ExperimentMetricInterface>(),
        factTableMap: new Map() as FactTableMap,
      });

      expect(incrementalQueryRunnerMock).toHaveBeenCalledWith(
        context,
        plan.snapshot,
        expect.any(Object),
        false,
      );
      const queryRunner = incrementalQueryRunnerMock.mock.results[0].value;
      expect(queryRunner.startAnalysis).toHaveBeenCalledWith(
        expect.objectContaining({
          experimentId: experiment.id,
          mode: { kind: expectedMode },
          snapshotType: "standard",
        }),
      );
    },
  );

  it("uses the exploratory incremental runner for exploratory snapshots", async () => {
    const context = makeContext();
    const experiment = makeExperiment();
    const plan = makePlan({
      runnerKind: "incremental-exploratory",
      snapshot: {
        ...makePlan().snapshot,
        type: "exploratory",
        dimension: "country",
      },
    });

    await createSnapshotFromPlan({
      plan,
      context,
      experiment,
      metricMap: new Map<string, ExperimentMetricInterface>(),
      factTableMap: new Map() as FactTableMap,
    });

    expect(exploratoryQueryRunnerMock).toHaveBeenCalledWith(
      context,
      plan.snapshot,
      expect.any(Object),
      false,
    );

    const queryRunner = exploratoryQueryRunnerMock.mock.results[0].value;
    expect(queryRunner.startAnalysis).toHaveBeenCalledWith(
      expect.objectContaining({
        experimentId: experiment.id,
        snapshotType: "exploratory",
      }),
    );
    expect(updateExperimentDashboardsMock).not.toHaveBeenCalled();
  });

  it("skips scheduling exploratory bandit snapshots", async () => {
    const context = makeContext();
    const experiment = makeExperiment({
      type: "multi-armed-bandit",
      banditBurnInValue: 1,
      banditBurnInUnit: "days",
      banditScheduleValue: 1,
      banditScheduleUnit: "days",
    });
    const plan = makePlan({
      snapshot: {
        ...makePlan().snapshot,
        type: "exploratory",
      },
    });

    await createSnapshotFromPlan({
      plan,
      context,
      experiment,
      metricMap: new Map<string, ExperimentMetricInterface>(),
      factTableMap: new Map() as FactTableMap,
    });

    expect(updateExperimentMock).not.toHaveBeenCalled();
    expect(resultsQueryRunnerMock).toHaveBeenCalled();
  });

  describe("incremental refresh lock", () => {
    it.each(["incremental-full", "incremental-update"] as const)(
      "acquires the lock as the writer and interrupts readers before starting a %s snapshot",
      async (runnerKind) => {
        const context = makeContext();
        const experiment = makeExperiment();
        const plan = makePlan({ runnerKind });

        await createSnapshotFromPlan({
          plan,
          context,
          experiment,
          metricMap: new Map<string, ExperimentMetricInterface>(),
          factTableMap: new Map() as FactTableMap,
        });

        expect(
          context.models.incrementalRefresh.acquireLock,
        ).toHaveBeenCalledWith({
          experimentId: experiment.id,
          phase: plan.snapshot.phase,
          snapshotId: plan.snapshot.id,
          legacyExperimentSettingsHash: expect.any(String),
        });
        expect(interruptIncrementalReadersMock).toHaveBeenCalledWith(
          context,
          experiment.id,
          plan.snapshot.id,
        );
        expect(
          interruptIncrementalReadersMock.mock.invocationCallOrder[0],
        ).toBeLessThan(incrementalQueryRunnerMock.mock.invocationCallOrder[0]);
      },
    );

    it("acquires the lock as a reader for an incremental-exploratory snapshot", async () => {
      const context = makeContext();
      const experiment = makeExperiment();
      const plan = makePlan({
        runnerKind: "incremental-exploratory",
        snapshot: { type: "exploratory", dimension: "country" },
      });

      await createSnapshotFromPlan({
        plan,
        context,
        experiment,
        metricMap: new Map<string, ExperimentMetricInterface>(),
        factTableMap: new Map() as FactTableMap,
      });

      expect(
        context.models.incrementalRefresh.acquireReaderLock,
      ).toHaveBeenCalledWith({
        experimentId: experiment.id,
        phase: plan.snapshot.phase,
        snapshotId: plan.snapshot.id,
        legacyExperimentSettingsHash: expect.any(String),
        request: { type: "dimension", dimension: "country" },
      });
      expect(
        context.models.incrementalRefresh.acquireLock,
      ).not.toHaveBeenCalled();
      expect(interruptIncrementalReadersMock).not.toHaveBeenCalled();
    });

    it("releases the writer lock and starts nothing when readers cannot be interrupted", async () => {
      const context = makeContext();
      const experiment = makeExperiment();
      const plan = makePlan({ runnerKind: "incremental-update" });
      interruptIncrementalReadersMock.mockRejectedValueOnce(
        new Error("Mongo unavailable"),
      );

      await expect(
        createSnapshotFromPlan({
          plan,
          context,
          experiment,
          metricMap: new Map<string, ExperimentMetricInterface>(),
          factTableMap: new Map() as FactTableMap,
        }),
      ).rejects.toThrow("Mongo unavailable");

      expect(
        context.models.incrementalRefresh.releaseLock,
      ).toHaveBeenCalledWith(experiment.id, plan.snapshot.id);
      expect(incrementalQueryRunnerMock).not.toHaveBeenCalled();
      expect(createExperimentSnapshotModelMock).not.toHaveBeenCalled();
    });

    it.each([
      { holder: "snp_running", details: { snapshotId: "snp_running" } },
      { holder: "irdel_phase", details: {} },
      { holder: null, details: {} },
    ])(
      "refuses a normal update while $holder holds the lock, naming only a snapshot",
      async ({ holder, details }) => {
        const context = makeContext();
        Object.assign(context.models.incrementalRefresh, {
          acquireLock: jest.fn().mockResolvedValue(false),
          getByExperimentIdAndPhase: jest
            .fn()
            .mockResolvedValue({ currentExecutionSnapshotId: holder }),
        });
        const plan = makePlan({ runnerKind: "incremental-update" });

        const promise = createSnapshotFromPlan({
          plan,
          context,
          experiment: makeExperiment(),
          metricMap: new Map<string, ExperimentMetricInterface>(),
          factTableMap: new Map() as FactTableMap,
        });

        await expect(promise).rejects.toBeInstanceOf(SnapshotInProgressError);
        await expect(promise).rejects.toMatchObject({
          status: 409,
          code: "snapshot_in_progress",
        });
        await promise.catch((error: SnapshotInProgressError) =>
          expect(error.details).toEqual(details),
        );
        expect(incrementalQueryRunnerMock).not.toHaveBeenCalled();
        expect(createExperimentSnapshotModelMock).not.toHaveBeenCalled();
      },
    );

    it("releases lock when snapshot creation fails", async () => {
      const context = makeContext();
      const experiment = makeExperiment();
      const plan = makePlan({ runnerKind: "incremental-full" });

      // Make snapshot creation throw
      createExperimentSnapshotModelMock.mockRejectedValueOnce(
        new Error("DB write failed"),
      );

      await expect(
        createSnapshotFromPlan({
          plan,
          context,
          experiment,
          metricMap: new Map<string, ExperimentMetricInterface>(),
          factTableMap: new Map() as FactTableMap,
        }),
      ).rejects.toThrow("DB write failed");

      expect(
        context.models.incrementalRefresh.releaseLock,
      ).toHaveBeenCalledWith(experiment.id, plan.snapshot.id);
    });

    describe("queued breakdowns", () => {
      const args = (context: ApiReqContext) => ({
        context,
        experiment: makeExperiment({
          precomputedUnitDimensionIds: ["dim_a", "dim_a", "dim_b"],
        }),
        metricMap: new Map<string, ExperimentMetricInterface>(),
        factTableMap: new Map() as FactTableMap,
      });
      const queuedPlan = (sourceSnapshotId: string) =>
        makePlan({
          runnerKind: "incremental-exploratory",
          snapshot: {
            type: "exploratory",
            dimension: "dim_a",
            status: "queued",
            sourceSnapshotId,
          },
        });

      it("queues one breakdown per dimension and a DAG to start them", async () => {
        const context = makeContext();
        const plan = makePlan({ runnerKind: "incremental-update" });

        await createSnapshotFromPlan({ plan, ...args(context) });

        const created = createExperimentSnapshotModelMock.mock.calls.map(
          ([{ data }]) => data,
        );
        expect(created.map((s) => [s.dimension, s.status])).toEqual([
          [null, "running"],
          ["dim_a", "queued"],
          ["dim_b", "queued"],
        ]);
        expect(created[1]).toMatchObject({
          type: "exploratory",
          triggeredBy: "dag",
          runnerKind: "incremental-exploratory",
          sourceSnapshotId: plan.snapshot.id,
          runStarted: null,
        });
        expect(context.models.dags.create).toHaveBeenCalledWith({
          status: "active",
          nodes: [
            expect.objectContaining({
              id: "main",
              targetId: plan.snapshot.id,
              dependsOn: [],
              maxAttempts: 1,
            }),
            expect.objectContaining({
              id: "dim_a",
              targetId: created[1].id,
              dependsOn: ["main"],
              maxAttempts: 3,
            }),
            expect.objectContaining({ id: "dim_b", targetId: created[2].id }),
            {
              id: "signals",
              dependsOn: ["dim_a", "dim_b"],
              type: "experiment-signals",
              targetId: expect.stringMatching(/^sig_/),
              previousTargetIds: [],
              maxAttempts: 2,
              startWhen: "any-succeeded",
            },
          ],
        });
        const [{ nodes }] = (context.models.dags.create as jest.Mock).mock
          .calls[0];
        expect(context.models.experimentSignals.create).toHaveBeenCalledWith({
          id: nodes[3].targetId,
          experiment: "exp_123",
          phase: 0,
          snapshotId: plan.snapshot.id,
          status: "queued",
        });
        // Only the Overall Results snapshot starts now
        expect(incrementalQueryRunnerMock).toHaveBeenCalledTimes(1);
        expect(exploratoryQueryRunnerMock).not.toHaveBeenCalled();
      });

      it("does not queue a dimension that was deleted or no longer fits", async () => {
        const context = makeContext();
        resolvePrecomputedUnitDimensionsMock.mockResolvedValue({
          dimensions: [{ id: "dim_b" } as DimensionInterface],
          skipped: [{ reason: "not-found", dimensionId: "dim_a" }],
        });

        await createSnapshotFromPlan({
          plan: makePlan({ runnerKind: "incremental-update" }),
          ...args(context),
        });

        expect(
          createExperimentSnapshotModelMock.mock.calls.map(
            ([{ data }]) => data.dimension,
          ),
        ).toEqual([null, "dim_b"]);
        expect(context.models.dags.create).toHaveBeenCalledWith({
          status: "active",
          nodes: [
            expect.objectContaining({ id: "main" }),
            expect.objectContaining({ id: "dim_b" }),
            expect.objectContaining({ id: "signals", dependsOn: ["dim_b"] }),
          ],
        });
      });

      it("still runs the Overall Results update when the DAG cannot be stored, queueing nothing", async () => {
        const context = makeContext();
        (context.models.dags.create as jest.Mock).mockRejectedValue(
          new Error("Mongo unavailable"),
        );
        const plan = makePlan({ runnerKind: "incremental-update" });

        await createSnapshotFromPlan({ plan, ...args(context) });

        expect(
          createExperimentSnapshotModelMock.mock.calls.map(
            ([{ data }]) => data.status,
          ),
        ).toEqual(["running"]);
        expect(context.models.experimentSignals.create).not.toHaveBeenCalled();
        expect(incrementalQueryRunnerMock).toHaveBeenCalledTimes(1);
      });

      it("deletes the signals the previous update left queued", async () => {
        const context = makeContext();

        await createSnapshotFromPlan({
          plan: makePlan({ runnerKind: "incremental-update" }),
          ...args(context),
        });

        expect(
          context.models.experimentSignals.deleteQueued,
        ).toHaveBeenCalledWith({ experiment: "exp_123", phase: 0 });
      });

      it("queues no signals for an update without breakdowns", async () => {
        const context = makeContext();

        await createSnapshotFromPlan({
          plan: makePlan({ runnerKind: "incremental-update" }),
          ...args(context),
          experiment: makeExperiment(),
        });

        expect(context.models.dags.create).not.toHaveBeenCalled();
        expect(context.models.experimentSignals.create).not.toHaveBeenCalled();
      });

      it("stores the DAG before the snapshots it starts, and runs the update if storing one fails", async () => {
        const context = makeContext();
        createExperimentSnapshotModelMock
          .mockImplementationOnce(
            async ({ data }) => data as ExperimentSnapshotInterface,
          )
          .mockRejectedValueOnce(new Error("Mongo unavailable"));

        await createSnapshotFromPlan({
          plan: makePlan({ runnerKind: "incremental-update" }),
          ...args(context),
        });

        expect(
          (context.models.dags.create as jest.Mock).mock.invocationCallOrder[0],
        ).toBeLessThan(
          createExperimentSnapshotModelMock.mock.invocationCallOrder[1],
        );
        expect(incrementalQueryRunnerMock).toHaveBeenCalledTimes(1);
      });

      it("refuses a run of a breakdown that is already queued", async () => {
        const context = makeContext();
        findQueuedSnapshotIdMock.mockResolvedValue("snp_queued");

        await expect(
          createSnapshotFromPlan({
            plan: makePlan({
              snapshot: { type: "exploratory", dimension: "dim_a" },
            }),
            ...args(context),
          }),
        ).rejects.toMatchObject({
          code: "snapshot_in_progress",
          details: { snapshotId: "snp_queued" },
        });

        expect(createExperimentSnapshotModelMock).not.toHaveBeenCalled();
      });

      it("lets a dashboard run a breakdown that is already queued", async () => {
        const context = makeContext();
        findQueuedSnapshotIdMock.mockResolvedValue("snp_queued");

        for (const triggeredBy of [
          "update-dashboards",
          "manual-dashboard",
        ] as const) {
          await createSnapshotFromPlan({
            plan: makePlan({
              snapshot: {
                type: "exploratory",
                dimension: "dim_a",
                triggeredBy,
              },
            }),
            ...args(context),
          });
        }

        expect(createExperimentSnapshotModelMock).toHaveBeenCalledTimes(2);
      });

      it("starts a queued breakdown in place when its source built the tables", async () => {
        const context = makeContext();
        (
          context.models.incrementalRefresh
            .getByExperimentIdAndPhase as jest.Mock
        ).mockResolvedValue({ materializedBySnapshotId: "snp_main" });
        const queued = queuedPlan("snp_main").snapshot;
        startQueuedSnapshotMock.mockResolvedValue({
          ...queued,
          status: "running",
        });

        await startQueuedBreakdown({
          queued,
          context,
          experiment: makeExperiment(),
        });

        expect(startQueuedSnapshotMock).toHaveBeenCalledWith(
          context,
          queued.id,
        );
        expect(
          context.models.incrementalRefresh.acquireReaderLock,
        ).toHaveBeenCalledTimes(1);
        expect(createExperimentSnapshotModelMock).not.toHaveBeenCalled();
        expect(updateExperimentMock).not.toHaveBeenCalled();
        expect(exploratoryQueryRunnerMock).toHaveBeenCalledWith(
          context,
          expect.objectContaining({ id: queued.id, status: "running" }),
          expect.any(Object),
          false,
        );
      });

      it("does not start a queued breakdown whose source did not build the tables", async () => {
        const context = makeContext();
        (
          context.models.incrementalRefresh
            .getByExperimentIdAndPhase as jest.Mock
        ).mockResolvedValue({ materializedBySnapshotId: "snp_newer" });
        const queued = queuedPlan("snp_main").snapshot;

        await expect(
          startQueuedBreakdown({
            queued,
            context,
            experiment: makeExperiment(),
          }),
        ).rejects.toThrow(QueuedSnapshotSupersededError);

        expect(startQueuedSnapshotMock).not.toHaveBeenCalled();
        expect(exploratoryQueryRunnerMock).not.toHaveBeenCalled();
        expect(
          context.models.incrementalRefresh.releaseLock,
        ).toHaveBeenCalledWith("exp_123", queued.id);
      });
    });

    it("does not acquire lock for non-incremental plans", async () => {
      const context = makeContext();
      const experiment = makeExperiment();
      const plan = makePlan({ runnerKind: "results" });

      await createSnapshotFromPlan({
        plan,
        context,
        experiment,
        metricMap: new Map<string, ExperimentMetricInterface>(),
        factTableMap: new Map() as FactTableMap,
      });

      expect(
        context.models.incrementalRefresh.acquireLock,
      ).not.toHaveBeenCalled();
      expect(resultsQueryRunnerMock).toHaveBeenCalled();
    });

    describe("for a new-metrics update", () => {
      const cutoff = new Date("2025-02-01T00:00:00.000Z");
      const refreshPlan = () =>
        makePlan({
          runnerKind: "incremental-update",
          snapshot: {
            settings: {
              endDate: cutoff,
              endDateIsCutoff: true,
            } as ExperimentSnapshotSettings,
            updateScope: {
              kind: "new_metrics" as const,
              parentSnapshotId: "snp_base",
              queriedMetricIds: ["met_new"],
              base: {
                dateCreated: cutoff,
                runStarted: null,
                cutoffDate: cutoff,
              },
            },
          },
        });
      const run = (
        context: ApiReqContext,
        experiment: ExperimentInterface = makeExperiment(),
      ) =>
        createSnapshotFromPlan({
          plan: refreshPlan(),
          context,
          experiment,
          metricMap: new Map<string, ExperimentMetricInterface>(),
          factTableMap: new Map() as FactTableMap,
        });

      it("queries only the new metrics up to the plan's cutoff, even after the phase ended", async () => {
        const context = makeContext();
        Object.assign(context.models.incrementalRefresh, {
          getLockedBySnapshotId: jest.fn().mockResolvedValue({
            unitsTableFullName: "t_units",
            unitsMaxTimestamp: cutoff,
            materializedBySnapshotId: "snp_base",
            metricSources: [],
          }),
        });
        const experiment = makeExperiment({
          phases: [
            {
              dateStarted: new Date("2025-01-01T00:00:00.000Z"),
              dateEnded: new Date("2025-03-01T00:00:00.000Z"),
              variationWeights: [0.5, 0.5],
            },
          ] as ExperimentInterface["phases"],
        });

        await run(context, experiment);

        const queryRunner = incrementalQueryRunnerMock.mock.results[0].value;
        expect(queryRunner.startAnalysis).toHaveBeenCalledWith(
          expect.objectContaining({
            incrementalRefreshStartTime: cutoff,
            mode: { kind: "update" },
          }),
        );
      });

      it("queues every pre-computed breakdown in full, dated as the results it adds metrics to", async () => {
        const context = makeContext();
        Object.assign(context.models.incrementalRefresh, {
          getLockedBySnapshotId: jest.fn().mockResolvedValue({
            unitsTableFullName: "t_units",
            materializedBySnapshotId: "snp_base",
          }),
        });
        const plan = refreshPlan();
        plan.snapshot.dateCreated = new Date("2025-02-01T03:00:00.000Z");
        const baseDateCreated = new Date("2025-01-31T20:00:00.000Z");
        if (plan.snapshot.updateScope) {
          plan.snapshot.updateScope.base.dateCreated = baseDateCreated;
        }

        await createSnapshotFromPlan({
          plan,
          context,
          experiment: makeExperiment({
            precomputedUnitDimensionIds: ["dim_a", "dim_b"],
          }),
          metricMap: new Map<string, ExperimentMetricInterface>(),
          factTableMap: new Map() as FactTableMap,
        });

        const [update, ...queued] =
          createExperimentSnapshotModelMock.mock.calls.map(
            ([{ data }]) => data,
          );
        expect(update.updateScope?.kind).toBe("new_metrics");
        expect(queued.map((s) => [s.dimension, s.status])).toEqual([
          ["dim_a", "queued"],
          ["dim_b", "queued"],
        ]);
        for (const breakdown of queued) {
          expect(breakdown).toMatchObject({
            sourceSnapshotId: plan.snapshot.id,
            sourceSnapshotDateCreated: baseDateCreated,
            sourceSnapshotEndDate: cutoff,
            settings: { endDate: cutoff, endDateIsCutoff: true },
          });
          expect(breakdown.updateScope).toBeUndefined();
        }
      });
    });

    it("does not release lock on failure for non-incremental plans", async () => {
      const context = makeContext();
      const experiment = makeExperiment();
      const plan = makePlan({ runnerKind: "results" });

      createExperimentSnapshotModelMock.mockRejectedValueOnce(
        new Error("DB write failed"),
      );

      await expect(
        createSnapshotFromPlan({
          plan,
          context,
          experiment,
          metricMap: new Map<string, ExperimentMetricInterface>(),
          factTableMap: new Map() as FactTableMap,
        }),
      ).rejects.toThrow("DB write failed");

      expect(
        context.models.incrementalRefresh.releaseLock,
      ).not.toHaveBeenCalled();
    });
  });
});
