import {
  DEFAULT_DIMENSION_FINDINGS_SETTINGS,
  getPendingDimensionFindingsEntry,
} from "shared/enterprise";
import { ExperimentMetricInterface } from "shared/experiments";
import { DataSourceInterface } from "shared/types/datasource";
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
  startPlannedResultsUpdate,
  PlannedResultsUpdate,
  PlannedSnapshot,
  startQueuedBreakdown,
} from "back-end/src/services/experiments";
import { updateExperiment } from "back-end/src/models/ExperimentModel";
import {
  createExperimentSnapshotModel,
  deleteQueuedSnapshots,
  finalizeSnapshotIfRunning,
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
import { RUN_DAG_TICK } from "back-end/src/services/dagTicks";
import { findAgendaJobs } from "back-end/test/agenda-helpers";
import { getAgendaInstance } from "back-end/src/services/queueing";
import {
  connectTestMongo,
  disconnectTestMongo,
} from "back-end/test/test-helpers";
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
  finalizeSnapshotIfRunning: jest.fn(),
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
        waitForResults: () => runFinished,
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
    hasPremiumFeature: jest.fn().mockReturnValue(true),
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
        getLockedBySnapshotId: jest.fn().mockResolvedValue(null),
      },
      dags: {
        create: jest.fn().mockResolvedValue({ id: "dag_1" }),
      },
      dimensionFindings: {
        create: jest.fn().mockResolvedValue({ id: "dfnd_123" }),
        generateId: jest.fn(() => "dfnd_123"),
        deleteBySnapshotIds: jest.fn().mockResolvedValue(undefined),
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

type MakePlanOverrides = Omit<Partial<PlannedSnapshot>, "snapshot"> &
  Partial<Pick<PlannedResultsUpdate, "queuedBreakdowns" | "dag">> & {
    runnerKind?: SnapshotQueryRunnerKind;
    snapshot?: Partial<PlannedSnapshot["snapshot"]>;
  };

function makePlan({
  runnerKind = "results",
  snapshot: snapshotOverrides,
  queuedBreakdowns = [],
  dag,
  ...overrides
}: MakePlanOverrides = {}): PlannedResultsUpdate {
  const defaultAnalysisSettings = makeAnalysisSettings();
  const main: PlannedSnapshot = {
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
  return {
    main,
    queuedBreakdowns,
    dag: dag ?? {
      nodes: [
        {
          id: "main",
          dependsOn: [],
          type: "experiment-snapshot",
          targetId: main.snapshot.id,
          previousTargetIds: [],
          maxAttempts: 1,
        },
      ],
    },
  };
}

// What planUpdateSnapshots queues behind the snapshot makePlan plans
const makeQueued = (): Pick<
  PlannedResultsUpdate,
  "queuedBreakdowns" | "dag"
> => ({
  queuedBreakdowns: ["dim_a", "dim_b"].map((dimension) => ({
    dimension,
    snapshot: makePlan({
      runnerKind: "incremental-exploratory",
      snapshot: {
        id: `snp_${dimension}`,
        type: "exploratory",
        dimension,
        status: "queued",
        runStarted: null,
        sourceSnapshotId: "snp_123",
      },
    }).main.snapshot,
  })),
  dag: {
    nodes: [
      {
        id: "main",
        dependsOn: [],
        type: "experiment-snapshot",
        targetId: "snp_123",
        previousTargetIds: [],
        maxAttempts: 1,
      },
      ...["dim_a", "dim_b"].map((dimension) => ({
        id: dimension,
        dependsOn: ["main"],
        type: "experiment-snapshot" as const,
        targetId: `snp_${dimension}`,
        previousTargetIds: [],
        maxAttempts: 3,
      })),
    ],
  },
});

let runFinished: Promise<void> = new Promise(() => {});

const wakeups = () => findAgendaJobs({ name: RUN_DAG_TICK });

async function expectWakeup(organization: string) {
  // The runner's completion callback saves its job in the background.
  const deadline = Date.now() + 2000;
  let jobs = await wakeups();
  while (!jobs.length && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 10));
    jobs = await wakeups();
  }
  expect(jobs.map((job) => job.attrs.data)).toEqual([
    { organization, dagId: "dag_1" },
  ]);
}

