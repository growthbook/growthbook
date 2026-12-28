import mongoose from "mongoose";
import type { Request } from "express";
import type { OrganizationInterface } from "shared/types/organization";
import { getPostStratificationOrder } from "shared/experiments";
import { getRolePermissions } from "shared/permissions";
import type { DimensionValuesUpdate } from "shared/validators";
import { ReqContextClass } from "back-end/src/services/context";
import { getDataSourceById } from "back-end/src/models/DataSourceModel";
import { findDimensionsByDataSource } from "back-end/src/models/DimensionModel";
import {
  getDimensionValues,
  planExposureDimensionSettings,
  saveDimensionConfig,
  savePostStratification,
  saveDimensionValues,
} from "back-end/src/services/dimensions";
import { setupApp } from "../api/api.setup";

// The license is outside this code.
jest.mock("back-end/src/enterprise", () => ({
  ...jest.requireActual("back-end/src/enterprise"),
  orgHasPremiumFeature: () => true,
}));

const ORG_ID = "org_dimension_config";
const DS_ID = "ds_dimension_config";
const org = {
  id: ORG_ID,
  name: "Dimension config",
  ownerEmail: "test@test.com",
  url: "",
  dateCreated: new Date(),
  members: [],
  settings: {},
} as unknown as OrganizationInterface;

const datasources = () => mongoose.connection.collection("datasources");
const dimensions = () => mongoose.connection.collection("dimensions");

type Role = "admin" | "engineer";

// `projectRole` applies to project "p1" only
function makeContext(role: Role, projectRole?: string) {
  const access = { limitAccessByEnvironment: false, environments: [] };
  return new ReqContextClass({
    org,
    auditUser: { type: "api_key", apiKey: "key_test" },
    role,
    req: { query: {}, headers: {} } as unknown as Request,
    userPermissions: projectRole
      ? getRolePermissions(
          {
            role,
            ...access,
            projectRoles: [{ project: "p1", role: projectRole, ...access }],
          },
          org,
          [],
        )
      : undefined,
  });
}

async function seed({
  sqlPrecomputed,
  mode = "ephemeral",
  projects = [],
}: {
  sqlPrecomputed: string[];
  mode?: "ephemeral" | "incremental";
  // Set on the assignment query and on SQL dimension "a"
  projects?: string[];
}) {
  await datasources().insertOne({
    id: DS_ID,
    organization: ORG_ID,
    name: "Warehouse",
    type: "snowflake",
    params: "",
    projects: [],
    settings: {
      pipelineSettings: {
        allowWriting: true,
        mode,
        writeDataset: "gb",
      },
      queries: {
        exposure: [
          {
            id: "q1",
            name: "Users",
            userIdType: "user_id",
            userIdTypes: ["user_id"],
            query: "SELECT 1",
            projects,
            dimensions: ["country", "browser"],
            dimensionMetadata: [
              { dimension: "country", specifiedSlices: ["US", "CA"] },
              { dimension: "browser", specifiedSlices: [] },
            ],
          },
        ],
      },
    },
    dateCreated: new Date(),
    dateUpdated: new Date(),
  });
  await dimensions().insertMany(
    ["a", "b", "c", "d", "e"].map((id) => ({
      id,
      organization: ORG_ID,
      datasource: DS_ID,
      userIdType: "user_id",
      name: id,
      sql: "SELECT 1",
      precompute: sqlPrecomputed.includes(id),
      projects: id === "a" ? projects : [],
      dateCreated: new Date(),
      dateUpdated: new Date(),
    })),
  );
}

async function save(
  role: Role,
  settings: { dimension: string; precompute: boolean }[],
  projectRole?: string,
) {
  const context = makeContext(role, projectRole);
  const datasource = await getDataSourceById(context, DS_ID);
  if (!datasource) throw new Error("seed missing");
  return saveDimensionConfig(context, datasource, settings);
}

async function savePostStrat(
  role: Role,
  dimensions: string[],
  {
    projectRole,
    expectedPrecompute = [],
  }: { projectRole?: string; expectedPrecompute?: string[] } = {},
) {
  const context = makeContext(role, projectRole);
  const datasource = await getDataSourceById(context, DS_ID);
  if (!datasource) throw new Error("seed missing");
  return savePostStratification(
    context,
    datasource,
    [{ id: "q1", dimensions }],
    expectedPrecompute,
  );
}

