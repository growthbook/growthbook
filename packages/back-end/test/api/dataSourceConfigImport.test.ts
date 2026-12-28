import mongoose from "mongoose";
import { DEFAULT_PERMISSION_ERROR_MESSAGE } from "shared/permissions";
import { DataSourceSettings, ExposureQuery } from "shared/types/datasource";
import { OrganizationInterface } from "shared/types/organization";
import { ConfigFile } from "back-end/src/init/config";
import { getDataSourceById } from "back-end/src/models/DataSourceModel";
import { ReqContextClass } from "back-end/src/services/context";
import { withReadableExposureQueries } from "back-end/src/services/datasourceResponse";
import { importConfig } from "back-end/src/services/organizations";
import { setupApp } from "./api.setup";

// The license is outside this code.
jest.mock("back-end/src/enterprise", () => ({
  ...jest.requireActual("back-end/src/enterprise"),
  orgHasPremiumFeature: () => true,
}));

const access = { limitAccessByEnvironment: false, environments: [] };

const org = {
  id: "org_config_import",
  name: "Config import",
  ownerEmail: "owner@example.com",
  url: "",
  dateCreated: new Date("2026-01-01"),
  invites: [],
  members: [
    // Edits the data source, but can't read prj_b
    {
      id: "u_partial",
      role: "analyst",
      ...access,
      projectRoles: [{ project: "prj_b", role: "noaccess", ...access }],
    },
  ],
  settings: {},
} as unknown as OrganizationInterface;

const query = (
  id: string,
  projects: string[],
  dimensions: string[],
): ExposureQuery => ({
  id,
  name: id,
  userIdType: "user_id",
  userIdTypes: ["user_id"],
  query: `SELECT '${id}'`,
  dimensions,
  projects,
});

setupApp();

describe("importing a data source with assignment queries the user can't read", () => {
  const visible = query("exq_a", ["prj_a"], ["country"]);
  const hidden = query("exq_b", ["prj_b"], ["country", "secret"]);
  const settings: DataSourceSettings = {
    exposureDimensionSettingsConfirmed: true,
    exposureDimensionSettings: [
      { dimension: "exp:secret", precompute: true },
      { dimension: "exp:country", precompute: false },
    ],
    queries: { exposure: [visible, hidden] },
  };

  const datasources = () => mongoose.connection.collection("datasources");
  const storedSettings = async () =>
    (await datasources().findOne({ id: "ds_1" }))?.settings;

  const getContext = () =>
    new ReqContextClass({
      org,
      auditUser: null,
      user: { id: "u_partial", email: "partial@example.com", name: "Partial" },
    });

  const importDataSource = (imported: Partial<DataSourceSettings>) =>
    importConfig(getContext(), {
      datasources: {
        ds_1: { type: "postgres", name: "Renamed", settings: imported },
      },
    } as unknown as ConfigFile);

  beforeEach(async () => {
    await datasources().insertOne({
      id: "ds_1",
      organization: org.id,
      name: "Warehouse",
      type: "postgres",
      params: "",
      projects: [],
      settings,
      dateCreated: new Date(),
      dateUpdated: new Date(),
    });
  });

  it("keeps them and their dimension settings when the user's own export is restored", async () => {
    const context = getContext();
    const datasource = await getDataSourceById(context, "ds_1");
    if (!datasource) throw new Error("seed missing");
    // What BackupConfigYamlButton exports from /organization/definitions
    const exported = withReadableExposureQueries(context, datasource);
    expect(exported.queries?.exposure?.map((q) => q.id)).toEqual(["exq_a"]);
    expect(exported.exposureDimensionSettings).toEqual([
      { dimension: "exp:country", precompute: false },
    ]);

    await importDataSource(exported);

    expect((await datasources().findOne({ id: "ds_1" }))?.name).toBe("Renamed");
    const stored = await storedSettings();
    expect(stored?.queries.exposure).toHaveLength(2);
    expect(stored?.queries.exposure).toMatchObject([visible, hidden]);
    expect(stored?.exposureDimensionSettings).toEqual(
      settings.exposureDimensionSettings,
    );
  });

  it("refuses a file that reuses a hidden query's id", async () => {
    await expect(
      importDataSource({
        queries: {
          exposure: [visible, { ...visible, id: "exq_b", name: "Taken" }],
        },
      }),
    ).rejects.toThrow(DEFAULT_PERMISSION_ERROR_MESSAGE);

    expect(await storedSettings()).toEqual(settings);
  });
});
