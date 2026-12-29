import mongoose from "mongoose";
import type { Request } from "express";
import type { OrganizationInterface } from "shared/types/organization";
import type { PowerCalculationInterface } from "shared/types/power-calculation";
import { ReqContextClass } from "back-end/src/services/context";
import {
  cancelPowerCalculation,
  runPowerCalculation,
} from "back-end/src/services/powerCalculations";
import { setupApp } from "../api/api.setup";

const ORG = {
  id: "org_power_runs_test",
  name: "Power Runs Test",
  ownerEmail: "test@test.com",
  url: "",
  dateCreated: new Date(),
  members: [],
  settings: {},
} as unknown as OrganizationInterface;

const CALC_ID = "powcalc_runs";
const DATASOURCE_ID = "ds_power_runs";

function makeContext() {
  return new ReqContextClass({
    org: ORG,
    auditUser: { type: "api_key", apiKey: "key_test" },
    role: "admin",
    req: { query: {}, headers: {} } as unknown as Request,
  });
}

// A calculation whose queries cannot start: its saved Population is gone, so
// `runPowerCalculation` fails before reaching the warehouse.
function calcDoc(
  overrides: Partial<PowerCalculationInterface> = {},
): PowerCalculationInterface {
  return {
    id: CALC_ID,
    organization: ORG.id,
    datasourceId: DATASOURCE_ID,
    population: {
      type: "population",
      populationId: "pop_missing",
      userIdType: "user_id",
    },
    metrics: {},
    variationWeights: [0.5, 0.5],
    coverage: 1,
    overrides: {},
    statsEngineSettings: { type: "frequentist", sequentialTesting: false },
    alpha: 0.05,
    status: "running",
    runId: "run_a",
    dateCreated: new Date("2026-01-01T00:00:00Z"),
    dateUpdated: new Date("2026-01-01T00:00:00Z"),
    ...overrides,
  };
}

async function seedCalc(overrides: Partial<PowerCalculationInterface> = {}) {
  await mongoose.connection
    .collection("powercalculations")
    .insertOne({ ...calcDoc(overrides) });
}

async function seedDatasource() {
  await mongoose.connection.collection("datasources").insertOne({
    id: DATASOURCE_ID,
    organization: ORG.id,
    name: DATASOURCE_ID,
    type: "snowflake",
    params: "",
    projects: [],
    settings: {},
    dateCreated: new Date(),
    dateUpdated: new Date(),
  });
}

async function seedPopulationData(id: string) {
  await mongoose.connection.collection("populationdata").insertOne({
    id,
    organization: ORG.id,
    queries: [],
    dateCreated: new Date(),
    dateUpdated: new Date(),
    runStarted: new Date(),
    status: "running",
    startDate: new Date("2026-01-01T00:00:00Z"),
    endDate: new Date("2026-01-08T00:00:00Z"),
    datasourceId: DATASOURCE_ID,
    sourceType: "factTable",
    sourceId: "ft_1",
    userIdType: "user_id",
    units: [],
    metrics: [],
  });
}

function storedCalc() {
  return mongoose.connection
    .collection("powercalculations")
    .findOne({ id: CALC_ID });
}

describe("power calculation run ownership", () => {
  setupApp();

  describe("runPowerCalculation", () => {
    it("records a failure to start on the run it was asked to start", async () => {
      await seedDatasource();
      await seedCalc();

      await expect(
        runPowerCalculation(makeContext(), calcDoc()),
      ).rejects.toThrow(/deleted or can no longer be read/);

      const stored = await storedCalc();
      expect(stored?.status).toBe("error");
      expect(stored?.error).toMatch(/deleted or can no longer be read/);
    });

    it("leaves a run that replaced it alone", async () => {
      await seedDatasource();
      // Another update armed run_b after this call read the calculation.
      await seedCalc({ runId: "run_b" });

      await expect(
        runPowerCalculation(makeContext(), calcDoc({ runId: "run_a" })),
      ).rejects.toThrow(/deleted or can no longer be read/);

      const stored = await storedCalc();
      expect(stored?.status).toBe("running");
      expect(stored?.runId).toBe("run_b");
      expect(stored?.error).toBeUndefined();
    });
  });

  describe("cancelPowerCalculation", () => {
    it("marks the run whose queries it stopped as cancelled", async () => {
      await seedDatasource();
      await seedPopulationData("popdat_a");
      await seedCalc({ populationDataId: "popdat_a" });

      const result = await cancelPowerCalculation(
        makeContext(),
        calcDoc({ populationDataId: "popdat_a" }),
      );

      expect(result.status).toBe("error");
      expect(result.error).toBe("The queries were cancelled");
      expect((await storedCalc())?.status).toBe("error");
    });

    it("leaves a run that replaced the cancelled one running", async () => {
      await seedDatasource();
      await seedPopulationData("popdat_a");
      // A refresh swapped in popdat_b after this call read the calculation.
      await seedCalc({ runId: "run_b", populationDataId: "popdat_b" });

      const result = await cancelPowerCalculation(
        makeContext(),
        calcDoc({ populationDataId: "popdat_a" }),
      );

      expect(result.status).toBe("running");
      expect(result.populationDataId).toBe("popdat_b");
      const stored = await storedCalc();
      expect(stored?.status).toBe("running");
      expect(stored?.error).toBeUndefined();
    });
  });
});
