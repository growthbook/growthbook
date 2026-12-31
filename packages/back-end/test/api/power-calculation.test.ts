import mongoose from "mongoose";
import type { OrganizationInterface } from "shared/types/organization";
import type { PowerCalculationInterface } from "shared/types/power-calculation";
import {
  deletePowerCalculation,
  getPowerCalculation,
  getPowerCalculationByExperiment,
  postPowerCalculation,
  postPowerCalculationAttach,
  postPowerCalculationCancel,
  postPowerCalculationDetach,
  putPowerCalculation,
} from "back-end/src/routers/power-calculation/power-calculation.controller";
import { ReqContextClass } from "back-end/src/services/context";
import { getExperimentById } from "back-end/src/models/ExperimentModel";
import { deleteExperimentWithCleanup } from "back-end/src/services/experimentRemoval";
import { getContextFromReq } from "back-end/src/services/organizations";
import { savePowerCalculationBeforeStart } from "back-end/src/services/powerCalculations";
import { setupApp } from "./api.setup";

const org = {
  id: "org_power_routes",
  name: "Power Routes",
  ownerEmail: "owner@example.com",
  url: "",
  dateCreated: new Date("2026-01-01"),
  invites: [],
  members: [
    {
      id: "u_admin",
      role: "admin",
      limitAccessByEnvironment: false,
      environments: [],
    },
    {
      id: "u_viewer",
      role: "readonly",
      limitAccessByEnvironment: false,
      environments: [],
    },
    {
      id: "u_project_editor",
      role: "readonly",
      limitAccessByEnvironment: false,
      environments: [],
      projectRoles: [
        {
          project: "prj_a",
          role: "experimenter",
          limitAccessByEnvironment: false,
          environments: [],
        },
      ],
    },
  ],
  settings: {},
} as unknown as OrganizationInterface;

const EXP_ID = "exp_power";
const CALC_ID = "powcalc_routes";
const DATASOURCE_ID = "ds_power_routes";
const METRIC_ID = "met_power_routes";
const RUN_ID = "popdat_power_routes";

const collection = (name: string) => mongoose.connection.collection(name);

const insertDatasource = () =>
  collection("datasources").insertOne({
    id: DATASOURCE_ID,
    organization: org.id,
    name: "Warehouse",
    type: "postgres",
    params: "",
    projects: [],
    settings: {},
    dateCreated: new Date(),
    dateUpdated: new Date(),
  });

const insertExperiment = (fields: Record<string, unknown> = {}) =>
  collection("experiments").insertOne({
    id: EXP_ID,
    organization: org.id,
    name: "Checkout",
    trackingKey: "checkout",
    type: "standard",
    status: "draft",
    archived: false,
    owner: "u_admin",
    project: "",
    datasource: DATASOURCE_ID,
    exposureQueryId: "users",
    hashAttribute: "id",
    hashVersion: 2,
    tags: [],
    linkedFeatures: [],
    goalMetrics: [],
    secondaryMetrics: [],
    guardrailMetrics: [],
    variations: [
      { id: "var_a", key: "0", name: "Control", screenshots: [] },
      { id: "var_b", key: "1", name: "Treatment", screenshots: [] },
    ],
    phases: [
      {
        name: "Main",
        dateStarted: new Date("2026-01-01"),
        reason: "",
        coverage: 1,
        condition: "",
        savedGroups: [],
        namespace: { enabled: false, name: "", range: [0, 1] },
        variationWeights: [0.5, 0.5],
      },
    ],
    dateCreated: new Date(),
    dateUpdated: new Date(),
    ...fields,
  });

const insertMetric = (id = METRIC_ID, name = "Purchased") =>
  collection("metrics").insertOne({
    id,
    organization: org.id,
    owner: "",
    datasource: DATASOURCE_ID,
    name,
    description: "",
    type: "binomial",
    table: "",
    column: "",
    inverse: false,
    ignoreNulls: false,
    userIdTypes: ["user_id"],
    tags: [],
    projects: [],
    queries: [],
    runStarted: null,
    dateCreated: new Date(),
    dateUpdated: new Date(),
  });

