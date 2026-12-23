import mongoose from "mongoose";
import request from "supertest";
import type { OrganizationInterface } from "shared/types/organization";
import { ReqContextClass } from "back-end/src/services/context";
import { snapshotFactory } from "back-end/test/factories/Snapshot.factory";
import { createReportSnapshot } from "back-end/src/services/reports";
import { setupApp } from "./api.setup";

// The only external edge: this one runs warehouse queries.
jest.mock("back-end/src/services/reports", () => ({
  ...jest.requireActual("back-end/src/services/reports"),
  createReportSnapshot: jest.fn(),
}));

const ORG_ID = "org_reports_phase";
const EXP_ID = "exp_phase";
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

// Phase 0 ran two variations and ended; phase 1 added a third and still runs.
// Every assertion turns on which of these two rows is used.
const PHASE_0_WEIGHTS = [0.2, 0.8];
const PHASE_1_WEIGHTS = [0.34, 0.33, 0.33];
const PHASE_0_START = new Date("2026-01-01");
const PHASE_0_END = new Date("2026-02-01");

const variations = [
  { id: "var_control", key: "0", name: "Control", screenshots: [] },
  { id: "var_1", key: "1", name: "Model 1", screenshots: [] },
  { id: "var_2", key: "2", name: "Model 2", screenshots: [] },
];

const phases = [
  {
    name: "Phase 0",
    reason: "",
    condition: "",
    dateStarted: PHASE_0_START,
    dateEnded: PHASE_0_END,
    coverage: 1,
    variationWeights: PHASE_0_WEIGHTS,
    // Phase 0 ran only the first two variations.
    variations: [
      { id: "var_control", status: "active" },
      { id: "var_1", status: "active" },
    ],
  },
  {
    name: "Phase 1",
    reason: "",
    condition: "",
    dateStarted: PHASE_0_END,
    coverage: 1,
    variationWeights: PHASE_1_WEIGHTS,
    variations: [
      { id: "var_control", status: "active" },
      { id: "var_1", status: "active" },
      { id: "var_2", status: "active" },
    ],
  },
];

const { app, setReqContext } = setupApp();
const collection = (name: string) => mongoose.connection.db!.collection(name);

const seedExperiment = () =>
  collection("experiments").insertOne({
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
    exposureQueryId: "user",
    variations,
    phases,
  });

// `type` is what getSnapshotType would have stored for that phase: a non-latest
// phase's analyses are "exploratory", the running phase's are "standard".
const seedSnapshot = (
  id: string,
  phase: number,
  type: "standard" | "exploratory",
) =>
  collection("experimentsnapshots").insertOne(
    snapshotFactory.build({
      id,
      organization: ORG_ID,
      experiment: EXP_ID,
      phase,
      type,
      status: "success",
    }),
  );

const seedReport = (fields: Record<string, unknown>) =>
  collection("reports").insertOne({
    id: "rep_1",
    organization: ORG_ID,
    userId: USER.id,
    type: "experiment-snapshot",
    uid: "uid_1",
    shareLevel: "organization",
    editLevel: "organization",
    title: "A report",
    description: "",
    runStarted: null,
    dateCreated: new Date(),
    dateUpdated: new Date(),
    experimentId: EXP_ID,
    snapshot: "snp_report",
    experimentAnalysisSettings: { datasource: "ds_1", trackingKey: EXP_ID },
    ...fields,
  });

const metadata = (phaseIndex?: number) => ({
  type: "standard",
  ...(phaseIndex === undefined ? {} : { phaseIndex }),
  phases,
  variations: variations.map(({ id, key, name }) => ({ id, key, name })),
});

const storedReport = async (id = "rep_1") =>
  collection("reports").findOne({ id });

beforeEach(async () => {
  setReqContext(
    new ReqContextClass({
      org,
      auditUser: { type: "api_key", apiKey: "key_test" },
      user: USER,
      role: "admin",
    }),
  );
  // No datasource is seeded, so the real createReportSnapshot would throw.
  createReportSnapshot.mockResolvedValue({
    id: "snp_new",
    phase: 0,
    status: "running",
  });
  await seedExperiment();
});

