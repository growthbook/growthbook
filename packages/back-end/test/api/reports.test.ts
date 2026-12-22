import request from "supertest";
import { getExperimentById } from "back-end/src/models/ExperimentModel";
import {
  findSnapshotById,
  getLatestSuccessfulSnapshot,
} from "back-end/src/models/ExperimentSnapshotModel";
import {
  createReport,
  getReportById,
  updateReport,
} from "back-end/src/models/ReportModel";
import { getMetricMap } from "back-end/src/models/MetricModel";
import { getFactTableMap } from "back-end/src/models/FactTableModel";
import {
  assertCanUpdateReport,
  assertValidReportClusterConfig,
  createReportSnapshot,
} from "back-end/src/services/reports";
import { validateReportDimension } from "back-end/src/services/snapshotDimension";
import {
  resolveOwnerEmail,
  resolveOwnerToUserId,
} from "back-end/src/services/owner";
import { getExposureQueriesForDatasource } from "back-end/src/services/assignmentQuerySelection";
import { setupApp } from "./api.setup";

jest.mock("back-end/src/models/ExperimentModel", () => ({
  getExperimentById: jest.fn(),
}));

jest.mock("back-end/src/models/ExperimentSnapshotModel", () => ({
  findSnapshotById: jest.fn(),
  getLatestSuccessfulSnapshot: jest.fn(),
}));

jest.mock("back-end/src/models/ReportModel", () => ({
  createReport: jest.fn(),
  getReportById: jest.fn(),
  updateReport: jest.fn(),
}));

jest.mock("back-end/src/models/MetricModel", () => ({
  getMetricMap: jest.fn(),
}));

jest.mock("back-end/src/models/FactTableModel", () => ({
  getFactTableMap: jest.fn(),
}));

// getReportPhaseIndex stays real — it is the resolver under test.
jest.mock("back-end/src/services/reports", () => ({
  ...jest.requireActual("back-end/src/services/reports"),
  createReportSnapshot: jest.fn(),
  assertCanUpdateReport: jest.fn(),
  assertValidReportClusterConfig: jest.fn(),
}));

jest.mock("back-end/src/services/snapshotDimension", () => ({
  validateReportDimension: jest.fn(),
}));

jest.mock("back-end/src/services/owner", () => ({
  resolveOwnerEmail: jest.fn(),
  resolveOwnerToUserId: jest.fn(),
}));

jest.mock("back-end/src/services/assignmentQuerySelection", () => ({
  getExposureQueriesForDatasource: jest.fn(),
}));