const insertRun = (status: "running" | "success" | "error") =>
  collection("populationdata").insertOne({
    id: RUN_ID,
    organization: org.id,
    queries: [],
    dateCreated: new Date(),
    dateUpdated: new Date(),
    runStarted: new Date(),
    status,
    ...(status === "error" ? { error: "Warehouse timed out" } : {}),
    startDate: new Date("2026-07-17T00:00:00Z"),
    endDate: new Date("2026-09-11T00:00:00Z"),
    datasourceId: DATASOURCE_ID,
    sourceType: "factTable",
    sourceId: "ftb_1",
    userIdType: "user_id",
    units: [{ week: "2026-07-13", count: 8000 }],
    metrics: [
      {
        metricId: METRIC_ID,
        type: "binomial",
        data: { main_sum: 25, main_sum_squares: 25, count: 100 },
      },
    ],
  });

const queriedCalculation = {
  population: {
    type: "factTable" as const,
    factTableId: "ftb_1",
    userIdType: "user_id",
    rowFilters: [],
  },
  populationDataId: RUN_ID,
};

const storedTargetMDEs = async () => {
  const experiment = await collection("experiments").findOne({ id: EXP_ID });
  const overrides: { id: string; targetMDE?: number }[] =
    experiment?.decisionFrameworkSettings?.decisionFrameworkMetricOverrides ??
    [];
  return overrides.map(({ id, targetMDE }) => ({ id, targetMDE }));
};

const insertCalculation = (
  overrides: Partial<PowerCalculationInterface> = {},
) =>
  collection("powercalculations").insertOne({
    id: CALC_ID,
    organization: org.id,
    datasourceId: DATASOURCE_ID,
    population: { type: "manual" },
    metrics: {},
    variationWeights: [0.5, 0.5],
    coverage: 1,
    overrides: {},
    statsEngineSettings: { type: "frequentist", sequentialTesting: false },
    alpha: 0.05,
    dateCreated: new Date("2026-01-01T00:00:00Z"),
    dateUpdated: new Date("2026-01-01T00:00:00Z"),
    ...overrides,
  });

const storedCalculation = () =>
  collection("powercalculations").findOne({ organization: org.id });

type Handler = (req: never, res: never) => Promise<unknown>;

async function call(
  handler: Handler,
  userId: string,
  req: { body?: unknown; params?: unknown; query?: unknown } = {},
) {
  const res = { status: jest.fn().mockReturnThis(), json: jest.fn() };
  await handler(
    {
      organization: org,
      userId,
      email: `${userId}@example.com`,
      body: {},
      params: {},
      query: {},
      headers: {},
      audit: jest.fn(),
      ...req,
    } as never,
    res as never,
  );
  return res.json.mock.calls[0]?.[0];
}

const createForExperiment = (userId: string) =>
  call(postPowerCalculation as Handler, userId, {
    body: { experimentId: EXP_ID, population: { type: "manual" } },
  });

