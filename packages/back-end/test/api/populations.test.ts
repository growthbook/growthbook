import mongoose from "mongoose";
import request from "supertest";
import type { Response } from "express";
import { OrganizationInterface } from "shared/types/organization";
import type {
  ExperimentExposurePopulationStep,
  ExplorationConfig,
  ProductAnalyticsExploration,
} from "shared/validators";
import type { QueryInterface } from "shared/types/query";
import { ReqContextClass } from "back-end/src/services/context";
import {
  canReadExplorationPopulation,
  HIDDEN_EXPLORATION_ERROR,
} from "back-end/src/enterprise/services/product-analytics-populations";
import { loadExplorationCacheKeys } from "back-end/src/enterprise/services/product-analytics";
import Postgres from "back-end/src/integrations/Postgres";
import { deleteExperimentPhase } from "back-end/src/controllers/experiments";
import { NotFoundError } from "back-end/src/util/errors";
import {
  getFactTable,
  updateFactTable,
} from "back-end/src/models/FactTableModel";
import {
  getDataSourceById,
  updateDataSource,
} from "back-end/src/models/DataSourceModel";
import { cleanupProjectReferences } from "back-end/src/services/projects";
import { deleteProject } from "back-end/src/routers/project/project.controller";
import { factTableFactory } from "back-end/test/factories/FactTable.factory";
import { logger } from "back-end/src/util/logger";
import { resetRejectionReports } from "back-end/src/util/rejectionReports";
import { setupApp } from "./api.setup";

const org = {
  id: "org_populations",
  name: "Populations",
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
      id: "u_projects",
      role: "projects_only",
      limitAccessByEnvironment: false,
      environments: [],
    },
    ...[
      { id: "u_reader_a", project: "prj_a", role: "readonly" },
      { id: "u_reader_b", project: "prj_b", role: "readonly" },
      { id: "u_admin_a", project: "prj_a", role: "admin" },
    ].map(({ id, project, role }) => ({
      id,
      role: "noaccess",
      limitAccessByEnvironment: false,
      environments: [],
      projectRoles: [
        { project, role, limitAccessByEnvironment: false, environments: [] },
      ],
    })),
  ],
  customRoles: [
    {
      id: "projects_only",
      description: "Deletes Projects but not Populations",
      policies: ["ReadData", "ProjectsFullAccess"],
    },
  ],
  settings: {},
} as unknown as OrganizationInterface;

const { app, setReqContext } = setupApp();

function contextFor(userId: string) {
  const context = new ReqContextClass({
    org,
    auditUser: { type: "api_key", apiKey: `key_${userId}` },
    user: { id: userId, email: `${userId}@example.com`, name: userId },
    role: org.members.find((m) => m.id === userId)?.role,
  });
  setReqContext(context);
  return context;
}

const adminContext = () => contextFor("u_admin");

const collection = (name: string) => mongoose.connection.db!.collection(name);

beforeEach(async () => {
  const now = new Date();
  await collection("projects").insertMany(
    ["prj_a", "prj_b"].map((id) => ({
      id,
      organization: org.id,
      name: id,
      dateCreated: now,
      dateUpdated: now,
    })),
  );
  await collection("datasources").insertMany([
    {
      id: "ds_all",
      organization: org.id,
      name: "Shared warehouse",
      type: "postgres",
      params: "",
      projects: [],
      settings: {},
      dateCreated: now,
      dateUpdated: now,
    },
    {
      id: "ds_b",
      organization: org.id,
      name: "B warehouse",
      type: "postgres",
      params: "",
      projects: ["prj_b"],
      settings: {},
      dateCreated: now,
      dateUpdated: now,
    },
  ]);
  await collection("facttables").insertMany([
    factTableFactory.build({
      id: "ft_a",
      organization: org.id,
      name: "A events",
      datasource: "ds_all",
      projects: ["prj_a"],
    }),
    factTableFactory.build({
      id: "ft_b",
      organization: org.id,
      name: "B events",
      datasource: "ds_all",
      projects: ["prj_b"],
    }),
    factTableFactory.build({
      id: "ft_all",
      organization: org.id,
      name: "All events",
      datasource: "ds_all",
      projects: [],
    }),
    factTableFactory.build({
      id: "ft_on_b",
      organization: org.id,
      name: "Events on B",
      datasource: "ds_b",
      projects: [],
    }),
  ]);
});

afterEach(async () => {
  await Promise.all(
    ["projects", "datasources", "facttables", "populations", "experiments"].map(
      (name) => collection(name).deleteMany({}),
    ),
  );
});