describe("reports API phase selection", () => {
  describe("POST /reports", () => {
    it("picks the requested phase's snapshot and stores that phase", async () => {
      await seedSnapshot("snp_p0", 0, "exploratory");
      await seedSnapshot("snp_p1", 1, "standard");

      const res = await request(app)
        .post("/api/v1/reports")
        .set("Authorization", "Bearer foo")
        .send({ experimentId: EXP_ID, phase: 0 });

      expect(res.status).toBe(200);

      const saved = await storedReport(res.body.report.id);
      expect(saved?.snapshot).toBe("snp_new");
      expect(saved?.experimentMetadata.phaseIndex).toBe(0);
      expect(saved?.experimentAnalysisSettings.dateStarted).toEqual(
        PHASE_0_START,
      );
      expect(saved?.experimentAnalysisSettings.dateEnded).toEqual(PHASE_0_END);

      // The phase-0 snapshot is "exploratory", so a "standard" filter would
      // have found nothing and the request would have failed.
      expect(createReportSnapshot).toHaveBeenCalledWith(
        expect.objectContaining({
          previousSnapshot: expect.objectContaining({ id: "snp_p0", phase: 0 }),
        }),
      );

      expect(res.body.report.experimentMetadata.phaseIndex).toBe(0);
      expect(
        res.body.report.experimentMetadata.variations.map((v) => v.weight),
      ).toEqual(PHASE_0_WEIGHTS.concat(0));
    });

    it("defaults to the latest phase and leaves it open-ended", async () => {
      await seedSnapshot("snp_p0", 0, "exploratory");
      await seedSnapshot("snp_p1", 1, "standard");

      const res = await request(app)
        .post("/api/v1/reports")
        .set("Authorization", "Bearer foo")
        .send({
          experimentId: EXP_ID,
        });

      expect(res.status).toBe(200);
      expect(createReportSnapshot).toHaveBeenCalledWith(
        expect.objectContaining({
          previousSnapshot: expect.objectContaining({ id: "snp_p1", phase: 1 }),
        }),
      );

      const saved = await storedReport(res.body.report.id);
      expect(saved?.experimentMetadata.phaseIndex).toBe(1);
      // The running latest phase has no end, so the analysis must not get one.
      expect(saved?.experimentAnalysisSettings.dateEnded).toBeUndefined();
      expect(
        res.body.report.experimentMetadata.variations.map((v) => v.weight),
      ).toEqual(PHASE_1_WEIGHTS);
    });

    it("ignores another phase's snapshot when the latest has none", async () => {
      await seedSnapshot("snp_p0", 0, "exploratory");

      const res = await request(app)
        .post("/api/v1/reports")
        .set("Authorization", "Bearer foo")
        .send({ experimentId: EXP_ID });

      expect(res.status).toBe(400);
      expect(res.body.message).toMatch(
        /No existing snapshot found for phase 1/,
      );
      // The experiment has already run, so "run it again" is advice that
      // cannot work; the message must name the call that fixes it.
      expect(res.body.message).toContain(
        'POST /experiments/{id}/snapshot and "phase": 1',
      );
    });

    it("rejects a phase the experiment does not have", async () => {
      await seedSnapshot("snp_p1", 1, "standard");

      const res = await request(app)
        .post("/api/v1/reports")
        .set("Authorization", "Bearer foo")
        .send({ experimentId: EXP_ID, phase: 5 });

      expect(res.status).toBe(400);
      expect(res.body.message).toBe(
        "Phase 5 not found. Use a zero-based phase index no higher than 1.",
      );
    });

    it("says to add a phase when the experiment has none", async () => {
      await collection("experiments").updateOne(
        { id: EXP_ID },
        { $set: { phases: [] } },
      );

      const res = await request(app)
        .post("/api/v1/reports")
        .set("Authorization", "Bearer foo")
        .send({ experimentId: EXP_ID });

      expect(res.status).toBe(400);
      // Not "Phase 0 not found", which names an index the caller never sent.
      expect(res.body.message).toBe(
        "This experiment has no phases. Add a phase before creating a report.",
      );
    });

    it("rejects a phase that is not a non-negative integer", async () => {
      for (const phase of [-1, 1.5, "0"]) {
        const res = await request(app)
          .post("/api/v1/reports")
          .set("Authorization", "Bearer foo")
          .send({ experimentId: EXP_ID, phase });
        expect(res.status).toBe(400);
        expect(res.body.message).toContain("[phase]");
      }
    });
  });

  describe("GET /reports/:id", () => {
    it("reports the stored phase's weights", async () => {
      await seedReport({ experimentMetadata: metadata(0) });

      const res = await request(app)
        .get("/api/v1/reports/rep_1")
        .set("Authorization", "Bearer foo");

      expect(res.status).toBe(200);
      expect(res.body.report.experimentMetadata.phaseIndex).toBe(0);
      expect(
        res.body.report.experimentMetadata.variations.map((v) => v.weight),
      ).toEqual(PHASE_0_WEIGHTS.concat(0));
    });

    it("keeps each variation's weight after the experiment reorders them", async () => {
      // PUT /experiments can reorder variations on a stopped experiment while
      // an earlier phase keeps the weight order it ran with.
      const reordered = [variations[1], variations[0], variations[2]];
      await seedReport({
        experimentMetadata: {
          ...metadata(0),
          variations: reordered.map(({ id, key, name }) => ({ id, key, name })),
        },
      });

      const res = await request(app)
        .get("/api/v1/reports/rep_1")
        .set("Authorization", "Bearer foo");

      expect(res.status).toBe(200);
      // Phase 0 ran var_control and var_1 at 0.5 each; var_2 was not in it.
      expect(
        res.body.report.experimentMetadata.variations.map((v) => [
          v.id,
          v.weight,
        ]),
      ).toEqual([
        ["var_1", 0.8],
        ["var_control", 0.2],
        ["var_2", 0],
      ]);
    });

    it("falls back to the snapshot's phase when none is stored", async () => {
      await seedSnapshot("snp_report", 0, "exploratory");
      await seedReport({ experimentMetadata: metadata(undefined) });

      const res = await request(app)
        .get("/api/v1/reports/rep_1")
        .set("Authorization", "Bearer foo");

      expect(res.status).toBe(200);
      expect(res.body.report.experimentMetadata.phaseIndex).toBe(0);
      expect(
        res.body.report.experimentMetadata.variations.map((v) => v.weight),
      ).toEqual(PHASE_0_WEIGHTS.concat(0));
    });
  });

  describe("PUT /reports/:id/settings", () => {
    it("merges coverage and weights into the phase the report analyzes", async () => {
      await seedReport({ experimentMetadata: metadata(0) });

      const res = await request(app)
        .put("/api/v1/reports/rep_1/settings")
        .set("Authorization", "Bearer foo")
        .send({ coverage: 0.25, variations: [{ id: "var_1", weight: 0.4 }] });

      expect(res.status).toBe(200);

      const saved = await storedReport();
      expect(saved?.experimentMetadata.phases[0].coverage).toBe(0.25);
      expect(saved?.experimentMetadata.phases[0].variationWeights).toEqual([
        0.2, 0.4,
      ]);
      // The refresh reads only the analyzed phase, so the other must not move.
      expect(saved?.experimentMetadata.phases[1].coverage).toBe(1);
      expect(saved?.experimentMetadata.phases[1].variationWeights).toEqual(
        PHASE_1_WEIGHTS,
      );
    });

    it("falls back to the snapshot's phase when none is stored", async () => {
      await seedSnapshot("snp_report", 0, "exploratory");
      await seedReport({ experimentMetadata: metadata(undefined) });

      const res = await request(app)
        .put("/api/v1/reports/rep_1/settings")
        .set("Authorization", "Bearer foo")
        .send({ coverage: 0.25 });

      expect(res.status).toBe(200);

      const saved = await storedReport();
      expect(saved?.experimentMetadata.phases[0].coverage).toBe(0.25);
      expect(saved?.experimentMetadata.phases[1].coverage).toBe(1);
    });

    it("writes to the last phase when nothing names one", async () => {
      await seedReport({
        experimentMetadata: metadata(undefined),
        snapshot: "",
      });

      const res = await request(app)
        .put("/api/v1/reports/rep_1/settings")
        .set("Authorization", "Bearer foo")
        .send({ coverage: 0.25 });

      expect(res.status).toBe(200);

      const saved = await storedReport();
      expect(saved?.experimentMetadata.phases[1].coverage).toBe(0.25);
      expect(saved?.experimentMetadata.phases[0].coverage).toBe(1);
    });
  });

  describe("GET /reports", () => {
    it("agrees with GET /reports/:id when no phase is stored", async () => {
      await seedSnapshot("snp_report", 0, "exploratory");
      await seedReport({ experimentMetadata: metadata(undefined) });

      const list = await request(app)
        .get(`/api/v1/reports?experimentId=${EXP_ID}`)
        .set("Authorization", "Bearer foo");
      const one = await request(app)
        .get("/api/v1/reports/rep_1")
        .set("Authorization", "Bearer foo");

      expect(list.body.reports[0].experimentMetadata).toEqual(
        one.body.report.experimentMetadata,
      );
      expect(list.body.reports[0].experimentMetadata.phaseIndex).toBe(0);
    });

    it("returns the stored phase without loading a snapshot", async () => {
      await seedReport({ experimentMetadata: metadata(0) });

      const res = await request(app)
        .get(`/api/v1/reports?experimentId=${EXP_ID}`)
        .set("Authorization", "Bearer foo");

      expect(res.status).toBe(200);
      expect(res.body.reports).toHaveLength(1);
      expect(res.body.reports[0].experimentMetadata.phaseIndex).toBe(0);
    });
  });
});
