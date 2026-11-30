import { BigQueryConnectionParams } from "shared/types/integrations/bigquery";
import { DataSourceInterface } from "shared/types/datasource";
import {
  provisionEventForwarderThroughLicenseServer,
  updateEventForwarderCredentialsThroughLicenseServer,
} from "back-end/src/services/eventForwarder/connector";
import { getDataSourceById } from "back-end/src/models/DataSourceModel";
import {
  postProvisionEventForwarderToLicenseServer,
  postUpdateEventForwarderCredentialsToLicenseServer,
} from "back-end/src/enterprise/licenseUtil";
import {
  decryptEventForwarderConfigModel,
  getBigQueryEventForwarderProjectId,
} from "back-end/src/services/eventForwarder/config";
import {
  resolveBigQueryEventForwarderTablePrefix,
  ensureEventForwarderBigQueryTables,
} from "back-end/src/services/eventForwarder/bigquery";
import { testEventForwarderWriteAccess } from "back-end/src/services/eventForwarder/writeAccess";
import { reconcileEventForwarderDatasourceUserIdTypesAndExposureQueries } from "back-end/src/services/eventForwarder/datasourceSync";
import { ensureEventForwarderFeatureUsageQuery } from "back-end/src/services/eventForwarder/datasourceQueries";
import { ensureEventForwarderEventsFactTable } from "back-end/src/services/eventForwarder/factTable";

jest.mock("back-end/src/models/DataSourceModel");
jest.mock("back-end/src/enterprise/licenseUtil", () => ({
  postPauseEventForwarderToLicenseServer: jest.fn(),
  postProvisionEventForwarderToLicenseServer: jest.fn(),
  postRestartEventForwarderToLicenseServer: jest.fn(),
  postResumeEventForwarderToLicenseServer: jest.fn(),
  postTeardownEventForwarderToLicenseServer: jest.fn(),
  postUpdateEventForwarderCredentialsToLicenseServer: jest.fn(),
}));
jest.mock("back-end/src/services/eventForwarder/config");
jest.mock("back-end/src/services/eventForwarder/bigquery");
jest.mock("back-end/src/services/eventForwarder/snowflake", () => ({
  ensureEventForwarderSnowflakeTables: jest.fn(),
}));
jest.mock("back-end/src/services/eventForwarder/writeAccess");
jest.mock("back-end/src/services/eventForwarder/datasourceSync");
jest.mock("back-end/src/services/eventForwarder/datasourceQueries");
jest.mock("back-end/src/services/eventForwarder/factTable");

const mockedGetDataSourceById = getDataSourceById as jest.MockedFunction<
  typeof getDataSourceById
>;
const mockedProvisionRemote =
  postProvisionEventForwarderToLicenseServer as jest.MockedFunction<
    typeof postProvisionEventForwarderToLicenseServer
  >;
const mockedUpdateCredentialsRemote =
  postUpdateEventForwarderCredentialsToLicenseServer as jest.MockedFunction<
    typeof postUpdateEventForwarderCredentialsToLicenseServer
  >;
const mockedDecrypt = decryptEventForwarderConfigModel as jest.MockedFunction<
  typeof decryptEventForwarderConfigModel
>;
const mockedGetBigQueryProjectId =
  getBigQueryEventForwarderProjectId as jest.MockedFunction<
    typeof getBigQueryEventForwarderProjectId
  >;
const mockedResolveBigQueryTablePrefix =
  resolveBigQueryEventForwarderTablePrefix as jest.MockedFunction<
    typeof resolveBigQueryEventForwarderTablePrefix
  >;
const mockedWriteAccess = testEventForwarderWriteAccess as jest.MockedFunction<
  typeof testEventForwarderWriteAccess
>;
const mockedEnsureBigQueryTables =
  ensureEventForwarderBigQueryTables as jest.MockedFunction<
    typeof ensureEventForwarderBigQueryTables
  >;
const mockedReconcileUserIdTypes =
  reconcileEventForwarderDatasourceUserIdTypesAndExposureQueries as jest.MockedFunction<
    typeof reconcileEventForwarderDatasourceUserIdTypesAndExposureQueries
  >;
const mockedEnsureFeatureUsage =
  ensureEventForwarderFeatureUsageQuery as jest.MockedFunction<
    typeof ensureEventForwarderFeatureUsageQuery
  >;
const mockedEnsureFactTable =
  ensureEventForwarderEventsFactTable as jest.MockedFunction<
    typeof ensureEventForwarderEventsFactTable
  >;

function datasource(): DataSourceInterface {
  return {
    id: "ds_1",
    organization: "org1",
    name: "Production Analytics",
    type: "bigquery",
    description: "",
    params: {
      defaultProject: "my-project",
      defaultDataset: "analytics_123",
    } as DataSourceInterface["params"],
    settings: {},
    projects: [],
    dateCreated: new Date(),
    dateUpdated: new Date(),
  };
}

