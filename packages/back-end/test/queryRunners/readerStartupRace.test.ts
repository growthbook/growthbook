import { once } from "node:events";
import { createServer, get } from "node:http";
import { setImmediate } from "node:timers/promises";
import mongoose from "mongoose";
import { Queries } from "shared/types/query";
import { ExperimentSnapshotInterface } from "shared/types/experiment-snapshot";
import {
  DEFAULT_DIMENSION_FINDINGS_SETTINGS,
  getPendingDimensionFindingsEntry,
} from "shared/enterprise";
import {
  connectTestMongo,
  disconnectTestMongo,
} from "back-end/test/test-helpers";
import { drainServer } from "back-end/src/services/shutdown";
import { snapshotFactory } from "back-end/test/factories/Snapshot.factory";
import {
  COLLECTION_NAME,
  IncrementalRefreshModel,
} from "back-end/src/models/IncrementalRefreshModel";
import {
  COLLECTION_NAME as DIMENSION_FINDINGS_COLLECTION,
  DimensionFindingsModel,
} from "back-end/src/enterprise/models/DimensionFindingsModel";
import { ExperimentSnapshotAnalysisChunkModel } from "back-end/src/models/ExperimentSnapshotAnalysisChunkModel";
import { SqlResultChunkModel } from "back-end/src/models/SqlResultChunkModel";
import {
  createExperimentSnapshotModel,
  errorSnapshotIfStillRunning,
  findSnapshotById,
} from "back-end/src/models/ExperimentSnapshotModel";
import { getQueriesByIds } from "back-end/src/models/QueryModel";
import {
  ExperimentIncrementalRefreshExploratoryQueryParams,
  ExperimentIncrementalRefreshExploratoryQueryRunner,
} from "back-end/src/queryRunners/ExperimentIncrementalRefreshExploratoryQueryRunner";
import { SnapshotResult } from "back-end/src/queryRunners/ExperimentResultsQueryRunner";
import {
  getActiveQueryRunnerCount,
  waitForActiveQueryRunners,
} from "back-end/src/queryRunners/QueryRunner";
import {
  interruptIncrementalReaders,
  SNAPSHOT_INTERRUPTED_ERROR,
} from "back-end/src/services/snapshotCancellation";
import { getIntegrationFromDatasourceId } from "back-end/src/services/datasource";
import {
  promoteDimensionFindingsForBreakdown,
  recordDimensionFindingsForBreakdown,
} from "back-end/src/enterprise/services/dimensionFindings";
import { SourceIntegrationInterface } from "back-end/src/types/Integration";
import { ReqContext } from "back-end/types/request";

jest.mock("back-end/src/services/datasource", () => ({
  getIntegrationFromDatasourceId: jest.fn(),
}));

// The real service runs against the in-memory database; these are wrappers so
// a test can take the lock from inside the findings write, which happens after
// the refresh loop's terminal check and before the status write.
const actualDimensionFindings = jest.requireActual<
  typeof import("back-end/src/enterprise/services/dimensionFindings")
>("back-end/src/enterprise/services/dimensionFindings");

jest.mock("back-end/src/enterprise/services/dimensionFindings", () => {
  const actual = jest.requireActual<
    typeof import("back-end/src/enterprise/services/dimensionFindings")
  >("back-end/src/enterprise/services/dimensionFindings");
  return {
    ...actual,
    recordDimensionFindingsForBreakdown: jest.fn(
      actual.recordDimensionFindingsForBreakdown,
    ),
    markDimensionFindingsFailedForBreakdown: jest.fn(
      actual.markDimensionFindingsFailedForBreakdown,
    ),
    promoteDimensionFindingsForBreakdown: jest.fn(
      actual.promoteDimensionFindingsForBreakdown,
    ),
  };
});

const organization = "org_1";
const experimentId = "exp_race";
const settingsHash = "hash";
const DIMENSION_ID = "dim_country";
const mainSnapshotId = "snp_first_overall";

// Keeps the real startAnalysis, updateModel, refresh loop and lock calls.
// Only SQL generation and the stats engine are replaced.
class StartingReader extends ExperimentIncrementalRefreshExploratoryQueryRunner {
  public whileStarting: () => Promise<void> = async () => {};
  public finishQuery: () => void = () => {};
  public beforeAnalysis: () => Promise<void> = async () => {};

  override async startQueries(): Promise<Queries> {
    const queryFinished = new Promise<void>((resolve) => {
      this.finishQuery = resolve;
    });
    const pointer = await this.startQuery({
      name: "statistics_group",
      query: "SELECT 1",
      dependencies: [],
      run: async () => {
        await queryFinished;
        return { rows: [] };
      },
      process: (rows) => rows,
      queryType: "experimentIncrementalRefreshStatistics",
    });
    await this.whileStarting();
    return [pointer];
  }

