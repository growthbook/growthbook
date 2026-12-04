import mongoose from "mongoose";
import type { Request } from "express";
import type { OrganizationInterface } from "shared/types/organization";
import { ReqContextClass } from "back-end/src/services/context";
import { getDataSourceById } from "back-end/src/models/DataSourceModel";
import { findDimensionsByDataSource } from "back-end/src/models/DimensionModel";
import { saveDimensionConfig } from "back-end/src/services/dimensions";
import { setupApp } from "../api/api.setup";

// The warehouse connection and the license are outside this code.
jest.mock("back-end/src/services/datasource", () => ({
  ...jest.requireActual("back-end/src/services/datasource"),
  getSourceIntegrationObject: () => ({
    getSourceProperties: () => ({ supportsWritingTables: true }),
  }),
}));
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

function makeContext(role: "admin" | "engineer") {
  return new ReqContextClass({
    org,
    auditUser: { type: "api_key", apiKey: "key_test" },
    role,
    req: { query: {}, headers: {} } as unknown as Request,
  });
}

async function seed({
  sqlPrecomputed,
  mode = "ephemeral",
}: {
  sqlPrecomputed: string[];
  mode?: "ephemeral" | "incremental";
}) {
  await datasources().insertOne({
    id: DS_ID,
    organization: ORG_ID,
    name: "Warehouse",
    type: "bigquery",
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
      dateCreated: new Date(),
      dateUpdated: new Date(),
    })),
  );
}

async function save(
  role: "admin" | "engineer",
  settings: { dimension: string; precompute: boolean }[],
) {
  const context = makeContext(role);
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
});