describe("reports API phase selection", () => {
  const { app, setReqContext } = setupApp();

  const org = { id: "org" };

  // Phase 0 ran two variations; phase 1 added a third and re-split traffic.
  // Every assertion below turns on which of these two rows is used.
  const PHASE_0_WEIGHTS = [0.5, 0.5];
  const PHASE_1_WEIGHTS = [0.34, 0.33, 0.33];

  const variations = [
    { id: "var_control", key: "0", name: "Control" },
    { id: "var_1", key: "1", name: "Model 1" },
    { id: "var_2", key: "2", name: "Model 2" },
  ];

  const phases = [
    {
      name: "Phase 0",
      dateStarted: new Date("2026-01-01"),
      dateEnded: new Date("2026-02-01"),
      coverage: 1,
      variationWeights: PHASE_0_WEIGHTS,
    },
    {
      name: "Phase 1",
      dateStarted: new Date("2026-02-01"),
      coverage: 1,
      variationWeights: PHASE_1_WEIGHTS,
    },
  ];

  const experiment = {
    id: "exp_1",
    organization: org.id,
    name: "My Experiment",
    type: "standard",
    status: "running",
    trackingKey: "my-experiment",
    datasource: "ds_1",
    variations,
    phases,
  };

  const experimentMetadata = (phaseIndex?: number) => ({
    type: "standard" as const,
    ...(phaseIndex === undefined ? {} : { phaseIndex }),
    phases,
    variations,
  });

  const reportDoc = (phaseIndex?: number) => ({
    id: "rep_1",
    organization: org.id,
    type: "experiment-snapshot" as const,
    uid: "uid_1",
    shareLevel: "organization" as const,
    editLevel: "organization" as const,
    title: "A report",
    description: "",
    runStarted: null,
    dateCreated: new Date(),
    dateUpdated: new Date(),
    experimentId: experiment.id,
    userId: "u_1",
    snapshot: "snp_1",
    experimentMetadata: experimentMetadata(phaseIndex),
    experimentAnalysisSettings: { datasource: "ds_1", trackingKey: "my-exp" },
  });

  const grantAll = () =>
    setReqContext({
      org,
      actingUserId: "u_1",
      permissions: {
        canCreateReport: () => true,
        canUpdateReport: () => true,
        canReadSingleProjectResource: () => true,
        throwPermissionError: () => {
          throw new Error("permission error");
        },
      },
    });

  beforeEach(() => {
    grantAll();
    resolveOwnerToUserId.mockResolvedValue("u_1");
    resolveOwnerEmail.mockImplementation(async (r) => r);
    getExposureQueriesForDatasource.mockResolvedValue([]);
    getMetricMap.mockResolvedValue(new Map());
    getFactTableMap.mockResolvedValue(new Map());
    validateReportDimension.mockResolvedValue(undefined);
    assertValidReportClusterConfig.mockResolvedValue(undefined);
    updateReport.mockResolvedValue(undefined);
    createReport.mockImplementation(async (_orgId, data) => ({
      ...data,
      id: "rep_1",
      organization: _orgId,
      uid: "uid_1",
      dateCreated: new Date(),
      dateUpdated: new Date(),
    }));
    createReportSnapshot.mockResolvedValue({
      id: "snp_new",
      phase: 0,
      status: "running",
    });
  });

  describe("POST /reports", () => {
    it("builds the report from the requested phase, not the latest", async () => {
      getExperimentById.mockResolvedValue(experiment);
      getLatestSuccessfulSnapshot.mockResolvedValue({
        id: "snp_1",
        phase: 0,
        status: "success",
        settings: {},
      });

      const response = await request(app)
        .post("/api/v1/reports")
        .send({ experimentId: experiment.id, phase: 0 })
        .set("Authorization", "Bearer foo");

      expect(response.status).toBe(200);

      // Phase 0 is not the latest, and analyses of an older phase are stored
      // as "exploratory", so the lookup must not filter them out.
      expect(getLatestSuccessfulSnapshot).toHaveBeenCalledWith(
        expect.objectContaining({ phase: 0, type: undefined }),
      );

      expect(createReport.mock.calls[0][1].experimentMetadata).toMatchObject({
        phaseIndex: 0,
      });

      const saved = createReport.mock.calls[0][1].experimentAnalysisSettings;
      expect(saved.dateStarted).toEqual(phases[0].dateStarted);
      expect(saved.dateEnded).toEqual(phases[0].dateEnded);

      expect(response.body.report.experimentMetadata.phaseIndex).toBe(0);
      expect(
        response.body.report.experimentMetadata.variations.map((v) => v.weight),
      ).toEqual(PHASE_0_WEIGHTS.concat(0));
    });

    it("defaults to the latest phase and only its standard snapshots", async () => {
      getExperimentById.mockResolvedValue(experiment);
      getLatestSuccessfulSnapshot.mockResolvedValue({
        id: "snp_1",
        phase: 1,
        status: "success",
        settings: {},
      });

      const response = await request(app)
        .post("/api/v1/reports")
        .send({ experimentId: experiment.id })
        .set("Authorization", "Bearer foo");

      expect(response.status).toBe(200);
      expect(getLatestSuccessfulSnapshot).toHaveBeenCalledWith(
        expect.objectContaining({ phase: 1, type: "standard" }),
      );
      expect(response.body.report.experimentMetadata.phaseIndex).toBe(1);
      expect(
        response.body.report.experimentMetadata.variations.map((v) => v.weight),
      ).toEqual(PHASE_1_WEIGHTS);

      // The running latest phase is open-ended, so the analysis must stay
      // open-ended too — dropping the stopped-status guard must not bound it.
      expect(
        createReport.mock.calls[0][1].experimentAnalysisSettings.dateEnded,
      ).toBeUndefined();
    });

    it("looks the latest phase up the same way whether or not it was named", async () => {
      getExperimentById.mockResolvedValue(experiment);
      getLatestSuccessfulSnapshot.mockResolvedValue({
        id: "snp_1",
        phase: 1,
        status: "success",
        settings: {},
      });

      for (const body of [
        { experimentId: experiment.id },
        { experimentId: experiment.id, phase: 1 },
      ]) {
        getLatestSuccessfulSnapshot.mockClear();
        const response = await request(app)
          .post("/api/v1/reports")
          .send(body)
          .set("Authorization", "Bearer foo");

        expect(response.status).toBe(200);
        expect(getLatestSuccessfulSnapshot).toHaveBeenCalledWith(
          expect.objectContaining({ phase: 1, type: "standard" }),
        );
      }
    });

    it("rejects a phase the experiment does not have", async () => {
      getExperimentById.mockResolvedValue(experiment);

      const response = await request(app)
        .post("/api/v1/reports")
        .send({ experimentId: experiment.id, phase: 5 })
        .set("Authorization", "Bearer foo");

      expect(response.status).toBe(400);
      expect(response.body).toMatchObject({ message: "Phase 5 not found" });
      expect(getLatestSuccessfulSnapshot).not.toHaveBeenCalled();
    });
  });

  describe("GET /reports/:id", () => {
    it("reads weights from the snapshot's phase for a report saved without an index", async () => {
      getReportById.mockResolvedValue(reportDoc(undefined));
      getExperimentById.mockResolvedValue(experiment);
      findSnapshotById.mockResolvedValue({
        id: "snp_1",
        phase: 0,
        status: "running",
      });

      const response = await request(app)
        .get("/api/v1/reports/rep_1")
        .set("Authorization", "Bearer foo");

      expect(response.status).toBe(200);
      expect(response.body.report.experimentMetadata.phaseIndex).toBe(0);
      expect(
        response.body.report.experimentMetadata.variations.map((v) => v.weight),
      ).toEqual(PHASE_0_WEIGHTS.concat(0));
    });
  });

  describe("PUT /reports/:id/settings", () => {
    it("merges coverage and weights into the phase the report analyzes", async () => {
      const report = reportDoc(0);
      getReportById.mockResolvedValue(report);
      assertCanUpdateReport.mockResolvedValue(experiment);
      findSnapshotById.mockResolvedValue({
        id: "snp_1",
        phase: 0,
        status: "running",
      });

      const response = await request(app)
        .put("/api/v1/reports/rep_1/settings")
        .send({
          coverage: 0.5,
          variations: [{ id: "var_1", weight: 0.4 }],
        })
        .set("Authorization", "Bearer foo");

      expect(response.status).toBe(200);

      const saved = updateReport.mock.calls[0][2].experimentMetadata;
      expect(saved.phases[0].coverage).toBe(0.5);
      expect(saved.phases[0].variationWeights).toEqual([0.5, 0.4]);

      // The untouched phase must survive byte-for-byte: writing here is the
      // silent no-op this endpoint used to perform on a non-latest report.
      expect(saved.phases[1]).toEqual(phases[1]);
    });

    it("falls back to the snapshot's phase for a report saved without an index", async () => {
      getReportById.mockResolvedValue(reportDoc(undefined));
      assertCanUpdateReport.mockResolvedValue(experiment);
      findSnapshotById.mockResolvedValue({
        id: "snp_1",
        phase: 0,
        status: "running",
      });

      const response = await request(app)
        .put("/api/v1/reports/rep_1/settings")
        .send({ coverage: 0.25 })
        .set("Authorization", "Bearer foo");

      expect(response.status).toBe(200);

      const saved = updateReport.mock.calls[0][2].experimentMetadata;
      expect(saved.phases[0].coverage).toBe(0.25);
      expect(saved.phases[1]).toEqual(phases[1]);
    });

    it("writes to the last phase when neither the report nor a snapshot names one", async () => {
      getReportById.mockResolvedValue({
        ...reportDoc(undefined),
        snapshot: "",
      });
      assertCanUpdateReport.mockResolvedValue(experiment);

      const response = await request(app)
        .put("/api/v1/reports/rep_1/settings")
        .send({ coverage: 0.25 })
        .set("Authorization", "Bearer foo");

      expect(response.status).toBe(200);

      const saved = updateReport.mock.calls[0][2].experimentMetadata;
      expect(saved.phases[1].coverage).toBe(0.25);
      expect(saved.phases[0]).toEqual(phases[0]);
      expect(findSnapshotById).not.toHaveBeenCalled();
    });
  });
});
