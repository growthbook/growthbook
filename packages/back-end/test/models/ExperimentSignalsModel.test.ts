import mongoose from "mongoose";
import {
  ExperimentSignalsDimension,
  experimentSignalsDimension,
  getPendingSignalsDimension,
} from "shared/enterprise";
import {
  connectTestMongo,
  disconnectTestMongo,
} from "back-end/test/test-helpers";
import {
  COLLECTION_NAME,
  ExperimentSignalsModel,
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

const doneEntry: ExperimentSignalsDimension = {
  status: "done",
  snapshotId: "snp_a",
  testsRun: 1,
  testsByMetric: { met_1: 1 },
  signals: [
    {
      metricId: "met_1",
      variationId: "1",
      value: "US",
      unitShare: 0.4,
      z: 2.5,
      gap: 0.01,
      lift: 0.05,
      ciLower: 0.01,
      ciUpper: 0.09,
    },
  ],
};

describe("ExperimentSignalsModel", () => {
  let model: ExperimentSignalsModel;

  const collection = () => mongoose.connection.db!.collection(COLLECTION_NAME);

  const seed = (
    id: string,
    overrides: {
      organization?: string;
      snapshotId?: string;
      dimensions?: Record<string, ExperimentSignalsDimension>;
    } = {},
  ) =>
    collection().insertOne({
      id,
      organization: "org_1",
      dateCreated: new Date(),
      dateUpdated: new Date(),
      experiment: "exp_1",
      phase: 0,
      snapshotId: "snp_main",
      dagId: "dag_1",
      settings: { fdrHigh: 0.01, fdrSome: 0.05 },
      dimensions: { dim_country: getPendingSignalsDimension() },
      ...overrides,
    });

  const readDimensions = async (id: string) =>
    (await collection().findOne({ id }))?.dimensions;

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

  describe("setDimensionEntry", () => {
    it("replaces a planned entry", async () => {
      await seed("sig_1");

      expect(
        await model.setDimensionEntry("snp_main", "dim_country", doneEntry),
      ).toBe(true);
      expect(await readDimensions("sig_1")).toEqual({
        dim_country: doneEntry,
      });
    });

    it("writes nothing for a dimension that was not planned", async () => {
      await seed("sig_1");

      expect(
        await model.setDimensionEntry("snp_main", "dim_browser", doneEntry),
      ).toBe(false);
      expect(await readDimensions("sig_1")).toEqual({
        dim_country: getPendingSignalsDimension(),
      });
    });

    it("does not touch another organization's document", async () => {
      await seed("sig_other", { organization: "org_2" });

      expect(
        await model.setDimensionEntry("snp_main", "dim_country", doneEntry),
      ).toBe(false);
      expect(await readDimensions("sig_other")).toEqual({
        dim_country: getPendingSignalsDimension(),
      });
    });

    it("keeps both entries when two dimensions are written back to back", async () => {
      await seed("sig_1", {
        dimensions: {
          dim_country: getPendingSignalsDimension(),
          dim_browser: getPendingSignalsDimension(),
        },
      });

      const [first, second] = await Promise.all([
        model.setDimensionEntry("snp_main", "dim_country", doneEntry),
        model.setDimensionEntry("snp_main", "dim_browser", {
          ...doneEntry,
          snapshotId: "snp_b",
        }),
      ]);

      expect([first, second]).toEqual([true, true]);
      expect(await readDimensions("sig_1")).toEqual({
        dim_country: doneEntry,
        dim_browser: { ...doneEntry, snapshotId: "snp_b" },
      });
    });

    it("throws on an unsafe key", async () => {
      await seed("sig_1");

      await expect(
        model.setDimensionEntry("snp_main", "a.b", doneEntry),
      ).rejects.toThrow("Unsafe signals dimension key");
    });

    it("throws on a snapshot id that is not a string", async () => {
      await seed("sig_1");

      await expect(
        model.setDimensionEntry(
          { $ne: null } as unknown as string,
          "dim_country",
          doneEntry,
        ),
      ).rejects.toThrow("must be a string");
      expect(await readDimensions("sig_1")).toEqual({
        dim_country: getPendingSignalsDimension(),
      });
    });

    it("throws on an entry that fails validation", async () => {
      await seed("sig_1");

      await expect(
        model.setDimensionEntry("snp_main", "dim_country", {
          ...doneEntry,
          testsRun: "two",
        } as unknown as ExperimentSignalsDimension),
      ).rejects.toThrow();
      expect(await readDimensions("sig_1")).toEqual({
        dim_country: getPendingSignalsDimension(),
      });
    });
  });

  describe("markDimensionFailed", () => {
    it("marks a pending entry failed", async () => {
      await seed("sig_1");

      expect(
        await model.markDimensionFailed("snp_main", "dim_country", {
          breakdownSnapshotId: "snp_a",
          error: "query failed",
        }),
      ).toBe(true);
      expect(await readDimensions("sig_1")).toEqual({
        dim_country: {
          status: "failed",
          snapshotId: "snp_a",
          error: "query failed",
          testsRun: 0,
          testsByMetric: {},
          signals: null,
        },
      });
    });

    it("does not change a done entry", async () => {
      await seed("sig_1", { dimensions: { dim_country: doneEntry } });

      expect(
        await model.markDimensionFailed("snp_main", "dim_country", {
          error: "late failure from an earlier attempt",
        }),
      ).toBe(false);
      expect(await readDimensions("sig_1")).toEqual({
        dim_country: doneEntry,
      });
    });

    it("leaves the breakdown snapshot id out rather than storing null", async () => {
      await seed("sig_1");

      await model.markDimensionFailed("snp_main", "dim_country", {
        error: "no breakdown ran",
      });

      const entry = (await readDimensions("sig_1")).dim_country;
      expect("snapshotId" in entry).toBe(false);
      expect(experimentSignalsDimension.safeParse(entry).success).toBe(true);
    });

    it("truncates a long error", async () => {
      await seed("sig_1");

      await model.markDimensionFailed("snp_main", "dim_country", {
        error: "x".repeat(900),
      });

      const dimensions = await readDimensions("sig_1");
      expect(dimensions.dim_country.error).toHaveLength(500);
    });
  });

  describe("reads", () => {
    it("returns the document for a snapshot", async () => {
      await seed("sig_1");

      expect(await model.getBySnapshotId("snp_main")).toMatchObject({
        id: "sig_1",
      });
      expect(canReadSingleProjectResource).toHaveBeenCalledWith("prj_1");
    });

    it("returns null when canRead is false", async () => {
      await seed("sig_1");
      canReadSingleProjectResource.mockReturnValue(false);

      expect(await model.getBySnapshotId("snp_main")).toBeNull();
    });

    it("returns null for a snapshot id that is not a string", async () => {
      await seed("sig_1");

      expect(
        await model.getBySnapshotId({ $ne: null } as unknown as string),
      ).toBeNull();
    });

    it("returns nothing for an empty list of ids", async () => {
      await seed("sig_1");

      expect(await model.getBySnapshotIds([])).toEqual([]);
    });

    it("returns only the caller's organization's documents", async () => {
      await seed("sig_1");
      await seed("sig_other", {
        organization: "org_2",
        snapshotId: "snp_other",
      });

      const docs = await model.getBySnapshotIds(["snp_main", "snp_other"]);
      expect(docs.map((d) => d.id)).toEqual(["sig_1"]);
    });
  });

  it("allows only one document per organization and snapshot", async () => {
    await seed("sig_1");

    await expect(seed("sig_2")).rejects.toThrow(/duplicate key/);
  });

  it("is only created for an organization with the feature", async () => {
    const props = {
      experiment: "exp_1",
      phase: 0,
      snapshotId: "snp_main",
      settings: { fdrHigh: 0.01, fdrSome: 0.05 },
      dimensions: { dim_country: getPendingSignalsDimension() },
    };

    expect(await model.create(props)).toMatchObject({ snapshotId: "snp_main" });
    expect(hasPremiumFeature).toHaveBeenCalledWith("experiment-signals");

    // The premium gate throws before create() returns a promise.
    hasPremiumFeature.mockReturnValue(false);
    expect(() => model.create({ ...props, snapshotId: "snp_other" })).toThrow(
      "does not have access",
    );
  });

  it("refuses to create a document with an unsafe dimension key", async () => {
    await expect(
      model.create({
        experiment: "exp_1",
        phase: 0,
        snapshotId: "snp_main",
        settings: { fdrHigh: 0.01, fdrSome: 0.05 },
        dimensions: { "a.b": getPendingSignalsDimension() },
      }),
    ).rejects.toThrow("Unsafe signals dimension keys");
  });

  it("deletes only the caller's organization's documents", async () => {
    await seed("sig_1");
    await seed("sig_other", { organization: "org_2" });

    await model.deleteBySnapshotIds(["snp_main"]);

    expect((await collection().find({}).toArray()).map((d) => d.id)).toEqual([
      "sig_other",
    ]);
  });
});
