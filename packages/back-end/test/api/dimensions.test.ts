import mongoose from "mongoose";
import request from "supertest";
import { Response } from "express";
import { DataSourceInterface, ExposureQuery } from "shared/types/datasource";
import { OrganizationInterface } from "shared/types/organization";
import { DEFAULT_PERMISSION_ERROR_MESSAGE } from "shared/permissions";
import { ReqContextClass } from "back-end/src/services/context";
import { createDimension } from "back-end/src/models/DimensionModel";
import {
  applyFinishedDimensionValuesRun,
  assertDimensionWriteAllowed,
} from "back-end/src/services/dimensions";
import { getDimensionSlicesById } from "back-end/src/models/DimensionSlicesModel";
import { encryptParams } from "back-end/src/services/datasource";
import { DimensionSlicesQueryRunner } from "back-end/src/queryRunners/DimensionSlicesQueryRunner";
import { updateExposureQuery } from "back-end/src/controllers/datasources";
import { AuthRequest } from "back-end/src/types/AuthRequest";
import { setupApp } from "./api.setup";

// The license check and the warehouse are external to these rules
jest.mock("back-end/src/enterprise", () => ({
  ...jest.requireActual("back-end/src/enterprise"),
  orgHasPremiumFeature: () => true,
}));
jest.mock("back-end/src/services/datasource", () => ({
  ...jest.requireActual("back-end/src/services/datasource"),
  testQueryValidity: jest.fn(),
}));

const projectRole = (project: string, role: string) => ({
  project,
  role,
  limitAccessByEnvironment: false,
  environments: [],
});

const org = {
  id: "org_dimensions",
  name: "Dimensions",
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
    // Reads and edits data source settings in prj_a only
    {
      id: "u_prj_a",
      role: "noaccess",
      limitAccessByEnvironment: false,
      environments: [],
      projectRoles: [projectRole("prj_a", "analyst")],
    },
    // Edits data source settings everywhere except prj_b
    {
      id: "u_not_prj_b",
      role: "analyst",
      limitAccessByEnvironment: false,
      environments: [],
      projectRoles: [projectRole("prj_b", "readonly")],
    },
  ],
  settings: {},
} as unknown as OrganizationInterface;

const { app, setReqContext } = setupApp();

function contextFor(userId: string) {
  const role = org.members.find((m) => m.id === userId)?.role ?? "noaccess";
  const context = new ReqContextClass({
    org,
    auditUser: { type: "api_key", apiKey: `key_${userId}` },
    user: { id: userId, email: `${userId}@example.com`, name: userId },
    role,
  });
  setReqContext(context);
  return context;
}

const api = {
  get: (path: string) =>
    request(app).get(path).set("Authorization", "Bearer key"),
  post: (path: string, body: Record<string, unknown>) =>
    request(app).post(path).send(body).set("Authorization", "Bearer key"),
};

async function insertDataSource(
  datasource: Partial<DataSourceInterface> & Pick<DataSourceInterface, "id">,
) {
  await mongoose.connection.db!.collection("datasources").insertOne({
    organization: org.id,
    name: datasource.id,
    type: "snowflake",
    params: "",
    projects: [],
    settings: {},
    dateCreated: new Date(),
    dateUpdated: new Date(),
    ...datasource,
  });
}

async function insertDimension(
  id: string,
  fields: {
    projects?: string[];
    precompute?: boolean;
    userIdType?: string;
    managedBy?: "api" | "config";
  },
) {
  await createDimension({
    id,
    organization: org.id,
    datasource: "ds_shared",
    userIdType: "user_id",
    name: id,
    sql: "SELECT user_id, country AS value FROM users",
    dateCreated: new Date(),
    dateUpdated: new Date(),
    ...fields,
  });
}

describe("reading SQL dimensions", () => {
  beforeEach(async () => {
    await insertDataSource({ id: "ds_shared" });
    await insertDimension("dim_a", { projects: ["prj_a"] });
    await insertDimension("dim_b", { projects: ["prj_b"] });
    await insertDimension("dim_all", {});
  });

  it("hides dimensions scoped to projects the caller can't read", async () => {
    contextFor("u_prj_a");

    const list = await api.get("/api/v1/dimensions");
    expect(list.status).toBe(200);
    expect((list.body.dimensions as { id: string }[]).map((d) => d.id)).toEqual(
      ["dim_a", "dim_all"],
    );

    expect((await api.get("/api/v1/dimensions/dim_b")).status).toBe(404);
    expect(
      (await api.post("/api/v1/dimensions/dim_b", { name: "Renamed" })).status,
    ).toBe(404);
  });
});

