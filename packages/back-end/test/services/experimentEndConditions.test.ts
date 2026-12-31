import mongoose from "mongoose";
import type { Request } from "express";
import type { OrganizationInterface } from "shared/types/organization";
import { ReqContextClass } from "back-end/src/services/context";
import { getExperimentById } from "back-end/src/models/ExperimentModel";
import { markScheduledEndConditionMet } from "back-end/src/services/experimentEndConditions";
import { setExperimentSchedule } from "back-end/src/services/experimentScheduling";
import { setupApp } from "../api/api.setup";

const ORG = {
  id: "org_end_conditions_test",
  name: "End Conditions Test",
  ownerEmail: "test@test.com",
  url: "",
  dateCreated: new Date(),
  members: [],
  settings: {
    environments: [{ id: "production", description: "" }],
  },
} as unknown as OrganizationInterface;

const EXPERIMENT_ID = "exp_end_conditions";

const now = new Date("2026-01-10T12:00:00Z");
const maxDate = new Date("2026-01-20T00:00:00Z");

const measurement = { phase: 0, collected: 1000, dailyExposure: 100 };

function makeContext() {
  return new ReqContextClass({
    org: ORG,
    auditUser: { type: "api_key", apiKey: "key_test" },
    role: "admin",
    req: { query: {}, headers: {} } as unknown as Request,
  });
}

async function seedExperiment(
  overrides: {
    schedule?: Record<string, unknown>;
    measurement?: Record<string, unknown>;
    status?: string;
  } = {},
) {
  await mongoose.connection.collection("experiments").insertOne({
    id: EXPERIMENT_ID,
    uid: "uidendconditions",
    organization: ORG.id,
    trackingKey: "end-conditions",
    name: "End conditions",
    type: "standard",
    project: "",
    owner: "",
    tags: [],
    status: overrides.status ?? "running",
    archived: false,
    hashAttribute: "id",
    hashVersion: 2,
    shareLevel: "organization",
    variations: [
      { id: "0", key: "0", name: "Control", description: "", screenshots: [] },
      {
        id: "1",
        key: "1",
        name: "Variation",
        description: "",
        screenshots: [],
      },
    ],
    phases: [
      {
        dateStarted: new Date("2026-01-01T00:00:00Z"),
        name: "Main",
        reason: "",
        coverage: 1,
        condition: "",
        namespace: { enabled: false, name: "", range: [0, 1] },
        variationWeights: [0.5, 0.5],
        seed: "seed",
      },
    ],
    goalMetrics: [],
    secondaryMetrics: [],
    guardrailMetrics: [],
    linkedFeatures: [],
    hasVisualChangesets: false,
    hasURLRedirects: false,
    statusUpdateSchedule: {
      stopAt: maxDate,
      endCondition: { type: "sample-size", units: 1000, scheduledBy: "u_1" },
      scheduledStopPlan: { mode: "notify" },
      ...overrides.schedule,
    },
    nextScheduledStatusUpdate: {
      type: "stop",
      date: maxDate,
      scheduledBy: "u_1",
    },
    analysisSummary: {
      snapshotId: "snap_1",
      scheduledEndMeasurement: { ...measurement, ...overrides.measurement },
    },
    dateCreated: new Date("2026-01-01T00:00:00Z"),
    dateUpdated: new Date("2026-01-10T11:00:00Z"),
  });
}

async function loadExperiment() {
  const experiment = await getExperimentById(makeContext(), EXPERIMENT_ID);
  if (!experiment) throw new Error("Experiment not found");
  return experiment;
}

function storedExperiment() {
  return mongoose.connection
    .collection("experiments")
    .findOne({ id: EXPERIMENT_ID });
}

