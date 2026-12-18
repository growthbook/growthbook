import mongoose from "mongoose";
import request from "supertest";
import type { Response } from "express";
import { OrganizationInterface } from "shared/types/organization";
import { ReqContextClass } from "back-end/src/services/context";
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
    {
      id: "u_only_a",
      role: "noaccess",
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

function adminContext() {
  const context = new ReqContextClass({
    org,
    auditUser: { type: "api_key", apiKey: "key_admin" },
    user: { id: "u_admin", email: "u_admin@example.com", name: "Admin" },
    role: "admin",
  });
  setReqContext(context);
  return context;
}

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

describe("Populations defined by an experiment", () => {
  const experiment = (
    id: string,
    name: string,
    project: string,
    datasource = "ds_all",
  ) => ({
    id,
    organization: org.id,
    project,
    name,
    trackingKey: id,
    type: "standard",
    datasource,
    exposureQueryId: "logged_in",
    phases: [{ name: "Main", dateStarted: new Date("2026-01-01") }],
    variations: [
      { id: "var_control", key: "0", name: "Control" },
      { id: "var_treatment", key: "1", name: "Treatment" },
    ],
  });
  const exposedTo = (projects: string[], experimentId: string) => ({
    ...population(projects, ""),
    steps: [{ source: { type: "experimentExposure" as const, experimentId } }],
  });

  beforeEach(async () => {
    await collection("datasources").updateMany(
      {},
      {
        $set: {
          settings: {
            queries: {
              exposure: [
                {
                  id: "logged_in",
                  name: "Logged-in users",
                  userIdType: "user_id",
                  query: "SELECT * FROM viewed_experiment",
                  dimensions: [],
                },
              ],
            },
          },
        },
      },
    );
    await collection("experiments").insertMany([
      experiment("exp_a", "A checkout", "prj_a"),
      experiment("exp_b", "B checkout", "prj_b"),
      experiment("exp_on_b", "Checkout on B", "prj_b", "ds_b"),
    ]);
  });

  it("saves an experiment step through the API as it was sent", async () => {
    adminContext();
    const step = {
      source: {
        type: "experimentExposure",
        experimentId: "exp_a",
        phase: 0,
        variationIds: ["var_treatment"],
      },
    };

    const res = await request(app)
      .post("/api/v1/populations")
      .set("Authorization", "Bearer foo")
      .send({ ...exposedTo(["prj_a"], "exp_a"), steps: [step] });

    expect(res.body.message).toBeUndefined();
    expect(res.status).toBe(200);
    expect(res.body.population.steps).toEqual([step]);
  });

  it("refuses an experiment outside the Population's Projects", async () => {
    await expect(
      adminContext().models.populations.create(exposedTo(["prj_a"], "exp_b")),
    ).rejects.toThrow(
      'Experiment "B checkout" must be in every Project this Population is in.',
    );
  });

  it("refuses an experiment on another Data Source", async () => {
    await expect(
      adminContext().models.populations.create(
        exposedTo(["prj_b"], "exp_on_b"),
      ),
    ).rejects.toThrow(
      "The experiment must use the same Data Source as the Population.",
    );
  });

  it("refuses an identifier type the experiment's assignment query doesn't support", async () => {
    await expect(
      adminContext().models.populations.create({
        ...exposedTo(["prj_a"], "exp_a"),
        userIdTypes: ["user_id", "device_id"],
      }),
    ).rejects.toThrow(
      "The experiment's assignment query doesn't support the identifier type \"device_id\".",
    );
  });

  it("refuses a phase or variation the experiment doesn't have", async () => {
    await expect(
      adminContext().models.populations.create({
        ...exposedTo(["prj_a"], "exp_a"),
        steps: [
          {
            source: {
              type: "experimentExposure",
              experimentId: "exp_a",
              phase: 3,
              variationIds: ["var_gone"],
            },
          },
        ],
      }),
    ).rejects.toThrow(
      "The experiment has no phase 3. The experiment has no variation var_gone.",
    );
  });

  it("tells a caller who can't read the experiment only that it wasn't found", async () => {
    const context = new ReqContextClass({
      org,
      auditUser: { type: "dashboard", id: "u_only_a", email: "", name: "" },
      user: { id: "u_only_a", email: "u_only_a@example.com" },
    });
    await context.models.populations.create(exposedTo(["prj_a"], "exp_a"));

    const refused = context.models.populations.create(
      exposedTo(["prj_a"], "exp_b"),
    );
    await expect(refused).rejects.toThrow("Experiment exp_b not found.");
    await expect(refused).rejects.not.toThrow("B checkout");
  });

  it("checks the experiment again when a saved Population changes to another one", async () => {
    const context = adminContext();
    const created = await context.models.populations.create(
      exposedTo(["prj_a"], "exp_a"),
    );
    await expect(
      context.models.populations.update(created, {
        steps: exposedTo(["prj_a"], "exp_b").steps,
      }),
    ).rejects.toThrow(
      'Experiment "B checkout" must be in every Project this Population is in.',
    );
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