describe("SQL dimension write rules", () => {
  const datasource = {
    id: "ds_shared",
    organization: org.id,
    type: "snowflake",
    params: "",
    projects: ["prj_a"],
    settings: {
      pipelineSettings: {
        allowWriting: true,
        mode: "ephemeral",
        writeDataset: "gb",
      },
    },
  } as unknown as DataSourceInterface;
  const fields = (
    overrides: Partial<Parameters<typeof assertDimensionWriteAllowed>[2]>,
  ) => ({
    datasource: "ds_shared",
    userIdType: "user_id",
    precompute: true,
    projects: [],
    ...overrides,
  });

  it("keeps a dimension's projects within the data source's", async () => {
    const context = contextFor("u_admin");

    await expect(
      assertDimensionWriteAllowed(
        context,
        datasource,
        fields({ precompute: false, projects: ["prj_b"] }),
      ),
    ).rejects.toThrow("Projects prj_b are not part of the Data Source's");
    await expect(
      assertDimensionWriteAllowed(
        context,
        datasource,
        fields({ precompute: false, projects: ["prj_a"] }),
      ),
    ).resolves.toBeUndefined();
  });

  it("allows pre-compute on either Pipeline Mode, but not without one", async () => {
    const context = contextFor("u_admin");
    const withPipeline = (
      pipelineSettings: Record<string, unknown> | undefined,
    ) =>
      ({
        ...datasource,
        settings: { pipelineSettings },
      }) as unknown as DataSourceInterface;

    await expect(
      assertDimensionWriteAllowed(
        context,
        withPipeline({
          allowWriting: true,
          mode: "incremental",
          writeDataset: "gb",
        }),
        fields({}),
      ),
    ).resolves.toBeUndefined();
    await expect(
      assertDimensionWriteAllowed(context, withPipeline(undefined), fields({})),
    ).rejects.toThrow("requires a Data Source with Pipeline Mode enabled");
  });

  it("caps pre-computed dimensions per identifier type", async () => {
    const context = contextFor("u_admin");
    for (const id of ["dim_1", "dim_2", "dim_3"]) {
      await insertDimension(id, { precompute: true });
    }

    await expect(
      assertDimensionWriteAllowed(context, datasource, fields({ id: "dim_4" })),
    ).rejects.toThrow("A maximum of 3 SQL Dimensions");
    // Another identifier type has its own budget, and the three can be edited
    await expect(
      assertDimensionWriteAllowed(
        context,
        datasource,
        fields({ id: "dim_4", userIdType: "anonymous_id" }),
      ),
    ).resolves.toBeUndefined();
    await expect(
      assertDimensionWriteAllowed(context, datasource, fields({ id: "dim_1" })),
    ).resolves.toBeUndefined();
  });
});

describe("saving an assignment query's dimension values", () => {
  const query: ExposureQuery = {
    id: "eq_users",
    name: "Users",
    userIdType: "user_id",
    userIdTypes: ["user_id"],
    query: "SELECT 1",
    projects: ["prj_a"],
    dimensions: ["device", "country"],
    dimensionMetadata: [{ dimension: "device", specifiedSlices: ["ios"] }],
    postStratificationDimensions: ["exp:device"],
  };

  beforeEach(async () => {
    // On both projects, so only u_admin may change data source settings
    await insertDataSource({
      id: "ds_confirmed",
      projects: ["prj_a", "prj_b"],
      settings: {
        exposureDimensionSettingsConfirmed: true,
        // country has no setting yet, so its first values turn it on
        exposureDimensionSettings: [
          { dimension: "exp:device", precompute: true },
        ],
        queries: { exposure: [query] },
      },
    });
  });

  async function saveValues(
    userId: string,
    dimensionMetadata: ExposureQuery["dimensionMetadata"],
  ) {
    const res = { status: jest.fn(), json: jest.fn() };
    res.status.mockReturnValue(res);
    const req = {
      organization: org,
      userId,
      email: `${userId}@example.com`,
      name: userId,
      teams: [],
      params: { datasourceId: "ds_confirmed", exposureQueryId: "eq_users" },
      body: { updates: { dimensionMetadata } },
      log: { error: jest.fn() },
    } as unknown as AuthRequest<
      { updates: Partial<ExposureQuery> },
      { datasourceId: string; exposureQueryId: string }
    >;
    await updateExposureQuery(req, res as unknown as Response);
    return res.status.mock.calls[0]?.[0];
  }

  async function storedSettings() {
    const doc = await mongoose.connection
      .db!.collection("datasources")
      .findOne({ id: "ds_confirmed" });
    return doc?.settings;
  }

  const countryValues = [
    { dimension: "device", specifiedSlices: ["ios"] },
    { dimension: "country", specifiedSlices: ["US"] },
  ];

  it("needs data source settings access only to turn on a pre-compute flag", async () => {
    await expect(saveValues("u_prj_a", countryValues)).rejects.toThrow(
      DEFAULT_PERMISSION_ERROR_MESSAGE,
    );
    expect((await storedSettings())?.exposureDimensionSettings).toEqual([
      { dimension: "exp:device", precompute: true },
    ]);

    // Values that leave every flag as it is need only query access
    const deviceValues = [
      { dimension: "device", specifiedSlices: ["ios", "android"] },
    ];
    expect(await saveValues("u_prj_a", deviceValues)).toBe(200);
    expect(
      (await storedSettings())?.queries.exposure[0].dimensionMetadata,
    ).toEqual(deviceValues);

    expect(await saveValues("u_admin", countryValues)).toBe(200);
    expect((await storedSettings())?.exposureDimensionSettings).toContainEqual({
      dimension: "exp:country",
      precompute: true,
    });
  });
});