async function storedList(index = 0) {
  return (await stored()).read?.queries?.exposure?.[index]
    .postStratificationDimensions;
}

async function giveBrowserValues() {
  await datasources().updateOne(
    { id: DS_ID },
    {
      $set: {
        "settings.queries.exposure.0.dimensionMetadata.1.specifiedSlices": [
          "Chrome",
        ],
      },
    },
  );
}

async function stored() {
  const context = makeContext("admin");
  return {
    datasource: (await datasources().findOne({ id: DS_ID }))?.settings,
    precomputed: (await findDimensionsByDataSource(DS_ID, ORG_ID))
      .filter((d) => d.precompute)
      .map((d) => d.id)
      .sort(),
    read: (await getDataSourceById(context, DS_ID))?.settings,
  };
}

setupApp();

describe("saveDimensionConfig", () => {
  it("stores confirmed exposure dimension settings and SQL flags together", async () => {
    await seed({ sqlPrecomputed: [] });

    await save("admin", [
      { dimension: "exp:country", precompute: false },
      { dimension: "a", precompute: true },
    ]);

    const { datasource, precomputed, read } = await stored();
    expect(datasource?.exposureDimensionSettings).toBeDefined();
    // browser had no values, so its derived "off" isn't stored as a choice
    expect(read?.exposureDimensionSettings).toEqual([
      { dimension: "exp:country", precompute: false },
    ]);
    expect(read?.queries?.exposure?.[0].postStratificationDimensions).toEqual(
      [],
    );
    expect(precomputed).toEqual(["a"]);
  });

  it("caps SQL dimensions on the whole save and writes nothing when it fails", async () => {
    await seed({ sqlPrecomputed: ["a", "b"] });

    await expect(
      save("admin", [
        { dimension: "exp:country", precompute: false },
        { dimension: "c", precompute: true },
        { dimension: "d", precompute: true },
      ]),
    ).rejects.toThrow("A maximum of 3 SQL Dimensions");

    const { datasource, precomputed } = await stored();
    expect(datasource?.exposureDimensionSettings).toBeUndefined();
    expect(precomputed).toEqual(["a", "b"]);
  });

  it("lets dimensions be turned off when an identifier type is over the cap", async () => {
    await seed({ sqlPrecomputed: ["a", "b", "c", "d", "e"] });

    await save("admin", [{ dimension: "a", precompute: false }]);

    expect((await stored()).precomputed).toEqual(["b", "c", "d", "e"]);
  });

  it("pre-computes SQL dimensions on the Incremental Pipeline", async () => {
    await seed({ sqlPrecomputed: [], mode: "incremental" });

    await save("admin", [{ dimension: "a", precompute: true }]);

    expect((await stored()).precomputed).toEqual(["a"]);
  });

  it("needs permission to edit the Data Source's settings for exposure dimension flags", async () => {
    await seed({ sqlPrecomputed: [] });

    await expect(
      save("engineer", [{ dimension: "exp:country", precompute: false }]),
    ).rejects.toThrow("You do not have permission");

    expect((await stored()).datasource?.exposureDimensionSettings).toBe(
      undefined,
    );
  });

  it("needs permission on the assignment queries whose post-stratification changes", async () => {
    await seed({ sqlPrecomputed: [], projects: ["p1"] });

    await expect(
      save(
        "admin",
        [{ dimension: "exp:country", precompute: false }],
        "readonly",
      ),
    ).rejects.toThrow("You do not have permission");

    expect((await stored()).datasource?.exposureDimensionSettings).toBe(
      undefined,
    );
  });

  it("treats SQL dimensions the user can't read as unknown", async () => {
    await seed({ sqlPrecomputed: [], projects: ["p1"] });

    await expect(
      save("admin", [{ dimension: "a", precompute: false }], "noaccess"),
    ).rejects.toThrow("Unknown SQL Dimension: a");
  });

  it("treats exposure dimensions only hidden assignment queries declare as unknown", async () => {
    await seed({ sqlPrecomputed: [], projects: ["p1"] });

    await expect(
      save(
        "admin",
        [{ dimension: "exp:country", precompute: false }],
        "noaccess",
      ),
    ).rejects.toThrow("Unknown Exposure Dimension: country");
  });

  it("leaves out values of assignment queries the user can't read", async () => {
    await seed({ sqlPrecomputed: [], projects: ["p1"] });
    const context = makeContext("admin", "noaccess");
    const datasource = await getDataSourceById(context, DS_ID);
    if (!datasource) throw new Error("seed missing");

    expect(await getDimensionValues(context, datasource, {})).toEqual([]);
  });

  it("leaves out runs of an id that a hidden assignment query shares", async () => {
    await seedValues();
    const [q1] =
      (await datasources().findOne({ id: DS_ID }))?.settings.queries.exposure ??
      [];
    await datasources().updateOne(
      { id: DS_ID },
      {
        $set: {
          "settings.queries.exposure": [{ ...q1, projects: ["p1"] }, q1],
        },
      },
    );
    const readValues = async (projectRole?: string) => {
      const context = makeContext("admin", projectRole);
      const datasource = await getDataSourceById(context, DS_ID);
      if (!datasource) throw new Error("seed missing");
      return getDimensionValues(context, datasource, {});
    };

    const [visible, ...others] = await readValues("noaccess");
    expect(others).toEqual([]);
    expect(visible).toMatchObject({ latestRun: null, lastUpdated: null });
    expect(visible.dimensions[0]).toMatchObject({
      values: ["US", "CA"],
      traffic: null,
      pendingTraffic: null,
    });

    expect((await readValues())[0].latestRun).toMatchObject({ id: "run1" });
  });

  it("pre-computes exposure dimensions without values only on incremental refresh", async () => {
    await seed({ sqlPrecomputed: [] });
    await expect(
      save("admin", [{ dimension: "exp:browser", precompute: true }]),
    ).rejects.toThrow("has no values on any assignment query");
    expect((await stored()).datasource?.exposureDimensionSettings).toBe(
      undefined,
    );

    await datasources().deleteMany({});
    await dimensions().deleteMany({});
    await seed({ sqlPrecomputed: [], mode: "incremental" });
    await save("admin", [{ dimension: "exp:browser", precompute: true }]);
    expect(
      (await stored()).read?.exposureDimensionSettings?.find(
        (s) => s.dimension === "exp:browser",
      )?.precompute,
    ).toBe(true);
  });
});