const population = (
  projects: string[],
  factTableId: string,
  datasource = "ds_all",
) => ({
  name: "Buyers",
  description: "",
  owner: "u_admin",
  projects,
  datasource,
  userIdTypes: ["user_id"],
  steps: [
    { source: { type: "factTable" as const, factTableId }, rowFilters: [] },
  ],
});

describe("Population Projects", () => {
  it("creates a Population whose sources are in every one of its Projects", async () => {
    const created = await adminContext().models.populations.create(
      population(["prj_a"], "ft_a"),
    );
    expect(created.projects).toEqual(["prj_a"]);
  });

  it("refuses a fact table outside the Population's Projects", async () => {
    await expect(
      adminContext().models.populations.create(population(["prj_a"], "ft_b")),
    ).rejects.toThrow(
      'Fact table "B events" must be in every Project this Population is in.',
    );
  });

  it("refuses a Data Source outside the Population's Projects", async () => {
    await expect(
      adminContext().models.populations.create(
        population(["prj_a"], "ft_on_b", "ds_b"),
      ),
    ).rejects.toThrow(
      'Data Source "B warehouse" must be in every Project this Population is in.',
    );
  });

  it("refuses moving a Population into a Project its fact table isn't in", async () => {
    const context = adminContext();
    const created = await context.models.populations.create(
      population(["prj_a"], "ft_a"),
    );
    await expect(
      context.models.populations.update(created, {
        projects: ["prj_a", "prj_b"],
      }),
    ).rejects.toThrow(
      'Fact table "A events" must be in every Project this Population is in.',
    );
  });

  it("keeps a Population editable after its fact table moves Projects", async () => {
    const context = adminContext();
    const created = await context.models.populations.create(
      population(["prj_a"], "ft_a"),
    );
    // Moved before the fact table checked its Populations
    await collection("facttables").updateOne(
      { id: "ft_a" },
      { $set: { projects: ["prj_b"] } },
    );

    const updated = await context.models.populations.update(created, {
      name: "Renamed",
    });
    expect(updated.name).toBe("Renamed");
  });
});

describe("Population sources changing Projects", () => {
  it("refuses moving a fact table out of a Project its Populations are in", async () => {
    const context = adminContext();
    await context.models.populations.create(population(["prj_a"], "ft_a"));
    const factTable = await getFactTable(context, "ft_a");

    await expect(
      updateFactTable(context, factTable!, { projects: ["prj_b"] }),
    ).rejects.toThrow(
      "A Population that uses this fact table is in a Project the fact table would no longer be in.",
    );
  });

  const moveWithNewColumn = {
    projects: ["prj_b"],
    columns: [{ column: "country", name: "Country", datatype: "string" }],
  };

  it("saves no columns when the API refuses a fact table's new Projects", async () => {
    const context = adminContext();
    await context.models.populations.create(population(["prj_a"], "ft_a"));

    const res = await request(app)
      .post("/api/v1/fact-tables/ft_a")
      .set("Authorization", "Bearer foo")
      .send(moveWithNewColumn);

    expect(res.status).toBe(400);
    expect(res.body.message).toContain(
      "A Population that uses this fact table",
    );
    expect((await getFactTable(context, "ft_a"))?.columns).toEqual([]);
  });

  const importMove = (dryRun: boolean) =>
    request(app)
      .post("/api/v1/bulk-import/facts")
      .set("Authorization", "Bearer foo")
      .send({
        dryRun,
        factTables: [
          {
            id: "ft_a",
            data: {
              name: "A events",
              datasource: "ds_all",
              userIdTypes: [],
              sql: "SELECT 1",
              ...moveWithNewColumn,
            },
          },
        ],
      });

  it("reports a fact table's refused Projects in a bulk import dry run", async () => {
    const context = adminContext();
    await context.models.populations.create(population(["prj_a"], "ft_a"));

    const res = await importMove(true);

    expect(res.status).toBe(200);
    expect(res.body.errors).toEqual([
      expect.objectContaining({
        id: "ft_a",
        message: expect.stringContaining(
          "A Population that uses this fact table",
        ),
      }),
    ]);
  });

  it("saves no columns when a bulk import refuses a fact table's new Projects", async () => {
    const context = adminContext();
    await context.models.populations.create(population(["prj_a"], "ft_a"));

    const res = await importMove(false);

    expect(res.status).toBe(400);
    expect(res.body.message).toContain(
      "A Population that uses this fact table",
    );
    expect((await getFactTable(context, "ft_a"))?.columns).toEqual([]);
  });

  it("allows adding a Project to a fact table its Populations use", async () => {
    const context = adminContext();
    await context.models.populations.create(population(["prj_a"], "ft_a"));
    const factTable = await getFactTable(context, "ft_a");

    await updateFactTable(context, factTable!, {
      projects: ["prj_a", "prj_b"],
    });
    expect((await getFactTable(context, "ft_a"))?.projects).toEqual([
      "prj_a",
      "prj_b",
    ]);
  });

  it("refuses moving a Data Source out of a Project its Populations are in", async () => {
    const context = adminContext();
    await context.models.populations.create(population(["prj_a"], "ft_a"));
    const datasource = await getDataSourceById(context, "ds_all");

    await expect(
      updateDataSource(context, datasource!, { projects: ["prj_b"] }),
    ).rejects.toThrow(
      "A Population that uses this Data Source is in a Project the Data Source would no longer be in.",
    );
  });

  it("removes a deleted Project from its Populations", async () => {
    const context = adminContext();
    const created = await context.models.populations.create(
      population(["prj_a", "prj_b"], "ft_all"),
    );
    const onlyInA = await context.models.populations.create(
      population(["prj_a"], "ft_all"),
    );

    await cleanupProjectReferences(context, "prj_a");
    expect(
      (await context.models.populations.getById(created.id))?.projects,
    ).toEqual(["prj_b"]);
    expect(
      (await context.models.populations.getById(onlyInA.id))?.projects,
    ).toEqual([]);
  });
});

