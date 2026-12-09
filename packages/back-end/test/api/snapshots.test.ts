import request from "supertest";
import { getDataSourceById } from "back-end/src/models/DataSourceModel";
import { findDimensionById } from "back-end/src/models/DimensionModel";
import { getExperimentById } from "back-end/src/models/ExperimentModel";
import {
  findLatestSuccessfulSnapshotEndDate,
  findQueuedSnapshotId,
  findSnapshotById,
  getLatestSuccessfulSnapshot,
} from "back-end/src/models/ExperimentSnapshotModel";
import {
  startExperimentResultsUpdate,
  startPlannedExperimentResultsUpdate,
  planExperimentResultsUpdate,
} from "back-end/src/services/experiments";
import {
  ExperimentIncrementalPipelineRequiresFullRefreshError,
  MetricsAlreadyUpToDateError,
  NewMetricsUpdateUnavailableError,
} from "back-end/src/util/errors";
import { snapshotFactory } from "back-end/test/factories/Snapshot.factory";
import { setupApp } from "./api.setup";

jest.mock("back-end/src/models/DataSourceModel", () => ({
  getDataSourceById: jest.fn(),
}));

jest.mock("back-end/src/models/DimensionModel", () => ({
  findDimensionById: jest.fn(),
  canReadDimension: (
    ...[, dimension, readableDatasourceIds]: [
      unknown,
      { datasource: string },
      Set<string>,
    ]
  ) => readableDatasourceIds.has(dimension.datasource),
}));

jest.mock("back-end/src/models/ExperimentModel", () => ({
  getExperimentById: jest.fn(),
}));

jest.mock("back-end/src/models/ExperimentSnapshotModel", () => ({
  findLatestSuccessfulSnapshotEndDate: jest.fn(),
  findQueuedSnapshotId: jest.fn(),
  findSnapshotById: jest.fn(),
  getLatestSuccessfulSnapshot: jest.fn(),
}));

jest.mock("back-end/src/services/experiments", () => ({
  startExperimentResultsUpdate: jest.fn(),
  startPlannedExperimentResultsUpdate: jest.fn(),
  planExperimentResultsUpdate: jest.fn(),
}));

