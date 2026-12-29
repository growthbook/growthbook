import { Permissions, roleToPermissionMap } from "shared/permissions";
import cloneDeep from "lodash/cloneDeep";
import {
  DataSourceInterface,
  DataSourceSettings,
  ExposureQuery,
} from "shared/types/datasource";
import { OrganizationInterface } from "shared/types/organization";
import {
  createDataSource,
  updateDataSource,
  validateExposureQueriesAndAddMissingIds,
  hasActualChanges,
  toDataSourceApiInterface,
  removeProjectFromDatasources,
} from "back-end/src/models/DataSourceModel";
import {
  encryptParams,
  testDataSourceConnection,
  testQueryValidity,
} from "back-end/src/services/datasource";
import { usingFileConfig } from "back-end/src/init/config";
import { ReqContext } from "back-end/types/request";
import { getCollection } from "back-end/src/util/mongo.util";
import { upgradeDatasourceObject } from "back-end/src/util/migrations";
import { planExposureDimensionSettings } from "back-end/src/services/dimensions";
import {
  connectTestMongo,
  disconnectTestMongo,
} from "back-end/test/test-helpers";

jest.mock("back-end/src/services/datasource");
jest.mock("back-end/src/init/config");

const mockedTestQueryValidity: jest.MockedFunction<typeof testQueryValidity> =
  testQueryValidity as jest.MockedFunction<typeof testQueryValidity>;
const mockedUsingFileConfig: jest.MockedFunction<typeof usingFileConfig> =
  usingFileConfig as jest.MockedFunction<typeof usingFileConfig>;