const baseConfig = {
  id: "efc_1",
  organization: "org1",
  datasourceId: "ds_1",
  projects: [],
  topic: "topic_1",
  schemaId: 0,
  sinkType: "bigquery" as const,
  config: "encrypted",
  status: "pending" as const,
  connectorName: "connector_1",
  connectorId: "",
  lastProvisioningError: "",
};

describe("provisionEventForwarderThroughLicenseServer", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockedGetDataSourceById.mockResolvedValue(datasource());
    mockedDecrypt.mockReturnValue({
      dataset: "analytics_123",
      tablePrefix: "gb",
      serviceAccountKey: "{}",
    });
    mockedGetBigQueryProjectId.mockReturnValue("my-project");
    mockedResolveBigQueryTablePrefix.mockResolvedValue("gb");
    mockedWriteAccess.mockResolvedValue({
      results: {
        sinkWrite: { result: "success" },
      },
    } as never);
    mockedEnsureBigQueryTables.mockResolvedValue(undefined);
    mockedProvisionRemote.mockResolvedValue({
      schemaId: 12,
      connectorName: "connector_1",
      connectorId: "connector-id-1",
    });
    mockedReconcileUserIdTypes.mockResolvedValue(undefined);
    mockedEnsureFeatureUsage.mockResolvedValue(["fuq_1"]);
    mockedEnsureFactTable.mockResolvedValue("ds_1_events");
  });

  it("creates managed datasource resources without storing resource ids on the event forwarder config", async () => {
    const update = jest.fn(async (existing, updates) => ({
      ...existing,
      ...updates,
    }));
    const context = {
      org: {
        id: "org1",
        settings: {
          attributeSchema: [
            { property: "user_id", datatype: "string", hashAttribute: true },
          ],
        },
      },
      models: {
        eventForwarderConfigs: {
          update,
        },
      },
    };
    const config = {
      id: "efc_1",
      organization: "org1",
      datasourceId: "ds_1",
      projects: [],
      topic: "topic_1",
      schemaId: 0,
      sinkType: "bigquery" as const,
      config: "encrypted",
      status: "pending" as const,
      connectorName: "",
      connectorId: "",
      lastProvisioningError: "",
    };

    await provisionEventForwarderThroughLicenseServer(
      context as never,
      config,
      { defaultProject: "my-project" } as BigQueryConnectionParams,
    );

    // Exact match: warehouse credentials and attributeSchema must not be sent.
    expect(mockedProvisionRemote).toHaveBeenCalledWith({
      organizationId: "org1",
      datasourceId: "ds_1",
      topic: "topic_1",
      sinkType: "bigquery",
      connectorName: undefined,
      connectorId: undefined,
    });
    expect(update).toHaveBeenCalledTimes(1);
    expect(update).toHaveBeenCalledWith(config, {
      schemaId: 12,
      status: "pending",
      connectorName: "connector_1",
      connectorId: "connector-id-1",
      lastProvisioningError: "",
    });
    expect(mockedReconcileUserIdTypes).toHaveBeenCalled();
    expect(mockedEnsureFeatureUsage).toHaveBeenCalled();
    expect(mockedEnsureFactTable).toHaveBeenCalled();
  });

  it("sends no Snowflake credentials when provisioning", async () => {
    const context = {
      org: { id: "org1", settings: {} },
      models: {
        eventForwarderConfigs: {
          update: jest.fn(async (existing, updates) => ({
            ...existing,
            ...updates,
          })),
        },
      },
    };
    mockedDecrypt.mockReturnValue({ privateKey: "secret" } as never);

    await provisionEventForwarderThroughLicenseServer(
      context as never,
      { ...baseConfig, sinkType: "snowflake" },
      {} as never,
    );

    expect(mockedProvisionRemote).toHaveBeenCalledWith({
      organizationId: "org1",
      datasourceId: "ds_1",
      topic: "topic_1",
      sinkType: "snowflake",
      connectorName: "connector_1",
      connectorId: undefined,
    });
  });
});

describe("updateEventForwarderCredentialsThroughLicenseServer", () => {
  it.each(["bigquery", "snowflake"] as const)(
    "sends no %s credentials",
    async (sinkType) => {
      jest.clearAllMocks();
      const context = {
        org: { id: "org1" },
        models: { eventForwarderConfigs: { update: jest.fn() } },
      };

      await updateEventForwarderCredentialsThroughLicenseServer(
        context as never,
        { ...baseConfig, sinkType },
      );

      expect(mockedDecrypt).not.toHaveBeenCalled();
      expect(mockedUpdateCredentialsRemote).toHaveBeenCalledWith({
        organizationId: "org1",
        datasourceId: "ds_1",
        connectorName: "connector_1",
        sinkType,
      });
    },
  );
});