describe("Deleting a Project's Populations", () => {
  const deleteWithResources = async (userId: string) => {
    const res = { status: jest.fn().mockReturnThis(), json: jest.fn() };
    await deleteProject(
      {
        organization: org,
        userId,
        email: `${userId}@example.com`,
        params: { id: "prj_a" },
        query: { deleteResources: "true" },
        headers: {},
      } as unknown as Parameters<typeof deleteProject>[0],
      res as unknown as Response,
    );
    return res;
  };

  const createBoth = async () => {
    const { populations } = adminContext().models;
    const onlyInA = await populations.create(population(["prj_a"], "ft_all"));
    const inBoth = await populations.create(
      population(["prj_a", "prj_b"], "ft_all"),
    );
    return { onlyInA, inBoth };
  };

  const projectsOf = async (id: string) =>
    (await collection("populations").findOne({ id }))?.projects;

  it("deletes those only in the Project and keeps those in another", async () => {
    const { onlyInA, inBoth } = await createBoth();

    const res = await deleteWithResources("u_admin");

    expect(res.status).toHaveBeenCalledWith(200);
    expect(await collection("populations").findOne({ id: onlyInA.id })).toBe(
      null,
    );
    expect(await projectsOf(inBoth.id)).toEqual(["prj_b"]);
  });

  it("deletes nothing when the caller can't delete Populations", async () => {
    const { onlyInA } = await createBoth();
    // Leaves Populations as the only resource that needs a delete permission
    await collection("facttables").deleteOne({ id: "ft_a" });

    await expect(deleteWithResources("u_projects")).rejects.toThrow(
      "permission",
    );

    expect(await projectsOf(onlyInA.id)).toEqual(["prj_a"]);
    expect(await collection("projects").countDocuments({ id: "prj_a" })).toBe(
      1,
    );
  });

  it("doesn't open a Population that failed to delete to all Projects", async () => {
    const { onlyInA, inBoth } = await createBoth();

    await cleanupProjectReferences(adminContext(), "prj_a", {
      includeResourceReferences: false,
    });

    expect(await projectsOf(onlyInA.id)).toEqual(["prj_a"]);
    expect(await projectsOf(inBoth.id)).toEqual(["prj_b"]);
  });
});

describe("Population save rejections", () => {
  afterEach(() => resetRejectionReports());

  const reportsOf = (logError: jest.SpyInstance) =>
    logError.mock.calls.filter(
      ([, message]) => message === "Rejected createPopulation",
    );

  it("sends each refused save to Sentry, without the names in its message", async () => {
    adminContext();
    const logError = jest.spyOn(logger, "error");
    const refusedSave = (projects: string[], factTableId: string) =>
      request(app)
        .post("/api/v1/populations")
        .set("Authorization", "Bearer foo")
        .send(population(projects, factTableId));

    const res = await refusedSave(["prj_a"], "ft_b");
    expect(res.status).toBe(400);
    expect(res.body.message).toContain("B events");
    expect((await refusedSave(["prj_b"], "ft_a")).status).toBe(400);

    const report = [
      { status: 400, reason: "BadRequestError", route: "/populations" },
      "Rejected createPopulation",
    ];
    expect(reportsOf(logError)).toEqual([report, report]);
  });

  it("sends an invalid request's fields to Sentry, not its values", async () => {
    adminContext();
    const logError = jest.spyOn(logger, "error");

    const res = await request(app)
      .post("/api/v1/populations")
      .set("Authorization", "Bearer foo")
      .send({
        ...population(["prj_a"], "ft_a"),
        name: 42,
        steps: [{ source: "alice@example.com", rowFilters: [] }],
      });

    expect(res.status).toBe(400);
    expect(reportsOf(logError)).toEqual([
      [
        {
          status: 400,
          reason:
            "body [name] invalid_type, body [steps.#.source] invalid_type",
          route: "/populations",
        },
        "Rejected createPopulation",
      ],
    ]);
  });
});

