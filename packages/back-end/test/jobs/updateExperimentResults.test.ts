import mongoose from "mongoose";
import { MongoMemoryServer } from "mongodb-memory-server";
import type { Job } from "agenda";
import {
  getExperimentById,
  getExperimentsToUpdate,
  getExperimentsToUpdateLegacy,
} from "back-end/src/models/ExperimentModel";
import { getDataSourceById } from "back-end/src/models/DataSourceModel";
import { updateSingleExperiment } from "back-end/src/jobs/updateExperimentResults";
import { startResultsUpdate } from "back-end/src/services/experiments";
import { logger } from "back-end/src/util/logger";
import { snapshotFactory } from "back-end/test/factories/Snapshot.factory";

jest.mock("back-end/src/models/DataSourceModel", () => ({
  ...jest.requireActual("back-end/src/models/DataSourceModel"),
  getDataSourceById: jest.fn(async () => null),
}));
// Resolved lazily: the real module is part of an import cycle with the mocks here.
jest.mock("back-end/src/models/ExperimentModel", () => {
  const getExperimentById = jest.fn((...args: unknown[]) =>
    jest
      .requireActual("back-end/src/models/ExperimentModel")
      .getExperimentById(...args),
  );
  return new Proxy(
    { __esModule: true, getExperimentById },
    {
      get: (target, key) =>
        key in target
          ? target[key as keyof typeof target]
          : jest.requireActual("back-end/src/models/ExperimentModel")[key],
    },
  );
});
jest.mock("back-end/src/services/experiments", () => {
  const startResultsUpdate = jest.fn(async () => {
    throw new Error("startResultsUpdate called without a per-test mock");
  });
  return new Proxy(
    { __esModule: true, startResultsUpdate },
    {
      get: (target, key) =>
        key in target
          ? target[key as keyof typeof target]
          : jest.requireActual("back-end/src/services/experiments")[key],
    },
  );
});
jest.mock("back-end/src/util/logger", () => ({
  logger: {
    debug: jest.fn(),
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
  },
}));

const ORG_ID = "org_1";
const HOUR = 60 * 60 * 1000;

let mongo: MongoMemoryServer;
const experiments = () => mongoose.connection.collection("experiments");

const running = {
  organization: ORG_ID,
  datasource: "ds_1",
  status: "running",
  autoSnapshots: true,
  phases: [{ dateStarted: new Date(), variationWeights: [0.5, 0.5] }],
  variations: [
    { id: "v0", key: "0", name: "Control" },
    { id: "v1", key: "1", name: "Treatment" },
  ],
};

const jobFor = (experimentId: string) =>
  ({
    attrs: { data: { organization: ORG_ID, experimentId } },
  }) as unknown as Job<{ organization: string; experimentId: string }>;

beforeAll(async () => {
  mongo = await MongoMemoryServer.create();
  await mongoose.connect(mongo.getUri());
  await mongoose.connection.collection("organizations").insertOne({
    id: ORG_ID,
    name: "Org",
    ownerEmail: "owner@test.com",
    url: "",
    dateCreated: new Date(),
    members: [],
    settings: {},
  });
}, 30000);
afterAll(async () => {
  await mongoose.disconnect();
  await mongo?.stop();
});
beforeEach(async () => {
  await experiments().deleteMany({});
  jest.clearAllMocks();
});