const dimensionSlices = () => mongoose.connection.collection("dimensionslices");

async function seedValues({
  confirmed = false,
  queryProjects = [],
}: {
  confirmed?: boolean;
  queryProjects?: string[];
} = {}) {
  await datasources().insertOne({
    id: DS_ID,
    organization: ORG_ID,
    name: "Warehouse",
    type: "snowflake",
    params: "",
    projects: [],
    settings: {
      ...(confirmed
        ? {
            exposureDimensionSettingsConfirmed: true,
            exposureDimensionSettings: [
              { dimension: "exp:country", precompute: true },
              { dimension: "exp:browser", precompute: false },
            ],
          }
        : {}),
      queries: {
        exposure: [
          {
            id: "q1",
            name: "Users",
            userIdType: "user_id",
            userIdTypes: ["user_id"],
            query: "SELECT 1",
            projects: queryProjects,
            dimensions: ["country", "browser"],
            dimensionSlicesId: "run1",
            dimensionMetadata: [
              {
                dimension: "country",
                specifiedSlices: ["US", "CA"],
                customSlices: true,
              },
              { dimension: "browser", specifiedSlices: [] },
            ],
            ...(confirmed
              ? { postStratificationDimensions: ["exp:country"] }
              : {}),
          },
        ],
      },
    },
    dateCreated: new Date(),
    dateUpdated: new Date(),
  });
  await dimensionSlices().insertOne({
    id: "run1",
    organization: ORG_ID,
    datasource: DS_ID,
    exposureQueryId: "q1",
    runStarted: new Date("2026-12-01"),
    error: "",
    queries: [{ query: "qry_1", status: "succeeded", name: "dimensionSlices" }],
    results: [
      {
        dimension: "country",
        dimensionSlices: [
          { name: "US", percent: 60 },
          { name: "UK", percent: 30 },
        ],
      },
      {
        dimension: "browser",
        dimensionSlices: [
          { name: "Chrome", percent: 70 },
          { name: "Safari", percent: 20 },
        ],
      },
    ],
  });
}

