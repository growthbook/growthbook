import request from "supertest";
import mongoose from "mongoose";
import omit from "lodash/omit";
import {
  asKey,
  asUser,
  dashboardReq,
  EXP_ID,
  experiments,
  HOUR,
  insertExperiment,
  keyDoc,
  org,
  resSpy,
  seedOrg,
} from "./scheduledStart.fixture";
import { setupApp } from "./api.setup";

const { app, setReqContext } = setupApp();

const phase = (name: string, releaseId: string, hoursAgo: number) => ({
  dateStarted: new Date(Date.now() - hoursAgo * HOUR),
  name,
  reason: "",
  coverage: 1,
  condition: "",
  savedGroups: [],
  namespace: { enabled: false, name: "", range: [0, 1] },
  variationWeights: [0.5, 0.5],
  customFields: { release_id: releaseId },
});

const update = (phases: object[]) =>
  request(app)
    .post(`/api/v1/experiments/${EXP_ID}`)
    .set("Authorization", "Bearer foo")
    .send({ phases });

const storedCustomFields = async () =>
  (await experiments().findOne({ id: EXP_ID }))?.phases.map(
    (p: { customFields?: Record<string, string> }) => p.customFields,
  );

describe("REST updates to phase custom fields", () => {
  beforeEach(async () => {
    await seedOrg();
    await insertExperiment({
      status: "running",
      phases: [phase("A", "r-1", 3), phase("B", "r-2", 1)],
    });
    setReqContext(asKey(keyDoc("key_admin", "admin")));
  });

  it("keeps each phase's stored values when the update leaves them out", async () => {
    const res = await update([
      { name: "A renamed", dateStarted: new Date(Date.now() - 3 * HOUR) },
      { name: "B", dateStarted: new Date(Date.now() - HOUR) },
    ]);

    expect(res.body.message).toBeUndefined();
    expect(res.status).toBe(200);
    expect(await storedCustomFields()).toEqual([
      { release_id: "r-1" },
      { release_id: "r-2" },
    ]);
  });

  it("keeps stored values when a phase is added at the end", async () => {
    const res = await update([
      { name: "A", dateStarted: new Date(Date.now() - 3 * HOUR) },
      { name: "B", dateStarted: new Date(Date.now() - HOUR) },
      { name: "C", dateStarted: new Date() },
    ]);

    expect(res.body.message).toBeUndefined();
    expect(res.status).toBe(200);
    expect(await storedCustomFields()).toEqual([
      { release_id: "r-1" },
      { release_id: "r-2" },
      undefined,
    ]);
  });

  it("rejects removing a phase unless every phase sends customFields", async () => {
    const rejected = await update([
      { name: "B", dateStarted: new Date(Date.now() - HOUR) },
    ]);
    expect(rejected.status).toBe(400);
    expect(rejected.body.message).toContain("customFields");
    expect(await storedCustomFields()).toEqual([
      { release_id: "r-1" },
      { release_id: "r-2" },
    ]);

    const accepted = await update([
      {
        name: "B",
        dateStarted: new Date(Date.now() - HOUR),
        customFields: { release_id: "r-2" },
      },
    ]);
    expect(accepted.status).toBe(200);
    expect(await storedCustomFields()).toEqual([{ release_id: "r-2" }]);
  });
});