describe("dataSourceModel", () => {
  const datasource: DataSourceInterface = {
    id: "123",
    organization: "test",
    name: "Test Data Source",
    type: "postgres",
    description: "desc",
    params: "params",
    settings: {
      queries: {
        exposure: [
          {
            id: "anonymous_id",
            userIdType: "anonymous_id",
            userIdTypes: ["anonymous_id"],
            dimensions: ["device", "browser"],
            name: "Anonymous Visitors",
            description: "",
            query: "SELECT anonymous_id FROM experiment_viewed",
          },
          {
            id: "user_id",
            userIdType: "user_id",
            userIdTypes: ["user_id"],
            dimensions: ["device", "browser"],
            name: "Logged in Users",
            description: "",
            query: "SELECT bad query",
            error: "Error: bad query",
          },
        ],
      },
    },
    dateCreated: new Date(),
    dateUpdated: new Date(),
  };
  const org: OrganizationInterface = {
    id: "test",
    name: "Test",
    url: "",
    ownerEmail: "",
    dateCreated: new Date(),
    members: [],
    invites: [],
    settings: {},
  };

  // We just need a few properties of the context for these tests
  const partialContext: Pick<ReqContext, "permissions" | "org"> = {
    org,
    permissions: new Permissions({
      global: {
        permissions: roleToPermissionMap("admin", org),
        limitAccessByEnvironment: false,
        environments: [],
      },
      projects: {},
    }),
  };
  const context = partialContext as unknown as ReqContext;

  beforeEach(() => {
    jest.clearAllMocks();
  });

  describe("createDataSource", () => {
    it("drops connection settings the data source type does not have", async () => {
      // Stops before the save; the params are encrypted before the test runs
      jest
        .mocked(testDataSourceConnection)
        .mockRejectedValueOnce(new Error("stop"));
      await createDataSource(
        context,
        "New",
        "postgres",
        {
          host: "db.example.com",
          connectionString: "postgres://10.0.0.5",
        } as never,
        {},
      ).catch(() => undefined);

      expect(jest.mocked(encryptParams)).toHaveBeenCalledWith({
        host: "db.example.com",
      });
    });
  });

  describe("hasActualChanges", () => {
    it("should not update if no changes are made", async () => {
      const updates: Partial<DataSourceInterface> = {};
      expect(hasActualChanges(datasource, updates)).toEqual(false);
    });

    it("should not update if what it is trying to update is the same as current datasource", async () => {
      const updates: Partial<DataSourceInterface> = {
        dateUpdated: new Date(),
        name: "Test Data Source",
      };
      expect(hasActualChanges(datasource, updates)).toEqual(false);
    });

    it("should update if changes are made", async () => {
      const updates: Partial<DataSourceInterface> = {
        name: "Updated Data Source",
      };
      expect(hasActualChanges(datasource, updates)).toEqual(true);
    });
  });

  describe("validateExposureQueriesAndAddMissingIds", () => {
    it("should add missing exposure query ids and validate new queries", async () => {
      mockedTestQueryValidity.mockResolvedValue(undefined);

      const updates: Partial<DataSourceSettings> = {
        queries: {
          exposure: [
            // @ts-expect-error - we are testing the case where id is missing
            {
              userIdType: "user_id",
              query: "SELECT new_id FROM experiment_viewed",
            },
          ],
        },
      };
      const new_updates = await validateExposureQueriesAndAddMissingIds(
        context,
        datasource,
        updates,
      );

      expect(mockedTestQueryValidity).toHaveBeenCalled();
      expect(new_updates).toEqual({
        queries: {
          exposure: [
            {
              error: undefined,
              id: expect.any(String),
              query: "SELECT new_id FROM experiment_viewed",
              userIdType: "user_id",
              userIdTypes: ["user_id"],
            },
          ],
        },
      });
    });

    it("throws when an exposure query declares no identifier type", async () => {
      const updates: Partial<DataSourceSettings> = {
        queries: {
          exposure: [
            {
              id: "no_id",
              userIdType: "",
              userIdTypes: [],
              dimensions: [],
              name: "No identifier",
              query: "SELECT 1 FROM experiment_viewed",
            },
          ],
        },
      };

      await expect(
        validateExposureQueriesAndAddMissingIds(
          context,
          datasource,
          updates,
          "skip",
        ),
      ).rejects.toThrow("must declare at least one identifier type");
    });

    it("sets a new query's legacy identifier to its first, ignoring the client", async () => {
      const updates: Partial<DataSourceSettings> = {
        queries: {
          exposure: [
            {
              id: "multi",
              userIdType: "anonymous_id",
              userIdTypes: ["user_id", "anonymous_id"],
              dimensions: [],
              name: "Multi",
              query: "SELECT user_id, anonymous_id FROM experiment_viewed",
            },
          ],
        },
      };

      const normalized = await validateExposureQueriesAndAddMissingIds(
        context,
        datasource,
        updates,
        "skip",
      );

      expect(normalized.queries?.exposure?.[0]).toMatchObject({
        userIdType: "user_id",
        userIdTypes: ["user_id", "anonymous_id"],
      });
    });

    it("carries an existing query's legacy identifier forward through a reorder", async () => {
      const updates: Partial<DataSourceSettings> = {
        queries: {
          exposure: [
            {
              id: "anonymous_id",
              /** The client echoes a stale or mirrored value; it's ignored. */
              userIdType: "user_id",
              userIdTypes: ["user_id", "anonymous_id"],
              dimensions: [],
              name: "Anonymous Visitors",
              query: "SELECT user_id, anonymous_id FROM experiment_viewed",
            },
          ],
        },
      };

      const normalized = await validateExposureQueriesAndAddMissingIds(
        context,
        datasource,
        updates,
        "skip",
      );

      expect(normalized.queries?.exposure?.[0]).toMatchObject({
        userIdType: "anonymous_id",
        userIdTypes: ["user_id", "anonymous_id"],
      });
    });

    it("keeps an existing query's legacy identifier after it's removed from the list", async () => {
      const updates: Partial<DataSourceSettings> = {
        queries: {
          exposure: [
            {
              id: "anonymous_id",
              userIdType: "user_id",
              userIdTypes: ["user_id"],
              dimensions: [],
              name: "Anonymous Visitors",
              query: "SELECT user_id FROM experiment_viewed",
            },
          ],
        },
      };

      const normalized = await validateExposureQueriesAndAddMissingIds(
        context,
        datasource,
        updates,
        "skip",
      );

      expect(normalized.queries?.exposure?.[0]).toMatchObject({
        userIdType: "anonymous_id",
        userIdTypes: ["user_id"],
      });
    });

    it("should validate previously errored queries", async () => {
      mockedTestQueryValidity.mockResolvedValue("bad query still bad");
      const updates: Partial<DataSourceSettings> = {
        queries: {
          exposure: [
            {
              id: "user_id",
              userIdType: "user_id",
              userIdTypes: ["user_id"],
              dimensions: ["device", "browser"],
              name: "Logged in Users",
              description: "",
              query: "SELECT bad query",
              error: "Error: bad query",
            },
          ],
        },
      };
      const new_updates = await validateExposureQueriesAndAddMissingIds(
        context,
        datasource,
        updates,
      );
      expect(testQueryValidity).toHaveBeenCalled();
      const expected = updates;
      if (expected?.queries?.exposure) {
        expected.queries.exposure[0].error = "bad query still bad";
      }
      expect(new_updates).toEqual(expected);
    });

    it("should validate changed queries", async () => {
      mockedTestQueryValidity.mockResolvedValue("bad query");
      const updates: Partial<DataSourceSettings> = {
        queries: {
          exposure: [
            {
              id: "anonymous_id",
              userIdType: "anonymous_id",
              userIdTypes: ["anonymous_id"],
              dimensions: ["device", "browser"],
              name: "Anonymous Visitors",
              description: "",
              query: "SELECT changed_anonymous_id FROM experiment_viewed",
            },
          ],
        },
      };
      const new_updates = await validateExposureQueriesAndAddMissingIds(
        context,
        datasource,
        updates,
      );
      expect(testQueryValidity).toHaveBeenCalled();
      const expected = updates;
      if (expected?.queries?.exposure) {
        expected.queries.exposure[0].error = "bad query";
      }
      expect(new_updates).toEqual(updates);
    });

    it("should validate changed dimensions", async () => {
      mockedTestQueryValidity.mockResolvedValue("bad query");
      const updates: Partial<DataSourceSettings> = {
        queries: {
          exposure: [
            {
              id: "anonymous_id",
              userIdType: "anonymous_id",
              userIdTypes: ["anonymous_id"],
              dimensions: ["device"],
              name: "Anonymous Visitors",
              description: "",
              query: "SELECT anonymous_id FROM experiment_viewed",
            },
          ],
        },
      };
      const new_updates = await validateExposureQueriesAndAddMissingIds(
        context,
        datasource,
        updates,
      );
      expect(testQueryValidity).toHaveBeenCalled();
      const expected = updates;
      if (expected?.queries?.exposure) {
        expected.queries.exposure[0].error = "bad query";
      }
      expect(new_updates).toEqual(updates);
    });

    it("should validate changed hasNameColumns", async () => {
      mockedTestQueryValidity.mockResolvedValue("bad query");
      const updates: Partial<DataSourceSettings> = {
        queries: {
          exposure: [
            {
              id: "anonymous_id",
              userIdType: "anonymous_id",
              userIdTypes: ["anonymous_id"],
              dimensions: ["device"],
              name: "Anonymous Visitors",
              hasNameCol: true,
              description: "",
              query: "SELECT anonymous_id FROM experiment_viewed",
            },
          ],
        },
      };
      const new_updates = await validateExposureQueriesAndAddMissingIds(
        context,
        datasource,
        updates,
      );
      expect(testQueryValidity).toHaveBeenCalled();
      const expected = updates;
      if (expected?.queries?.exposure) {
        expected.queries.exposure[0].error = "bad query";
      }
      expect(new_updates).toEqual(updates);
    });

    it("should not revalidate unchanged queries", async () => {
      mockedTestQueryValidity.mockResolvedValue("bad query");
      const updates: Partial<DataSourceSettings> = {
        queries: {
          exposure: [
            {
              id: "anonymous_id",
              userIdType: "anonymous_id",
              userIdTypes: ["anonymous_id"],
              dimensions: ["device", "browser"],
              name: "Anonymous Visitors",
              description: "",
              query: "SELECT anonymous_id FROM experiment_viewed",
            },
          ],
        },
      };
      const new_updates = await validateExposureQueriesAndAddMissingIds(
        context,
        datasource,
        updates,
      );
      expect(testQueryValidity).not.toHaveBeenCalled();
      expect(new_updates).toEqual(updates);
    });

    it('should revalidate unchanged queries when validation is "all"', async () => {
      mockedTestQueryValidity.mockResolvedValue("bad query");
      const updates: Partial<DataSourceSettings> = {
        queries: {
          exposure: [
            {
              id: "anonymous_id",
              userIdType: "anonymous_id",
              userIdTypes: ["anonymous_id"],
              dimensions: ["device", "browser"],
              name: "Anonymous Visitors",
              description: "",
              query: "SELECT anonymous_id FROM experiment_viewed",
            },
          ],
        },
      };
      const new_updates = await validateExposureQueriesAndAddMissingIds(
        context,
        datasource,
        updates,
        "all",
      );
      expect(testQueryValidity).toHaveBeenCalled();
      const expected = updates;
      if (expected?.queries?.exposure) {
        expected.queries.exposure[0].error = "bad query";
      }
      expect(new_updates).toEqual(updates);
    });

    it("should skip validation for event forwarder managed exposure queries when skipEventForwarderManagedValidation is true", async () => {
      mockedTestQueryValidity.mockResolvedValue("Table not found");
      const updates: Partial<DataSourceSettings> = {
        queries: {
          exposure: [
            {
              id: "user_id",
              userIdType: "user_id",
              userIdTypes: ["user_id"],
              dimensions: [],
              name: "user_id",
              description: "",
              query: "SELECT user_id FROM experiment_viewed",
              managedBy: "api",
            },
          ],
        },
      };
      const new_updates = await validateExposureQueriesAndAddMissingIds(
        context,
        datasource,
        updates,
        "changed",
        true,
      );
      expect(testQueryValidity).not.toHaveBeenCalled();
      expect(new_updates.queries?.exposure?.[0].error).toBeUndefined();
    });

    it('should validate event forwarder managed exposure queries when validation is "all"', async () => {
      mockedTestQueryValidity.mockResolvedValue("Table not found");
      const updates: Partial<DataSourceSettings> = {
        queries: {
          exposure: [
            {
              id: "user_id",
              userIdType: "user_id",
              userIdTypes: ["user_id"],
              dimensions: [],
              name: "user_id",
              description: "",
              query: "SELECT user_id FROM experiment_viewed",
              managedBy: "api",
            },
          ],
        },
      };
      const new_updates = await validateExposureQueriesAndAddMissingIds(
        context,
        datasource,
        updates,
        "all",
      );
      expect(testQueryValidity).toHaveBeenCalled();
      expect(new_updates.queries?.exposure?.[0].error).toBe("Table not found");
    });

    it("should validate event forwarder managed exposure queries on user settings save", async () => {
      mockedTestQueryValidity.mockResolvedValue("Table not found");
      const updates: Partial<DataSourceSettings> = {
        queries: {
          exposure: [
            {
              id: "user_id",
              userIdType: "user_id",
              userIdTypes: ["user_id"],
              dimensions: [],
              name: "user_id",
              description: "",
              query: "SELECT user_id FROM experiment_viewed",
              managedBy: "api",
            },
          ],
        },
      };
      const new_updates = await validateExposureQueriesAndAddMissingIds(
        context,
        datasource,
        updates,
      );
      expect(testQueryValidity).toHaveBeenCalled();
      expect(new_updates.queries?.exposure?.[0].error).toBe("Table not found");
    });
  });

  it("reports the frozen legacy identifier as the deprecated identifierType", () => {
    const apiDatasource = toDataSourceApiInterface({
      ...datasource,
      settings: {
        ...datasource.settings,
        queries: {
          ...datasource.settings.queries,
          exposure: [
            {
              id: "reordered",
              userIdType: "user_id",
              userIdTypes: ["anonymous_id", "user_id"],
              dimensions: [],
              name: "Reordered",
              query: "SELECT user_id, anonymous_id FROM experiment_viewed",
            },
          ],
        },
      },
    });

    expect(apiDatasource.assignmentQueries[0]).toMatchObject({
      identifierType: "user_id",
      identifierTypes: ["anonymous_id", "user_id"],
    });
  });

  it("keeps reporting the frozen legacy identifier after the query drops it", () => {
    const apiDatasource = toDataSourceApiInterface({
      ...datasource,
      settings: {
        ...datasource.settings,
        queries: {
          ...datasource.settings.queries,
          exposure: [
            {
              id: "dropped",
              userIdType: "user_id",
              userIdTypes: ["anonymous_id"],
              dimensions: [],
              name: "Dropped",
              query: "SELECT anonymous_id FROM experiment_viewed",
            },
          ],
        },
      },
    });

    expect(apiDatasource.assignmentQueries[0]).toMatchObject({
      identifierType: "user_id",
      identifierTypes: ["anonymous_id"],
    });
  });

  it("returns feature usage queries with their column mapping", () => {
    const apiDatasource = toDataSourceApiInterface({
      ...datasource,
      settings: {
        ...datasource.settings,
        queries: {
          ...datasource.settings.queries,
          featureUsage: [
            {
              id: "fuq_1",
              query: "SELECT * FROM evaluations",
              userIdTypes: ["user_id"],
              columnMapping: {
                featureKeyColumn: "flag",
                userIdColumns: { user_id: "attributes.uid" },
              },
            },
          ],
        },
      },
    });

    expect(apiDatasource.featureUsageQueries).toEqual([
      {
        id: "fuq_1",
        description: "",
        sql: "SELECT * FROM evaluations",
        identifierTypes: ["user_id"],
        columnMapping: {
          featureKeyColumn: "flag",
          userIdColumns: { user_id: "attributes.uid" },
        },
        managed: false,
      },
    ]);
  });

  describe("updateDataSource", () => {
    it("should throw an error if data sources are managed by config.yml", async () => {
      mockedUsingFileConfig.mockReturnValue(true);
      const updates: Partial<DataSourceInterface> = {
        name: "Updated Data Source",
      };
      await expect(
        //TODO: Create a helper function to create a mock datasource if we need to do this again
        updateDataSource(context, datasource, updates),
      ).rejects.toThrow("Cannot update. Data sources managed by config.yml");
    });
  });
});