async function storedQuery() {
  const settings = (await getDataSourceById(makeContext("admin"), DS_ID))
    ?.settings;
  return { settings, query: settings?.queries?.exposure?.[0] };
}

describe("saveDimensionValues", () => {
  async function saveValues(
    updates: DimensionValuesUpdate[],
    role: Role = "admin",
    projectRole?: string,
  ) {
    const context = makeContext(role, projectRole);
    const datasource = await getDataSourceById(context, DS_ID);
    if (!datasource) throw new Error("seed missing");
    return saveDimensionValues(context, datasource, updates);
  }
  const source = { type: "exposureQuery", id: "q1" } as const;

  it("takes Top Values from the query's last run and keeps custom lists as given", async () => {
    await seedValues();

    await saveValues([
      { source, dimension: "exp:country", mode: "topValues" },
      { source, dimension: "exp:browser", mode: "custom", values: ["Edge"] },
    ]);

    expect((await storedQuery()).query?.dimensionMetadata).toEqual([
      {
        dimension: "country",
        specifiedSlices: ["US", "UK"],
        customSlices: false,
      },
      { dimension: "browser", specifiedSlices: ["Edge"], customSlices: true },
    ]);
  });

  it("keeps an exposure dimension turned off when it gets its first values", async () => {
    await seedValues({ confirmed: true, queryProjects: ["p1"] });
    const update: DimensionValuesUpdate = {
      source,
      dimension: "exp:browser",
      mode: "custom",
      values: ["Edge"],
    };

    // Settings don't change, so editing the query through its project is enough
    await saveValues([update], "engineer", "admin");

    const { settings, query } = await storedQuery();
    expect(settings?.exposureDimensionSettings).toContainEqual({
      dimension: "exp:browser",
      precompute: false,
    });
    expect(query?.postStratificationDimensions).toEqual(["exp:country"]);
  });
});

