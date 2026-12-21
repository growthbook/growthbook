import mongoose from "mongoose";
import {
  DimensionFindingsEntry,
  dimensionFindingsEntry,
  getPendingDimensionFindingsEntry,
} from "shared/enterprise";
import {
  connectTestMongo,
  disconnectTestMongo,
} from "back-end/test/test-helpers";
import {
  COLLECTION_NAME,
  DimensionFindingsModel,
} from "back-end/src/enterprise/models/DimensionFindingsModel";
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

const preparedEntry: Omit<DimensionFindingsEntry, "status"> = {
  snapshotId: "snp_a",
  testsRun: 1,
  testsByMetric: { met_1: 1 },
  findings: [
    {
      metricId: "met_1",
      variationId: "1",
      value: "US",
      unitShare: 0.4,
      gap: 0.01,
      sliceVsRest: { z: 2.5 },
      slice: { lift: 0.05, ciLower: 0.01, ciUpper: 0.09 },
    },
  ],
};

const succeededEntry: DimensionFindingsEntry = {
  status: "succeeded",
  ...preparedEntry,
};

describe("DimensionFindingsModel", () => {
  let model: DimensionFindingsModel;

  const collection = () => mongoose.connection.db!.collection(COLLECTION_NAME);

  const seed = (
    id: string,
    overrides: {
      organization?: string;
      snapshotId?: string;
      completedAt?: Date | null;
      experiment?: string;
      dimensions?: Record<string, DimensionFindingsEntry>;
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
      completedAt: null,
      settings: { fdrHigh: 0.01, fdrSome: 0.05 },
      dimensions: { dim_country: getPendingDimensionFindingsEntry() },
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
    // Shared across tests, so call history has to be dropped between them.
    canReadSingleProjectResource.mockClear().mockReturnValue(true);
    hasPremiumFeature.mockClear().mockReturnValue(true);
    model = new DimensionFindingsModel(context);
    await waitForIndexes();
  });

  afterEach(async () => {
    await collection().deleteMany({});
  });

  it("stores a document under an ID generated before it was created", async () => {
    // The update's DAG is stored first and names the document by this ID.
    const id = model.generateId();

    await model.create({
      id,
      experiment: "exp_1",
      phase: 0,
      snapshotId: "snp_main",
      completedAt: null,
      settings: { fdrHigh: 0.01, fdrSome: 0.05 },
      dimensions: { dim_country: getPendingDimensionFindingsEntry() },
    });

    expect(id).toMatch(/^dfnd_/);
    expect((await collection().findOne({ snapshotId: "snp_main" }))?.id).toBe(
      id,
    );
  });

  describe("prepareDimensionFindingsEntry and promoteDimensionFindingsEntry", () => {
    it("does not touch another organization's document", async () => {
      await seed("dfnd_other", { organization: "org_2" });

      expect(
        await model.prepareDimensionFindingsEntry(
          "snp_main",
          "dim_country",
          preparedEntry,
        ),
      ).toBe(false);
      expect(await readDimensions("dfnd_other")).toEqual({
        dim_country: getPendingDimensionFindingsEntry(),
      });
    });

    it("keeps both entries when two dimensions are written back to back", async () => {
      await seed("dfnd_1", {
        dimensions: {
          dim_country: getPendingDimensionFindingsEntry(),
          dim_browser: getPendingDimensionFindingsEntry(),
        },
      });

      const [first, second] = await Promise.all([
        model.prepareDimensionFindingsEntry(
          "snp_main",
          "dim_country",
          preparedEntry,
        ),
        model.prepareDimensionFindingsEntry("snp_main", "dim_browser", {
          ...preparedEntry,
          snapshotId: "snp_b",
        }),
      ]);

      expect([first, second]).toEqual([true, true]);
      expect(await readDimensions("dfnd_1")).toEqual({
        dim_country: { status: "prepared", ...preparedEntry },
        dim_browser: {
          status: "prepared",
          ...preparedEntry,
          snapshotId: "snp_b",
        },
      });
    });

    it("throws on an unsafe key", async () => {
      await seed("dfnd_1");

      await expect(
        model.prepareDimensionFindingsEntry("snp_main", "a.b", preparedEntry),
      ).rejects.toThrow("Unsafe dimension key");
    });

    it("throws on an entry that fails validation", async () => {
      await seed("dfnd_1");

      await expect(
        model.prepareDimensionFindingsEntry("snp_main", "dim_country", {
          ...preparedEntry,
          testsRun: "two",
        } as unknown as DimensionFindingsEntry),
      ).rejects.toThrow();
      expect(await readDimensions("dfnd_1")).toEqual({
        dim_country: getPendingDimensionFindingsEntry(),
      });
    });

    it("stores a prepared entry and publishes it on promote", async () => {
      await seed("dfnd_1");

      expect(
        await model.prepareDimensionFindingsEntry(
          "snp_main",
          "dim_country",
          preparedEntry,
        ),
      ).toBe(true);
      expect((await readDimensions("dfnd_1"))?.dim_country?.status).toBe(
        "prepared",
      );

      expect(
        await model.promoteDimensionFindingsEntry(
          "snp_main",
          "dim_country",
          "snp_a",
        ),
      ).toBe(true);
      expect(await readDimensions("dfnd_1")).toEqual({
        dim_country: succeededEntry,
      });
    });

    it("publishes an entry in one write, with no prepared state in between", async () => {
      await seed("dfnd_1");

      expect(
        await model.publishDimensionFindingsEntry(
          "snp_main",
          "dim_country",
          preparedEntry,
        ),
      ).toBe(true);
      expect(await readDimensions("dfnd_1")).toEqual({
        dim_country: succeededEntry,
      });
    });

    it("leaves a pending entry as it is when a one-write publish comes after completion", async () => {
      await seed("dfnd_1", { completedAt: new Date() });

      expect(
        await model.publishDimensionFindingsEntry(
          "snp_main",
          "dim_country",
          preparedEntry,
        ),
      ).toBe(false);
      expect(await readDimensions("dfnd_1")).toEqual({
        dim_country: getPendingDimensionFindingsEntry(),
      });
    });

    it("refuses to prepare a dimension that was not planned", async () => {
      await seed("dfnd_1");

      expect(
        await model.prepareDimensionFindingsEntry(
          "snp_main",
          "dim_other",
          preparedEntry,
        ),
      ).toBe(false);
    });

    it("refuses a promote from a superseded attempt", async () => {
      await seed("dfnd_1");
      await model.prepareDimensionFindingsEntry(
        "snp_main",
        "dim_country",
        preparedEntry,
      );

      // An earlier attempt's snapshot; the retry prepared this entry.
      expect(
        await model.promoteDimensionFindingsEntry(
          "snp_main",
          "dim_country",
          "snp_old",
        ),
      ).toBe(false);
      expect((await readDimensions("dfnd_1"))?.dim_country?.status).toBe(
        "prepared",
      );
    });

    it("promotes nothing when there is no prepared entry", async () => {
      await seed("dfnd_1", { dimensions: { dim_country: succeededEntry } });

      expect(
        await model.promoteDimensionFindingsEntry(
          "snp_main",
          "dim_country",
          "snp_a",
        ),
      ).toBe(false);
    });

    it("refuses to prepare or publish once the update has completed", async () => {
      // A force-closed DAG can declare an update finished while a breakdown
      // is still running; its rows must not change the corrected p-values
      // after a reader was told the update was done.
      await seed("dfnd_1", {
        completedAt: new Date(),
        dimensions: { dim_country: { status: "prepared", ...preparedEntry } },
      });

      expect(
        await model.prepareDimensionFindingsEntry(
          "snp_main",
          "dim_country",
          preparedEntry,
        ),
      ).toBe(false);
      expect(
        await model.promoteDimensionFindingsEntry(
          "snp_main",
          "dim_country",
          "snp_a",
        ),
      ).toBe(false);
      expect((await readDimensions("dfnd_1"))?.dim_country?.status).toBe(
        "prepared",
      );
    });

    it.each([
      [
        "prepared",
        { status: "prepared", ...preparedEntry, snapshotId: "snp_dead" },
      ],
      [
        "failed",
        {
          status: "failed",
          snapshotId: "snp_dead",
          error: "stalled",
          testsRun: 0,
          testsByMetric: {},
          findings: null,
        },
      ],
    ] as [string, DimensionFindingsEntry][])(
      "takes over a dead attempt's %s entry so a retry can land",
      async (status, dimension) => {
        // Only the DAG knows which attempt is current, so the entry itself
        // cannot tell a dead predecessor from a live one.
        await seed("dfnd_1", { dimensions: { dim_country: dimension } });

        expect(
          await model.prepareDimensionFindingsEntry("snp_main", "dim_country", {
            ...preparedEntry,
            snapshotId: "snp_retry",
          }),
        ).toBe(true);
        expect((await readDimensions("dfnd_1"))?.dim_country?.snapshotId).toBe(
          "snp_retry",
        );
      },
    );

    it("refuses to prepare over an entry another worker published", async () => {
      // A late attempt that passed its own status check must not turn a
      // finished dimension back into one a reader counts as not yet arrived.
      await seed("dfnd_1", { dimensions: { dim_country: succeededEntry } });

      expect(
        await model.prepareDimensionFindingsEntry("snp_main", "dim_country", {
          ...preparedEntry,
          snapshotId: "snp_late",
        }),
      ).toBe(false);
      expect(await readDimensions("dfnd_1")).toEqual({
        dim_country: succeededEntry,
      });
    });

    it("lets a lost claim mark a prepared entry failed", async () => {
      await seed("dfnd_1");
      await model.prepareDimensionFindingsEntry(
        "snp_main",
        "dim_country",
        preparedEntry,
      );

      expect(
        await model.markDimensionFindingsFailed("snp_main", "dim_country", {
          breakdownSnapshotId: "snp_a",
          error: "concluded elsewhere",
        }),
      ).toBe(true);
      expect((await readDimensions("dfnd_1"))?.dim_country?.status).toBe(
        "failed",
      );
    });
  });

  describe("markDimensionFindingsFailed", () => {
    it("leaves another attempt's prepared rows alone", async () => {
      // The live attempt is still claiming its snapshot; only its own failure
      // may discard what it prepared.
      await seed("dfnd_1", {
        dimensions: {
          dim_country: {
            status: "prepared",
            ...preparedEntry,
            snapshotId: "snp_live",
          },
        },
      });

      expect(
        await model.markDimensionFindingsFailed("snp_main", "dim_country", {
          breakdownSnapshotId: "snp_stale",
          error: "a stale attempt failed",
        }),
      ).toBe(false);
      expect((await readDimensions("dfnd_1"))?.dim_country?.status).toBe(
        "prepared",
      );
    });

    it("replaces an earlier attempt's failure with the retry's", async () => {
      await seed("dfnd_1");
      await model.markDimensionFindingsFailed("snp_main", "dim_country", {
        breakdownSnapshotId: "snp_first",
        error: "first attempt failed",
      });

      expect(
        await model.markDimensionFindingsFailed("snp_main", "dim_country", {
          breakdownSnapshotId: "snp_retry",
          error: "retry failed",
        }),
      ).toBe(true);
      expect((await readDimensions("dfnd_1"))?.dim_country).toMatchObject({
        status: "failed",
        snapshotId: "snp_retry",
        error: "retry failed",
      });
    });

    it("still records a failure once the update has completed", async () => {
      // Deliberate: the dimension already reads as skipped, so this only adds
      // the error that says why, and leaves the rows and familySize alone.
      await seed("dfnd_1", { completedAt: new Date() });

      expect(
        await model.markDimensionFindingsFailed("snp_main", "dim_country", {
          breakdownSnapshotId: "snp_a",
          error: "The breakdown was cancelled",
        }),
      ).toBe(true);
      expect((await readDimensions("dfnd_1"))?.dim_country?.status).toBe(
        "failed",
      );
    });

    it("marks a pending entry failed", async () => {
      await seed("dfnd_1");

      expect(
        await model.markDimensionFindingsFailed("snp_main", "dim_country", {
          breakdownSnapshotId: "snp_a",
          error: "query failed",
        }),
      ).toBe(true);
      expect(await readDimensions("dfnd_1")).toEqual({
        dim_country: {
          status: "failed",
          snapshotId: "snp_a",
          error: "query failed",
          testsRun: 0,
          testsByMetric: {},
          findings: null,
        },
      });
    });

    it("does not change a succeeded entry", async () => {
      await seed("dfnd_1", { dimensions: { dim_country: succeededEntry } });

      expect(
        await model.markDimensionFindingsFailed("snp_main", "dim_country", {
          error: "late failure from an earlier attempt",
        }),
      ).toBe(false);
      expect(await readDimensions("dfnd_1")).toEqual({
        dim_country: succeededEntry,
      });
    });

    it("leaves the breakdown snapshot id out rather than storing null", async () => {
      await seed("dfnd_1");

      await model.markDimensionFindingsFailed("snp_main", "dim_country", {
        error: "no breakdown ran",
      });

      const entry = (await readDimensions("dfnd_1")).dim_country;
      expect("snapshotId" in entry).toBe(false);
      expect(dimensionFindingsEntry.safeParse(entry).success).toBe(true);
    });

    it("truncates a long error", async () => {
      await seed("dfnd_1");

      await model.markDimensionFindingsFailed("snp_main", "dim_country", {
        error: "x".repeat(900),
      });

      const dimensions = await readDimensions("dfnd_1");
      expect(dimensions.dim_country.error).toHaveLength(500);
    });
  });

  describe("reads", () => {
    it("returns the document for a snapshot", async () => {
      await seed("dfnd_1");

      expect(await model.getBySnapshotId("snp_main")).toMatchObject({
        id: "dfnd_1",
      });
      expect(canReadSingleProjectResource).toHaveBeenCalledWith("prj_1");
    });

    it("returns null when canRead is false", async () => {
      await seed("dfnd_1");
      canReadSingleProjectResource.mockReturnValue(false);

      expect(await model.getBySnapshotId("snp_main")).toBeNull();
    });

    it("returns null when the experiment cannot be read", async () => {
      // An unreadable experiment is left out of foreignRefs entirely, so the
      // ref is missing rather than present-and-denied.
      await seed("dfnd_1", { experiment: "exp_hidden" });

      expect(await model.getBySnapshotId("snp_main")).toBeNull();
      // Never reached: a missing ref must not fall through to the org-wide check.
      expect(canReadSingleProjectResource).not.toHaveBeenCalled();
    });

    it("leaves out a document whose experiment cannot be read", async () => {
      await seed("dfnd_1", { experiment: "exp_hidden" });

      expect(await model.getBySnapshotIds(["snp_main"])).toEqual([]);
    });

    it("returns nothing for an empty list of ids", async () => {
      await seed("dfnd_1");

      expect(await model.getBySnapshotIds([])).toEqual([]);
    });

    it("returns only the caller's organization's documents", async () => {
      await seed("dfnd_1");
      await seed("dfnd_other", {
        organization: "org_2",
        snapshotId: "snp_other",
      });

      const docs = await model.getBySnapshotIds(["snp_main", "snp_other"]);
      expect(docs.map((d) => d.id)).toEqual(["dfnd_1"]);
    });
  });

  describe("markComplete", () => {
    const readCompletedAt = async (id: string) =>
      (await collection().findOne({ id }))?.completedAt;

    it("closes an open document", async () => {
      await seed("dfnd_1");

      expect(await model.markComplete("dfnd_1")).toBe(true);
      expect(await readCompletedAt("dfnd_1")).toBeInstanceOf(Date);
    });

    it("keeps the first completion time", async () => {
      await seed("dfnd_1");

      await model.markComplete("dfnd_1");
      const first = await readCompletedAt("dfnd_1");

      expect(await model.markComplete("dfnd_1")).toBe(false);
      expect(await readCompletedAt("dfnd_1")).toEqual(first);
    });

    it("does not close another organization's document", async () => {
      await seed("dfnd_other", { organization: "org_2" });

      expect(await model.markComplete("dfnd_other")).toBe(false);
      expect(await readCompletedAt("dfnd_other")).toBeNull();
    });

    it("closes only the named document from the sweep", async () => {
      await seed("dfnd_1");
      await seed("dfnd_other", { organization: "org_2" });

      await DimensionFindingsModel.dangerousMarkComplete("dfnd_1");

      expect(await readCompletedAt("dfnd_1")).toBeInstanceOf(Date);
      expect(await readCompletedAt("dfnd_other")).toBeNull();
    });

    it("reads completion across organizations for the sweep", async () => {
      await seed("dfnd_1");
      await seed("dfnd_other", { organization: "org_2" });
      await DimensionFindingsModel.dangerousMarkComplete("dfnd_other");

      const docs = await DimensionFindingsModel.dangerousFindCompletionByIds([
        "dfnd_1",
        "dfnd_other",
        "dfnd_deleted",
      ]);

      expect(docs.sort((a, b) => a.id.localeCompare(b.id))).toEqual([
        { id: "dfnd_1", completedAt: null },
        { id: "dfnd_other", completedAt: expect.any(Date) },
      ]);
    });
  });

  it("allows only one document per organization and snapshot", async () => {
    await seed("dfnd_1");

    await expect(seed("dfnd_2")).rejects.toThrow(/duplicate key/);
  });

  it("is only created for an organization with the feature", async () => {
    const props = {
      experiment: "exp_1",
      phase: 0,
      snapshotId: "snp_main",
      settings: { fdrHigh: 0.01, fdrSome: 0.05 },
      dimensions: { dim_country: getPendingDimensionFindingsEntry() },
    };

    expect(await model.create(props)).toMatchObject({ snapshotId: "snp_main" });
    expect(hasPremiumFeature).toHaveBeenCalledWith("dimension-findings");

    // The premium gate throws before create() returns a promise.
    hasPremiumFeature.mockReturnValue(false);
    expect(() => model.create({ ...props, snapshotId: "snp_other" })).toThrow(
      "does not have access",
    );
  });

  it("refuses to create a document with an unsafe dimension key", async () => {
    // Rejected by the key schema on create(), not by a hand-rolled check.
    await expect(
      model.create({
        experiment: "exp_1",
        phase: 0,
        snapshotId: "snp_main",
        settings: { fdrHigh: 0.01, fdrSome: 0.05 },
        dimensions: { "a.b": getPendingDimensionFindingsEntry() },
      }),
    ).rejects.toThrow();
  });

  it("deletes only the caller's organization's documents", async () => {
    await seed("dfnd_1");
    await seed("dfnd_other", { organization: "org_2" });

    await model.deleteBySnapshotIds(["snp_main"]);

    expect((await collection().find({}).toArray()).map((d) => d.id)).toEqual([
      "dfnd_other",
    ]);
  });
});