describe("removeProjectFromDatasources", () => {
  const datasources = () => getCollection("datasources");
  const query = (id: string, projects?: string[]) => ({
    id,
    name: id,
    userIdType: "user_id",
    userIdTypes: ["user_id"],
    query: "SELECT 1",
    ...(projects ? { projects } : {}),
  });
  const queryProjects = async (id: string) => {
    const doc = await datasources().findOne({ id });
    return doc?.settings?.queries?.exposure?.map(
      (q: { projects?: string[] }) => q.projects,
    );
  };

  beforeAll(connectTestMongo);
  afterAll(disconnectTestMongo);

  it("drops the project from data sources and assignment query scopes", async () => {
    await datasources().insertMany([
      {
        id: "ds_scoped",
        organization: "org_1",
        projects: ["prj_a", "prj_b"],
        settings: { queries: { exposure: [query("eq_1", ["prj_a"])] } },
      },
      {
        id: "ds_unscoped",
        organization: "org_1",
        projects: [],
        settings: {
          queries: {
            exposure: [
              query("eq_a", ["prj_a", "prj_b"]),
              query("eq_b", ["prj_b"]),
              query("eq_all"),
            ],
          },
        },
      },
      {
        id: "ds_no_queries",
        organization: "org_1",
        projects: ["prj_a"],
        settings: {},
      },
      {
        id: "ds_other_org",
        organization: "org_2",
        projects: ["prj_a"],
        settings: { queries: { exposure: [query("eq_x", ["prj_a"])] } },
      },
    ]);

    await removeProjectFromDatasources("prj_a", "org_1");

    expect(
      (await datasources().findOne({ id: "ds_scoped" }))?.projects,
    ).toEqual(["prj_b"]);
    expect(await queryProjects("ds_scoped")).toEqual([[]]);
    expect(await queryProjects("ds_unscoped")).toEqual([
      ["prj_b"],
      ["prj_b"],
      undefined,
    ]);
    expect(
      (await datasources().findOne({ id: "ds_no_queries" }))?.projects,
    ).toEqual([]);
    expect(
      (await datasources().findOne({ id: "ds_other_org" }))?.projects,
    ).toEqual(["prj_a"]);
    expect(await queryProjects("ds_other_org")).toEqual([["prj_a"]]);
  });
});