  override async runAnalysis(): Promise<SnapshotResult> {
    await this.beforeAnalysis();
    return {
      unknownVariations: [],
      multipleExposures: 0,
      analyses: [
        {
          settings: { dimensions: [DIMENSION_ID], differenceType: "relative" },
          results: [{ name: "US", srm: 1, variations: [] }],
        },
      ],
    } as unknown as SnapshotResult;
  }
}

describe("reader interrupted while its queries are starting", () => {
  let context: ReqContext;
  let integration: SourceIntegrationInterface;

  beforeAll(connectTestMongo);
  afterAll(disconnectTestMongo);

  beforeEach(() => {
    context = {
      org: { id: organization, settings: {} },
      populateForeignRefs: jest.fn().mockResolvedValue(undefined),
      permissions: {
        canRunExperimentQueries: () => true,
        canReadSingleProjectResource: () => true,
        throwPermissionError: () => {
          throw new Error("permission denied");
        },
      },
      hasPremiumFeature: () => true,
      foreignRefs: {
        experiment: new Map([
          [experimentId, { id: experimentId, project: "" }],
        ]),
      },
      models: {},
      logger: {
        info: jest.fn(),
        warn: jest.fn(),
        error: jest.fn(),
        debug: jest.fn(),
      },
    } as unknown as ReqContext;
    context.models.incrementalRefresh = new IncrementalRefreshModel(context);
    context.models.experimentSnapshotAnalysisChunks =
      new ExperimentSnapshotAnalysisChunkModel(context);
    context.models.sqlResultChunks = new SqlResultChunkModel(context);
    context.models.dimensionFindings = new DimensionFindingsModel(context);
    integration = {
      context,
      datasource: { id: "ds_1", type: "bigquery", settings: {} },
      getSourceProperties: () => ({ queryLanguage: "sql" }),
      cancelQuery: jest.fn().mockResolvedValue(undefined),
    } as unknown as SourceIntegrationInterface;
    jest.mocked(getIntegrationFromDatasourceId).mockResolvedValue(integration);
  });

  afterEach(async () => {
    jest.clearAllMocks();
    const collections = mongoose.connection.collections;
    for (const key in collections) {
      await collections[key].deleteMany({});
    }
    // BaseModel collections are not registered with mongoose.
    await mongoose.connection.db!.collection(COLLECTION_NAME).deleteMany({});
    await mongoose.connection
      .db!.collection(DIMENSION_FINDINGS_COLLECTION)
      .deleteMany({});
  });

  // The entry this update's breakdown writes, read straight from the database.
  const storedEntry = async () =>
    (
      await mongoose.connection
        .db!.collection(DIMENSION_FINDINGS_COLLECTION)
        .findOne({ snapshotId: mainSnapshotId })
    )?.dimensions?.[DIMENSION_ID];

  async function startReader(): Promise<{
    reader: StartingReader;
    snapshot: ExperimentSnapshotInterface;
  }> {
    const locks = context.models.incrementalRefresh;
    // An earlier Overall Results run created the state document.
    await locks.acquireLock({
      experimentId,
      phase: 0,
      snapshotId: mainSnapshotId,
      legacyExperimentSettingsHash: settingsHash,
    });
    await locks.releaseLock(experimentId, mainSnapshotId);

    // The Overall Results the breakdown's rows are compared against, and the
    // findings document that update planned. Inserted directly so the analysis
    // stays inline rather than round-tripping through the metric chunks.
    await mongoose.connection.db!.collection("experimentsnapshots").insertOne(
      snapshotFactory.build({
        id: mainSnapshotId,
        organization,
        experiment: experimentId,
        status: "success",
        analyses: [
          {
            settings: { dimensions: [] },
            results: [{ name: "", srm: 1, variations: [] }],
          },
        ],
      } as unknown as Partial<ExperimentSnapshotInterface>) as unknown as Record<
        string,
        unknown
      >,
    );
    await mongoose.connection
      .db!.collection(DIMENSION_FINDINGS_COLLECTION)
      .insertOne({
        id: "dfnd_race",
        organization,
        dateCreated: new Date(),
        dateUpdated: new Date(),
        experiment: experimentId,
        phase: 0,
        snapshotId: mainSnapshotId,
        completedAt: null,
        settings: DEFAULT_DIMENSION_FINDINGS_SETTINGS,
        dimensions: { [DIMENSION_ID]: getPendingDimensionFindingsEntry() },
      });

    const snapshot = await createExperimentSnapshotModel({
      context,
      data: snapshotFactory.build({
        organization,
        experiment: experimentId,
        status: "running",
        type: "exploratory",
        dimension: "country",
        sourceSnapshotId: mainSnapshotId,
        triggeredBy: "dag",
      }),
    });
    expect(
      await locks.acquireReaderLock({
        experimentId,
        phase: 0,
        snapshotId: snapshot.id,
        request: { type: "dimension", dimension: "country" },
        legacyExperimentSettingsHash: settingsHash,
      }),
    ).toBe(true);

    return {
      reader: new StartingReader(context, snapshot, integration, false),
      snapshot,
    };
  }

  async function writerTakesOver(writerId: string) {
    expect(
      await context.models.incrementalRefresh.acquireLock({
        experimentId,
        phase: 0,
        snapshotId: writerId,
        legacyExperimentSettingsHash: settingsHash,
      }),
    ).toBe(true);
    await interruptIncrementalReaders(context, experimentId, writerId);
  }

  const params = {
    experimentId,
  } as unknown as ExperimentIncrementalRefreshExploratoryQueryParams;

  it("cancels the run when a writer arrives between query launch and the query list being saved", async () => {
    const { reader, snapshot } = await startReader();

    let afterInterrupt: ExperimentSnapshotInterface | null = null;
    reader.whileStarting = async () => {
      await writerTakesOver("snp_writer");
      afterInterrupt = await findSnapshotById(context, snapshot.id);
    };

    const started = await reader.startAnalysis(params);
    const afterStart = await findSnapshotById(context, snapshot.id);
    // The writer saw an empty query list, so only the reader could fail this.
    const [queryAfterStart] = await getQueriesByIds(
      context,
      started.queries.map((q) => q.query),
    );
    // The warehouse query was already running, so it completes.
    reader.finishQuery();
    await reader.waitForResults();
    const final = await findSnapshotById(context, snapshot.id);

    expect(afterInterrupt!.status).toBe("error");
    expect(afterInterrupt!.error).toBe(SNAPSHOT_INTERRUPTED_ERROR);
    expect(afterStart?.status).toBe("error");
    expect(queryAfterStart.status).toBe("failed");
    expect(queryAfterStart.error).toBe(SNAPSHOT_INTERRUPTED_ERROR);
    expect(final?.status).toBe("error");
    expect(final?.error).toBe(SNAPSHOT_INTERRUPTED_ERROR);
  });

  it("is not interrupted by a writer that arrives once its queries are done", async () => {
    const { reader, snapshot } = await startReader();
    // The lock is released before the findings are written, so this run is no
    // longer in the reader set: the writer has nothing to cancel, and the run
    // keeps the results it already read under the lock.
    jest
      .mocked(recordDimensionFindingsForBreakdown)
      .mockImplementationOnce(async (args) => {
        await writerTakesOver("snp_writer");
        return actualDimensionFindings.recordDimensionFindingsForBreakdown(
          args,
        );
      });

    await reader.startAnalysis(params);
    reader.finishQuery();
    await reader.waitForResults();

    const final = await findSnapshotById(context, snapshot.id);
    expect(final?.status).toBe("success");
    expect(final?.error).toBe("");
    expect((await storedEntry())?.status).toBe("succeeded");
  });

  it("does not overwrite a conclusion reached while its findings are written", async () => {
    const { reader, snapshot } = await startReader();
    // A user cancel or the stall reaper takes no lock, so ordering cannot keep
    // it out of this window. The runner's terminal write is a claim, and
    // losing it leaves the other actor's conclusion standing.
    jest
      .mocked(recordDimensionFindingsForBreakdown)
      .mockImplementationOnce(async (args) => {
        await errorSnapshotIfStillRunning(
          context,
          snapshot.id,
          { error: "Update cancelled by user" },
          "cancelled",
          { concludedBy: "cancel" },
        );
        return actualDimensionFindings.recordDimensionFindingsForBreakdown(
          args,
        );
      });

    await reader.startAnalysis(params);
    reader.finishQuery();
    await reader.waitForResults();

    const final = await findSnapshotById(context, snapshot.id);
    expect(final?.status).toBe("error");
    expect(final?.error).toBe("Update cancelled by user");
    // The claim was lost, so nothing is published: the entry stays prepared,
    // which a reader counts as not yet arrived and a retry can replace.
    expect(promoteDimensionFindingsForBreakdown).not.toHaveBeenCalled();
    expect((await storedEntry())?.status).toBe("prepared");
  });

  it("writes nothing once another attempt owns its snapshot", async () => {
    const { reader, snapshot } = await startReader();
    // The reaper concluded this attempt while it was still running, and the
    // DAG retried under a new snapshot. The dead attempt must not replace the
    // live one's entry.
    await errorSnapshotIfStillRunning(
      context,
      snapshot.id,
      { error: "Snapshot stalled: the update did not start." },
      "unknown",
      { concludedBy: "reaper" },
    );

    await reader.startAnalysis(params);
    reader.finishQuery();
    await reader.waitForResults();

    expect(recordDimensionFindingsForBreakdown).not.toHaveBeenCalled();
    expect(promoteDimensionFindingsForBreakdown).not.toHaveBeenCalled();
    expect((await storedEntry())?.status).toBe("pending");
    const final = await findSnapshotById(context, snapshot.id);
    expect(final?.status).toBe("error");
  });

  it("still succeeds when no writer arrives", async () => {
    const { reader, snapshot } = await startReader();

    await reader.startAnalysis(params);
    reader.finishQuery();
    await reader.waitForResults();

    const final = await findSnapshotById(context, snapshot.id);
    expect(final?.status).toBe("success");
    expect(final?.error).toBe("");
    expect((await storedEntry())?.status).toBe("succeeded");
    const doc =
      await context.models.incrementalRefresh.getByExperimentIdAndPhase(
        experimentId,
        0,
      );
    expect(doc?.readers).toEqual([]);
  });

  it("holds shutdown through analysis and the final snapshot write", async () => {
    const { reader, snapshot } = await startReader();
    const analyzing = Promise.withResolvers<void>();
    const finish = Promise.withResolvers<void>();
    reader.beforeAnalysis = () => {
      analyzing.resolve();
      return finish.promise;
    };

    await reader.startAnalysis(params);
    reader.finishQuery();
    await analyzing.promise;
    const draining = waitForActiveQueryRunners();
    try {
      await expect(
        Promise.race([draining, setImmediate("pending")]),
      ).resolves.toBe("pending");
      expect(getActiveQueryRunnerCount()).toBe(1);
    } finally {
      finish.resolve();
    }
    await draining;
    expect(reader.status).toBe("finished");
    expect((await findSnapshotById(context, snapshot.id))?.status).toBe(
      "success",
    );
    expect(getActiveQueryRunnerCount()).toBe(0);
  });

  it("drains a runner started by an in-flight HTTP request after shutdown begins", async () => {
    const { reader } = await startReader();
    const server = createServer().listen(0, "127.0.0.1");
    await once(server, "listening");
    const address = server.address();
    if (!address || typeof address === "string")
      throw new Error("Missing port");
    const request = get({
      host: "127.0.0.1",
      port: address.port,
      agent: false,
    });
    const response = once(request, "response");
    const [, res] = await once(server, "request");
    const closed = once(server, "close");
    const draining = drainServer(server, 10000);
    try {
      await reader.startAnalysis(params);
      res.end();
      await Promise.all([response, closed]);
      await expect(
        Promise.race([draining, setImmediate("pending")]),
      ).resolves.toBe("pending");
    } finally {
      reader.finishQuery();
      server.closeAllConnections();
      await reader.waitForResults();
    }
    await expect(draining).resolves.toMatchObject({
      timedOut: false,
      runnersAtStart: 0,
      pendingRunners: 0,
    });
  });

  it("waits for a runner that starts during shutdown even when both fail", async () => {
    const { reader, snapshot } = await startReader();
    reader.beforeAnalysis = async () => {
      throw new Error("analysis failed");
    };
    const next = new StartingReader(context, snapshot, integration, false);
    const startup = Promise.withResolvers<Queries>();
    next.startQueries = () => startup.promise;
    await reader.startAnalysis(params);
    const draining = waitForActiveQueryRunners();
    const starting = next.startAnalysis(params);
    reader.finishQuery();
    try {
      expect(getActiveQueryRunnerCount()).toBe(2);
      await expect(reader.waitForResults()).rejects.toContain(
        "analysis failed",
      );
      await expect(
        Promise.race([draining, setImmediate("pending")]),
      ).resolves.toBe("pending");
      expect(getActiveQueryRunnerCount()).toBe(1);
    } finally {
      startup.reject(new Error("startup failed"));
      await expect(starting).rejects.toThrow("startup failed");
    }
    await draining;
    expect(getActiveQueryRunnerCount()).toBe(0);
  });

  it("releases a one-shot recovery that returns without finishing", async () => {
    const { reader } = await startReader();
    const recovering = reader.finalizeFromPersistedResults();
    expect(getActiveQueryRunnerCount()).toBe(1);
    const draining = waitForActiveQueryRunners();
    await expect(recovering).resolves.toBe(false);
    await draining;
    expect(getActiveQueryRunnerCount()).toBe(0);
  });
});