describe("scheduled experiment updates", () => {
  it("does not queue archived experiments on the dynamic schedule", async () => {
    const due = new Date(Date.now() - 1000);
    await experiments().insertMany([
      { ...running, id: "exp_live", nextSnapshotAttempt: due },
      {
        ...running,
        id: "exp_archived",
        archived: true,
        nextSnapshotAttempt: due,
      },
    ]);

    const queued = await getExperimentsToUpdate([]);
    expect(queued.map((e) => e.id)).toEqual(["exp_live"]);
  });

  it("does not queue archived experiments on the legacy schedule", async () => {
    const stale = new Date(Date.now() - 48 * HOUR);
    await experiments().insertMany([
      { ...running, id: "exp_live", lastSnapshotAttempt: stale },
      {
        ...running,
        id: "exp_archived",
        archived: true,
        lastSnapshotAttempt: stale,
      },
    ]);

    const queued = await getExperimentsToUpdateLegacy(new Date());
    expect(queued.map((e) => e.id)).toEqual(["exp_live"]);
  });

  it("skips an update queued before the experiment was archived", async () => {
    await experiments().insertMany([
      { ...running, id: "exp_live", nextSnapshotAttempt: new Date() },
      {
        ...running,
        id: "exp_archived",
        archived: true,
        nextSnapshotAttempt: new Date(),
      },
    ]);

    await updateSingleExperiment(jobFor("exp_archived"));
    expect(getDataSourceById).not.toHaveBeenCalled();

    await updateSingleExperiment(jobFor("exp_live"));
    expect(getDataSourceById).toHaveBeenCalledTimes(1);
  });

  it("skips an update queued before auto-update was turned off", async () => {
    await experiments().insertOne({
      ...running,
      id: "exp_disabled",
      disableAutoSnapshots: true,
      nextSnapshotAttempt: new Date(),
    });

    await updateSingleExperiment(jobFor("exp_disabled"));
    expect(getDataSourceById).not.toHaveBeenCalled();
  });

  it("skips a suspended organization and takes it out of the queue, even with its schedule off", async () => {
    const organizations = mongoose.connection.collection("organizations");
    await organizations.updateOne(
      { id: ORG_ID },
      {
        $set: {
          suspended: true,
          settings: { updateSchedule: { type: "never" } },
        },
      },
    );
    await experiments().insertOne({
      ...running,
      id: "exp_suspended",
      dateCreated: new Date(),
      dateUpdated: new Date(),
      variations: running.variations.map((v) => ({ ...v, screenshots: [] })),
      nextSnapshotAttempt: new Date(Date.now() - 1000),
    });

    try {
      await updateSingleExperiment(jobFor("exp_suspended"));
      expect(getDataSourceById).not.toHaveBeenCalled();
      expect(await getExperimentsToUpdate([])).toEqual([]);
    } finally {
      await organizations.updateOne(
        { id: ORG_ID },
        { $set: { settings: {} }, $unset: { suspended: "" } },
      );
    }
  });

  it("skips when the latest snapshot already covers the lagged cutoff", async () => {
    const organizations = mongoose.connection.collection("organizations");
    const snapshots = mongoose.connection.collection("experimentsnapshots");
    await organizations.updateOne(
      { id: ORG_ID },
      {
        $set: {
          settings: {
            updateSchedule: {
              type: "stale",
              hours: 6,
              analysisEndDateMode: "lag",
              analysisEndDateLagHours: 3,
            },
          },
        },
      },
    );
    const phases = [
      {
        dateStarted: new Date(Date.now() - 48 * HOUR),
        variationWeights: [0.5, 0.5],
      },
    ];
    const dates = {
      dateCreated: new Date(),
      dateUpdated: new Date(),
      variations: running.variations.map((v) => ({ ...v, screenshots: [] })),
    };
    await experiments().insertMany([
      {
        ...running,
        ...dates,
        phases,
        id: "exp_fresh",
        nextSnapshotAttempt: new Date(),
      },
      {
        ...running,
        ...dates,
        phases,
        id: "exp_stale",
        nextSnapshotAttempt: new Date(),
      },
    ]);
    const snapshot = {
      organization: ORG_ID,
      phase: 0,
      dimension: null,
      type: "standard",
      status: "success",
      dateCreated: new Date(),
    };
    await snapshots.insertMany([
      {
        ...snapshot,
        id: "snp_fresh",
        experiment: "exp_fresh",
        settings: { metricSettings: [], endDate: new Date(Date.now() - HOUR) },
      },
      {
        ...snapshot,
        id: "snp_stale",
        experiment: "exp_stale",
        settings: {
          metricSettings: [],
          endDate: new Date(Date.now() - 5 * HOUR),
        },
      },
    ]);

    try {
      await updateSingleExperiment(jobFor("exp_fresh"));
      expect(getDataSourceById).not.toHaveBeenCalled();
      const fresh = await experiments().findOne({ id: "exp_fresh" });
      expect(fresh?.nextSnapshotAttempt.getTime()).toBeGreaterThan(
        Date.now() + 5 * HOUR,
      );

      await updateSingleExperiment(jobFor("exp_stale"));
      expect(getDataSourceById).toHaveBeenCalledTimes(1);
    } finally {
      await snapshots.deleteMany({});
      await organizations.updateOne({ id: ORG_ID }, { $set: { settings: {} } });
    }
  });

  it.each([
    {
      phase: "an experiment that started an hour ago",
      fields: {},
      phaseFields: { dateStarted: new Date(Date.now() - HOUR) },
    },
    {
      phase: "a holdout whose analysis period started an hour ago",
      fields: { type: "holdout" },
      phaseFields: {
        dateStarted: new Date(Date.now() - 48 * HOUR),
        lookbackStartDate: new Date(Date.now() - HOUR),
      },
    },
  ])(
    "skips and reschedules when the lagged cutoff is before $phase",
    async ({ fields, phaseFields }) => {
      const organizations = mongoose.connection.collection("organizations");
      await organizations.updateOne(
        { id: ORG_ID },
        {
          $set: {
            settings: {
              updateSchedule: {
                type: "stale",
                hours: 6,
                analysisEndDateMode: "lag",
                analysisEndDateLagHours: 3,
              },
            },
          },
        },
      );
      await experiments().insertOne({
        ...running,
        ...fields,
        dateCreated: new Date(),
        dateUpdated: new Date(),
        variations: running.variations.map((v) => ({ ...v, screenshots: [] })),
        phases: [{ ...phaseFields, variationWeights: [0.5, 0.5] }],
        id: "exp_new_phase",
        nextSnapshotAttempt: new Date(),
      });

      try {
        await updateSingleExperiment(jobFor("exp_new_phase"));
        expect(getDataSourceById).not.toHaveBeenCalled();
        const doc = await experiments().findOne({ id: "exp_new_phase" });
        expect(doc?.nextSnapshotAttempt.getTime()).toBeGreaterThan(
          Date.now() + 5 * HOUR,
        );
      } finally {
        await organizations.updateOne(
          { id: ORG_ID },
          { $set: { settings: {} } },
        );
      }
    },
  );

  it.each([
    { through: "the run time", updateSchedule: { type: "stale", hours: 6 } },
    {
      through: "a lagged cutoff",
      updateSchedule: {
        type: "stale",
        hours: 6,
        analysisEndDateMode: "lag",
        analysisEndDateLagHours: 3,
      },
    },
  ])(
    "runs when analyzing through $through and the latest snapshot ends in the future",
    async ({ updateSchedule }) => {
      const organizations = mongoose.connection.collection("organizations");
      const snapshots = mongoose.connection.collection("experimentsnapshots");
      await organizations.updateOne(
        { id: ORG_ID },
        { $set: { settings: { updateSchedule } } },
      );
      await experiments().insertOne({
        ...running,
        dateCreated: new Date(),
        dateUpdated: new Date(),
        variations: running.variations.map((v) => ({ ...v, screenshots: [] })),
        phases: [
          {
            dateStarted: new Date(Date.now() - 48 * HOUR),
            variationWeights: [0.5, 0.5],
          },
        ],
        id: "exp_future",
        nextSnapshotAttempt: new Date(),
      });
      await snapshots.insertOne({
        organization: ORG_ID,
        experiment: "exp_future",
        phase: 0,
        dimension: null,
        type: "standard",
        status: "success",
        dateCreated: new Date(),
        id: "snp_future",
        settings: {
          metricSettings: [],
          endDate: new Date(Date.now() + 24 * HOUR),
        },
      });

      try {
        await updateSingleExperiment(jobFor("exp_future"));
        expect(getDataSourceById).toHaveBeenCalledTimes(1);
      } finally {
        await snapshots.deleteMany({});
        await organizations.updateOne(
          { id: ORG_ID },
          { $set: { settings: {} } },
        );
      }
    },
  );
});