describe("storing dimension settings", () => {
  const datasources = () => getCollection("datasources");
  const org = { id: "org_dims" } as OrganizationInterface;
  const context = {
    org,
    permissions: new Permissions({
      global: {
        permissions: roleToPermissionMap("admin", org),
        limitAccessByEnvironment: false,
        environments: [],
      },
      projects: {},
    }),
    forgetDataSourceRefs: () => undefined,
    auditLog: jest.fn(),
    models: {
      populations: { assertDependencyProjectsChangeAllowed: jest.fn() },
    },
  } as unknown as ReqContext;
  const query: ExposureQuery = {
    id: "eq_users",
    name: "Users",
    userIdType: "user_id",
    userIdTypes: ["user_id"],
    query: "SELECT 1",
    dimensions: ["country"],
    dimensionMetadata: [{ dimension: "country", specifiedSlices: ["US"] }],
  };
  const stored = (settings: DataSourceSettings) => ({
    id: "ds_dims",
    organization: org.id,
    name: "Warehouse",
    type: "postgres",
    params: "",
    projects: [],
    settings,
    dateCreated: new Date(),
    dateUpdated: new Date(),
  });

  // Saves a rename of the query, starting from the data source as a read
  // returns it, and returns the settings left in the database.
  async function renameQuery(settings: DataSourceSettings) {
    await datasources().insertOne(stored(cloneDeep(settings)));
    const datasource = upgradeDatasourceObject(
      stored(cloneDeep(settings)) as DataSourceInterface,
    );
    const [readQuery] = datasource.settings.queries?.exposure ?? [];
    await updateDataSource(
      context,
      datasource,
      {
        settings: {
          ...datasource.settings,
          queries: { exposure: [{ ...readQuery, name: "Renamed" }] },
        },
      },
      { skipExposureQueryValidation: true },
    );
    return (await datasources().findOne({ id: "ds_dims" }))?.settings;
  }

  beforeAll(connectTestMongo);
  afterAll(disconnectTestMongo);
  beforeEach(() => mockedUsingFileConfig.mockReturnValue(false));
  afterEach(() => datasources().deleteMany({}));

  it("stores dimension settings only once the data source is confirmed", async () => {
    const unconfirmed = await renameQuery({ queries: { exposure: [query] } });
    expect(unconfirmed.queries.exposure[0].name).toBe("Renamed");
    expect(unconfirmed).not.toHaveProperty("exposureDimensionSettings");
    expect(unconfirmed.queries.exposure[0]).not.toHaveProperty(
      "postStratificationDimensions",
    );

    await datasources().deleteMany({});
    const confirmed = await renameQuery({
      exposureDimensionSettingsConfirmed: true,
      exposureDimensionSettings: [
        { dimension: "exp:country", precompute: false },
      ],
      queries: {
        exposure: [{ ...query, postStratificationDimensions: [] }],
      },
    });
    expect(confirmed.exposureDimensionSettings).toEqual([
      { dimension: "exp:country", precompute: false },
    ]);
    expect(confirmed.queries.exposure[0].postStratificationDimensions).toEqual(
      [],
    );
    // Stored settings are what mark it confirmed on the next read
    expect(confirmed).not.toHaveProperty("exposureDimensionSettingsConfirmed");
    const readBack = upgradeDatasourceObject(
      stored(cloneDeep(confirmed)) as DataSourceInterface,
    );
    expect(readBack.settings.exposureDimensionSettingsConfirmed).toBe(true);
    expect(readBack.settings.exposureDimensionSettings).toEqual([
      { dimension: "exp:country", precompute: false },
    ]);
  });

  it("keeps the stored post-stratification order when the query's columns move", async () => {
    const values = (column: string) => ({
      dimension: column,
      specifiedSlices: Array.from({ length: 30 }, (_, i) => `${column}_${i}`),
    });
    const settings: DataSourceSettings = {
      exposureDimensionSettingsConfirmed: true,
      exposureDimensionSettings: [
        { dimension: "exp:country", precompute: true },
        { dimension: "exp:device", precompute: true },
      ],
      queries: {
        exposure: [
          {
            ...query,
            dimensions: ["country", "device"],
            dimensionMetadata: [values("country"), values("device")],
            postStratificationDimensions: ["exp:country", "exp:device"],
          },
        ],
      },
    };
    await datasources().insertOne(stored(cloneDeep(settings)));
    const datasource = upgradeDatasourceObject(
      stored(cloneDeep(settings)) as DataSourceInterface,
    );
    const [readQuery] = datasource.settings.queries?.exposure ?? [];
    await updateDataSource(
      context,
      datasource,
      {
        settings: {
          ...datasource.settings,
          queries: {
            exposure: [{ ...readQuery, dimensions: ["device", "country"] }],
          },
        },
      },
      { skipExposureQueryValidation: true },
    );
    const { settings: saved } = upgradeDatasourceObject(
      (await datasources().findOne({
        id: "ds_dims",
      })) as unknown as DataSourceInterface,
    );
    const savedQuery: ExposureQuery = saved.queries!.exposure![0];

    // 31 x 31 cells x 2 variations is over the budget, so only one fits
    const { postStratification } = planExposureDimensionSettings({
      settings: saved,
      exposureQuery: savedQuery,
      dimensionsWithSlices: savedQuery.dimensionMetadata!.map((m) => ({
        type: "experiment",
        id: m.dimension,
        specifiedSlices: m.specifiedSlices,
      })),
      nVariations: 2,
    });
    expect(postStratification.map((d) => d.id)).toEqual(["country"]);
  });
});