describe("power calculation routes", () => {
  setupApp();

  beforeEach(async () => {
    // Plans come from signed licenses checked against the license server, so the entitlement is stubbed for this one feature.
    jest
      .spyOn(ReqContextClass.prototype, "hasPremiumFeature")
      .mockImplementation((feature) => feature === "historical-power");
    await insertDatasource();
    await insertMetric();
  });
  afterEach(() => {
    jest.restoreAllMocks();
  });

  const byExperiment = (userId: string) =>
    call(getPowerCalculationByExperiment as Handler, userId, {
      query: { experimentId: EXP_ID },
    });

  it("answers not found for a calculation that does not exist", async () => {
    await expect(
      call(getPowerCalculation as Handler, "u_admin", {
        params: { id: "powcalc_missing" },
      }),
    ).rejects.toThrow("Power analysis not found");
  });

  describe("creating a calculation for an experiment", () => {
    it("is refused for a bandit", async () => {
      await insertExperiment({ type: "multi-armed-bandit" });
      await expect(createForExperiment("u_admin")).rejects.toThrow(
        "Power analysis is only available for standard experiments.",
      );
    });

    it("takes permission to edit the experiment", async () => {
      await insertExperiment({ goalMetrics: [METRIC_ID] });
      await expect(createForExperiment("u_viewer")).rejects.toThrow(
        "You do not have permission to edit this experiment.",
      );
      expect(await storedCalculation()).toBeNull();
    });

    it.each([
      [
        "once the experiment has started",
        { status: "running", goalMetrics: [METRIC_ID] },
        "A power analysis can only be added before the experiment starts.",
      ],
      [
        "for a cluster experiment",
        { isClusterExperiment: true, goalMetrics: [METRIC_ID] },
        "Power analysis is unavailable for cluster experiments.",
      ],
      [
        "without a data source",
        { datasource: "" },
        "Select a Data Source for the experiment to estimate how long it needs to run.",
      ],
      [
        "without goal metrics",
        {},
        "Add goal metrics to the experiment to estimate how long it needs to run.",
      ],
    ])(
      "is refused %s, and says so before it is tried",
      async (_, fields, reason) => {
        await insertExperiment(fields);
        await expect(createForExperiment("u_admin")).rejects.toThrow(reason);
        const { access } = await byExperiment("u_admin");
        expect([
          access.editBlockedReason,
          access.calculateBlockedReason,
        ]).toContain(reason);
      },
    );

    it("follows the experiment's goal metrics while it is a draft", async () => {
      await insertExperiment({ goalMetrics: [METRIC_ID] });
      const created = await createForExperiment("u_admin");
      expect(Object.keys(created.powerCalculation.metrics)).toEqual([
        METRIC_ID,
      ]);
      expect(created.powerCalculation.status).toBe("success");
      expect(created.access).toEqual({
        editBlockedReason: null,
        calculateBlockedReason: null,
        queriesBlockedReason: null,
        removeBlockedReason: null,
      });

      await collection("experiments").updateOne(
        { id: EXP_ID },
        { $set: { goalMetrics: [] } },
      );
      const shown = await byExperiment("u_admin");
      expect(shown.powerCalculation.metrics).toEqual({});
    });
  });

  describe("a calculation linked to an experiment", () => {
    it("can be changed and removed by an experiment editor who cannot query its Data Source", async () => {
      await collection("projects").insertMany(
        ["prj_a", "prj_b"].map((id) => ({
          id,
          organization: org.id,
          name: id,
          dateCreated: new Date(),
          dateUpdated: new Date(),
        })),
      );
      await collection("datasources").updateOne(
        { id: DATASOURCE_ID },
        { $set: { projects: ["prj_b"] } },
      );
      await insertExperiment({ project: "prj_a", goalMetrics: [METRIC_ID] });
      await insertCalculation({ experimentId: EXP_ID });

      const { access } = await byExperiment("u_project_editor");
      expect(access.editBlockedReason).toBeNull();
      expect(access.queriesBlockedReason).not.toBeNull();

      await call(putPowerCalculation as Handler, "u_project_editor", {
        params: { id: CALC_ID },
        body: { coverage: 0.5 },
      });
      expect((await storedCalculation())?.coverage).toBe(0.5);

      await call(deletePowerCalculation as Handler, "u_project_editor", {
        params: { id: CALC_ID },
      });
      expect(await storedCalculation()).toBeNull();
    });

    it("keeps the metrics it had as a draft once the experiment starts", async () => {
      await insertExperiment({ goalMetrics: [METRIC_ID] });
      await createForExperiment("u_admin");
      await collection("experiments").updateOne(
        { id: EXP_ID },
        { $set: { goalMetrics: [] } },
      );

      await savePowerCalculationBeforeStart(
        getContextFromReq({
          organization: org,
          userId: "u_admin",
          email: "u_admin@example.com",
          headers: {},
          audit: jest.fn(),
        } as never),
        EXP_ID,
      );
      await collection("experiments").updateOne(
        { id: EXP_ID },
        { $set: { status: "running" } },
      );

      const started = await byExperiment("u_admin");
      expect(started.powerCalculation.metrics).toEqual({});
    });

    it("cannot be deleted without permission to edit the experiment", async () => {
      await insertExperiment();
      await insertCalculation({ experimentId: EXP_ID });
      await expect(
        call(deletePowerCalculation as Handler, "u_viewer", {
          params: { id: CALC_ID },
        }),
      ).rejects.toThrow(/permission/i);
      expect(await storedCalculation()).not.toBeNull();
    });

    it.each([
      ["once the experiment has started", { status: "running" }],
      ["on a cluster experiment", { isClusterExperiment: true }],
    ])("cannot be changed %s", async (_, fields) => {
      await insertExperiment({ goalMetrics: [METRIC_ID], ...fields });
      await insertCalculation({ experimentId: EXP_ID });
      await expect(
        call(putPowerCalculation as Handler, "u_admin", {
          params: { id: CALC_ID },
          body: { coverage: 0.5 },
        }),
      ).rejects.toThrow();
      expect((await storedCalculation())?.coverage).toBe(1);
    });

    it.each([
      ["running", { status: "running" }],
      ["error", { status: "error", error: "Warehouse timed out" }],
      [
        "success",
        {
          status: "success",
          measured: {
            usersPerWeek: 1000,
            metrics: { [METRIC_ID]: { conversionRate: 0.25 } },
          },
        },
      ],
    ] as const)(
      "reports a %s query run without storing its state",
      async (status, expected) => {
        await insertExperiment({ goalMetrics: [METRIC_ID] });
        await insertRun(status);
        await insertCalculation({
          experimentId: EXP_ID,
          ...queriedCalculation,
        });
        const before = await storedCalculation();

        const { powerCalculation } = await byExperiment("u_viewer");
        expect(powerCalculation).toMatchObject(expected);
        expect(await storedCalculation()).toEqual(before);
      },
    );

    it("does not query again for a metric the last run found no rows for", async () => {
      const EMPTY_METRIC_ID = "met_power_routes_empty";
      await insertMetric(EMPTY_METRIC_ID, "Refunded");
      await collection("facttables").insertOne({
        id: "ftb_1",
        organization: org.id,
        datasource: DATASOURCE_ID,
        name: "Events",
        sql: "SELECT * FROM events",
        userIdTypes: ["user_id"],
        eventName: "",
        columns: [],
        filters: [],
        projects: [],
        tags: [],
        owner: "",
        description: "",
        dateCreated: new Date(),
        dateUpdated: new Date(),
      });
      await insertExperiment({ goalMetrics: [METRIC_ID, EMPTY_METRIC_ID] });
      await insertRun("success");
      await collection("populationdata").updateOne(
        { id: RUN_ID },
        { $set: { metricIds: [METRIC_ID, EMPTY_METRIC_ID] } },
      );
      await insertCalculation({ experimentId: EXP_ID, ...queriedCalculation });

      await call(putPowerCalculation as Handler, "u_admin", {
        params: { id: CALC_ID },
        body: { population: queriedCalculation.population },
      });
      expect((await storedCalculation())?.populationDataId).toBe(RUN_ID);
    });

    it("cannot have its run cancelled without permission to edit the experiment", async () => {
      await insertExperiment({ goalMetrics: [METRIC_ID] });
      await insertRun("running");
      await insertCalculation({ experimentId: EXP_ID, ...queriedCalculation });
      await expect(
        call(postPowerCalculationCancel as Handler, "u_viewer", {
          params: { id: CALC_ID },
        }),
      ).rejects.toThrow("You do not have permission to edit this experiment.");
    });

    it("stays available through the API once its experiment is deleted", async () => {
      await insertExperiment({ goalMetrics: [METRIC_ID] });
      await insertCalculation({
        experimentId: EXP_ID,
        attachedTargetMDEs: { [METRIC_ID]: 0.1 },
      });
      const context = getContextFromReq({
        organization: org,
        userId: "u_admin",
        email: "u_admin@example.com",
        headers: {},
        audit: jest.fn(),
      } as never);
      const experiment = await getExperimentById(context, EXP_ID);
      if (!experiment) throw new Error("experiment not inserted");
      await deleteExperimentWithCleanup({
        context,
        experiment,
        eventAudit: { type: "dashboard", id: "u_admin" } as never,
        audit: jest.fn(),
      });

      const stored = await storedCalculation();
      expect(stored?.experimentId).toBeUndefined();
      expect(stored?.attachedTargetMDEs).toBeUndefined();
      const { powerCalculation } = await call(
        getPowerCalculation as Handler,
        "u_admin",
        { params: { id: CALC_ID } },
      );
      expect(powerCalculation.id).toBe(CALC_ID);
      await call(deletePowerCalculation as Handler, "u_admin", {
        params: { id: CALC_ID },
      });
      expect(await storedCalculation()).toBeNull();
    });

    it("can be removed once its experiment is no longer a standard experiment", async () => {
      await insertExperiment({
        type: "multi-armed-bandit",
        goalMetrics: [METRIC_ID],
      });
      await insertCalculation({ experimentId: EXP_ID });
      await call(deletePowerCalculation as Handler, "u_admin", {
        params: { id: CALC_ID },
      });
      expect(await storedCalculation()).toBeNull();
    });

    it("drops the query run when it switches to manual values", async () => {
      await insertExperiment({ goalMetrics: [METRIC_ID] });
      await insertRun("success");
      await insertCalculation({ experimentId: EXP_ID, ...queriedCalculation });

      const { powerCalculation } = await call(
        putPowerCalculation as Handler,
        "u_admin",
        { params: { id: CALC_ID }, body: { population: { type: "manual" } } },
      );
      expect(powerCalculation.measured).toBeUndefined();
      expect((await storedCalculation())?.populationDataId).toBeUndefined();
    });

    it("writes its targets on attach and takes back only those on detach", async () => {
      await insertExperiment({
        goalMetrics: [METRIC_ID],
        decisionFrameworkSettings: {
          decisionFrameworkMetricOverrides: [
            { id: "met_other", targetMDE: 0.3 },
          ],
        },
      });
      const created = await createForExperiment("u_admin");
      const { id } = created.powerCalculation;

      const attached = await call(
        postPowerCalculationAttach as Handler,
        "u_admin",
        {
          params: { id },
        },
      );
      const effectSize =
        attached.powerCalculation.metrics[METRIC_ID].effectSize;
      expect(attached.syncStatus.attached).toBe(true);
      expect(await storedTargetMDEs()).toEqual([
        { id: "met_other", targetMDE: 0.3 },
        { id: METRIC_ID, targetMDE: effectSize },
      ]);

      await call(postPowerCalculationDetach as Handler, "u_admin", {
        params: { id },
      });
      expect(await storedTargetMDEs()).toEqual([
        { id: "met_other", targetMDE: 0.3 },
      ]);
    });

    it("cannot be removed while the experiment ends when fully powered", async () => {
      const reason =
        "This experiment ends when fully powered. Change how it ends before removing the power analysis.";
      await insertExperiment({
        goalMetrics: [METRIC_ID],
        statusUpdateSchedule: {
          endCondition: { type: "powered" },
          scheduledStopPlan: { mode: "notify" },
        },
      });
      await insertCalculation({ experimentId: EXP_ID });

      const { access } = await byExperiment("u_admin");
      expect(access.removeBlockedReason).toBe(reason);
      await expect(
        call(deletePowerCalculation as Handler, "u_admin", {
          params: { id: CALC_ID },
        }),
      ).rejects.toThrow(reason);
      expect(await storedCalculation()).not.toBeNull();
    });

    it("leaves hand-set targets alone when it was never attached", async () => {
      const handSet = [{ id: METRIC_ID, targetMDE: 0.07 }];
      await insertExperiment({
        goalMetrics: [METRIC_ID],
        decisionFrameworkSettings: {
          decisionFrameworkMetricOverrides: handSet,
        },
      });
      const created = await createForExperiment("u_admin");
      const { id } = created.powerCalculation;

      await call(deletePowerCalculation as Handler, "u_admin", {
        params: { id },
        query: { clearTargetMDEs: "true" },
      });
      expect(await storedCalculation()).toBeNull();
      expect(await storedTargetMDEs()).toEqual(handSet);
    });
  });

  describe("a calculation with no experiment", () => {
    it.each([
      ["attached", postPowerCalculationAttach],
      ["detached", postPowerCalculationDetach],
    ])("cannot be %s", async (_, handler) => {
      await insertCalculation();
      await expect(
        call(handler as Handler, "u_admin", { params: { id: CALC_ID } }),
      ).rejects.toThrow("This power analysis is not linked to an experiment.");
    });
  });
});
