import request from "supertest";
import {
  asKey,
  EXP_ID,
  experiments,
  HOUR,
  insertExperiment,
  keyDoc,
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