describe("markScheduledEndConditionMet", () => {
  setupApp();

  it("records when the end was met and stages the stop as the armer, leaving the stop date alone", async () => {
    await seedExperiment();
    const experiment = await loadExperiment();

    expect(
      await markScheduledEndConditionMet({
        context: makeContext(),
        experiment,
        now,
      }),
    ).toBe(true);

    const stored = await storedExperiment();
    expect(stored?.statusUpdateSchedule).toMatchObject({
      stopAt: maxDate,
      endConditionMetAt: now,
    });
    expect(stored?.nextScheduledStatusUpdate).toMatchObject({
      type: "stop",
      date: now,
      scheduledBy: "u_1",
    });
  });

  it("holds a met condition until the minimum runtime has passed", async () => {
    await seedExperiment({
      schedule: { minRuntime: { value: 14, unit: "days" } },
    });
    const experiment = await loadExperiment();

    expect(
      await markScheduledEndConditionMet({
        context: makeContext(),
        experiment,
        now,
      }),
    ).toBe(false);
    expect(
      (await storedExperiment())?.statusUpdateSchedule.endConditionMetAt,
    ).toBeUndefined();
  });

  it("judges the measurement against the current target", async () => {
    await seedExperiment({
      schedule: {
        endCondition: { type: "sample-size", units: 5000, scheduledBy: "u_1" },
      },
    });
    const experiment = await loadExperiment();

    expect(
      await markScheduledEndConditionMet({
        context: makeContext(),
        experiment,
        now,
      }),
    ).toBe(false);
    expect(
      (await storedExperiment())?.statusUpdateSchedule.endConditionMetAt,
    ).toBeUndefined();
  });

  it("never records the same end twice", async () => {
    const metAt = new Date("2026-01-09T00:00:00Z");
    await seedExperiment({ schedule: { endConditionMetAt: metAt } });
    const experiment = await loadExperiment();

    expect(
      await markScheduledEndConditionMet({
        context: makeContext(),
        experiment,
        now,
      }),
    ).toBe(false);
    expect(
      (await storedExperiment())?.statusUpdateSchedule.endConditionMetAt,
    ).toEqual(metAt);
  });

  it("records the end again once it is met in a new phase", async () => {
    await seedExperiment({
      schedule: { endConditionMetAt: new Date("2025-12-20T00:00:00Z") },
    });
    const experiment = await loadExperiment();

    expect(
      await markScheduledEndConditionMet({
        context: makeContext(),
        experiment,
        now,
      }),
    ).toBe(true);
    expect(
      (await storedExperiment())?.statusUpdateSchedule.endConditionMetAt,
    ).toEqual(now);
  });

  it("leaves a schedule whose stop date already passed to that date", async () => {
    await seedExperiment({
      schedule: { stopAt: new Date("2026-01-09T00:00:00Z") },
    });
    const experiment = await loadExperiment();

    expect(
      await markScheduledEndConditionMet({
        context: makeContext(),
        experiment,
        now,
      }),
    ).toBe(false);
  });

  it("yields to a schedule edited since the refresh read the experiment", async () => {
    await seedExperiment();
    const experiment = await loadExperiment();

    await mongoose.connection.collection("experiments").updateOne(
      { id: EXPERIMENT_ID },
      {
        $set: {
          "statusUpdateSchedule.endCondition.units": 5000,
          dateUpdated: new Date("2026-01-10T11:30:00Z"),
        },
      },
    );

    expect(
      await markScheduledEndConditionMet({
        context: makeContext(),
        experiment,
        now,
      }),
    ).toBe(false);

    const stored = await storedExperiment();
    expect(stored?.statusUpdateSchedule.endCondition.units).toEqual(5000);
    expect(stored?.statusUpdateSchedule.endConditionMetAt).toBeUndefined();
    expect(stored?.nextScheduledStatusUpdate).toMatchObject({
      type: "stop",
      date: maxDate,
    });
  });

  it("judges the stored schedule, not the copy the refresh read before an edit", async () => {
    await seedExperiment();
    const readBeforeEdit = await loadExperiment();

    await mongoose.connection
      .collection("experiments")
      .updateOne(
        { id: EXPERIMENT_ID },
        { $set: { "statusUpdateSchedule.endCondition.units": 5000 } },
      );

    expect(
      await markScheduledEndConditionMet({
        context: makeContext(),
        experiment: readBeforeEdit,
        now,
      }),
    ).toBe(false);

    const stored = await storedExperiment();
    expect(stored?.statusUpdateSchedule.endCondition.units).toEqual(5000);
    expect(stored?.statusUpdateSchedule.endConditionMetAt).toBeUndefined();
  });

  it("yields when another refresh recorded the end first", async () => {
    await seedExperiment();
    const experiment = await loadExperiment();
    const context = makeContext();

    expect(
      await markScheduledEndConditionMet({ context, experiment, now }),
    ).toBe(true);
    expect(
      await markScheduledEndConditionMet({
        context,
        experiment,
        now: new Date("2026-01-10T13:00:00Z"),
      }),
    ).toBe(false);
    expect(
      (await storedExperiment())?.statusUpdateSchedule.endConditionMetAt,
    ).toEqual(now);
  });

  it("ignores a caller-supplied armer and resolves a relative end on a running experiment", async () => {
    await seedExperiment();
    const context = makeContext();

    await setExperimentSchedule({
      context,
      experiment: await loadExperiment(),
      endCondition: {
        type: "sample-size",
        units: 5000,
        scheduledBy: "u_spoofed",
      },
      minRuntime: { value: 7, unit: "days" },
      stopAfter: { value: 4000, unit: "days" },
      scheduledStopPlan: { mode: "notify" },
    });

    const stored = (await storedExperiment())?.statusUpdateSchedule;
    expect(stored.endCondition).toEqual({ type: "sample-size", units: 5000 });
    expect(stored.minRuntime).toEqual({ value: 7, unit: "days" });
    expect(stored.stopAfter).toBeUndefined();
    expect(stored.stopAt).toEqual(new Date("2036-12-14T00:00:00Z"));
  });
});