describe("failing scheduled updates", () => {
  const bandit = {
    ...running,
    type: "multi-armed-bandit",
    banditStage: "exploit",
  };

  it("turns off auto-updates for a bandit whose datasource is gone", async () => {
    await experiments().insertOne({
      ...bandit,
      id: "exp_orphan",
      nextSnapshotAttempt: new Date(Date.now() - 1000),
    });

    await updateSingleExperiment(jobFor("exp_orphan"));

    const doc = await experiments().findOne({ id: "exp_orphan" });
    expect(doc?.autoSnapshots).toBe(false);
  });

  it("keeps auto-updates on for a bandit after a recoverable failure", async () => {
    jest
      .mocked(getDataSourceById)
      .mockRejectedValueOnce(new Error("warehouse unavailable"));
    await experiments().insertOne({
      ...bandit,
      id: "exp_flaky",
      nextSnapshotAttempt: new Date(Date.now() - 1000),
    });

    await updateSingleExperiment(jobFor("exp_flaky"));

    const doc = await experiments().findOne({ id: "exp_flaky" });
    expect(doc?.autoSnapshots).toBe(true);
  });
});

describe("bandit refresh racing with edits", () => {
  const condition = JSON.stringify({ country: "CA" });
  const banditSnapshot = snapshotFactory.build({
    banditResult: {
      currentWeights: [0.5, 0.5],
      updatedWeights: [0.3, 0.7],
      reweight: true,
    },
  });

  async function insertBandit(id: string) {
    await experiments().insertOne({
      ...running,
      type: "multi-armed-bandit",
      banditStage: "exploit",
      banditBurnInValue: 1,
      banditBurnInUnit: "days",
      banditScheduleValue: 1,
      banditScheduleUnit: "days",
      dateCreated: new Date(),
      dateUpdated: new Date(),
      variations: running.variations.map((v) => ({ ...v, screenshots: [] })),
      id,
      nextSnapshotAttempt: new Date(Date.now() - 1000),
    });
  }

  // `edit` runs while the warehouse queries are in flight.
  function runWithEdit(edit: () => Promise<unknown>) {
    jest.mocked(getDataSourceById).mockResolvedValueOnce(
      // Only needs to be truthy; the query runner is mocked below.
      { id: "ds_1" } as NonNullable<
        Awaited<ReturnType<typeof getDataSourceById>>
      >,
    );
    jest.mocked(startResultsUpdate).mockImplementationOnce(
      async () =>
        ({
          model: banditSnapshot,
          waitForResults: edit,
        }) as unknown as Awaited<ReturnType<typeof startResultsUpdate>>,
    );
  }

  it("keeps a condition saved during the analysis and still applies the bandit result", async () => {
    await insertBandit("exp_race_condition");
    // The user edits the active phase while the warehouse queries run.
    runWithEdit(() =>
      experiments().updateOne(
        { id: "exp_race_condition" },
        { $set: { "phases.0.condition": condition } },
      ),
    );

    await updateSingleExperiment(jobFor("exp_race_condition"));

    const doc = await experiments().findOne({ id: "exp_race_condition" });
    expect(doc?.phases[0].condition).toBe(condition);
    expect(doc?.phases[0].variationWeights).toEqual([0.3, 0.7]);
    expect(doc?.phases[0].seed).toEqual(expect.any(String));
    expect(doc?.phases[0].banditEvents).toHaveLength(1);
  });

  it("keeps an end date saved during the analysis", async () => {
    await insertBandit("exp_race_end");
    const dateEnded = new Date(Date.now() + HOUR);
    runWithEdit(() =>
      experiments().updateOne(
        { id: "exp_race_end" },
        { $set: { "phases.0.dateEnded": dateEnded } },
      ),
    );

    await updateSingleExperiment(jobFor("exp_race_end"));

    const doc = await experiments().findOne({ id: "exp_race_end" });
    expect(doc?.phases[0].dateEnded).toEqual(dateEnded);
    expect(doc?.phases[0].banditEvents).toHaveLength(1);
  });

  it("writes nothing when a phase was added during the analysis", async () => {
    await insertBandit("exp_race_phase");
    runWithEdit(() =>
      experiments().updateOne(
        { id: "exp_race_phase" },
        {
          $push: {
            phases: { dateStarted: new Date(), variationWeights: [0.5, 0.5] },
          } as never,
        },
      ),
    );

    await updateSingleExperiment(jobFor("exp_race_phase"));

    const doc = await experiments().findOne({ id: "exp_race_phase" });
    expect(doc?.phases).toHaveLength(2);
    for (const phase of doc?.phases ?? []) {
      expect(phase.variationWeights).toEqual([0.5, 0.5]);
      expect(phase.banditEvents).toBeUndefined();
    }
  });

  it("skips the write when the experiment changes after it was re-read", async () => {
    await insertBandit("exp_race_cas");
    runWithEdit(async () => undefined);
    const actualGetById = jest.requireActual(
      "back-end/src/models/ExperimentModel",
    ).getExperimentById;
    // 1st call is the job's initial read; the 2nd is the re-read after the analysis.
    jest
      .mocked(getExperimentById)
      .mockImplementationOnce(actualGetById)
      .mockImplementationOnce(
        async (...args: Parameters<typeof actualGetById>) => {
          const fresh = await actualGetById(...args);
          await experiments().updateOne(
            { id: "exp_race_cas" },
            {
              $set: {
                "phases.0.condition": condition,
                dateUpdated: new Date(),
              },
            },
          );
          return fresh;
        },
      );

    await updateSingleExperiment(jobFor("exp_race_cas"));

    expect(getExperimentById).toHaveBeenCalledTimes(2);
    const doc = await experiments().findOne({ id: "exp_race_cas" });
    expect(doc?.phases[0].condition).toBe(condition);
    expect(doc?.phases[0].banditEvents).toBeUndefined();
    expect(logger.info).toHaveBeenCalledWith(
      expect.stringContaining(
        "it was edited while the update was being applied",
      ),
    );
  });
});