describe("Data Source dimension settings REST endpoints", () => {
  const query: ExposureQuery = {
    id: "eq_users",
    name: "Users",
    userIdType: "user_id",
    userIdTypes: ["user_id"],
    query: "SELECT 1",
    projects: ["prj_a"],
    dimensions: ["country", "device", "browser"],
    dimensionMetadata: [
      { dimension: "country", specifiedSlices: ["US", "CA"] },
      { dimension: "device", specifiedSlices: ["ios"] },
    ],
  };
  const settingsPath = "/api/v1/data-sources/ds_shared/dimension-settings";

  beforeEach(async () => {
    // On both projects, so only u_admin may change data source settings
    await insertDataSource({
      id: "ds_shared",
      projects: ["prj_a", "prj_b"],
      settings: {
        pipelineSettings: {
          allowWriting: true,
          mode: "ephemeral",
          writeDataset: "gb",
        },
        queries: { exposure: [query] },
      },
    });
  });

  async function storedSettings() {
    const doc = await mongoose.connection
      .db!.collection("datasources")
      .findOne({ id: "ds_shared" });
    return doc?.settings;
  }

  async function precomputeByName() {
    const res = await api.get(settingsPath);
    expect(res.status).toBe(200);
    return Object.fromEntries(
      (
        res.body.dimensionSettings.dimensions as {
          column?: string;
          dimensionId?: string;
          precompute: boolean;
        }[]
      ).map((d) => [d.column ?? d.dimensionId, d.precompute]),
    );
  }

  async function insertRuns(
    runs: { id: string; runStarted: string; error: string }[],
  ) {
    await mongoose.connection.db!.collection("dimensionslices").insertMany(
      runs.map(({ id, runStarted, error }) => ({
        id,
        organization: org.id,
        datasource: "ds_shared",
        exposureQueryId: "eq_users",
        runStarted: new Date(runStarted),
        error,
        queries: [
          {
            query: `qry_${id}`,
            status: error ? "failed" : "succeeded",
            name: "dimensionSlices",
          },
        ],
        results: error
          ? []
          : [
              {
                dimension: "browser",
                dimensionSlices: [
                  { name: "chrome", percent: 70 },
                  { name: "safari", percent: 20 },
                ],
              },
            ],
      })),
    );
  }

  function savedBrowserValues(settings: DataSourceInterface["settings"]) {
    return settings.queries?.exposure?.[0].dimensionMetadata?.find(
      (m) => m.dimension === "browser",
    )?.specifiedSlices;
  }

  it("writes nothing on a dry run", async () => {
    contextFor("u_admin");

    const res = await api.post(settingsPath, {
      dimensions: [{ type: "exposure", column: "country", precompute: false }],
      dryRun: true,
    });

    expect(res.status).toBe(200);
    expect(res.body.dryRun).toBe(true);
    expect(
      res.body.dimensionSettings.dimensions.find(
        (c: { column: string }) => c.column === "country",
      ),
    ).toMatchObject({
      precompute: false,
      assignmentQueries: [{ id: "eq_users", postStratified: false }],
    });
    expect((await storedSettings())?.exposureDimensionSettings).toBeUndefined();
    expect((await precomputeByName())["country"]).toBe(true);
  });

  const postStratify = (column: string, postStratified: boolean) => ({
    type: "exposure",
    column,
    assignmentQueries: [{ id: "eq_users", postStratified }],
  });
  const order = (...columns: string[]) => [
    { assignmentQueryId: "eq_users", columns },
  ];

  it("turns post-stratification on and off per assignment query", async () => {
    contextFor("u_admin");
    await api.post(settingsPath, {
      postStratificationOrder: order("device", "country"),
    });

    const off = await api.post(settingsPath, {
      dimensions: [postStratify("device", false)],
    });
    expect(off.status).toBe(200);
    expect(off.body.dimensionSettings.postStratificationOrder).toEqual(
      order("country"),
    );
    expect(await precomputeByName()).toMatchObject({ device: true });

    const on = await api.post(settingsPath, {
      dimensions: [postStratify("device", true)],
    });
    expect(on.body.dimensionSettings.postStratificationOrder).toEqual(
      order("country", "device"),
    );

    const reordered = await api.post(settingsPath, {
      postStratificationOrder: order("device", "country"),
    });
    expect(reordered.status).toBe(200);
    expect(
      (await storedSettings())?.queries?.exposure?.[0]
        .postStratificationDimensions,
    ).toEqual(["exp:device", "exp:country"]);
  });

  it("lets postStratified override what pre-compute does to it", async () => {
    contextFor("u_admin");
    await api.post(settingsPath, {
      dimensions: [{ type: "exposure", column: "device", precompute: false }],
    });

    const res = await api.post(settingsPath, {
      dimensions: [{ ...postStratify("device", false), precompute: true }],
    });

    expect(res.status).toBe(200);
    expect(await precomputeByName()).toMatchObject({ device: true });
    expect(res.body.dimensionSettings.postStratificationOrder).toEqual(
      order("country"),
    );
  });

  it("turns pre-compute on without needing permission on a query it stays off for", async () => {
    contextFor("u_admin");
    await api.post(settingsPath, {
      dimensions: [{ type: "exposure", column: "device", precompute: false }],
    });
    const [query] = (await storedSettings())?.queries?.exposure ?? [];
    await mongoose.connection.db!.collection("datasources").updateOne(
      { "settings.queries.exposure.id": "eq_users" },
      {
        $set: {
          projects: [],
          "settings.queries.exposure": [
            query,
            { ...query, id: "eq_b", projects: ["prj_b"] },
          ],
        },
      },
    );
    contextFor("u_not_prj_b");
    const turnOn = (...assignmentQueries: Record<string, unknown>[]) =>
      api.post(settingsPath, {
        dimensions: [
          {
            type: "exposure",
            column: "device",
            precompute: true,
            assignmentQueries,
          },
        ],
      });

    expect((await turnOn()).status).toBe(403);
    expect((await turnOn({ id: "eq_b", postStratified: false })).status).toBe(
      200,
    );
    expect(
      (await storedSettings())?.queries?.exposure?.map(
        (q) => q.postStratificationDimensions,
      ),
    ).toEqual([["exp:country", "exp:device"], ["exp:country"]]);
  });

  it("refuses post-stratification changes that can't be made", async () => {
    contextFor("u_admin");
    const before = await storedSettings();

    const flags = await api.post(settingsPath, {
      dimensions: [
        postStratify("browser", true),
        { ...postStratify("device", true), precompute: false },
        {
          type: "exposure",
          column: "country",
          assignmentQueries: [{ id: "eq_missing", postStratified: true }],
        },
      ],
    });
    expect(flags.status).toBe(400);
    expect(flags.body.details.errors).toEqual([
      {
        path: "dimensions[0].assignmentQueries[0].postStratified",
        message: expect.stringContaining("browser has no values"),
      },
      {
        path: "dimensions[1].assignmentQueries[0].postStratified",
        message: expect.stringContaining("device must be pre-computed"),
      },
      {
        path: "dimensions[2].assignmentQueries[0].postStratified",
        message: "Unknown assignment query: eq_missing",
      },
    ]);

    const orders = await api.post(settingsPath, {
      dimensions: [postStratify("device", false)],
      postStratificationOrder: order("device"),
    });
    expect(orders.status).toBe(400);
    expect(orders.body.details.errors).toEqual([
      {
        path: "postStratificationOrder[0]",
        message: expect.stringContaining("Missing: country."),
      },
      {
        path: "postStratificationOrder[0].columns[0]",
        message: expect.stringContaining("device isn't used"),
      },
    ]);
    expect(await storedSettings()).toEqual(before);
  });

  it("changes post-stratification where older saves repeat an assignment query's id", async () => {
    contextFor("u_admin");
    await api.post(settingsPath, {
      postStratificationOrder: order("device", "country"),
    });
    const [query] = (await storedSettings())?.queries?.exposure ?? [];
    await mongoose.connection.db!.collection("datasources").updateOne(
      { "settings.queries.exposure.id": "eq_users" },
      {
        $set: {
          "settings.queries.exposure": [
            query,
            {
              ...query,
              dimensions: ["plan", "tier"],
              dimensionMetadata: ["plan", "tier"].map((dimension) => ({
                dimension,
                specifiedSlices: ["a"],
              })),
              postStratificationDimensions: ["exp:plan", "exp:tier"],
            },
          ],
        },
      },
    );

    const res = await api.post(settingsPath, {
      dimensions: [postStratify("device", false)],
    });

    expect(res.status).toBe(200);
    expect(
      (await storedSettings())?.queries?.exposure?.[0]
        .postStratificationDimensions,
    ).toEqual(["exp:country"]);
  });

  it("returns an order that can be sent back", async () => {
    contextFor("u_admin");
    await api.post(settingsPath, {
      postStratificationOrder: order("device", "country"),
    });
    await mongoose.connection.db!.collection("datasources").updateOne(
      { "settings.queries.exposure.id": "eq_users" },
      {
        $set: {
          "settings.queries.exposure.0.postStratificationDimensions": [
            "exp:removed",
            "exp:browser",
            "exp:device",
            "exp:country",
          ],
        },
      },
    );

    const { postStratificationOrder } = (await api.get(settingsPath)).body
      .dimensionSettings;

    expect(postStratificationOrder).toEqual(order("device", "country"));
    const res = await api.post(settingsPath, { postStratificationOrder });
    expect(res.status).toBe(200);
  });

  it("stores settings, and exposure dimensions not listed keep their derived flags", async () => {
    contextFor("u_admin");
    expect(await precomputeByName()).toEqual({
      country: true,
      device: true,
      browser: false,
    });

    const res = await api.post(settingsPath, {
      dimensions: [{ type: "exposure", column: "country", precompute: false }],
    });

    expect(res.status).toBe(200);
    expect((await storedSettings())?.exposureDimensionSettings).toBeDefined();
    expect(await precomputeByName()).toEqual({
      country: false,
      device: true,
      browser: false,
    });
  });

  it("stores an explicit flag that matches the derived one", async () => {
    contextFor("u_admin");

    const res = await api.post(settingsPath, {
      dimensions: [{ type: "exposure", column: "country", precompute: true }],
    });

    expect(res.status).toBe(200);
    expect((await storedSettings())?.exposureDimensionSettings).toEqual([
      { dimension: "exp:country", precompute: true },
      { dimension: "exp:device", precompute: true },
    ]);
  });

  it("lists every problem by field in one error and saves nothing", async () => {
    contextFor("u_admin");
    for (const id of ["dim_1", "dim_2", "dim_3"]) {
      await insertDimension(id, { precompute: true });
    }
    await insertDimension("dim_4", {});

    const res = await api.post(settingsPath, {
      dimensions: [
        { type: "exposure", column: "country", precompute: false },
        { type: "exposure", column: "missing", precompute: true },
        { type: "sql", dimensionId: "dim_4", precompute: true },
      ],
    });

    expect(res.status).toBe(400);
    expect(res.body.code).toBe("invalid_dimension_changes");
    expect(res.body.details.errors).toEqual([
      {
        path: "dimensions[1].column",
        message: "Unknown Exposure Dimension: missing",
      },
      {
        path: "dimensions[2].precompute",
        message: expect.stringContaining("A maximum of 3"),
      },
    ]);
    expect((await storedSettings())?.exposureDimensionSettings).toBeUndefined();
    expect((await precomputeByName())["dim_4"]).toBe(false);
  });

  it("applies values before pre-compute in the same request", async () => {
    contextFor("u_admin");
    const values = {
      id: "eq_users",
      valuesSource: "custom",
      values: ["chrome"],
    };
    const browserAfter = async (precompute: boolean) => {
      const res = await api.post(settingsPath, {
        dimensions: [
          {
            type: "exposure",
            column: "browser",
            precompute,
            assignmentQueries: [values],
          },
        ],
        dryRun: true,
      });
      expect(res.status).toBe(200);
      return res.body.dimensionSettings.dimensions.find(
        (c: { column: string }) => c.column === "browser",
      );
    };

    // Without incremental refresh, pre-compute needs the values just sent
    const on = await browserAfter(true);
    expect(on.precompute).toBe(true);
    expect(on.assignmentQueries[0]).toMatchObject({
      values: ["chrome"],
      postStratified: true,
    });
    // An explicit off wins over the first values turning it on
    expect((await browserAfter(false)).precompute).toBe(false);
  });

  it("saves the latest finished refresh, or the one named", async () => {
    contextFor("u_admin");
    await insertRuns([
      { id: "dimslice_done", runStarted: "2026-12-01", error: "" },
      {
        id: "dimslice_failed",
        runStarted: "2026-12-02",
        error: "Warehouse timed out",
      },
      { id: "dimslice_newer", runStarted: "2026-11-30", error: "" },
    ]);
    const topValues = (runId?: string) => ({
      dimensions: [
        {
          type: "exposure",
          column: "browser",
          assignmentQueries: [
            { id: "eq_users", valuesSource: "topValues", runId },
          ],
        },
      ],
    });

    const named = await api.post(settingsPath, topValues("dimslice_failed"));
    expect(named.status).toBe(400);
    expect(named.body.details.errors[0].path).toBe(
      "dimensions[0].assignmentQueries[0]",
    );

    const mixed = await api.post(settingsPath, {
      dimensions: [
        {
          type: "exposure",
          column: "browser",
          assignmentQueries: [
            {
              id: "eq_users",
              valuesSource: "topValues",
              runId: "dimslice_done",
            },
          ],
        },
        {
          type: "exposure",
          column: "device",
          assignmentQueries: [
            {
              id: "eq_users",
              valuesSource: "topValues",
              runId: "dimslice_newer",
            },
          ],
        },
      ],
    });
    expect(mixed.status).toBe(400);
    expect(mixed.body.details.errors[0].path).toBe(
      "dimensions[1].assignmentQueries[0]",
    );

    const latest = await api.post(settingsPath, topValues());
    expect(latest.status).toBe(200);
    const saved = await storedSettings();
    expect(saved?.queries.exposure[0].dimensionSlicesId).toBe("dimslice_done");
    expect(savedBrowserValues(saved)).toEqual(["chrome", "safari"]);
  });

  it("saves a refresh started with applyWhenFinished once it succeeds", async () => {
    const context = contextFor("u_admin");
    await insertRuns([
      { id: "dimslice_done", runStarted: "2026-12-01", error: "" },
    ]);
    const run = await getDimensionSlicesById(org.id, "dimslice_done");

    await applyFinishedDimensionValuesRun(context, run!);

    const saved = await storedSettings();
    expect(saved?.queries.exposure[0].dimensionSlicesId).toBe("dimslice_done");
    expect(savedBrowserValues(saved)).toEqual(["chrome", "safari"]);
    // The refresh has no country results, so country keeps its values
    expect(
      saved?.queries.exposure[0].dimensionMetadata.find(
        (m: { dimension: string }) => m.dimension === "country",
      ).specifiedSlices,
    ).toEqual(["US", "CA"]);
  });

  it("saves refreshes that finish together on one Data Source", async () => {
    const context = contextFor("u_admin");
    await mongoose.connection.db!.collection("datasources").updateOne(
      { id: "ds_shared" },
      {
        $push: { "settings.queries.exposure": { ...query, id: "eq_other" } },
      },
    );
    await insertRuns([
      { id: "dimslice_done", runStarted: "2026-12-01", error: "" },
    ]);
    const done = await getDimensionSlicesById(org.id, "dimslice_done");
    await mongoose.connection.db!.collection("dimensionslices").insertOne({
      ...done,
      id: "dimslice_other",
      exposureQueryId: "eq_other",
    });
    const other = await getDimensionSlicesById(org.id, "dimslice_other");

    await Promise.all([
      applyFinishedDimensionValuesRun(context, done!),
      applyFinishedDimensionValuesRun(context, other!),
    ]);

    const saved = await storedSettings();
    expect(
      saved?.queries.exposure.map(
        (q: { dimensionSlicesId?: string }) => q.dimensionSlicesId,
      ),
    ).toEqual(["dimslice_done", "dimslice_other"]);
  });

  it("derives an exposure dimension's first values before confirming other flags", async () => {
    contextFor("u_admin");

    const res = await api.post(settingsPath, {
      dimensions: [
        { type: "exposure", column: "country", precompute: false },
        {
          type: "exposure",
          column: "browser",
          assignmentQueries: [
            { id: "eq_users", valuesSource: "custom", values: ["chrome"] },
          ],
        },
      ],
    });

    expect(res.status).toBe(200);
    expect(await precomputeByName()).toEqual({
      country: false,
      device: true,
      browser: true,
    });
  });

  it("spends the budget on the dimensions a request leaves on", async () => {
    contextFor("u_admin");
    const custom = (n: number) => ({
      id: "eq_users",
      valuesSource: "custom",
      values: Array.from({ length: n }, (_, i) => `v${i}`),
    });

    // All three with these values are over the budget, but not without device
    const res = await api.post(settingsPath, {
      dimensions: [
        {
          type: "exposure",
          column: "country",
          assignmentQueries: [custom(20)],
        },
        {
          type: "exposure",
          column: "device",
          precompute: false,
          assignmentQueries: [custom(4)],
        },
        {
          type: "exposure",
          column: "browser",
          assignmentQueries: [custom(20)],
        },
      ],
    });

    expect(res.status).toBe(200);
    expect(await precomputeByName()).toEqual({
      country: true,
      device: false,
      browser: true,
    });
  });

  it("refuses a dimension listed more than once", async () => {
    contextFor("u_admin");

    const res = await api.post(settingsPath, {
      dimensions: [
        { type: "exposure", column: "country", precompute: true },
        { type: "exposure", column: "country", precompute: false },
      ],
    });

    expect(res.status).toBe(400);
    expect(res.body.details.errors).toEqual([
      {
        path: "dimensions[1].column",
        message: expect.stringContaining("country is listed more than once"),
      },
    ]);
    expect((await storedSettings())?.exposureDimensionSettings).toBeUndefined();
  });

  it("rejects an exposure dimension's key sent as a SQL dimension", async () => {
    contextFor("u_admin");

    const res = await api.post(settingsPath, {
      dimensions: [
        { type: "sql", dimensionId: "exp:country", precompute: false },
      ],
    });

    expect(res.status).toBe(400);
    expect(res.body.details.errors).toEqual([
      {
        path: "dimensions[0].dimensionId",
        message: "Unknown SQL Dimension: exp:country",
      },
    ]);
    expect((await storedSettings())?.exposureDimensionSettings).toBeUndefined();
  });

  it("rejects an unknown exposure dimension that asks for no change", async () => {
    contextFor("u_admin");

    const res = await api.post(settingsPath, {
      dimensions: [{ type: "exposure", column: "contry" }],
    });

    expect(res.status).toBe(400);
    expect(res.body.details.errors).toEqual([
      {
        path: "dimensions[0].column",
        message: "Unknown Exposure Dimension: contry",
      },
    ]);
  });

  it("lets API keys change pre-compute on API-managed SQL dimensions only", async () => {
    contextFor("u_admin");
    await insertDimension("dim_api", { managedBy: "api" });
    await insertDimension("dim_config", { managedBy: "config" });

    const res = await api.post(settingsPath, {
      dimensions: [
        { type: "sql", dimensionId: "dim_api", precompute: true },
        { type: "sql", dimensionId: "dim_config", precompute: true },
      ],
    });

    expect(res.status).toBe(400);
    expect(
      (res.body.details.errors as { path: string }[]).map((e) => e.path),
    ).toEqual(["dimensions[1].precompute"]);
    expect(
      (
        await api.post(settingsPath, {
          dimensions: [
            { type: "sql", dimensionId: "dim_api", precompute: true },
          ],
        })
      ).status,
    ).toBe(200);
    expect((await precomputeByName())["dim_api"]).toBe(true);
  });

  it("won't turn on applyWhenFinished for a refresh already running", async () => {
    contextFor("u_admin");
    await mongoose.connection.db!.collection("dimensionslices").insertOne({
      id: "dimslice_running",
      organization: org.id,
      datasource: "ds_shared",
      exposureQueryId: "eq_users",
      runStarted: new Date(),
      error: "",
      queries: [],
      results: [],
    });

    const res = await api.post(
      "/api/v1/data-sources/ds_shared/dimension-settings/top-values/refresh",
      { assignmentQueryIds: ["eq_users"], applyWhenFinished: true },
    );

    expect(res.status).toBe(409);
    const run = await getDimensionSlicesById(org.id, "dimslice_running");
    expect(run?.applyWhenFinished).toBeFalsy();

    // Listed first, the other query must not start before the conflict
    await mongoose.connection.db!.collection("datasources").updateOne(
      { id: "ds_shared" },
      {
        $push: { "settings.queries.exposure": { ...query, id: "eq_other" } },
      },
    );
    const batch = await api.post(
      "/api/v1/data-sources/ds_shared/dimension-settings/top-values/refresh",
      { assignmentQueryIds: ["eq_other", "eq_users"], applyWhenFinished: true },
    );
    expect(batch.status).toBe(409);
    expect(
      await mongoose.connection
        .db!.collection("dimensionslices")
        .countDocuments({ exposureQueryId: "eq_other" }),
    ).toBe(0);
  });

  it("returns a refresh that fails to start as failed and keeps the ones started", async () => {
    contextFor("u_admin");
    await mongoose.connection.db!.collection("datasources").updateOne(
      { id: "ds_shared" },
      {
        $push: { "settings.queries.exposure": { ...query, id: "eq_other" } },
      },
    );
    await mongoose.connection
      .db!.collection("datasources")
      .updateOne({ id: "ds_shared" }, { $set: { params: encryptParams({}) } });
    // The warehouse is external: the first refresh starts, the second can't
    const startAnalysis = jest
      .spyOn(DimensionSlicesQueryRunner.prototype, "startAnalysis")
      .mockImplementationOnce(async function (
        this: DimensionSlicesQueryRunner,
      ) {
        return this.model;
      })
      .mockRejectedValueOnce(new Error("warehouse is down"));

    const res = await api.post(
      "/api/v1/data-sources/ds_shared/dimension-settings/top-values/refresh",
      { assignmentQueryIds: ["eq_users", "eq_other"] },
    );
    startAnalysis.mockRestore();

    expect(res.status).toBe(200);
    expect(
      (
        res.body.topValuesRuns as {
          assignmentQueryId: string;
          status: string;
          error: string;
        }[]
      ).map((r) => [r.assignmentQueryId, r.status, r.error]),
    ).toEqual([
      ["eq_users", "running", ""],
      ["eq_other", "failed", "warehouse is down"],
    ]);
  });

  it("warns when incremental refresh runs a pre-computed exposure dimension as its own query", async () => {
    contextFor("u_admin");
    await mongoose.connection
      .db!.collection("datasources")
      .updateOne(
        { id: "ds_shared" },
        { $set: { "settings.pipelineSettings.mode": "incremental" } },
      );
    const browser = (assignmentQueries?: unknown[]) => ({
      dimensions: [
        {
          type: "exposure",
          column: "browser",
          precompute: true,
          assignmentQueries,
        },
      ],
    });

    const early = await api.post(settingsPath, browser());
    expect(early.status).toBe(200);
    expect(early.body.warnings).toEqual([
      {
        path: "dimensions[0]",
        assignmentQueryId: "eq_users",
        message: expect.stringContaining(
          "browser has no values in the Users assignment query",
        ),
      },
    ]);
    // Already running separately, so saving it again doesn't repeat it
    expect((await api.post(settingsPath, browser())).body.warnings).toEqual([]);

    const withValues = await api.post(
      settingsPath,
      browser([{ id: "eq_users", valuesSource: "custom", values: ["chrome"] }]),
    );
    expect(withValues.body.warnings).toEqual([]);
  });

  it("warns where a pre-computed exposure dimension has no values", async () => {
    contextFor("u_admin");
    await mongoose.connection.db!.collection("datasources").updateOne(
      { id: "ds_shared" },
      {
        $push: {
          "settings.queries.exposure": {
            ...query,
            id: "eq_anon",
            name: "Anonymous",
            dimensionMetadata: [],
          },
        },
      },
    );

    const res = await api.post(settingsPath, {
      dimensions: [
        {
          type: "exposure",
          column: "browser",
          precompute: true,
          assignmentQueries: [
            { id: "eq_users", valuesSource: "custom", values: ["chrome"] },
          ],
        },
      ],
    });

    expect(res.status).toBe(200);
    expect(res.body.warnings).toEqual([
      {
        path: "dimensions[0]",
        assignmentQueryId: "eq_anon",
        message: expect.stringContaining(
          "browser has no values in the Anonymous assignment query, so it won't be pre-computed",
        ),
      },
    ]);
  });

  it("warns when a change pushes a post-stratified dimension over the cell limit", async () => {
    contextFor("u_admin");
    const withValues = (column: string, count: number) => ({
      type: "exposure",
      column,
      precompute: true,
      assignmentQueries: [
        {
          id: "eq_users",
          valuesSource: "custom",
          values: Array.from({ length: count }, (_, i) => `${column}_${i}`),
        },
      ],
    });
    const overLimit = (path: string, column: string) => ({
      path,
      assignmentQueryId: "eq_users",
      message: expect.stringContaining(
        `${column} goes over the 1,000-cell limit in the Users assignment query`,
      ),
    });
    const postStratificationOrder = order("device", "country", "browser");

    const added = await api.post(settingsPath, {
      dimensions: [
        withValues("device", 20),
        withValues("country", 20),
        withValues("browser", 1),
      ],
      postStratificationOrder,
    });
    expect(added.status).toBe(200);
    expect(added.body.warnings).toEqual([
      overLimit("postStratificationOrder[0].columns[2]", "browser"),
    ]);

    const again = await api.post(settingsPath, { postStratificationOrder });
    expect(again.body.warnings).toEqual([]);

    const fits = await api.post(settingsPath, {
      dimensions: [withValues("device", 1)],
    });
    expect(fits.body.warnings).toEqual([]);

    const moreValues = await api.post(settingsPath, {
      dimensions: [withValues("browser", 20)],
    });
    expect(moreValues.body.warnings).toEqual([
      overLimit("dimensions[0]", "browser"),
    ]);
  });

  it("lists every assignment query that can't be refreshed and starts none", async () => {
    contextFor("u_admin");

    const res = await api.post(
      "/api/v1/data-sources/ds_shared/dimension-settings/top-values/refresh",
      { assignmentQueryIds: ["eq_users", "eq_missing", "eq_gone"] },
    );

    expect(res.status).toBe(400);
    expect(res.body.details.errors).toEqual([
      {
        path: "assignmentQueryIds[1]",
        message: "Unknown assignment query: eq_missing",
      },
      {
        path: "assignmentQueryIds[2]",
        message: "Unknown assignment query: eq_gone",
      },
    ]);
    expect(
      await mongoose.connection
        .db!.collection("dimensionslices")
        .countDocuments({ datasource: "ds_shared" }),
    ).toBe(0);
  });

  it("needs data source settings access to confirm settings", async () => {
    contextFor("u_prj_a");
    // country is already derived on, so only its values change
    const res = await api.post(settingsPath, {
      dimensions: [
        {
          type: "exposure",
          column: "country",
          precompute: true,
          assignmentQueries: [
            { id: "eq_users", valuesSource: "custom", values: ["US", "GB"] },
          ],
        },
      ],
    });

    expect(res.status).toBe(403);
    expect((await storedSettings())?.exposureDimensionSettings).toBeUndefined();
  });

  it("refuses changes the caller can't edit", async () => {
    contextFor("u_admin");
    await api.post(settingsPath, {
      dimensions: [{ type: "exposure", column: "country", precompute: false }],
    });
    const before = await storedSettings();

    contextFor("u_prj_a");
    expect(
      (
        await api.post(settingsPath, {
          dimensions: [
            { type: "exposure", column: "device", precompute: false },
          ],
        })
      ).status,
    ).toBe(403);
    // browser's first values would turn its pre-compute on
    expect(
      (
        await api.post(settingsPath, {
          dimensions: [
            {
              type: "exposure",
              column: "browser",
              assignmentQueries: [
                { id: "eq_users", valuesSource: "custom", values: ["chrome"] },
              ],
            },
          ],
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await api.post(
          "/api/v1/data-sources/ds_shared/dimension-settings/top-values/refresh",
          {
            assignmentQueryIds: ["eq_users"],
            applyWhenFinished: true,
          },
        )
      ).status,
    ).toBe(403);
    expect(await storedSettings()).toEqual(before);
  });
});