describe("REST phase keys", () => {
  const keyed = (
    key: string,
    name: string,
    releaseId: string,
    hoursAgo = 1,
  ) => ({
    ...phase(name, releaseId, hoursAgo),
    key,
  });
  const storedKeys = async () =>
    (await experiments().findOne({ id: EXP_ID }))?.phases.map(
      (p: { key?: string }) => p.key,
    );
  const sent = (key: string | undefined, name: string, hoursAgo: number) => ({
    ...(key ? { key } : {}),
    name,
    dateStarted: new Date(Date.now() - hoursAgo * HOUR),
  });

  beforeEach(async () => {
    await seedOrg();
    setReqContext(asKey(keyDoc("key_admin", "admin")));
  });

  it("returns a stable key for phases saved without one", async () => {
    await insertExperiment({
      status: "running",
      phases: [phase("A", "r-1", 3), phase("B", "r-2", 1)],
    });
    const get = () =>
      request(app)
        .get(`/api/v1/experiments/${EXP_ID}`)
        .set("Authorization", "Bearer foo");

    const first = await get();
    const keys = first.body.experiment.phases.map(
      (p: { key: string }) => p.key,
    );
    expect(keys).toEqual([
      expect.stringMatching(/^ph_/),
      expect.stringMatching(/^ph_/),
    ]);
    expect(keys[0]).not.toEqual(keys[1]);
    expect(
      (await get()).body.experiment.phases.map((p: { key: string }) => p.key),
    ).toEqual(keys);

    // The next write saves the same keys
    const res = await update([
      sent(undefined, "A", 3),
      sent(undefined, "B", 1),
    ]);
    expect(res.body.message).toBeUndefined();
    expect(res.status).toBe(200);
    expect(await storedKeys()).toEqual(keys);
  });

  describe("with stored keys", () => {
    beforeEach(async () => {
      await insertExperiment({
        status: "running",
        phases: [keyed("ph_a", "A", "r-1", 3), keyed("ph_b", "B", "r-2", 1)],
      });
    });

    it("matches reordered phases by key", async () => {
      const res = await update([sent("ph_b", "B", 1), sent("ph_a", "A", 3)]);

      expect(res.status).toBe(200);
      expect(await storedKeys()).toEqual(["ph_b", "ph_a"]);
      expect(await storedCustomFields()).toEqual([
        { release_id: "r-2" },
        { release_id: "r-1" },
      ]);
    });

    it("gives a phase inserted before keyed phases a new key", async () => {
      const res = await update([
        sent(undefined, "New", 4),
        sent("ph_a", "A", 3),
        sent("ph_b", "B", 1),
      ]);

      expect(res.status).toBe(200);
      const keys = await storedKeys();
      expect(keys[0]).toMatch(/^ph_/);
      expect(keys.slice(1)).toEqual(["ph_a", "ph_b"]);
      expect(await storedCustomFields()).toEqual([
        undefined,
        { release_id: "r-1" },
        { release_id: "r-2" },
      ]);
      expect(res.headers.deprecation).toBeUndefined();
    });

    it("accepts removing a phase when the others send keys", async () => {
      const res = await update([sent("ph_b", "B", 1)]);

      expect(res.status).toBe(200);
      expect(await storedKeys()).toEqual(["ph_b"]);
      expect(await storedCustomFields()).toEqual([{ release_id: "r-2" }]);
    });

    it("keeps a phase's key when a client without keys removes an earlier phase", async () => {
      const stored = await experiments().findOne({ id: EXP_ID });
      const res = await update([
        {
          name: "B",
          dateStarted: stored?.phases[1].dateStarted,
          customFields: { release_id: "r-2" },
        },
      ]);

      expect(res.status).toBe(200);
      expect(await storedKeys()).toEqual(["ph_b"]);
      expect(res.headers.deprecation).toBe("true");
    });

    it("rejects a key the experiment doesn't have", async () => {
      const res = await update([
        sent("ph_a", "A", 3),
        sent("ph_made_up", "B", 1),
      ]);

      expect(res.status).toBe(400);
      expect(res.body.message).toContain("read-only");
      expect(await storedKeys()).toEqual(["ph_a", "ph_b"]);
    });

    it("keeps a phase's key when a client without keys removes the last phase and edits a start date", async () => {
      const res = await update([
        { ...sent(undefined, "A", 5), customFields: { release_id: "r-1" } },
      ]);

      expect(res.status).toBe(200);
      expect(await storedKeys()).toEqual(["ph_a"]);
    });

    it("leaves the experiment unarchived when an archiving update sends a bad key", async () => {
      const res = await request(app)
        .post(`/api/v1/experiments/${EXP_ID}`)
        .set("Authorization", "Bearer foo")
        .send({
          archived: true,
          phases: [sent("ph_a", "A", 3), sent("ph_made_up", "B", 1)],
        });

      expect(res.status).toBe(400);
      expect((await experiments().findOne({ id: EXP_ID }))?.archived).toBe(
        false,
      );
    });

    it("rejects an empty key", async () => {
      const res = await update([
        { ...sent(undefined, "A", 3), key: "" },
        sent("ph_b", "B", 1),
      ]);

      expect(res.status).toBe(400);
      expect(await storedKeys()).toEqual(["ph_a", "ph_b"]);
    });

    it("rejects a key sent twice", async () => {
      const res = await update([sent("ph_a", "A", 3), sent("ph_a", "B", 1)]);

      expect(res.status).toBe(400);
      expect(await storedKeys()).toEqual(["ph_a", "ph_b"]);
    });

    it("marks an update that matches phases by position as deprecated", async () => {
      const byPosition = await update([
        sent(undefined, "A", 3),
        sent(undefined, "B", 1),
      ]);
      expect(byPosition.status).toBe(200);
      expect(byPosition.headers.deprecation).toBe("true");
      expect(await storedKeys()).toEqual(["ph_a", "ph_b"]);

      const byKey = await update([sent("ph_a", "A", 3), sent("ph_b", "B", 1)]);
      expect(byKey.status).toBe(200);
      expect(byKey.headers.deprecation).toBeUndefined();
    });
  });

  it("gives a copied experiment's phases new keys", async () => {
    const res = await request(app)
      .post("/api/v1/experiments")
      .set("Authorization", "Bearer foo")
      .send({
        trackingKey: "new-exp",
        name: "New",
        assignmentQueryId: "user_id",
        variations: [
          { key: "0", name: "Control" },
          { key: "1", name: "Variation" },
        ],
        phases: [
          {
            key: "ph_copied",
            name: "Main",
            dateStarted: new Date().toISOString(),
          },
        ],
      });

    expect(res.body.message).toBeUndefined();
    expect(res.status).toBe(200);
    const key = (await experiments().findOne({ trackingKey: "new-exp" }))
      ?.phases[0].key;
    expect(key).toMatch(/^ph_/);
    expect(key).not.toBe("ph_copied");
  });
});