describe("savePostStratification", () => {
  it("saves the order and confirms the settings", async () => {
    await seed({ sqlPrecomputed: [] });
    await giveBrowserValues();

    await savePostStrat("admin", ["exp:browser", "exp:country"]);

    expect((await stored()).read?.exposureDimensionSettingsConfirmed).toBe(
      true,
    );
    expect(await storedList()).toEqual(["exp:browser", "exp:country"]);

    await savePostStrat("admin", ["exp:country", "exp:browser"]);

    expect(await storedList()).toEqual(["exp:country", "exp:browser"]);
  });

  it("keeps the order experiments run for assignment queries the first save doesn't list", async () => {
    await seed({ sqlPrecomputed: [] });
    await giveBrowserValues();
    const [q1] =
      (await datasources().findOne({ id: DS_ID }))?.settings.queries.exposure ??
      [];
    // Its values are in the opposite order to its columns
    const dimensionMetadata = [...q1.dimensionMetadata].reverse();
    await datasources().updateOne(
      { id: DS_ID },
      {
        $set: {
          "settings.queries.exposure": [
            q1,
            { ...q1, id: "q2", dimensionMetadata },
          ],
        },
      },
    );
    const experimentOrder = async () => {
      const settings = (await getDataSourceById(makeContext("admin"), DS_ID))
        ?.settings;
      const exposureQuery = settings?.queries?.exposure?.[1];
      if (!settings || !exposureQuery) throw new Error("seed missing");
      return planExposureDimensionSettings({
        settings,
        exposureQuery,
        dimensionsWithSlices: getPostStratificationOrder({}, exposureQuery),
        nVariations: 2,
      }).postStratification.map((d) => d.id);
    };
    expect(await experimentOrder()).toEqual(["browser", "country"]);

    await savePostStrat("admin", ["exp:browser", "exp:country"]);

    expect(await experimentOrder()).toEqual(["browser", "country"]);
  });

  it("turns pre-compute on without changing assignment queries that aren't listed", async () => {
    await seed({ sqlPrecomputed: [], projects: ["p1"] });
    await giveBrowserValues();
    const [q1] =
      (await datasources().findOne({ id: DS_ID }))?.settings.queries.exposure ??
      [];
    const q2List = ["exp:removed", "exp:country"];
    await datasources().updateOne(
      { id: DS_ID },
      {
        $set: {
          "settings.exposureDimensionSettingsConfirmed": true,
          "settings.exposureDimensionSettings": [
            { dimension: "exp:country", precompute: true },
          ],
          "settings.queries.exposure": [
            {
              ...q1,
              projects: [],
              postStratificationDimensions: ["exp:country"],
            },
            { ...q1, id: "q2", postStratificationDimensions: q2List },
          ],
        },
      },
    );

    await savePostStrat("admin", ["exp:browser", "exp:country"], {
      projectRole: "readonly",
      expectedPrecompute: ["exp:browser"],
    });

    expect(await storedList()).toEqual(["exp:browser", "exp:country"]);
    expect(await storedList(1)).toEqual(q2List);
    expect((await stored()).read?.exposureDimensionSettings).toEqual([
      { dimension: "exp:country", precompute: true },
      { dimension: "exp:browser", precompute: true },
    ]);
  });

  it("refuses dimensions that can't be used", async () => {
    await seed({ sqlPrecomputed: [] });
    await save("admin", [{ dimension: "exp:country", precompute: false }]);

    await expect(savePostStrat("admin", ["exp:country"])).rejects.toThrow(
      "country isn't pre-computed",
    );
    await expect(savePostStrat("admin", ["exp:browser"])).rejects.toThrow(
      "browser has no values in the Users assignment query",
    );
    await expect(
      savePostStrat("admin", ["exp:country", "exp:country"]),
    ).rejects.toThrow("country is listed more than once");
    expect(await storedList()).toEqual([]);
  });

  it("keeps a listed dimension that isn't flagged", async () => {
    await seed({ sqlPrecomputed: [] });
    await giveBrowserValues();
    await savePostStrat("admin", ["exp:country", "exp:browser"]);
    await datasources().updateOne(
      { id: DS_ID },
      {
        $set: {
          "settings.exposureDimensionSettings": [
            { dimension: "exp:country", precompute: true },
          ],
        },
      },
    );

    await savePostStrat("admin", ["exp:browser", "exp:country"]);

    expect(await storedList()).toEqual(["exp:browser", "exp:country"]);
  });

  it("needs permission on the assignment query", async () => {
    await seed({ sqlPrecomputed: [], projects: ["p1"] });
    await giveBrowserValues();

    await expect(
      savePostStrat("admin", ["exp:browser", "exp:country"], {
        projectRole: "readonly",
      }),
    ).rejects.toThrow("You do not have permission");
  });

  it("needs the Data Source's permission only to confirm the settings or turn pre-compute on", async () => {
    await seed({ sqlPrecomputed: [], projects: ["p1"] });
    await giveBrowserValues();
    const asProjectAdmin = (
      dimensions: string[],
      expectedPrecompute?: string[],
    ) =>
      savePostStrat("engineer", dimensions, {
        projectRole: "admin",
        expectedPrecompute,
      });

    await expect(
      asProjectAdmin(["exp:browser", "exp:country"]),
    ).rejects.toThrow("You do not have permission");

    await savePostStrat("admin", ["exp:country", "exp:browser"]);
    await asProjectAdmin(["exp:browser", "exp:country"]);
    expect(await storedList()).toEqual(["exp:browser", "exp:country"]);

    await save("admin", [{ dimension: "exp:browser", precompute: false }]);
    await expect(
      asProjectAdmin(["exp:browser", "exp:country"], ["exp:browser"]),
    ).rejects.toThrow("You do not have permission");
    expect(await storedList()).toEqual(["exp:country"]);
  });
});