describe("Experiment exposure Populations", () => {
  const EXP_ID = "exp_checkout";

  beforeEach(async () => {
    const now = new Date();
    await collection("datasources").insertOne({
      id: "ds_exp",
      organization: org.id,
      name: "Experiment warehouse",
      type: "postgres",
      params: "",
      projects: [],
      settings: {
        queries: {
          exposure: [
            {
              id: "users",
              name: "Users",
              userIdType: "user_id",
              query: "SELECT user_id, timestamp, experiment_id, variation_id",
              dimensions: [],
            },
          ],
        },
      },
      dateCreated: now,
      dateUpdated: now,
    });
  });

  const insertExperiment = (fields: Record<string, unknown> = {}) =>
    collection("experiments").insertOne({
      id: EXP_ID,
      organization: org.id,
      name: "Checkout",
      trackingKey: "checkout",
      type: "standard",
      status: "running",
      archived: false,
      owner: "u_admin",
      project: "",
      datasource: "ds_exp",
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
      phases: [1, 2, 3].map((month) => ({
        name: `Phase ${month}`,
        dateStarted: new Date(`2026-0${month}-01`),
        ...(month < 3 && { dateEnded: new Date(`2026-0${month + 1}-01`) }),
        reason: "",
        coverage: 1,
        condition: "",
        savedGroups: [],
        namespace: { enabled: false, name: "", range: [0, 1] },
        variationWeights: [0.5, 0.5],
      })),
      dateCreated: new Date(),
      dateUpdated: new Date(),
      ...fields,
    });

  const experimentPopulation = (
    projects: string[],
    step: Partial<ExperimentExposurePopulationStep> = {},
    userIdTypes = ["user_id"],
  ) => ({
    ...population(projects, ""),
    datasource: "ds_exp",
    userIdTypes,
    steps: [
      {
        source: { type: "experimentExposure" as const, experimentId: EXP_ID },
        ...step,
      },
    ],
  });

  describe("saving", () => {
    it("saves a Population of one phase's chosen variations", async () => {
      await insertExperiment();
      const created = await adminContext().models.populations.create(
        experimentPopulation([], { phase: 1, variationIds: ["var_b"] }),
      );
      expect(created.steps).toEqual([
        {
          source: { type: "experimentExposure", experimentId: EXP_ID },
          phase: 1,
          variationIds: ["var_b"],
        },
      ]);
    });

    it.each([
      [
        "a missing experiment",
        {},
        experimentPopulation([], {
          source: { type: "experimentExposure", experimentId: "exp_gone" },
        }),
        "Experiment exp_gone not found.",
      ],
      [
        "an experiment that isn't standard",
        { type: "multi-armed-bandit" },
        experimentPopulation([]),
        `Experiment ${EXP_ID} is not a standard experiment.`,
      ],
      [
        "an experiment on another Data Source",
        { datasource: "ds_all" },
        experimentPopulation([]),
        `Experiment ${EXP_ID} is not in Data Source ds_exp.`,
      ],
      [
        "a phase the experiment doesn't have",
        {},
        experimentPopulation([], { phase: 3 }),
        `Experiment ${EXP_ID} has no phase 3.`,
      ],
      [
        "a variation the experiment doesn't have",
        {},
        experimentPopulation([], { variationIds: ["var_gone"] }),
        `Experiment ${EXP_ID} has no variation var_gone.`,
      ],
      [
        "an identifier type the assignment query lacks",
        {},
        experimentPopulation([], {}, ["user_id", "device_id"]),
        `The assignment query of experiment ${EXP_ID} does not support identifier types: device_id.`,
      ],
      [
        "an experiment outside the Population's Projects",
        { project: "prj_b" },
        experimentPopulation(["prj_a"]),
        'Experiment "Checkout" must be in every Project this Population is in.',
      ],
    ])("refuses %s", async (_case, experiment, body, message) => {
      await insertExperiment(experiment);
      await expect(
        adminContext().models.populations.create(body),
      ).rejects.toThrow(message);
    });

    it("refuses an experiment the caller can't read", async () => {
      await insertExperiment({ project: "prj_b" });
      await expect(
        contextFor("u_admin_a").models.populations.create(
          experimentPopulation(["prj_a"]),
        ),
      ).rejects.toThrow(`Experiment ${EXP_ID} not found.`);
    });
  });

  describe("stored results", () => {
    const loadDatasource = async (id: string) => {
      const datasource = await getDataSourceById(adminContext(), id);
      if (!datasource) throw new Error(`Data Source ${id} not found`);
      return datasource;
    };
    const results = (
      populationId: string,
      populationExperimentIds?: string[],
    ) => ({
      config: {
        type: "metric",
        datasource: "ds_exp",
        chartType: "line",
        dateRange: { predefined: "last7Days" },
        dimensions: [],
        dataset: {
          type: "metric",
          values: [],
          population: { populationId, unit: "user_id" },
        },
      } as unknown as ExplorationConfig,
      populationExperimentIds,
    });

    // In prj_b, using an experiment moved to prj_a after it was saved.
    const savedThenMoved = async () => {
      await insertExperiment({ project: "prj_b" });
      const saved = await adminContext().models.populations.create(
        experimentPopulation(["prj_b"]),
      );
      await collection("experiments").updateOne(
        { id: EXP_ID },
        { $set: { project: "prj_a" } },
      );
      return saved;
    };

    it("record the experiments a saved Population used", async () => {
      await insertExperiment();
      const saved = await adminContext().models.populations.create(
        experimentPopulation([]),
      );
      const { populationExperimentIds } = await loadExplorationCacheKeys(
        adminContext(),
        results(saved.id).config,
        await loadDatasource("ds_exp"),
      );
      expect(populationExperimentIds).toEqual([EXP_ID]);
    });

    it("refuse a saved Population that broke after it was saved", async () => {
      const saved = await adminContext().models.populations.create(
        population([], "ft_all"),
      );
      await collection("facttables").deleteOne({ id: "ft_all" });
      await expect(
        loadExplorationCacheKeys(
          adminContext(),
          { ...results(saved.id).config, datasource: "ds_all" },
          await loadDatasource("ds_all"),
        ),
      ).rejects.toThrow("Fact table ft_all not found.");
    });

    it("report a deleted experiment as not found", async () => {
      await insertExperiment();
      const saved = await adminContext().models.populations.create(
        experimentPopulation([]),
      );
      await collection("experiments").deleteOne({ id: EXP_ID });
      await expect(
        loadExplorationCacheKeys(
          adminContext(),
          results(saved.id).config,
          await loadDatasource("ds_exp"),
        ),
      ).rejects.toThrow(NotFoundError);
    });

    it("are hidden from a reader of the Population who can't read its experiment", async () => {
      const saved = await savedThenMoved();
      expect(
        await canReadExplorationPopulation(
          contextFor("u_reader_b"),
          results(saved.id, [EXP_ID]),
        ),
      ).toBe(false);
    });

    it("stay hidden after the Population is deleted", async () => {
      const saved = await savedThenMoved();
      await adminContext().models.populations.deleteById(saved.id);
      expect(
        await canReadExplorationPopulation(
          contextFor("u_reader_b"),
          results(saved.id, [EXP_ID]),
        ),
      ).toBe(false);
    });

    it("stay hidden after the Population stops using the experiment", async () => {
      const saved = await savedThenMoved();
      await collection("populations").updateOne(
        { id: saved.id },
        { $set: { steps: population([], "ft_all").steps } },
      );
      expect(
        await canReadExplorationPopulation(
          contextFor("u_reader_b"),
          results(saved.id, [EXP_ID]),
        ),
      ).toBe(false);
    });

    it("are shown for a saved Fact Table Population", async () => {
      const saved = await adminContext().models.populations.create(
        population([], "ft_all"),
      );
      expect(
        await canReadExplorationPopulation(
          contextFor("u_reader_a"),
          results(saved.id, []),
        ),
      ).toBe(true);
    });

    it("of a preview are hidden from a caller who can't read its experiment", async () => {
      await insertExperiment({ project: "prj_b" });
      const preview = {
        config: {
          type: "population",
          datasource: "ds_exp",
          chartType: "bar",
          dateRange: { predefined: "last7Days" },
          dimensions: [],
          dataset: {
            type: "population",
            unit: "user_id",
            steps: [
              { source: { type: "experimentExposure", experimentId: EXP_ID } },
            ],
          },
        } as unknown as ExplorationConfig,
      };
      expect(
        await canReadExplorationPopulation(contextFor("u_reader_a"), preview),
      ).toBe(false);
      expect(
        await canReadExplorationPopulation(contextFor("u_reader_b"), preview),
      ).toBe(true);
    });

    it("don't check the Population's own Projects", async () => {
      const saved = await savedThenMoved();
      expect(
        await canReadExplorationPopulation(
          contextFor("u_reader_a"),
          results(saved.id, [EXP_ID]),
        ),
      ).toBe(true);
    });
  });

  describe("runs whose assignment query is in another Project", () => {
    // Imported here because they load the app before the setup's mocks apply
    let productAnalytics: typeof import("back-end/src/routers/product-analytics/product-analytics.controller");
    let dashboards: typeof import("back-end/src/routers/dashboards/dashboards.controller");
    beforeAll(async () => {
      productAnalytics = await import(
        "back-end/src/routers/product-analytics/product-analytics.controller"
      );
      dashboards = await import(
        "back-end/src/routers/dashboards/dashboards.controller"
      );
    });

    const HIDDEN_TABLE = "prj_b_assignments";
    const HIDDEN_SQL = `SELECT * FROM ${HIDDEN_TABLE}`;
    const preview = {
      type: "population",
      datasource: "ds_exp",
      chartType: "bar",
      dateRange: { predefined: "last7Days" },
      dimensions: [
        { dimensionType: "date", column: "date", dateGranularity: "day" },
      ],
      dataset: {
        type: "population",
        unit: "user_id",
        steps: [
          { source: { type: "experimentExposure", experimentId: EXP_ID } },
        ],
      },
    } as unknown as ExplorationConfig;

    beforeEach(async () => {
      await insertExperiment({ project: "prj_a" });
      await collection("datasources").updateOne(
        { id: "ds_exp" },
        {
          $set: {
            projects: ["prj_a", "prj_b"],
            "settings.queries.exposure.0.query": HIDDEN_SQL,
            "settings.queries.exposure.0.projects": ["prj_b"],
          },
        },
      );
    });
    afterEach(async () => {
      spies.splice(0).forEach((spy) => spy.mockRestore());
      await Promise.all([
        collection("analyticsexploration").deleteMany({}),
        collection("queries").deleteMany({}),
        collection("dashboards").deleteMany({}),
      ]);
    });

    const spies: jest.SpyInstance[] = [];
    const mockWarehouse = (error?: Error) => {
      const spy = jest.spyOn(Postgres.prototype, "runQuery");
      if (error) spy.mockRejectedValue(error);
      else spy.mockResolvedValue({ rows: [] });
      spies.push(spy);
    };

    type RunResponse = {
      exploration: ProductAnalyticsExploration | null;
      query: QueryInterface | null;
    };
    const call = async (
      handler: (req: never, res: never) => Promise<unknown>,
      userId: string,
      request: Record<string, unknown>,
    ) => {
      const json = jest.fn();
      const res = { status: jest.fn().mockReturnThis(), json };
      await handler(
        {
          organization: org,
          userId,
          email: `${userId}@example.com`,
          params: {},
          query: {},
          headers: {},
          body: {},
          audit: jest.fn(),
          ...request,
        } as never,
        res as never,
      );
      return json.mock.calls[0][0];
    };
    const run = (
      userId: string,
      cache: "never" | "required",
      config = preview,
    ): Promise<RunResponse> =>
      call(productAnalytics.postProductAnalyticsRun, userId, {
        body: { config },
        query: { cache },
      });
    // Previews cover the experiment's phase, so the stored run has its own dates
    const cached = (
      userId: string,
      stored: ProductAnalyticsExploration | null,
    ): Promise<RunResponse> =>
      call(productAnalytics.postProductAnalyticsCached, userId, {
        body: { config: stored?.config },
      });
    const read = (userId: string, id: string): Promise<RunResponse> =>
      call(productAnalytics.getExplorationById, userId, { params: { id } });

    const expectSql = ({ exploration, query }: RunResponse) => {
      expect(exploration?.status).toBe("success");
      expect(query?.query).toContain(HIDDEN_TABLE);
      expect(exploration?.queries[0].query).toBe(query?.id);
    };
    const expectNoSql = (response: RunResponse) => {
      expect(response.exploration?.status).toBe("success");
      expect(response.exploration?.result).toBeDefined();
      expect(response.query).toBeNull();
      expect(response.exploration?.queries.map((q) => q.query)).toEqual([""]);
      expect(JSON.stringify(response)).not.toContain(HIDDEN_TABLE);
    };

    it("return results without the SQL to a user who can't read the query", async () => {
      mockWarehouse();
      expectNoSql(await run("u_admin_a", "never"));
    });

    it("return the SQL to a user who can read the query", async () => {
      mockWarehouse();
      expectSql(await run("u_admin", "never"));
    });

    it("decide by who reads a stored run, not who ran it", async () => {
      mockWarehouse();
      const first = await run("u_admin", "never");
      const id = first.exploration?.id ?? "";
      expectNoSql(await run("u_admin_a", "required"));
      expectNoSql(await cached("u_admin_a", first.exploration));
      expectNoSql(await read("u_admin_a", id));

      await collection("analyticsexploration").deleteMany({});
      const second = await run("u_admin_a", "never");
      expectSql(await run("u_admin", "required"));
      expectSql(await cached("u_admin", second.exploration));
      expectSql(await read("u_admin", second.exploration?.id ?? ""));
    });

    it("stay without the SQL after the experiment moves to a query the user can read", async () => {
      mockWarehouse();
      const { exploration } = await run("u_admin", "never");
      await collection("datasources").updateOne(
        { id: "ds_exp" },
        {
          $push: {
            "settings.queries.exposure": {
              id: "visible",
              name: "Visible",
              userIdType: "user_id",
              query: "SELECT 1",
              dimensions: [],
              projects: ["prj_a"],
            },
          } as never,
        },
      );
      await collection("experiments").updateOne(
        { id: EXP_ID },
        { $set: { exposureQueryId: "visible" } },
      );
      expectNoSql(await read("u_admin_a", exploration?.id ?? ""));
    });

    it("hide the SQL of a run stored before its query was recorded", async () => {
      mockWarehouse();
      const { exploration } = await run("u_admin", "never");
      await collection("analyticsexploration").updateMany(
        {},
        { $unset: { populationExposureQueryIds: "" } },
      );
      const id = exploration?.id ?? "";
      expectNoSql(await read("u_admin_a", id));
      expectSql(await read("u_admin", id));
    });

    it("give a generic error in place of one that quotes the SQL", async () => {
      mockWarehouse(new Error(`Syntax error near ${HIDDEN_SQL}`));
      const failed = await run("u_admin_a", "never");
      expect(failed.exploration?.error).toBe(HIDDEN_EXPLORATION_ERROR);
      expect(JSON.stringify(failed)).not.toContain(HIDDEN_TABLE);

      const { exploration } = await read(
        "u_admin",
        failed.exploration?.id ?? "",
      );
      expect(exploration?.error).toContain(HIDDEN_SQL);
    });

    it("give a generic error when the query's template doesn't compile", async () => {
      await collection("datasources").updateOne(
        { id: "ds_exp" },
        {
          $set: { "settings.queries.exposure.0.query": `${HIDDEN_SQL} {{` },
        },
      );
      await expect(run("u_admin_a", "never")).rejects.toThrow(
        HIDDEN_EXPLORATION_ERROR,
      );
      await expect(run("u_admin", "never")).rejects.toThrow(
        "Error compiling SQL template",
      );
    });

    describe("of a saved Population in a chart", () => {
      const storeChart = async () => {
        const saved = await adminContext().models.populations.create(
          experimentPopulation(["prj_a"]),
        );
        const now = new Date();
        const queryId = "qry_chart";
        await collection("queries").insertOne({
          id: queryId,
          organization: org.id,
          datasource: "ds_exp",
          language: "sql",
          query: HIDDEN_SQL,
          status: "succeeded",
          createdAt: now,
          heartbeat: now,
        });
        const dateRange = {
          predefined: "last7Days",
          lookbackValue: null,
          lookbackUnit: null,
          startDate: null,
          endDate: null,
        };
        const config = {
          type: "metric",
          datasource: "ds_exp",
          chartType: "line",
          dateRange,
          dimensions: [],
          dataset: {
            type: "metric",
            values: [],
            population: { populationId: saved.id, unit: "user_id" },
          },
        } as unknown as ExplorationConfig;
        await collection("analyticsexploration").insertOne({
          id: "ae_chart",
          organization: org.id,
          dateCreated: now,
          dateUpdated: now,
          datasource: "ds_exp",
          configHash: "",
          valueHashes: [],
          config,
          result: { rows: [] },
          dateStart: now.toISOString(),
          dateEnd: now.toISOString(),
          runStarted: now,
          status: "success",
          error: null,
          queries: [
            {
              name: "productAnalyticsExploration",
              query: queryId,
              status: "succeeded",
            },
          ],
          populationExperimentIds: [EXP_ID],
          populationExposureQueryIds: ["users"],
        });
        return config;
      };

      it("return the SQL from the REST API only to a user who can read the query", async () => {
        await storeChart();
        const get = async (userId: string) => {
          contextFor(userId);
          const res = await request(app)
            .get("/api/v1/product-analytics/explorations/ae_chart")
            .set("Authorization", "Bearer foo");
          expect(res.status).toBe(200);
          return res.body;
        };
        const hidden = await get("u_admin_a");
        expect(hidden.query).toBeNull();
        expect(JSON.stringify(hidden)).not.toContain(HIDDEN_TABLE);
        expect((await get("u_admin")).query.query).toBe(HIDDEN_SQL);
      });

      it("give a dashboard the query's id only for a user who can read the query", async () => {
        const config = await storeChart();
        spies.push(
          jest
            .spyOn(ReqContextClass.prototype, "hasPremiumFeature")
            .mockReturnValue(true),
        );
        const dashboard = await adminContext().models.dashboards.create({
          uid: "dash_uid",
          title: "Members",
          experimentId: "",
          projects: ["prj_a"],
          isDefault: false,
          isDeleted: false,
          userId: "u_admin",
          editLevel: "published",
          shareLevel: "published",
          enableAutoUpdates: false,
          blocks: [
            {
              id: "block_1",
              uid: "block_uid",
              organization: org.id,
              type: "metric-exploration",
              title: "Members",
              description: "",
              explorerAnalysisId: "ae_chart",
              config,
            },
          ],
        } as never);
        const queryIds = async (userId: string) =>
          (
            await call(dashboards.getDashboardSnapshots, userId, {
              params: { id: dashboard.id },
            })
          ).explorations.flatMap((e: ProductAnalyticsExploration) =>
            e.queries.map((q) => q.query),
          );
        expect(await queryIds("u_admin_a")).toEqual([""]);
        expect(await queryIds("u_admin")).toEqual(["qry_chart"]);
      });
    });
  });

  describe("deleting a phase", () => {
    const pinPhase = async (phase: number) => {
      await insertExperiment();
      return adminContext().models.populations.create(
        experimentPopulation([], { phase }),
      );
    };

    const deletePhase = (phase: number) => {
      const res = { status: jest.fn().mockReturnThis(), json: jest.fn() };
      return deleteExperimentPhase(
        {
          organization: org,
          userId: "u_admin",
          email: "u_admin@example.com",
          params: { id: EXP_ID, phase: String(phase) },
          query: {},
          headers: {},
          audit: jest.fn(),
        } as unknown as Parameters<typeof deleteExperimentPhase>[0],
        res as unknown as Response,
      );
    };

    const pinnedPhase = async (id: string) =>
      (await collection("populations").findOne({ id }))?.steps[0].phase;

    it("shifts a pin on a later phase onto the same phase", async () => {
      const saved = await pinPhase(1);
      await deletePhase(0);
      expect(await pinnedPhase(saved.id)).toBe(0);
    });

    it("marks a pin on the deleted phase, which fails until re-pinned", async () => {
      const saved = await pinPhase(1);
      await deletePhase(1);
      expect(await pinnedPhase(saved.id)).toBe("deleted");

      const populations = adminContext().models.populations;
      await expect(
        populations.updateById(saved.id, { name: "Renamed" }),
      ).rejects.toThrow(
        `The phase this Population used in experiment ${EXP_ID} was deleted. Choose another phase.`,
      );
      await populations.updateById(saved.id, {
        steps: experimentPopulation([], { phase: 0 }).steps,
      });
      expect(await pinnedPhase(saved.id)).toBe(0);
    });

    const updatePhasesViaApi = async (
      phases: (current: { name: string; dateStarted: Date }[]) => object[],
    ) => {
      const experiment = await collection("experiments").findOne({
        id: EXP_ID,
      });
      adminContext();
      return request(app)
        .post(`/api/v1/experiments/${EXP_ID}`)
        .set("Authorization", "Bearer foo")
        .send({ phases: phases(experiment!.phases) });
    };
    const apiPhase = (name: string, dateStarted: Date) => ({
      name,
      dateStarted: dateStarted.toISOString(),
    });

    it("lets an API update drop a pinned phase, and marks the pin", async () => {
      const saved = await pinPhase(1);
      const res = await updatePhasesViaApi((current) => [
        apiPhase(current[2].name, current[2].dateStarted),
      ]);
      expect(res.body.message).toBeUndefined();
      expect(
        (await collection("experiments").findOne({ id: EXP_ID }))?.phases,
      ).toHaveLength(1);
      expect(await pinnedPhase(saved.id)).toBe("deleted");
    });

    it("shifts a pin when an API update drops an earlier phase", async () => {
      const saved = await pinPhase(1);
      await updatePhasesViaApi((current) =>
        current.slice(1).map((p) => apiPhase(p.name, p.dateStarted)),
      );
      expect(await pinnedPhase(saved.id)).toBe(0);
    });

    it("keeps a pin when an API update changes its phase's start date", async () => {
      const saved = await pinPhase(1);
      await updatePhasesViaApi((current) =>
        current.map((p, i) =>
          apiPhase(
            p.name,
            new Date(p.dateStarted.getTime() - (i === 1 ? 3600_000 : 0)),
          ),
        ),
      );
      expect(await pinnedPhase(saved.id)).toBe(1);
    });
  });
});
