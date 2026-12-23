import mongoose from "mongoose";
import { Response } from "express";
import { ExperimentSnapshotAnalysis } from "shared/types/experiment-snapshot";
import type { OrganizationInterface } from "shared/types/organization";
import {
  postReportFromSnapshot,
  putReport,
} from "back-end/src/controllers/reports";
import { snapshotFactory } from "back-end/test/factories/Snapshot.factory";
import { setupApp } from "back-end/test/api/api.setup";

const ORG_ID = "org_report_ctrl";
const EXP_ID = "exp_ctrl";
const USER = { id: "u_admin", email: "admin@example.com", name: "Admin" };

const org = {
  id: ORG_ID,
  name: "Reports",
  ownerEmail: USER.email,
  url: "",
  dateCreated: new Date("2026-01-01"),
  invites: [],
  members: [
    {
      id: USER.id,
      role: "admin",
      limitAccessByEnvironment: false,
      environments: [],
    },
  ],
  settings: {},
} as unknown as OrganizationInterface;

// A running experiment can hold an ended phase 0, once phase 1 starts.
const PHASE_0_START = new Date("2026-01-01");
const PHASE_0_END = new Date("2026-02-01");

const variations = [
  { id: "var_0", key: "0", name: "Control", screenshots: [] },
  { id: "var_1", key: "1", name: "Variation 1", screenshots: [] },
];

const phases = [
  {
    name: "Phase 0",
    reason: "",
    condition: "",
    dateStarted: PHASE_0_START,
    dateEnded: PHASE_0_END,
    coverage: 1,
    variationWeights: [0.5, 0.5],
  },
  {
    name: "Phase 1",
    reason: "",
    condition: "",
    dateStarted: PHASE_0_END,
    coverage: 0.8,
    variationWeights: [0.3, 0.7],
  },
];

setupApp();
const collection = (name: string) => mongoose.connection.db!.collection(name);

// AuthRequest is a full Express Request, so the shape the handler reads is
// built here and cast through unknown, as the other controller specs do.
const req = <T>(fields: Record<string, unknown>): T =>
  ({
    organization: org,
    userId: USER.id,
    email: USER.email,
    name: USER.name,
    query: {},
    headers: {},
    audit: jest.fn(),
    ...fields,
  }) as unknown as T;

type MockRes = Response & { json: jest.Mock };

const res = (): MockRes => {
  const r = { status: jest.fn(), json: jest.fn() };
  r.status.mockReturnValue(r);
  return r as unknown as MockRes;
};

const analysis: ExperimentSnapshotAnalysis = {
  analysisKey: "default",
  settings: {
    dimensions: [],
    statsEngine: "bayesian",
    differenceType: "relative",
    numGoalMetrics: 0,
    numGuardrailMetrics: 0,
  },
  dateCreated: new Date(),
  status: "success",
  results: [],
};

const seedSnapshot = (id: string, phase: number) =>
  collection("experimentsnapshots").insertOne(
    snapshotFactory.build({
      id,
      organization: ORG_ID,
      experiment: EXP_ID,
      phase,
      status: "success",
      analyses: [analysis],
    }),
  );

beforeEach(async () => {
  await collection("experiments").insertOne({
    id: EXP_ID,
    organization: ORG_ID,
    trackingKey: EXP_ID,
    name: "My Experiment",
    type: "standard",
    owner: USER.id,
    project: "",
    hypothesis: "",
    description: "",
    tags: [],
    dateCreated: new Date(),
    dateUpdated: new Date(),
    archived: false,
    status: "running",
    autoSnapshots: false,
    hashAttribute: "id",
    hashVersion: 2,
    datasource: "ds_1",
    exposureQueryId: "eq_1",
    variations,
    phases,
  });
});

const createFrom = async (phase: number) => {
  await seedSnapshot("snp_src", phase);
  const r = res();
  await postReportFromSnapshot(
    req<Parameters<typeof postReportFromSnapshot>[0]>({
      params: { snapshot: "snp_src" },
    }),
    r,
  );
  return r.json.mock.calls[0][0].report;
};

describe("postReportFromSnapshot analysis window", () => {
  it("bounds an ended phase at its end date even while the experiment runs", async () => {
    const report = await createFrom(0);

    expect(report.experimentMetadata.phaseIndex).toBe(0);
    expect(report.experimentAnalysisSettings.dateStarted).toEqual(
      PHASE_0_START,
    );
    // Without this the report reads through today and mixes in phase 1.
    expect(report.experimentAnalysisSettings.dateEnded).toEqual(PHASE_0_END);
  });

  it("leaves the running latest phase open-ended", async () => {
    const report = await createFrom(1);

    expect(report.experimentMetadata.phaseIndex).toBe(1);
    expect(report.experimentAnalysisSettings.dateEnded).toBeUndefined();
  });
});

describe("putReport phase variations", () => {
  it("saves the phase's variation ids alongside their weights", async () => {
    const created = await createFrom(1);
    const added = { id: "var_2", key: "2", name: "Variation 2" };

    await putReport(
      req<Parameters<typeof putReport>[0]>({
        params: { id: created.id },
        body: {
          experimentMetadata: {
            variations: [...variations, added],
            phases: [
              {},
              {
                variationWeights: [0.2, 0.3, 0.5],
                variations: [...variations, added].map((v) => ({
                  id: v.id,
                  status: "active",
                })),
              },
            ],
          },
        },
      }),
      res(),
    );

    const saved = await collection("reports").findOne({ id: created.id });
    // Dropping these leaves the ids at [var_0, var_1], so the added variation
    // reads back with no weight instead of its configured share.
    expect(saved?.experimentMetadata.phases[1].variations).toEqual([
      { id: "var_0", status: "active" },
      { id: "var_1", status: "active" },
      { id: "var_2", status: "active" },
    ]);
    expect(saved?.experimentMetadata.phases[1].variationWeights).toEqual([
      0.2, 0.3, 0.5,
    ]);
  });
});

describe("putReport phase targeting", () => {
  const editCoverage = async (storePhaseIndex: boolean) => {
    const created = await createFrom(0);
    if (!storePhaseIndex) {
      await collection("reports").updateOne(
        { id: created.id },
        { $unset: { "experimentMetadata.phaseIndex": "" } },
      );
    }

    await putReport(
      req<Parameters<typeof putReport>[0]>({
        params: { id: created.id },
        body: {
          experimentMetadata: {
            phases: phases.map(() => ({ coverage: 0.25 })),
          },
        },
      }),
      res(),
    );
    return collection("reports").findOne({ id: created.id });
  };

  it("edits the phase the report analyzes, not the last one", async () => {
    const saved = await editCoverage(true);

    expect(saved?.experimentMetadata.phases[0].coverage).toBe(0.25);
    expect(saved?.experimentMetadata.phases[1].coverage).toBe(0.8);
  });

  it("falls back to the snapshot's phase when none is stored", async () => {
    const saved = await editCoverage(false);

    expect(saved?.experimentMetadata.phases[0].coverage).toBe(0.25);
    expect(saved?.experimentMetadata.phases[1].coverage).toBe(0.8);
  });
});