describe("dimension values runs", () => {
  it("saves a finished refresh only with the values, to Top Values exposure dimensions", async () => {
    await seedValues();
    await dimensionSlices().insertOne({
      id: "run2",
      organization: ORG_ID,
      datasource: DS_ID,
      exposureQueryId: "q1",
      runStarted: new Date("2026-12-02"),
      error: "",
      queries: [
        { query: "qry_2", status: "succeeded", name: "dimensionSlices" },
      ],
      results: [
        {
          dimension: "country",
          dimensionSlices: [{ name: "UK", percent: 90 }],
          totalValues: 3,
        },
        {
          dimension: "browser",
          dimensionSlices: [{ name: "Firefox", percent: 90 }],
          totalValues: 2,
        },
      ],
    });
    const context = makeContext("admin");
    const datasource = await getDataSourceById(context, DS_ID);
    if (!datasource) throw new Error("seed missing");

    const [unsaved] = await getDimensionValues(context, datasource, {});
    expect(unsaved.latestRun).toMatchObject({
      id: "run2",
      saved: false,
      changedDimensions: ["exp:browser"],
    });
    expect(unsaved.dimensions[1].pendingTraffic).toEqual({
      topValues: [{ value: "Firefox", share: 0.9 }],
      totalValues: 2,
    });
    expect((await storedQuery()).query?.dimensionSlicesId).toBe("run1");

    await saveDimensionValues(context, datasource, [
      {
        source: { type: "exposureQuery", id: "q1" },
        dimension: "exp:country",
        mode: "custom",
        values: ["US", "CA"],
        run: "run2",
      },
    ]);

    const { query } = await storedQuery();
    expect(query?.dimensionSlicesId).toBe("run2");
    expect(query?.dimensionMetadata).toEqual([
      {
        dimension: "country",
        specifiedSlices: ["US", "CA"],
        customSlices: true,
      },
      {
        dimension: "browser",
        specifiedSlices: ["Firefox"],
        customSlices: false,
      },
    ]);
  });

  it("reads a run whose server stopped as failed once its queries are", async () => {
    await seedValues();
    await dimensionSlices().insertOne({
      id: "run2",
      organization: ORG_ID,
      datasource: DS_ID,
      exposureQueryId: "q1",
      runStarted: new Date("2026-12-02"),
      error: "",
      // The runner stopped before it could record the query's end
      queries: [{ query: "qry_2", status: "running", name: "dimensionSlices" }],
      results: [],
    });
    await mongoose.connection.collection("queries").insertOne({
      id: "qry_2",
      organization: ORG_ID,
      datasource: DS_ID,
      status: "failed",
      createdAt: new Date("2026-12-02"),
      finishedAt: new Date("2026-12-02"),
    });
    const context = makeContext("admin");
    const datasource = await getDataSourceById(context, DS_ID);
    if (!datasource) throw new Error("seed missing");

    const [query] = await getDimensionValues(context, datasource, {});

    expect(query.latestRun).toMatchObject({ id: "run2", status: "failed" });
  });

  it("reports a finished refresh that found no traffic", async () => {
    await seedValues();
    await dimensionSlices().insertOne({
      id: "run2",
      organization: ORG_ID,
      datasource: DS_ID,
      exposureQueryId: "q1",
      runStarted: new Date("2026-12-02"),
      error: "",
      queries: [
        { query: "qry_2", status: "succeeded", name: "dimensionSlices" },
      ],
      results: [],
    });
    const context = makeContext("admin");
    const datasource = await getDataSourceById(context, DS_ID);
    if (!datasource) throw new Error("seed missing");

    const [query] = await getDimensionValues(context, datasource, {});

    expect(query.latestRun).toMatchObject({
      id: "run2",
      status: "succeeded",
      noTraffic: true,
    });
  });

  it("reads values with their traffic and the latest run", async () => {
    await seedValues();
    await dimensionSlices().insertOne({
      id: "run2",
      organization: ORG_ID,
      datasource: DS_ID,
      exposureQueryId: "q1",
      runStarted: new Date("2026-12-02"),
      error: "",
      queries: [{ query: "qry_2", status: "running", name: "dimensionSlices" }],
      results: [],
    });
    await mongoose.connection.collection("queries").insertOne({
      id: "qry_2",
      organization: ORG_ID,
      datasource: DS_ID,
      status: "running",
      createdAt: new Date(),
      heartbeat: new Date(),
    });
    const context = makeContext("admin");
    const datasource = await getDataSourceById(context, DS_ID);
    if (!datasource) throw new Error("seed missing");

    const [query] = await getDimensionValues(context, datasource, {
      dimension: "exp:country",
    });

    expect(query.lastUpdated).toEqual(new Date("2026-12-01"));
    expect(query.latestRun).toMatchObject({
      id: "run2",
      status: "running",
      saved: false,
    });
    expect(query.dimensions).toEqual([
      {
        dimension: "exp:country",
        column: "country",
        mode: "custom",
        values: ["US", "CA"],
        traffic: {
          topValues: [
            { value: "US", share: 0.6 },
            { value: "UK", share: 0.3 },
          ],
          totalValues: null,
        },
        pendingTraffic: null,
      },
    ]);
  });
});
