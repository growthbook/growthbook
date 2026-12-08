import mongoose from "mongoose";
import type { Request } from "express";
import type { OrganizationInterface } from "shared/types/organization";
import { getRolePermissions } from "shared/permissions";
import { ReqContextClass } from "back-end/src/services/context";
import { getDataSourceById } from "back-end/src/models/DataSourceModel";
import { findDimensionsByDataSource } from "back-end/src/models/DimensionModel";
import { saveDimensionConfig } from "back-end/src/services/dimensions";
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

describe("saveDimensionConfig", () => {
  setupApp();

  it("stores confirmed column settings and SQL flags together", async () => {
    await seed({ sqlPrecomputed: [] });

    await save("admin", [
      { dimension: "exp:country", precompute: false },
      { dimension: "a", precompute: true },
    ]);

    const { datasource, precomputed, read } = await stored();
    expect(datasource?.exposureDimensionSettingsConfirmed).toBe(true);
    expect(read?.exposureDimensionSettings).toEqual([
      { dimension: "exp:country", precompute: false },
      { dimension: "exp:browser", precompute: false },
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
    ).rejects.toThrow("A maximum of 3 dimensions");

    const { datasource, precomputed } = await stored();
    expect(datasource?.exposureDimensionSettingsConfirmed).toBeUndefined();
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

  it("needs permission to edit the Data Source's settings for column flags", async () => {
    await seed({ sqlPrecomputed: [] });

    await expect(
      save("engineer", [{ dimension: "exp:country", precompute: false }]),
    ).rejects.toThrow("You do not have permission");

    expect(
      (await stored()).datasource?.exposureDimensionSettingsConfirmed,
    ).toBe(undefined);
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

    expect(
      (await stored()).datasource?.exposureDimensionSettingsConfirmed,
    ).toBe(undefined);
  });

  it("treats SQL dimensions the user can't read as unknown", async () => {
    await seed({ sqlPrecomputed: [], projects: ["p1"] });

    await expect(
      save("admin", [{ dimension: "a", precompute: false }], "noaccess"),
    ).rejects.toThrow("Unknown dimension: a");
  });

  it("pre-computes columns without values only on incremental refresh", async () => {
    await seed({ sqlPrecomputed: [] });
    await expect(
      save("admin", [{ dimension: "exp:browser", precompute: true }]),
    ).rejects.toThrow("without values requires");
    expect(
      (await stored()).datasource?.exposureDimensionSettingsConfirmed,
    ).toBe(undefined);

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