describe("dashboard phase keys", () => {
  // Loaded once the app is set up; a top-level import hits an import cycle
  const loadController = () => import("back-end/src/controllers/experiments");
  type CreateReq = Parameters<
    Awaited<ReturnType<typeof loadController>>["postExperiments"]
  >[0];
  const postExperiments = async (
    ...args: Parameters<
      Awaited<ReturnType<typeof loadController>>["postExperiments"]
    >
  ) => (await loadController()).postExperiments(...args);
  const createReq = (query: CreateReq["query"]) => {
    const req = dashboardReq<CreateReq>({
      name: "Copy",
      trackingKey: "copy",
      variations: [
        { id: "0", key: "0", name: "Control", screenshots: [] },
        { id: "1", key: "1", name: "Variation", screenshots: [] },
      ],
      phases: [
        {
          ...omit(phase("A", "r-1", 1), "customFields"),
          key: "ph_a",
          dateStarted: new Date(Date.now() - HOUR).toISOString(),
        },
      ],
    });
    req.query = query;
    return req;
  };
  const copy = () => experiments().findOne({ trackingKey: "copy" });

  beforeEach(async () => {
    await seedOrg();
    await insertExperiment({
      phases: [{ ...phase("A", "r-1", 1), key: "ph_a" }],
    });
    setReqContext(asUser("u_owner"));
  });

  it("gives a duplicate's phases new keys", async () => {
    await postExperiments(createReq({ originalId: EXP_ID }), resSpy().res);

    const key = (await copy())?.phases[0].key;
    expect(key).toMatch(/^ph_/);
    expect(key).not.toBe("ph_a");
  });

  it("rejects phase keys on a new experiment", async () => {
    const { res, captured } = resSpy();
    await postExperiments(createReq({}), res);

    expect(captured.status).toBe(400);
    expect(captured.body).toMatchObject({
      message: expect.stringContaining("Phase keys are generated"),
    });
    expect(await copy()).toBeNull();
  });

  it("rejects clearing a phase key", async () => {
    const { putExperimentPhase } = await loadController();
    type PutReq = Parameters<typeof putExperimentPhase>[0];
    const req = dashboardReq<PutReq>(
      { ...phase("A", "r-1", 1), key: "" },
      { params: { id: EXP_ID, phase: "0" } },
    );

    await expect(putExperimentPhase(req, resSpy().res)).rejects.toThrow(
      "empty key",
    );
    expect((await experiments().findOne({ id: EXP_ID }))?.phases[0].key).toBe(
      "ph_a",
    );
  });
});

