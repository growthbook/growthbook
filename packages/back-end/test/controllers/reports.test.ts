import { Response } from "express";
import { postReportFromSnapshot } from "back-end/src/controllers/reports";
import { getContextFromReq } from "back-end/src/services/organizations";
import {
  createExperimentSnapshotModel,
  findSnapshotById,
} from "back-end/src/models/ExperimentSnapshotModel";
import { getExperimentById } from "back-end/src/models/ExperimentModel";
import { createReport } from "back-end/src/models/ReportModel";
import { canReadSnapshot } from "back-end/src/services/reports";
import { validateReportDimension } from "back-end/src/services/snapshotDimension";

jest.mock("back-end/src/services/organizations", () => ({
  getContextFromReq: jest.fn(),
}));

jest.mock("back-end/src/models/ExperimentSnapshotModel", () => ({
  findSnapshotById: jest.fn(),
  createExperimentSnapshotModel: jest.fn(),
  findLatestSuccessfulReportSnapshotId: jest.fn(),
}));

jest.mock("back-end/src/models/ExperimentModel", () => ({
  getExperimentById: jest.fn(),
  getExperimentsByIds: jest.fn(),
}));

jest.mock("back-end/src/models/ReportModel", () => ({
  createReport: jest.fn(),
  deleteReportById: jest.fn(),
  getReportById: jest.fn(),
  getReportByUid: jest.fn(),
  getReportsByExperimentId: jest.fn(),
  getReportsByOrg: jest.fn(),
  updateReport: jest.fn(),
}));

jest.mock("back-end/src/services/reports", () => ({
  ...jest.requireActual("back-end/src/services/reports"),
  canReadSnapshot: jest.fn(),
}));

jest.mock("back-end/src/services/snapshotDimension", () => ({
  validateReportDimension: jest.fn(),
}));

// A phase ends the moment the next one starts, so a running experiment can
// hold an ended phase 0. Reporting on it must stop at that end date.
const PHASE_0_END = new Date("2026-02-01");

const experiment = {
  id: "exp_1",
  organization: "org_1",
  name: "My Experiment",
  type: "standard",
  status: "running",
  trackingKey: "my-experiment",
  datasource: "ds_1",
  userIdType: "user",
  variations: [
    { id: "var_0", key: "0", name: "Control", screenshots: [] },
    { id: "var_1", key: "1", name: "Variation 1", screenshots: [] },
  ],
  phases: [
    {
      name: "Phase 0",
      dateStarted: new Date("2026-01-01"),
      dateEnded: PHASE_0_END,
      coverage: 1,
      variationWeights: [0.5, 0.5],
    },
    {
      name: "Phase 1",
      dateStarted: PHASE_0_END,
      coverage: 1,
      variationWeights: [0.5, 0.5],
    },
  ],
};

const snapshotOnPhase = (phase: number) => ({
  id: "snp_1",
  organization: "org_1",
  experiment: experiment.id,
  phase,
  dimension: null,
  status: "success",
  dateCreated: new Date(),
  runStarted: new Date(),
  settings: { exposureQueryId: "", exposureQueryIdentifierType: "user" },
  analyses: [{ settings: { differenceType: "relative" }, results: [] }],
  health: {},
});

const run = async (snapshot: ReturnType<typeof snapshotOnPhase>) => {
  findSnapshotById.mockResolvedValue(snapshot);
  canReadSnapshot.mockResolvedValue(true);
  getExperimentById.mockResolvedValue(experiment);
  validateReportDimension.mockResolvedValue(undefined);
  createExperimentSnapshotModel.mockResolvedValue(undefined);
  createReport.mockImplementation(async (_org, data) => ({
    ...data,
    id: "rep_1",
  }));
  getContextFromReq.mockReturnValue({
    org: { id: "org_1" },
    permissions: {
      canCreateReport: () => true,
      throwPermissionError: () => {},
    },
  });

  const res = { status: jest.fn().mockReturnThis(), json: jest.fn() };
  await postReportFromSnapshot(
    {
      body: {},
      params: { snapshot: snapshot.id },
      userId: "u_1",
      audit: jest.fn(),
    } as unknown as Parameters<typeof postReportFromSnapshot>[0],
    res as unknown as Response,
  );
  return createReport.mock.calls[0][1].experimentAnalysisSettings;
};

afterEach(() => jest.clearAllMocks());

describe("postReportFromSnapshot analysis window", () => {
  it("bounds an ended phase at its end date even while the experiment runs", async () => {
    const settings = await run(snapshotOnPhase(0));

    expect(settings.dateStarted).toEqual(experiment.phases[0].dateStarted);
    // Without this the report reads through today and mixes in phase 1.
    expect(settings.dateEnded).toEqual(PHASE_0_END);
  });

  it("leaves the running latest phase open-ended", async () => {
    const settings = await run(snapshotOnPhase(1));

    expect(settings.dateStarted).toEqual(experiment.phases[1].dateStarted);
    expect(settings.dateEnded).toBeUndefined();
  });
});
