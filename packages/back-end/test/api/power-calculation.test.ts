import mongoose from "mongoose";
import type { OrganizationInterface } from "shared/types/organization";
import type { PowerCalculationInterface } from "shared/types/power-calculation";
import {
  deletePowerCalculation,
  getPowerCalculation,
  postPowerCalculation,
  postPowerCalculationAttach,
  postPowerCalculationDetach,
  putPowerCalculation,
} from "back-end/src/routers/power-calculation/power-calculation.controller";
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
    // Reads experiments, but may neither edit them nor run queries.
    {
      id: "u_viewer",
      role: "readonly",
      limitAccessByEnvironment: false,
      environments: [],
    },
  ],
  settings: {},
} as unknown as OrganizationInterface;

const EXP_ID = "exp_power";
const CALC_ID = "powcalc_routes";
const DATASOURCE_ID = "ds_power_routes";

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
    status: "success",
    dateCreated: new Date("2026-01-01T00:00:00Z"),
    dateUpdated: new Date("2026-01-01T00:00:00Z"),
    ...overrides,
  });

const storedCalculation = () =>
  collection("powercalculations").findOne({ id: CALC_ID });

type Handler = (req: never, res: never) => Promise<unknown>;

// Calls a controller the way the router does, as the given org member.
function call(
  handler: Handler,
  userId: string,
  req: { body?: unknown; params?: unknown; query?: unknown } = {},
) {
  const res = { status: jest.fn().mockReturnThis(), json: jest.fn() };
  return handler(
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
}

const createForExperiment = (userId: string) =>
  call(postPowerCalculation as Handler, userId, {
    body: { experimentId: EXP_ID, population: { type: "manual" } },
  });

describe("power calculation routes", () => {
  setupApp();

  beforeEach(async () => {
    await insertDatasource();
  });

  it("answers not found for a calculation that does not exist", async () => {
    await expect(
      call(getPowerCalculation as Handler, "u_admin", {
        params: { id: "powcalc_missing" },
      }),
    ).rejects.toThrow("Power Calculation not found");
  });

  describe("creating a calculation for an experiment", () => {
    it("is refused for a bandit", async () => {
      await insertExperiment({ type: "multi-armed-bandit" });
      await expect(createForExperiment("u_admin")).rejects.toThrow(
        "Power Calculations are only available for standard experiments",
      );
    });

    it("takes permission to edit the experiment", async () => {
      await insertExperiment();
      await expect(createForExperiment("u_viewer")).rejects.toThrow(
        /permission/i,
      );
      expect(await storedCalculation()).toBeNull();
    });

    it("is refused once the experiment has started", async () => {
      await insertExperiment({ status: "running" });
      await expect(createForExperiment("u_admin")).rejects.toThrow(
        "This Power Calculation can no longer be changed because its experiment has started",
      );
    });

    it("needs the experiment to have a data source", async () => {
      await insertExperiment({ datasource: "" });
      await expect(createForExperiment("u_admin")).rejects.toThrow(
        "The experiment needs a Data Source before power can be calculated",
      );
    });

    it("needs the experiment to have goal metrics", async () => {
      await insertExperiment();
      await expect(createForExperiment("u_admin")).rejects.toThrow(
        "Add goal metrics to the experiment before calculating power",
      );
    });
  });

  describe("a calculation linked to an experiment", () => {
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

    it("cannot be changed once the experiment has started", async () => {
      await insertExperiment({ status: "running" });
      await insertCalculation({ experimentId: EXP_ID });
      await expect(
        call(putPowerCalculation as Handler, "u_admin", {
          params: { id: CALC_ID },
          body: { coverage: 0.5 },
        }),
      ).rejects.toThrow(
        "This Power Calculation can no longer be changed because its experiment has started",
      );
      expect((await storedCalculation())?.coverage).toBe(1);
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
      ).rejects.toThrow(
        "This Power Calculation is not linked to an experiment",
      );
    });
  });
});
