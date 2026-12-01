import mongoose from "mongoose";
import {
  connectTestMongo,
  disconnectTestMongo,
} from "back-end/test/test-helpers";
import {
  ExperimentSignalsModel,
  COLLECTION_NAME,
} from "back-end/src/enterprise/models/ExperimentSignalsModel";
import { waitForIndexes } from "back-end/src/models/BaseModel";
import type { Context } from "back-end/src/models/BaseModel";

const canReadSingleProjectResource = jest.fn();
const hasPremiumFeature = jest.fn();
const context = {
  org: { id: "org_1" },
  hasPremiumFeature,
  populateForeignRefs: jest.fn().mockResolvedValue(undefined),
  foreignRefs: {
    experiment: new Map([["exp_1", { id: "exp_1", project: "prj_1" }]]),
  },
  permissions: { canReadSingleProjectResource },
  models: {},
} as unknown as Context;

describe("ExperimentSignalsModel", () => {
  let model: ExperimentSignalsModel;

  const collection = () => mongoose.connection.db!.collection(COLLECTION_NAME);

  const seed = (
    id: string,
    overrides: { status?: string; organization?: string } = {},
  ) =>
    collection().insertOne({
      id,
      organization: "org_1",
      dateCreated: new Date(),
      dateUpdated: new Date(),
      experiment: "exp_1",
      phase: 0,
      snapshotId: "snp_main",
      status: "queued",
      ...overrides,
    });
  const ids = async () =>
    (await collection().find({}).sort({ id: 1 }).toArray()).map((d) => d.id);

  beforeAll(async () => {
    await connectTestMongo();
  }, 60000);

  afterAll(async () => {
    await disconnectTestMongo();
  });

  beforeEach(async () => {
    canReadSingleProjectResource.mockReturnValue(true);
    hasPremiumFeature.mockReturnValue(true);
    model = new ExperimentSignalsModel(context);
    await waitForIndexes();
  });

  afterEach(async () => {
    await collection().deleteMany({});
  });

  it("is only created for an organization with the feature", async () => {
    const props = {
      experiment: "exp_1",
      phase: 0,
      snapshotId: "snp_main",
      status: "queued" as const,
    };

    expect(await model.create(props)).toMatchObject(props);
    expect(hasPremiumFeature).toHaveBeenCalledWith("experiment-signals");

    hasPremiumFeature.mockReturnValue(false);
    expect(() => model.create(props)).toThrow("does not have access");
    expect(await ids()).toHaveLength(1);
  });

  it("is readable by whoever can read the experiment's project", async () => {
    await seed("sig_1");

    expect(await model.getById("sig_1")).toMatchObject({ id: "sig_1" });
    expect(canReadSingleProjectResource).toHaveBeenCalledWith("prj_1");

    canReadSingleProjectResource.mockReturnValue(false);
    expect(await model.getById("sig_1")).toBeNull();
  });

  it("deletes only what is still queued, in its own organization", async () => {
    await seed("sig_queued");
    await seed("sig_done", { status: "success" });
    await seed("sig_other_org", { organization: "org_2" });

    await model.deleteQueued(["sig_queued", "sig_done", "sig_other_org"]);

    expect(await ids()).toEqual(["sig_done", "sig_other_org"]);
  });

  it("reads statuses and deletes queued documents across organizations", async () => {
    await seed("sig_queued", { organization: "org_2" });
    await seed("sig_done", { status: "success" });

    expect(
      await ExperimentSignalsModel.dangerousFindStatusesByIds([
        "sig_queued",
        "sig_done",
        "sig_gone",
      ]),
    ).toEqual(
      expect.arrayContaining([
        { id: "sig_queued", status: "queued" },
        { id: "sig_done", status: "success" },
      ]),
    );

    await ExperimentSignalsModel.dangerousDeleteQueuedByIds([
      "sig_queued",
      "sig_done",
    ]);

    expect(await ids()).toEqual(["sig_done"]);
  });
});