describe("snapshots API", () => {
  const { app, setReqContext, auditMock } = setupApp();

  beforeEach(() => {
    // Recent Overall Results, so a request without a scope tries new metrics.
    findLatestSuccessfulSnapshotEndDate.mockResolvedValue(new Date());
  });

  afterEach(() => {
    jest.clearAllMocks();
  });

  const org = { id: "org" };

  // Spelled out rather than imported: this copy is part of the 409 contract,
  // so changing it should fail here.
  const REQUIRES_FULL_REFRESH_GUIDANCE =
    'Send "dimension": "" to rebuild Overall Results, wait for that snapshot to finish, then resubmit this request unchanged.';
  const DIMENSION_ALREADY_UP_TO_DATE_GUIDANCE =
    'Send "dimension": "" to update Overall Results, wait for that snapshot to finish, then resubmit this request.';

  it("can get a snapshot", async () => {
    setReqContext({
      org,
      permissions: {
        canReadSingleProjectResource: () => true,
      },
    });

    const snapshot = snapshotFactory.build({
      organization: org.id,
    });

    findSnapshotById.mockReturnValueOnce(snapshot);
    getExperimentById.mockReturnValueOnce({ id: snapshot.experiment });

    const response = await request(app)
      .get("/api/v1/snapshots/snp_1")
      .set("Authorization", "Bearer foo");

    expect(response.status).toBe(200);
    expect(response.body).toEqual({
      snapshot: {
        id: snapshot.id,
        experiment: snapshot.experiment,
        status: snapshot.status,
        updateScope: "all_metrics",
      },
    });
  });

  it("returns why a failed snapshot failed", async () => {
    setReqContext({
      org,
      permissions: {
        canReadSingleProjectResource: () => true,
      },
    });

    const failed = snapshotFactory.build({
      organization: org.id,
      status: "error",
      error: "Query timed out",
    });
    const succeeded = snapshotFactory.build({
      organization: org.id,
      status: "success",
      error: "a stale message from an earlier attempt",
    });
    findSnapshotById.mockReturnValueOnce(failed).mockReturnValueOnce(succeeded);
    getExperimentById
      .mockReturnValueOnce({ id: failed.experiment })
      .mockReturnValueOnce({ id: succeeded.experiment });

    const get = () =>
      request(app)
        .get("/api/v1/snapshots/snp_1")
        .set("Authorization", "Bearer foo");

    const failedResponse = await get();
    expect(failedResponse.status).toBe(200);
    expect(failedResponse.body.snapshot).toEqual({
      id: failed.id,
      experiment: failed.experiment,
      status: "error",
      error: "Query timed out",
      updateScope: "all_metrics",
    });

    const succeededResponse = await get();
    expect(succeededResponse.body.snapshot).not.toHaveProperty("error");
  });

  it("checks permission on experiment when getting a snapshot", async () => {
    setReqContext({
      org,
      permissions: {
        canReadSingleProjectResource: () => false,
      },
    });

    const snapshot = snapshotFactory.build({
      organization: org.id,
    });

    // check is on getExperimentById, not findSnapshotById
    findSnapshotById.mockReturnValueOnce(snapshot);

    const response = await request(app)
      .get("/api/v1/snapshots/snp_1")
      .set("Authorization", "Bearer foo");
    console.log(response.body);

    expect(response.status).toBe(404);
    expect(response.body).toEqual({
      message: "Snapshot not found or no permission to access",
    });
  });

  it("defaults to the last phase with no dimension when no body is sent", async () => {
    setReqContext({
      org,
      permissions: {
        canCreateExperimentSnapshot: () => true,
        canReadMultiProjectResource: () => true,
        canReadSingleProjectResource: () => true,
      },
    });

    const snapshot = snapshotFactory.build({
      organization: org.id,
    });
    const experiment = {
      id: snapshot.experiment,
      datasource: "ds_123",
      phases: [{}, {}, {}],
    };
    const datasource = { id: "ds_123" };

    getExperimentById.mockReturnValueOnce(experiment);
    getDataSourceById.mockReturnValueOnce(datasource);
    startExperimentResultsUpdate
      .mockRejectedValueOnce(new MetricsAlreadyUpToDateError("snp_base"))
      .mockResolvedValueOnce({
        snapshot,
        queryRunner: {},
      });

    const response = await request(app)
      .post(`/api/v1/experiments/${snapshot.experiment}/snapshot`)
      .set("Authorization", "Bearer foo");

    expect(response.status).toBe(200);
    expect(response.body).toEqual({
      snapshot: {
        id: snapshot.id,
        experiment: snapshot.experiment,
        status: snapshot.status,
        updateScope: "all_metrics",
      },
    });
    expect(startExperimentResultsUpdate).toHaveBeenLastCalledWith({
      context: expect.objectContaining({ org }),
      experiment,
      datasource,
      triggeredBy: undefined,
      phase: 2,
      dimension: undefined,
      useCache: true,
    });
  });

  it("passes triggeredBy and zero-based phase when posting a snapshot", async () => {
    setReqContext({
      org,
      permissions: {
        canCreateExperimentSnapshot: () => true,
        canReadMultiProjectResource: () => true,
        canReadSingleProjectResource: () => true,
      },
    });

    const snapshot = snapshotFactory.build({
      organization: org.id,
    });
    const experiment = {
      id: snapshot.experiment,
      datasource: "ds_123",
      phases: [{}, {}],
    };
    const datasource = { id: "ds_123" };

    getExperimentById.mockReturnValueOnce(experiment);
    getDataSourceById.mockReturnValueOnce(datasource);
    startExperimentResultsUpdate.mockResolvedValueOnce({
      snapshot,
      queryRunner: {},
    });

    const response = await request(app)
      .post(`/api/v1/experiments/${snapshot.experiment}/snapshot`)
      .set("Authorization", "Bearer foo")
      .send({
        triggeredBy: "schedule",
        phase: 0,
      });

    expect(response.status).toBe(200);
    expect(response.body).toEqual({
      snapshot: {
        id: snapshot.id,
        experiment: snapshot.experiment,
        status: snapshot.status,
        updateScope: "all_metrics",
      },
    });
    expect(startExperimentResultsUpdate).toHaveBeenCalledWith({
      context: expect.objectContaining({ org }),
      experiment,
      datasource,
      triggeredBy: "schedule",
      phase: 0,
      dimension: undefined,
      useCache: true,
    });
  });

  it("rejects a dimension that does not exist", async () => {
    setReqContext({
      org,
      permissions: {
        canCreateExperimentSnapshot: () => true,
        canReadMultiProjectResource: () => true,
        canReadSingleProjectResource: () => true,
      },
    });

    const snapshot = snapshotFactory.build({
      organization: org.id,
    });
    const experiment = {
      id: snapshot.experiment,
      datasource: "ds_123",
      phases: [{}],
    };

    getExperimentById.mockReturnValueOnce(experiment);
    getDataSourceById.mockReturnValueOnce({ id: "ds_123" });
    findDimensionById.mockResolvedValueOnce(null);

    const response = await request(app)
      .post(`/api/v1/experiments/${snapshot.experiment}/snapshot`)
      .set("Authorization", "Bearer foo")
      .send({ dimension: "dim_missing" });

    expect(response.status).toBe(400);
    expect(response.body).toEqual({
      message: "Dimension dim_missing not found",
    });
    expect(findDimensionById).toHaveBeenCalledWith("dim_missing", org.id);
    expect(startExperimentResultsUpdate).not.toHaveBeenCalled();
  });

  it("rejects pre:activation when the experiment has no activation metric", async () => {
    setReqContext({
      org,
      permissions: {
        canCreateExperimentSnapshot: () => true,
        canReadMultiProjectResource: () => true,
        canReadSingleProjectResource: () => true,
      },
    });

    const snapshot = snapshotFactory.build({ organization: org.id });
    const experiment = {
      id: snapshot.experiment,
      datasource: "ds_123",
      phases: [{}],
      activationMetric: undefined,
    };

    getExperimentById.mockReturnValueOnce(experiment);
    getDataSourceById.mockReturnValueOnce({ id: "ds_123" });

    const response = await request(app)
      .post(`/api/v1/experiments/${snapshot.experiment}/snapshot`)
      .set("Authorization", "Bearer foo")
      .send({ dimension: "pre:activation" });

    expect(response.status).toBe(400);
    expect(response.body).toEqual({
      message:
        'Cannot use "pre:activation" because this experiment has no activation metric configured.',
    });
    expect(findDimensionById).not.toHaveBeenCalled();
    expect(startExperimentResultsUpdate).not.toHaveBeenCalled();
  });

  it("rejects an unsupported pre: dimension", async () => {
    setReqContext({
      org,
      permissions: {
        canCreateExperimentSnapshot: () => true,
        canReadMultiProjectResource: () => true,
        canReadSingleProjectResource: () => true,
      },
    });

    const snapshot = snapshotFactory.build({ organization: org.id });
    const experiment = {
      id: snapshot.experiment,
      datasource: "ds_123",
      phases: [{}],
    };

    getExperimentById.mockReturnValueOnce(experiment);
    getDataSourceById.mockReturnValueOnce({ id: "ds_123" });

    const response = await request(app)
      .post(`/api/v1/experiments/${snapshot.experiment}/snapshot`)
      .set("Authorization", "Bearer foo")
      .send({ dimension: "pre:bogus" });

    expect(response.status).toBe(400);
    expect(response.body).toEqual({
      message:
        'Unknown dimension "pre:bogus". Supported built-in dimensions are "pre:date" and "pre:activation"',
    });
    expect(startExperimentResultsUpdate).not.toHaveBeenCalled();
  });

  it("rejects an exp: dimension that is not on the exposure query", async () => {
    setReqContext({
      org,
      permissions: {
        canCreateExperimentSnapshot: () => true,
        canReadMultiProjectResource: () => true,
        canReadSingleProjectResource: () => true,
      },
    });

    const snapshot = snapshotFactory.build({ organization: org.id });
    const experiment = {
      id: snapshot.experiment,
      datasource: "ds_123",
      exposureQueryId: "eq_1",
      phases: [{}],
    };
    const datasource = {
      id: "ds_123",
      settings: {
        queries: {
          exposure: [{ id: "eq_1", dimensions: ["country"] }],
        },
      },
    };

    getExperimentById.mockReturnValueOnce(experiment);
    getDataSourceById.mockReturnValueOnce(datasource);

    const response = await request(app)
      .post(`/api/v1/experiments/${snapshot.experiment}/snapshot`)
      .set("Authorization", "Bearer foo")
      .send({ dimension: "exp:browser" });

    expect(response.status).toBe(400);
    expect(response.body).toEqual({
      message:
        'Experiment dimension "browser" is not available on the experiment\'s exposure query.',
    });
    expect(startExperimentResultsUpdate).not.toHaveBeenCalled();
  });

  it("accepts an exp: dimension that is on the exposure query", async () => {
    setReqContext({
      org,
      permissions: {
        canCreateExperimentSnapshot: () => true,
        canReadMultiProjectResource: () => true,
        canReadSingleProjectResource: () => true,
      },
    });

    const snapshot = snapshotFactory.build({ organization: org.id });
    const experiment = {
      id: snapshot.experiment,
      datasource: "ds_123",
      exposureQueryId: "eq_1",
      phases: [{}],
    };
    const datasource = {
      id: "ds_123",
      settings: {
        queries: {
          exposure: [{ id: "eq_1", dimensions: ["country"] }],
        },
      },
    };

    getExperimentById.mockReturnValueOnce(experiment);
    getDataSourceById.mockReturnValueOnce(datasource);
    planExperimentResultsUpdate.mockResolvedValueOnce({
      runnerKind: "incremental-exploratory",
    });
    getLatestSuccessfulSnapshot.mockResolvedValueOnce(null);
    startPlannedExperimentResultsUpdate.mockResolvedValueOnce({
      snapshot,
      queryRunner: {},
    });

    const response = await request(app)
      .post(`/api/v1/experiments/${snapshot.experiment}/snapshot`)
      .set("Authorization", "Bearer foo")
      .send({ dimension: "exp:country" });

    expect(response.status).toBe(200);
    expect(findDimensionById).not.toHaveBeenCalled();
    expect(planExperimentResultsUpdate).toHaveBeenCalledWith(
      expect.objectContaining({ dimension: "exp:country" }),
    );
    expect(startPlannedExperimentResultsUpdate).toHaveBeenCalledTimes(1);
  });

  describe("cutoff: and combo: dimensions", () => {
    const setupContext = () => {
      setReqContext({
        org,
        permissions: {
          canCreateExperimentSnapshot: () => true,
          canReadMultiProjectResource: () => true,
          canReadSingleProjectResource: () => true,
        },
      });
    };

    const buildFixtures = () => {
      const snapshot = snapshotFactory.build({ organization: org.id });
      const experiment = {
        id: snapshot.experiment,
        datasource: "ds_123",
        exposureQueryId: "eq_1",
        phases: [
          {
            dateStarted: new Date("2024-01-01T00:00:00.000Z"),
            dateEnded: new Date("2024-02-01T00:00:00.000Z"),
          },
        ],
      };
      const datasource = {
        id: "ds_123",
        settings: {
          queries: {
            exposure: [{ id: "eq_1", dimensions: ["country"] }],
          },
        },
      };
      return { snapshot, experiment, datasource };
    };

    const postDimension = (experimentId: string, dimension: string) =>
      request(app)
        .post(`/api/v1/experiments/${experimentId}/snapshot`)
        .set("Authorization", "Bearer foo")
        .send({ dimension });

    const mockHappyPath = (
      snapshot: ReturnType<typeof snapshotFactory.build>,
    ) => {
      planExperimentResultsUpdate.mockResolvedValueOnce({
        runnerKind: "incremental-exploratory",
      });
      getLatestSuccessfulSnapshot.mockResolvedValueOnce(null);
      startPlannedExperimentResultsUpdate.mockResolvedValueOnce({
        snapshot,
        queryRunner: {},
      });
    };

    it("rejects a malformed cutoff datetime", async () => {
      setupContext();
      const { snapshot, experiment, datasource } = buildFixtures();
      getExperimentById.mockReturnValueOnce(experiment);
      getDataSourceById.mockReturnValueOnce(datasource);

      const response = await postDimension(
        snapshot.experiment,
        "cutoff:not-a-date",
      );

      expect(response.status).toBe(400);
      expect(response.body.message).toContain("Invalid cutoff datetime");
      expect(startPlannedExperimentResultsUpdate).not.toHaveBeenCalled();
    });

    it("rejects a cutoff outside the phase window", async () => {
      setupContext();
      const { snapshot, experiment, datasource } = buildFixtures();
      getExperimentById.mockReturnValueOnce(experiment);
      getDataSourceById.mockReturnValueOnce(datasource);

      const response = await postDimension(
        snapshot.experiment,
        "cutoff:2024-03-01T00:00:00.000Z",
      );

      expect(response.status).toBe(400);
      expect(response.body.message).toContain(
        "must fall within the experiment phase",
      );
      expect(startPlannedExperimentResultsUpdate).not.toHaveBeenCalled();
    });

    it("accepts a cutoff within the phase window", async () => {
      setupContext();
      const { snapshot, experiment, datasource } = buildFixtures();
      getExperimentById.mockReturnValueOnce(experiment);
      getDataSourceById.mockReturnValueOnce(datasource);
      mockHappyPath(snapshot);

      const response = await postDimension(
        snapshot.experiment,
        "cutoff:2024-01-15T00:12:00.000Z",
      );

      expect(response.status).toBe(200);
      expect(planExperimentResultsUpdate).toHaveBeenCalledWith(
        expect.objectContaining({
          dimension: "cutoff:2024-01-15T00:12:00.000Z",
        }),
      );
    });

    it("rejects a combo with an exp: constituent missing from the exposure query", async () => {
      setupContext();
      const { snapshot, experiment, datasource } = buildFixtures();
      getExperimentById.mockReturnValueOnce(experiment);
      getDataSourceById.mockReturnValueOnce(datasource);

      const response = await postDimension(
        snapshot.experiment,
        "combo:exp:browser::exp:country",
      );

      expect(response.status).toBe(400);
      expect(response.body).toEqual({
        message:
          'Experiment dimension "browser" is not available on the experiment\'s exposure query.',
      });
      expect(startPlannedExperimentResultsUpdate).not.toHaveBeenCalled();
    });

    it("rejects a combo with a missing unit dimension", async () => {
      setupContext();
      const { snapshot, experiment, datasource } = buildFixtures();
      getExperimentById.mockReturnValueOnce(experiment);
      getDataSourceById.mockReturnValueOnce(datasource);
      findDimensionById.mockResolvedValueOnce(null);

      const response = await postDimension(
        snapshot.experiment,
        "combo:exp:country::dim_missing",
      );

      expect(response.status).toBe(400);
      expect(response.body).toEqual({
        message: "Dimension dim_missing not found",
      });
      expect(startPlannedExperimentResultsUpdate).not.toHaveBeenCalled();
    });

    it("rejects a combo with a unit dimension from another datasource", async () => {
      setupContext();
      const { snapshot, experiment, datasource } = buildFixtures();
      getExperimentById.mockReturnValueOnce(experiment);
      getDataSourceById.mockReturnValueOnce(datasource);
      findDimensionById.mockResolvedValueOnce({
        id: "dim_other",
        datasource: "ds_other",
      });

      const response = await postDimension(
        snapshot.experiment,
        "combo:exp:country::dim_other",
      );

      expect(response.status).toBe(400);
      expect(response.body).toEqual({
        message:
          "Dimension dim_other belongs to a different Data Source than this experiment.",
      });
      expect(startPlannedExperimentResultsUpdate).not.toHaveBeenCalled();
    });

    it("rejects malformed combos", async () => {
      setupContext();
      const { snapshot, experiment, datasource } = buildFixtures();

      for (const dimension of [
        "combo:exp:country",
        "combo:dim_a::dim_b::dim_c",
        "combo:dim_a::dim_a",
        "combo:pre:date::dim_a",
      ]) {
        getExperimentById.mockReturnValueOnce(experiment);
        getDataSourceById.mockReturnValueOnce(datasource);
        const response = await postDimension(snapshot.experiment, dimension);
        expect(response.status).toBe(400);
      }
      expect(startPlannedExperimentResultsUpdate).not.toHaveBeenCalled();
    });

    it("accepts a valid combo of an experiment and a unit dimension", async () => {
      setupContext();
      const { snapshot, experiment, datasource } = buildFixtures();
      getExperimentById.mockReturnValueOnce(experiment);
      getDataSourceById.mockReturnValueOnce(datasource);
      findDimensionById.mockResolvedValueOnce({
        id: "dim_abc",
        datasource: "ds_123",
      });
      mockHappyPath(snapshot);

      const response = await postDimension(
        snapshot.experiment,
        "combo:exp:country::dim_abc",
      );

      expect(response.status).toBe(200);
      expect(findDimensionById).toHaveBeenCalledWith("dim_abc", org.id);
      expect(planExperimentResultsUpdate).toHaveBeenCalledWith(
        expect.objectContaining({ dimension: "combo:exp:country::dim_abc" }),
      );
    });
  });

  it("rejects an out-of-range phase index", async () => {
    setReqContext({
      org,
      permissions: {
        canCreateExperimentSnapshot: () => true,
        canReadMultiProjectResource: () => true,
        canReadSingleProjectResource: () => true,
      },
    });

    const snapshot = snapshotFactory.build({
      organization: org.id,
    });
    const experiment = {
      id: snapshot.experiment,
      datasource: "ds_123",
      phases: [{}],
    };

    getExperimentById.mockReturnValueOnce(experiment);
    getDataSourceById.mockReturnValueOnce({ id: "ds_123" });

    const response = await request(app)
      .post(`/api/v1/experiments/${snapshot.experiment}/snapshot`)
      .set("Authorization", "Bearer foo")
      .send({ phase: 5 });

    expect(response.status).toBe(400);
    expect(response.body).toEqual({ message: "Phase 5 not found" });
    expect(startExperimentResultsUpdate).not.toHaveBeenCalled();
  });

  it("auto-promotes a non-forced request when a full refresh is required", async () => {
    setReqContext({
      org,
      permissions: {
        canCreateExperimentSnapshot: () => true,
        canReadMultiProjectResource: () => true,
        canReadSingleProjectResource: () => true,
      },
    });

    const snapshot = snapshotFactory.build({
      organization: org.id,
    });
    const experiment = {
      id: snapshot.experiment,
      datasource: "ds_123",
      phases: [{}],
    };
    const staleConfigMessage =
      "The experiment configuration is outdated. Please run a Full Refresh.";

    getExperimentById.mockReturnValueOnce(experiment);
    getDataSourceById.mockReturnValueOnce({ id: "ds_123" });
    startExperimentResultsUpdate
      .mockRejectedValueOnce(new MetricsAlreadyUpToDateError("snp_base"))
      .mockRejectedValueOnce(
        new ExperimentIncrementalPipelineRequiresFullRefreshError(
          staleConfigMessage,
        ),
      )
      .mockResolvedValueOnce({ snapshot, queryRunner: {} });

    const response = await request(app)
      .post(`/api/v1/experiments/${snapshot.experiment}/snapshot`)
      .set("Authorization", "Bearer foo");

    expect(response.status).toBe(200);
    expect(startExperimentResultsUpdate).toHaveBeenCalledTimes(3);
    expect(startExperimentResultsUpdate).toHaveBeenLastCalledWith(
      expect.objectContaining({ useCache: false }),
    );
  });

  const incrementalDatasource = {
    id: "ds_123",
    settings: {
      pipelineSettings: {
        allowWriting: true,
        mode: "incremental" as const,
      },
      queries: {
        exposure: [{ id: "eq_1", dimensions: ["country"] }],
      },
    },
  };

  it.each([
    [
      "Overall Results are missing",
      "Overall Results have not been computed yet, so there is no units table for a dimension breakdown to read.",
    ],
    [
      "Overall Results are stale",
      "Overall Results require a full refresh before Dimension Results can be updated.",
    ],
  ])(
    "returns 409 requires_full_refresh when %s",
    async (situation, dimensionFullRefreshMessage) => {
      setReqContext({
        org,
        permissions: {
          canCreateExperimentSnapshot: () => true,
          canReadMultiProjectResource: () => true,
          canReadSingleProjectResource: () => true,
        },
      });

      const snapshot = snapshotFactory.build({
        organization: org.id,
      });
      const experiment = {
        id: snapshot.experiment,
        datasource: "ds_123",
        exposureQueryId: "eq_1",
        phases: [{}],
      };

      getExperimentById.mockReturnValueOnce(experiment);
      getDataSourceById.mockReturnValueOnce(incrementalDatasource);
      planExperimentResultsUpdate.mockRejectedValueOnce(
        new ExperimentIncrementalPipelineRequiresFullRefreshError(
          dimensionFullRefreshMessage,
        ),
      );
      const response = await request(app)
        .post(`/api/v1/experiments/${snapshot.experiment}/snapshot`)
        .set("Authorization", "Bearer foo")
        .send({ dimension: "exp:country" });

      const guidedMessage = `${dimensionFullRefreshMessage} ${REQUIRES_FULL_REFRESH_GUIDANCE}`;

      expect(response.status).toBe(409);
      expect(response.body).toEqual({
        message: guidedMessage,
        code: "requires_full_refresh",
        details: {
          reason: guidedMessage,
        },
      });
      // The request path forces the full-refresh contract regardless of the
      // triggeredBy the caller sent, so a "schedule" caller cannot opt out.
      expect(planExperimentResultsUpdate).toHaveBeenCalledWith(
        expect.objectContaining({ throwIfRequiresFullRefresh: true }),
      );
      expect(startPlannedExperimentResultsUpdate).not.toHaveBeenCalled();
      expect(startExperimentResultsUpdate).not.toHaveBeenCalled();
    },
  );

  it.each([
    ["manual", undefined],
    ["scheduled", "schedule" as const],
  ])(
    "returns 409 dimension_already_up_to_date for a %s dimension request already computed from the latest Overall Results",
    async (kind, triggeredBy) => {
      setReqContext({
        org,
        permissions: {
          canCreateExperimentSnapshot: () => true,
          canReadMultiProjectResource: () => true,
          canReadSingleProjectResource: () => true,
        },
      });

      const snapshot = snapshotFactory.build({ organization: org.id });
      const experiment = {
        id: snapshot.experiment,
        datasource: "ds_123",
        exposureQueryId: "eq_1",
        phases: [{}],
      };

      getExperimentById.mockReturnValueOnce(experiment);
      getDataSourceById.mockReturnValueOnce(incrementalDatasource);
      const analysisSettings = { differenceType: "relative" as const };
      const overallResultsAsOf = new Date("2026-08-03T20:11:46.755Z");
      planExperimentResultsUpdate.mockResolvedValueOnce({
        runnerKind: "incremental-exploratory",
        main: {
          snapshot: {
            sourceSnapshotId: "snp_src",
            sourceSnapshotDateCreated: overallResultsAsOf,
            analyses: [{ settings: analysisSettings }],
          },
        },
      });
      getLatestSuccessfulSnapshot.mockResolvedValueOnce({
        id: "snp_dim",
        sourceSnapshotId: "snp_src",
        analyses: [{ status: "success", settings: analysisSettings }],
      });

      const response = await request(app)
        .post(`/api/v1/experiments/${snapshot.experiment}/snapshot`)
        .set("Authorization", "Bearer foo")
        .send({ dimension: "exp:country", triggeredBy });

      expect(response.status).toBe(409);
      expect(response.body).toEqual({
        message: `These results were computed from Overall Results as of ${overallResultsAsOf.toISOString()}. ${DIMENSION_ALREADY_UP_TO_DATE_GUIDANCE}`,
        code: "dimension_already_up_to_date",
        details: { overallResultsAsOf: overallResultsAsOf.toISOString() },
      });
      expect(planExperimentResultsUpdate).toHaveBeenCalledWith(
        expect.objectContaining({ triggeredBy }),
      );
      expect(getLatestSuccessfulSnapshot).toHaveBeenCalledTimes(1);
      expect(getLatestSuccessfulSnapshot).toHaveBeenCalledWith({
        context: expect.objectContaining({ org }),
        experiment: experiment.id,
        phase: 0,
        dimension: "exp:country",
      });
      expect(startPlannedExperimentResultsUpdate).not.toHaveBeenCalled();
    },
  );

  it("returns 409 snapshot_in_progress, naming the queued snapshot, for a dimension that is queued", async () => {
    setReqContext({
      org,
      permissions: {
        canCreateExperimentSnapshot: () => true,
        canReadMultiProjectResource: () => true,
        canReadSingleProjectResource: () => true,
      },
    });

    const snapshot = snapshotFactory.build({ organization: org.id });
    getExperimentById.mockReturnValueOnce({
      id: snapshot.experiment,
      datasource: "ds_123",
      exposureQueryId: "eq_1",
      phases: [{}],
    });
    getDataSourceById.mockReturnValueOnce(incrementalDatasource);
    findQueuedSnapshotId.mockResolvedValueOnce("snp_queued");

    const response = await request(app)
      .post(`/api/v1/experiments/${snapshot.experiment}/snapshot`)
      .set("Authorization", "Bearer foo")
      .send({ dimension: "exp:country" });

    expect(response.status).toBe(409);
    expect(response.body).toMatchObject({
      code: "snapshot_in_progress",
      details: { snapshotId: "snp_queued" },
    });
    expect(findQueuedSnapshotId).toHaveBeenCalledWith(
      expect.objectContaining({ org }),
      { experiment: snapshot.experiment, phase: 0, dimension: "exp:country" },
    );
    // Not planned, so it is never refused as already up to date instead
    expect(planExperimentResultsUpdate).not.toHaveBeenCalled();
  });

  it("recomputes a dimension from the same Overall Results when its analysis settings changed", async () => {
    setReqContext({
      org,
      permissions: {
        canCreateExperimentSnapshot: () => true,
        canReadMultiProjectResource: () => true,
        canReadSingleProjectResource: () => true,
      },
    });

    const snapshot = snapshotFactory.build({ organization: org.id });
    const experiment = {
      id: snapshot.experiment,
      datasource: "ds_123",
      exposureQueryId: "eq_1",
      phases: [{}],
    };

    getExperimentById.mockReturnValueOnce(experiment);
    getDataSourceById.mockReturnValueOnce(incrementalDatasource);
    planExperimentResultsUpdate.mockResolvedValueOnce({
      runnerKind: "incremental-exploratory",
      main: {
        snapshot: {
          sourceSnapshotId: "snp_src",
          analyses: [
            {
              settings: {
                differenceType: "relative",
                pValueThreshold: 0.05,
              },
            },
          ],
        },
      },
    });
    getLatestSuccessfulSnapshot.mockResolvedValueOnce({
      id: "snp_dim",
      sourceSnapshotId: "snp_src",
      analyses: [
        {
          status: "success",
          settings: {
            differenceType: "relative",
            pValueThreshold: 0.01,
          },
        },
      ],
    });
    startPlannedExperimentResultsUpdate.mockResolvedValueOnce({
      snapshot,
      queryRunner: {},
    });

    const response = await request(app)
      .post(`/api/v1/experiments/${snapshot.experiment}/snapshot`)
      .set("Authorization", "Bearer foo")
      .send({ dimension: "exp:country" });

    expect(response.status).toBe(200);
    expect(startPlannedExperimentResultsUpdate).toHaveBeenCalledTimes(1);
  });

  it("runs the dimension snapshot when the plan reads a different Overall Results run than the last breakdown did", async () => {
    setReqContext({
      org,
      permissions: {
        canCreateExperimentSnapshot: () => true,
        canReadMultiProjectResource: () => true,
        canReadSingleProjectResource: () => true,
      },
    });

    const snapshot = snapshotFactory.build({ organization: org.id });
    const experiment = {
      id: snapshot.experiment,
      datasource: "ds_123",
      exposureQueryId: "eq_1",
      phases: [{}],
    };

    getExperimentById.mockReturnValueOnce(experiment);
    getDataSourceById.mockReturnValueOnce(incrementalDatasource);
    planExperimentResultsUpdate.mockResolvedValueOnce({
      runnerKind: "incremental-exploratory",
      main: { snapshot: { sourceSnapshotId: "snp_src_new" } },
    });
    getLatestSuccessfulSnapshot.mockResolvedValueOnce({
      id: "snp_dim",
      sourceSnapshotId: "snp_src_old",
    });
    startPlannedExperimentResultsUpdate.mockResolvedValueOnce({
      snapshot,
      queryRunner: {},
    });

    const response = await request(app)
      .post(`/api/v1/experiments/${snapshot.experiment}/snapshot`)
      .set("Authorization", "Bearer foo")
      .send({ dimension: "exp:country" });

    expect(response.status).toBe(200);
    expect(startPlannedExperimentResultsUpdate).toHaveBeenCalledTimes(1);
  });

  it("runs the dimension snapshot when the plan is not incremental, even if a prior breakdown recorded a source", async () => {
    setReqContext({
      org,
      permissions: {
        canCreateExperimentSnapshot: () => true,
        canReadMultiProjectResource: () => true,
        canReadSingleProjectResource: () => true,
      },
    });

    const snapshot = snapshotFactory.build({ organization: org.id });
    const experiment = {
      id: snapshot.experiment,
      datasource: "ds_123",
      exposureQueryId: "eq_1",
      phases: [{}],
    };

    getExperimentById.mockReturnValueOnce(experiment);
    getDataSourceById.mockReturnValueOnce(incrementalDatasource);
    planExperimentResultsUpdate.mockResolvedValueOnce({
      runnerKind: "results",
      main: { snapshot: {} },
    });
    getLatestSuccessfulSnapshot.mockResolvedValueOnce({
      id: "snp_dim",
      sourceSnapshotId: "snp_src",
    });
    startPlannedExperimentResultsUpdate.mockResolvedValueOnce({
      snapshot,
      queryRunner: {},
    });

    const response = await request(app)
      .post(`/api/v1/experiments/${snapshot.experiment}/snapshot`)
      .set("Authorization", "Bearer foo")
      .send({ dimension: "exp:country" });

    expect(response.status).toBe(200);
    expect(startPlannedExperimentResultsUpdate).toHaveBeenCalledTimes(1);
  });

  it("post fails without datasource permission", async () => {
    setReqContext({
      org,
      permissions: {
        canCreateExperimentSnapshot: () => false,
        throwPermissionError: () => {
          throw new Error("permission error");
        },
      },
    });

    const snapshot = snapshotFactory.build({
      organization: org.id,
    });

    getExperimentById.mockReturnValueOnce({
      id: snapshot.experiment,
      datasource: "ds_123",
    });
    getDataSourceById.mockReturnValueOnce({ id: "ds_123" });

    const response = await request(app)
      .post(`/api/v1/experiments/${snapshot.experiment}/snapshot`)
      .set("Authorization", "Bearer foo");

    expect(response.status).toBe(400);
    expect(response.body).toEqual({ message: "permission error" });
    expect(startExperimentResultsUpdate).not.toHaveBeenCalled();
  });

  describe("updateScope", () => {
    const refreshEndDate = new Date("2026-11-16T09:02:00.000Z");
    const setup = (orgSettings: object = {}) => {
      setReqContext({
        org: { ...org, settings: orgSettings },
        permissions: {
          canCreateExperimentSnapshot: () => true,
          canReadMultiProjectResource: () => true,
          canReadSingleProjectResource: () => true,
        },
      });
      const base = snapshotFactory.build({ organization: org.id });
      const snapshot = snapshotFactory.build({
        organization: org.id,
        status: "running",
        type: "standard",
        settings: { ...base.settings, endDate: refreshEndDate },
        updateScope: {
          kind: "new_metrics" as const,
          parentSnapshotId: "snp_base",
          queriedMetricIds: ["fact__new"],
          base: {
            dateCreated: refreshEndDate,
            runStarted: null,
            cutoffDate: null,
          },
        },
      });
      const experiment = {
        id: snapshot.experiment,
        datasource: "ds_123",
        phases: [{}, {}],
      };
      const datasource = { id: "ds_123" };
      getExperimentById.mockReturnValue(experiment);
      getDataSourceById.mockReturnValue(datasource);
      return { snapshot, experiment, datasource };
    };
    const post = (experimentId: string, body: object) =>
      request(app)
        .post(`/api/v1/experiments/${experimentId}/snapshot`)
        .set("Authorization", "Bearer foo")
        .send(body);

    it('computes only the new metrics for "new_metrics" and says so', async () => {
      const { snapshot, experiment, datasource } = setup();
      startExperimentResultsUpdate.mockResolvedValueOnce({
        snapshot,
        queryRunner: {},
      });

      const response = await post(experiment.id, {
        updateScope: "new_metrics",
      });

      expect(response.status).toBe(200);
      expect(response.body).toEqual({
        snapshot: {
          id: snapshot.id,
          experiment: snapshot.experiment,
          status: "running",
          updateScope: "new_metrics",
        },
      });
      expect(startExperimentResultsUpdate).toHaveBeenCalledTimes(1);
      expect(startExperimentResultsUpdate).toHaveBeenCalledWith({
        context: expect.objectContaining({ org: { ...org, settings: {} } }),
        experiment,
        datasource,
        phase: 1,
        dimension: undefined,
        useCache: true,
        updateScope: { kind: "new_metrics", window: null, onRefusal: "fail" },
      });
      expect(auditMock).toHaveBeenCalledWith(
        expect.objectContaining({
          details: expect.stringContaining('"updateScope":"new_metrics"'),
        }),
      );
    });

    // Planning refuses this way when a copied metric was edited since the
    // latest Overall Results, on either pipeline.
    const copiedMetricEdited = () =>
      new NewMetricsUpdateUnavailableError("settings_changed");

    it('returns 409 settings_changed for "new_metrics" when a copied metric was edited', async () => {
      const { experiment } = setup();
      startExperimentResultsUpdate.mockRejectedValueOnce(copiedMetricEdited());

      const response = await post(experiment.id, {
        updateScope: "new_metrics",
      });

      expect(response.status).toBe(409);
      expect(response.body).toMatchObject({
        code: "new_metrics_update_unavailable",
        details: { reason: "settings_changed" },
      });
      expect(startExperimentResultsUpdate).toHaveBeenCalledTimes(1);
    });

    it('runs a normal update for "auto" when a copied metric was edited', async () => {
      const { snapshot, experiment, datasource } = setup();
      startExperimentResultsUpdate
        .mockRejectedValueOnce(copiedMetricEdited())
        .mockResolvedValueOnce({
          snapshot: { ...snapshot, updateScope: undefined },
          queryRunner: {},
        });

      const response = await post(experiment.id, { updateScope: "auto" });

      expect(response.status).toBe(200);
      expect(response.body.snapshot.updateScope).toBe("all_metrics");
      expect(startExperimentResultsUpdate).toHaveBeenCalledTimes(2);
      expect(startExperimentResultsUpdate).toHaveBeenLastCalledWith({
        context: expect.objectContaining({ org: expect.anything() }),
        experiment,
        datasource,
        triggeredBy: undefined,
        phase: 1,
        dimension: undefined,
        useCache: true,
      });
    });

    it("runs a normal update without planning new metrics when the window from the organization setting has passed", async () => {
      const { snapshot, experiment, datasource } = setup({
        newMetricsUpdateWindowHours: 2,
      });
      findLatestSuccessfulSnapshotEndDate.mockResolvedValueOnce(
        new Date(Date.now() - 3 * 3_600_000),
      );
      startExperimentResultsUpdate.mockResolvedValueOnce({
        snapshot: { ...snapshot, updateScope: undefined },
        queryRunner: {},
      });

      const response = await post(experiment.id, {});

      expect(response.status).toBe(200);
      expect(response.body).toEqual({
        snapshot: {
          id: snapshot.id,
          experiment: snapshot.experiment,
          status: "running",
          updateScope: "all_metrics",
        },
      });
      expect(findLatestSuccessfulSnapshotEndDate).toHaveBeenCalledWith(
        expect.anything(),
        { experiment: experiment.id, phase: 1 },
      );
      expect(startExperimentResultsUpdate).toHaveBeenCalledTimes(1);
      expect(startExperimentResultsUpdate).toHaveBeenCalledWith({
        context: expect.objectContaining({ org: expect.anything() }),
        experiment,
        datasource,
        triggeredBy: undefined,
        phase: 1,
        dimension: undefined,
        useCache: true,
      });
    });
  });
});