describe("Holdout phase keys", () => {
  it("gives the analysis phase its own key", async () => {
    await seedOrg();
    await insertExperiment({
      type: "holdout",
      status: "running",
      phases: [{ ...phase("Holdout", "r-1", 3), key: "ph_holdout" }],
    });
    const context = asUser("u_owner");
    setReqContext(context);
    const { setHoldoutStage } = await import("back-end/src/services/holdouts");
    const { getExperimentById } = await import(
      "back-end/src/models/ExperimentModel"
    );
    const holdout = await context.models.holdout.create({
      name: "Holdout",
      projects: [],
      experimentId: EXP_ID,
      linkedExperiments: {},
      linkedFeatures: {},
      environmentSettings: {},
    });
    const experiment = await getExperimentById(context, EXP_ID);
    if (!experiment) throw new Error("Experiment not found");

    await setHoldoutStage(context, {
      holdout,
      experiment,
      stage: "analysis-period",
    });

    const keys = (await experiments().findOne({ id: EXP_ID }))?.phases.map(
      (p: { key?: string }) => p.key,
    );
    expect(keys[0]).toBe("ph_holdout");
    expect(keys[1]).toMatch(/^ph_/);
    expect(keys[1]).not.toBe("ph_holdout");

    // Analysis queries still filter on the key the held-out people were tracked with.
    const { getSnapshotSettings } = await import(
      "back-end/src/services/experiments"
    );
    const analysis = await getExperimentById(context, EXP_ID);
    if (!analysis) throw new Error("Experiment not found");
    const settings = getSnapshotSettings({
      experiment: analysis,
      phaseIndex: 1,
      dimension: null,
      regressionAdjustmentEnabled: false,
      orgPriorSettings: undefined,
      settingsForSnapshotMetrics: [],
      metricMap: new Map(),
      factTableMap: new Map(),
      metricGroups: [],
    });
    expect(settings.phase?.key).toBe("ph_holdout");
  });

  it("restores the analysis phase when the holdout write fails", async () => {
    await seedOrg();
    await mongoose.connection.collection("projects").insertOne({
      id: "prj_locked",
      organization: org.id,
      name: "Locked",
      dateCreated: new Date(),
      dateUpdated: new Date(),
    });
    await insertExperiment({
      type: "holdout",
      status: "running",
      phases: [{ ...phase("Holdout", "r-1", 3), key: "ph_holdout" }],
    });
    const admin = asUser("u_owner");
    setReqContext(admin);
    const { setHoldoutStage } = await import("back-end/src/services/holdouts");
    const { getExperimentById } = await import(
      "back-end/src/models/ExperimentModel"
    );
    const created = await admin.models.holdout.create({
      name: "Holdout",
      projects: ["prj_locked"],
      experimentId: EXP_ID,
      linkedExperiments: {},
      linkedFeatures: {},
      environmentSettings: {},
    });
    const running = await getExperimentById(admin, EXP_ID);
    if (!running) throw new Error("Experiment not found");
    await setHoldoutStage(admin, {
      holdout: created,
      experiment: running,
      stage: "analysis-period",
    });
    const before = (await experiments().findOne({ id: EXP_ID }))?.phases;

    // Read-only on the holdout's project, so the holdout write is refused.
    const restricted = asUser("u_exp", {
      ...org,
      members: org.members.map((m) =>
        m.id === "u_exp"
          ? {
              ...m,
              projectRoles: [
                {
                  project: "prj_locked",
                  role: "readonly",
                  environments: [],
                  limitAccessByEnvironment: false,
                },
              ],
            }
          : m,
      ),
    });
    const holdout = await admin.models.holdout.getById(created.id);
    const analysis = await getExperimentById(admin, EXP_ID);
    if (!holdout || !analysis) throw new Error("Holdout not found");

    await expect(
      setHoldoutStage(restricted, {
        holdout,
        experiment: analysis,
        stage: "running",
      }),
    ).rejects.toThrow();

    const after = (await experiments().findOne({ id: EXP_ID }))?.phases;
    expect(after.map((p: { key?: string }) => p.key)).toEqual(
      before.map((p: { key?: string }) => p.key),
    );
  });
});