describe("snapshot lifecycle", () => {
  beforeAll(connectTestMongo, 60000);
  afterAll(disconnectTestMongo);
  beforeEach(() => {
    jest.clearAllMocks();
    getDataSourceByIdMock.mockResolvedValue(makeDatasource());
    getSourceIntegrationObjectMock.mockReturnValue({} as never);
    createExperimentSnapshotModelMock.mockImplementation(
      async ({ data }) => data as ExperimentSnapshotInterface,
    );
    findQueuedSnapshotIdMock.mockResolvedValue(null);
  });

  it("creates a standard snapshot, starts analysis, and refreshes dashboards", async () => {
    const context = makeContext();
    const experiment = makeExperiment();
    const plan = makePlan();
    const metricMap = new Map<string, ExperimentMetricInterface>();
    const factTableMap = new Map() as FactTableMap;

    await startPlannedResultsUpdate({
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
      data: plan.main.snapshot,
    });
    expect(resultsQueryRunnerMock).toHaveBeenCalledWith(
      context,
      plan.main.snapshot,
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
        snapshotSettings: plan.main.snapshot.settings,
        metricMap,
        factTableMap,
        queryParentId: plan.main.snapshot.id,
      }),
    );
    expect(updateExperimentDashboardsMock).toHaveBeenCalledWith(
      expect.objectContaining({
        context,
        experiment,
        mainSnapshot: plan.main.snapshot,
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
        ...makePlan().main.snapshot,
        triggeredBy: "manual-dashboard",
      },
    });

    await startPlannedResultsUpdate({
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

      await startPlannedResultsUpdate({
        plan,
        context,
        experiment,
        metricMap: new Map<string, ExperimentMetricInterface>(),
        factTableMap: new Map() as FactTableMap,
      });

      expect(incrementalQueryRunnerMock).toHaveBeenCalledWith(
        context,
        plan.main.snapshot,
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
        ...makePlan().main.snapshot,
        type: "exploratory",
        dimension: "country",
      },
    });

    await startPlannedResultsUpdate({
      plan,
      context,
      experiment,
      metricMap: new Map<string, ExperimentMetricInterface>(),
      factTableMap: new Map() as FactTableMap,
    });

    expect(exploratoryQueryRunnerMock).toHaveBeenCalledWith(
      context,
      plan.main.snapshot,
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
        ...makePlan().main.snapshot,
        type: "exploratory",
      },
    });

    await startPlannedResultsUpdate({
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

        await startPlannedResultsUpdate({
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
          phase: plan.main.snapshot.phase,
          snapshotId: plan.main.snapshot.id,
          legacyExperimentSettingsHash: expect.any(String),
        });
        expect(interruptIncrementalReadersMock).toHaveBeenCalledWith(
          context,
          experiment.id,
          plan.main.snapshot.id,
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

      await startPlannedResultsUpdate({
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
        phase: plan.main.snapshot.phase,
        snapshotId: plan.main.snapshot.id,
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
        startPlannedResultsUpdate({
          plan,
          context,
          experiment,
          metricMap: new Map<string, ExperimentMetricInterface>(),
          factTableMap: new Map() as FactTableMap,
        }),
      ).rejects.toThrow("Mongo unavailable");

      expect(
        context.models.incrementalRefresh.releaseLock,
      ).toHaveBeenCalledWith(experiment.id, plan.main.snapshot.id);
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

        const promise = startPlannedResultsUpdate({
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

    it.each([
      { unitsDimensions: ["country", "browser"], refused: false },
      // A column the assignment query no longer has is not written either way
      { unitsDimensions: ["country", "browser", "removed"], refused: false },
      { unitsDimensions: ["country"], refused: true },
      // Writing fewer than the table holds would drop the rest from it
      { unitsDimensions: ["country", "browser", "device"], refused: true },
    ])(
      "checks an update's planned dimensions against the locked units table $unitsDimensions",
      async ({ unitsDimensions, refused }) => {
        const context = makeContext();
        Object.assign(context.models.incrementalRefresh, {
          getLockedBySnapshotId: jest
            .fn()
            .mockResolvedValue({ unitsDimensions }),
        });
        getDataSourceByIdMock.mockResolvedValue(
          makeDatasource({
            settings: {
              queries: {
                exposure: [
                  { id: "eq_1", dimensions: ["country", "browser", "device"] },
                ],
              },
            },
          } as Partial<DataSourceInterface>),
        );
        const experiment = makeExperiment({ exposureQueryId: "eq_1" });
        const plan = makePlan({
          runnerKind: "incremental-update",
          snapshot: {
            settings: {
              exposureDimensions: {
                unitsQuery: [
                  { id: "country", slices: null },
                  { id: "browser", slices: null },
                ],
                healthQuery: null,
                postStratification: [],
              },
            } as ExperimentSnapshotSettings,
          },
        });
        const promise = startPlannedResultsUpdate({
          plan,
          context,
          experiment,
          metricMap: new Map<string, ExperimentMetricInterface>(),
          factTableMap: new Map() as FactTableMap,
        });

        if (!refused) {
          await promise;
          expect(createExperimentSnapshotModelMock).toHaveBeenCalled();
          return;
        }
        await expect(promise).rejects.toThrow(
          "The units table's dimensions changed after this update was planned",
        );
        expect(
          context.models.incrementalRefresh.releaseLock,
        ).toHaveBeenCalledWith(experiment.id, plan.main.snapshot.id);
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
        startPlannedResultsUpdate({
          plan,
          context,
          experiment,
          metricMap: new Map<string, ExperimentMetricInterface>(),
          factTableMap: new Map() as FactTableMap,
        }),
      ).rejects.toThrow("DB write failed");

      expect(
        context.models.incrementalRefresh.releaseLock,
      ).toHaveBeenCalledWith(experiment.id, plan.main.snapshot.id);
    });

    describe("queued breakdowns", () => {
      let finishRun: () => void;
      let failRun: (error: Error) => void;
      beforeEach(() => {
        runFinished = new Promise<void>((resolve, reject) => {
          finishRun = resolve;
          failRun = reject;
        });
      });
      afterEach(async () => {
        await getAgendaInstance().cancel({ name: RUN_DAG_TICK });
      });

      const args = (context: ApiReqContext) => ({
        context,
        experiment: makeExperiment(),
        metricMap: new Map<string, ExperimentMetricInterface>(),
        factTableMap: new Map() as FactTableMap,
      });
      const updatePlan = () =>
        makePlan({ runnerKind: "incremental-update", ...makeQueued() });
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

      it("stores the queued snapshots and their DAG as planned, with a cleanup node for the findings", async () => {
        const context = makeContext();
        const plan = updatePlan();

        await startPlannedResultsUpdate({ plan, ...args(context) });

        expect(
          createExperimentSnapshotModelMock.mock.calls.map(
            ([{ data }]) => data,
          ),
        ).toEqual([
          plan.main.snapshot,
          ...plan.queuedBreakdowns.map((b) => b.snapshot),
        ]);
        expect(context.models.dags.create).toHaveBeenCalledWith({
          status: "active",
          nodes: [
            ...(plan.dag?.nodes ?? []),
            {
              id: "cleanup",
              dependsOn: ["main", "dim_a", "dim_b"],
              startsWhenDependencies: "finished",
              type: "dimension-findings-cleanup",
              targetId: "dfnd_123",
              previousTargetIds: [],
              maxAttempts: 1,
            },
          ],
        });
        // Only the Overall Results snapshot starts now
        expect(incrementalQueryRunnerMock).toHaveBeenCalledTimes(1);
        expect(exploratoryQueryRunnerMock).not.toHaveBeenCalled();
        expect(await wakeups()).toHaveLength(0);
        finishRun();
        await expectWakeup(context.org.id);
      });

      it("deletes the breakdowns an earlier update left queued before queueing its own", async () => {
        const context = makeContext();
        const plan = updatePlan();

        await startPlannedResultsUpdate({ plan, ...args(context) });

        const deleteQueued = jest.mocked(deleteQueuedSnapshots);
        expect(deleteQueued.mock.calls).toEqual([
          [context, { experiment: "exp_123", phase: plan.main.snapshot.phase }],
        ]);
        expect(deleteQueued.mock.invocationCallOrder[0]).toBeLessThan(
          createExperimentSnapshotModelMock.mock.invocationCallOrder[1],
        );
      });

      it("rejects missing dashboard settings before starting Overall Results or waking its DAG", async () => {
        const context = makeContext();
        const plan = updatePlan();
        plan.main.snapshot.analyses = [];

        await expect(
          startPlannedResultsUpdate({ plan, ...args(context) }),
        ).rejects.toThrow("Snapshot is missing its default analysis settings");

        expect(incrementalQueryRunnerMock).not.toHaveBeenCalled();
        expect(context.models.dags.create).not.toHaveBeenCalled();
        expect(await wakeups()).toHaveLength(0);
      });

      it("requests a DAG tick after recording an Overall Results startup failure", async () => {
        const context = makeContext();
        const plan = updatePlan();
        const failure = new Error("Failed to start analysis");
        incrementalQueryRunnerMock.mockImplementationOnce(() => {
          throw failure;
        });
        let wakeupsDuringCleanup: number | null = null;
        jest
          .mocked(finalizeSnapshotIfRunning)
          .mockImplementationOnce(async () => {
            wakeupsDuringCleanup = (await wakeups()).length;
            return null;
          });

        await expect(
          startPlannedResultsUpdate({ plan, ...args(context) }),
        ).rejects.toBe(failure);

        expect(wakeupsDuringCleanup).toBe(0);
        expect(finalizeSnapshotIfRunning).toHaveBeenCalledWith(
          expect.objectContaining({
            id: plan.main.snapshot.id,
            updates: { status: "error", error: failure.message },
          }),
        );
        await expectWakeup(context.org.id);
      });

      it("reports the startup failure even when the DAG tick cannot be requested", async () => {
        const failure = new Error("Failed to start analysis");
        incrementalQueryRunnerMock.mockImplementationOnce(() => {
          throw failure;
        });
        const createJob = jest
          .spyOn(getAgendaInstance(), "create")
          .mockImplementationOnce(() => {
            throw new Error("Mongo unavailable");
          });

        await expect(
          startPlannedResultsUpdate({
            plan: updatePlan(),
            ...args(makeContext()),
          }),
        ).rejects.toBe(failure);

        expect(createJob).toHaveBeenCalledTimes(1);
        createJob.mockRestore();
      });

      it("requests a DAG tick after the Overall Results run fails", async () => {
        const context = makeContext();
        await startPlannedResultsUpdate({
          plan: updatePlan(),
          ...args(context),
        });
        expect(await wakeups()).toHaveLength(0);
        failRun(new Error("Query failed"));
        await expectWakeup(context.org.id);
      });

      it("still runs the Overall Results update when the DAG cannot be stored, queueing nothing", async () => {
        const context = makeContext();
        (context.models.dags.create as jest.Mock).mockRejectedValue(
          new Error("Mongo unavailable"),
        );
        const plan = updatePlan();

        await startPlannedResultsUpdate({ plan, ...args(context) });

        expect(
          createExperimentSnapshotModelMock.mock.calls.map(
            ([{ data }]) => data.status,
          ),
        ).toEqual(["running"]);
        // Nothing would ever complete findings that no DAG names
        expect(context.models.dimensionFindings.create).not.toHaveBeenCalled();
        expect(incrementalQueryRunnerMock).toHaveBeenCalledTimes(1);
        finishRun();
        await new Promise((resolve) => setImmediate(resolve));
        expect(await wakeups()).toHaveLength(0);
      });

      it("stores the DAG before the snapshots it starts, and runs the update and the other breakdowns if storing one fails", async () => {
        const context = makeContext();
        createExperimentSnapshotModelMock
          .mockImplementationOnce(
            async ({ data }) => data as ExperimentSnapshotInterface,
          )
          .mockRejectedValueOnce(new Error("Mongo unavailable"));

        await startPlannedResultsUpdate({
          plan: updatePlan(),
          ...args(context),
        });

        expect(
          createExperimentSnapshotModelMock.mock.calls.map(
            ([{ data }]) => data.dimension,
          ),
        ).toEqual([null, "dim_a", "dim_b"]);

        expect(
          (context.models.dags.create as jest.Mock).mock.invocationCallOrder[0],
        ).toBeLessThan(
          createExperimentSnapshotModelMock.mock.invocationCallOrder[1],
        );
        expect(incrementalQueryRunnerMock).toHaveBeenCalledTimes(1);
        expect(await wakeups()).toHaveLength(0);
        finishRun();
        await expectWakeup(context.org.id);
      });

      it("records the planned dimensions after the DAG and before the breakdowns", async () => {
        const context = makeContext();
        const plan = updatePlan();

        await startPlannedResultsUpdate({ plan, ...args(context) });

        const create = context.models.dimensionFindings.create as jest.Mock;
        expect(create).toHaveBeenCalledWith({
          id: "dfnd_123",
          experiment: "exp_123",
          phase: plan.main.snapshot.phase,
          snapshotId: plan.main.snapshot.id,
          completedAt: null,
          settings: DEFAULT_DIMENSION_FINDINGS_SETTINGS,
          dimensions: {
            dim_a: getPendingDimensionFindingsEntry(),
            dim_b: getPendingDimensionFindingsEntry(),
          },
        });
        expect(
          (context.models.dags.create as jest.Mock).mock.invocationCallOrder[0],
        ).toBeLessThan(create.mock.invocationCallOrder[0]);
        expect(create.mock.invocationCallOrder[0]).toBeLessThan(
          createExperimentSnapshotModelMock.mock.invocationCallOrder[1],
        );
      });

      it.each([
        ["rejects", () => Promise.reject(new Error("Mongo unavailable"))],
        [
          "throws synchronously",
          () => {
            throw new Error("Your organization does not have access.");
          },
        ],
      ])(
        "queues every breakdown when storing the findings %s",
        async (_label, impl) => {
          const context = makeContext();
          (
            context.models.dimensionFindings.create as jest.Mock
          ).mockImplementation(impl);
          const plan = updatePlan();

          await startPlannedResultsUpdate({ plan, ...args(context) });

          expect(
            createExperimentSnapshotModelMock.mock.calls.map(
              ([{ data }]) => data,
            ),
          ).toEqual([
            plan.main.snapshot,
            ...plan.queuedBreakdowns.map((b) => b.snapshot),
          ]);
          expect(incrementalQueryRunnerMock).toHaveBeenCalledTimes(1);
        },
      );

      it("records nothing without the dimension findings feature", async () => {
        const context = makeContext();
        (context.hasPremiumFeature as jest.Mock).mockReturnValue(false);
        const plan = updatePlan();

        await startPlannedResultsUpdate({ plan, ...args(context) });

        expect(context.models.dimensionFindings.create).not.toHaveBeenCalled();
        expect(context.models.dags.create).toHaveBeenCalledWith({
          status: "active",
          nodes: plan.dag?.nodes,
        });
        expect(createExperimentSnapshotModelMock).toHaveBeenCalledTimes(
          1 + plan.queuedBreakdowns.length,
        );
      });

      it.each([
        [
          "plans pre-computed exposure dimensions beside the queued unit dimensions",
          {},
          ["precomputed:country", "precomputed:browser", "dim_a", "dim_b"],
        ],
        [
          "leaves out a cluster experiment's exposure dimensions, which the main snapshot does not analyze",
          { isClusterExperiment: true, clusterSubUnitIdentifier: "user_id" },
          ["dim_a", "dim_b"],
        ],
      ])("%s", async (_label, settings, planned) => {
        const context = makeContext();
        const plan = makePlan({
          runnerKind: "incremental-update",
          snapshot: {
            settings: {
              dimensions: [
                { id: "precomputed:country" },
                { id: "precomputed:browser" },
              ],
              ...settings,
            } as unknown as ExperimentSnapshotSettings,
          },
          ...makeQueued(),
        });

        await startPlannedResultsUpdate({ plan, ...args(context) });

        expect(context.models.dimensionFindings.create).toHaveBeenCalledWith(
          expect.objectContaining({
            dimensions: Object.fromEntries(
              planned.map((id) => [id, getPendingDimensionFindingsEntry()]),
            ),
          }),
        );
      });

      describe("with exposure dimensions and nothing queued", () => {
        const exposureOnlyPlan = () =>
          makePlan({
            runnerKind: "incremental-update",
            snapshot: {
              settings: {
                dimensions: [{ id: "precomputed:country" }],
              } as unknown as ExperimentSnapshotSettings,
            },
          });

        it("stores a DAG that only completes the findings", async () => {
          const context = makeContext();

          await startPlannedResultsUpdate({
            plan: exposureOnlyPlan(),
            ...args(context),
          });

          expect(context.models.dags.create).toHaveBeenCalledWith({
            status: "active",
            nodes: [
              {
                id: "main",
                dependsOn: [],
                type: "experiment-snapshot",
                targetId: "snp_123",
                previousTargetIds: [],
                maxAttempts: 1,
              },
              {
                id: "cleanup",
                dependsOn: ["main"],
                startsWhenDependencies: "finished",
                type: "dimension-findings-cleanup",
                targetId: "dfnd_123",
                previousTargetIds: [],
                maxAttempts: 1,
              },
            ],
          });
          expect(context.models.dimensionFindings.create).toHaveBeenCalledWith(
            expect.objectContaining({
              snapshotId: "snp_123",
              dimensions: {
                "precomputed:country": getPendingDimensionFindingsEntry(),
              },
            }),
          );
        });

        it("stores no DAG without the dimension findings feature", async () => {
          const context = makeContext();
          (context.hasPremiumFeature as jest.Mock).mockReturnValue(false);

          await startPlannedResultsUpdate({
            plan: exposureOnlyPlan(),
            ...args(context),
          });

          expect(context.models.dags.create).not.toHaveBeenCalled();
        });
      });

      it("refuses a run of a breakdown that is already queued", async () => {
        const context = makeContext();
        findQueuedSnapshotIdMock.mockResolvedValue("snp_queued");

        await expect(
          startPlannedResultsUpdate({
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
          await startPlannedResultsUpdate({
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
        const queued = queuedPlan("snp_main").main.snapshot;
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
        const queued = queuedPlan("snp_main").main.snapshot;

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

      await startPlannedResultsUpdate({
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
        startPlannedResultsUpdate({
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

      it("queues the breakdowns planned behind it", async () => {
        const context = makeContext();
        Object.assign(context.models.incrementalRefresh, {
          getLockedBySnapshotId: jest.fn().mockResolvedValue({
            unitsTableFullName: "t_units",
            materializedBySnapshotId: "snp_base",
          }),
        });
        const plan = { ...refreshPlan(), ...makeQueued() };

        await startPlannedResultsUpdate({
          plan,
          context,
          experiment: makeExperiment(),
          metricMap: new Map<string, ExperimentMetricInterface>(),
          factTableMap: new Map() as FactTableMap,
        });

        const [update, ...queued] =
          createExperimentSnapshotModelMock.mock.calls.map(
            ([{ data }]) => data,
          );
        expect(update.updateScope?.kind).toBe("new_metrics");
        expect(queued).toEqual(plan.queuedBreakdowns.map((b) => b.snapshot));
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
        startPlannedResultsUpdate({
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
