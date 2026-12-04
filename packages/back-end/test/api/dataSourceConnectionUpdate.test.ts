import { PermissionError } from "shared/util";
import { DataSourceInterface, DataSourceParams } from "shared/types/datasource";
import { updateDataSource } from "back-end/src/api/data-sources/manageDataSource";
import { runApiHandler } from "back-end/src/util/handler";
import {
  decryptDataSourceParams,
  encryptParams,
} from "back-end/src/services/datasource";
import {
  getDataSourceById,
  updateDataSource as saveDataSource,
} from "back-end/src/models/DataSourceModel";

jest.mock("back-end/src/models/DataSourceModel", () => ({
  getDataSourceById: jest.fn(),
  updateDataSource: jest.fn(),
  toDataSourceApiInterface: (ds: { id: string }) => ({ id: ds.id }),
}));
jest.mock("back-end/src/services/confirmations", () => ({
  ...jest.requireActual("back-end/src/services/confirmations"),
  holdAtRoute: jest.fn(),
}));
jest.mock("back-end/src/services/eventForwarder/datasourceLifecycle", () => ({
  syncEventForwarderAfterDatasourceUpdate: jest.fn(),
}));
jest.mock("back-end/src/services/eventForwarder/config", () => ({
  ...jest.requireActual("back-end/src/services/eventForwarder/config"),
  assertEventForwarderKeyStaysWithDestination: jest.fn(),
}));

const testConnection = jest.fn();
jest.mock("back-end/src/services/datasource", () => ({
  ...jest.requireActual("back-end/src/services/datasource"),
  getSourceIntegrationObject: (
    _context: unknown,
    datasource: DataSourceInterface,
  ) => {
    // Stands in for the stored, decrypted params
    return { datasource, params: { ...storedParams }, testConnection };
  },
}));

const storedParams = {
  host: "db.example.com",
  port: 5432,
  database: "analytics",
  user: "growthbook",
  password: "old password",
  defaultSchema: "public",
  caCert: "stored ca",
};

const datasource = {
  id: "ds_1",
  organization: "org_1",
  type: "postgres",
  params: encryptParams(storedParams as DataSourceParams),
  settings: {},
  projects: [],
} as unknown as DataSourceInterface;

const savedParams = () =>
  decryptDataSourceParams(jest.mocked(saveDataSource).mock.calls[0][2].params!);

function update(
  body: Record<string, unknown>,
  { canUpdateParams = true } = {},
) {
  const context = {
    org: { id: "org_1", settings: {} },
    permissions: {
      canUpdateDataSourceParams: () => canUpdateParams,
      canUpdateDataSourceSettings: () => true,
      canUpdateExposureQuery: () => true,
      throwPermissionError: () => {
        throw new PermissionError("You do not have access");
      },
    },
  };
  return runApiHandler(
    { params: { id: "ds_1" }, query: {}, body, context } as never,
    updateDataSource.schemas,
    updateDataSource.rawHandler,
  );
}

const connection = {
  type: "postgres",
  host: "db.example.com",
  port: 5432,
  database: "analytics",
  user: "growthbook",
};

describe("updating a data source connection over the REST API", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    jest.mocked(getDataSourceById).mockResolvedValue(datasource);
  });

  it("tests and saves a rotated password", async () => {
    const res = await update({
      connection: { ...connection, password: "new password" },
    });

    expect(res.status).toBe(200);
    expect(testConnection).toHaveBeenCalledTimes(1);
    expect(savedParams()).toEqual({
      ...storedParams,
      password: "new password",
    });
  });

  it("keeps a blank secret and removes fields sent as null", async () => {
    const res = await update({
      connection: {
        ...connection,
        password: "",
        caCert: null,
        defaultSchema: null,
      },
    });

    expect(res.status).toBe(200);
    const { caCert: _ca, defaultSchema: _schema, ...kept } = storedParams;
    expect(savedParams()).toEqual(kept);
  });

  it("refuses a different connection type", async () => {
    const res = await update({
      connection: { ...connection, type: "mysql", password: "" },
    });

    expect(res.status).toBe(400);
    expect(testConnection).not.toHaveBeenCalled();
    expect(saveDataSource).not.toHaveBeenCalled();
  });

  it("needs permission to change connection params", async () => {
    const res = await update(
      { connection: { ...connection, password: "new password" } },
      { canUpdateParams: false },
    );

    expect(res.status).toBe(403);
    expect(testConnection).not.toHaveBeenCalled();
    expect(saveDataSource).not.toHaveBeenCalled();
  });

  it("skips an unchanged connection, even without params permission", async () => {
    const res = await update(
      { name: "Renamed", connection: { ...connection, password: "" } },
      { canUpdateParams: false },
    );

    expect(res.status).toBe(200);
    expect(testConnection).not.toHaveBeenCalled();
    expect(jest.mocked(saveDataSource).mock.calls[0][2]).not.toHaveProperty(
      "params",
    );
  });

  it("needs params permission to send a secret, even an unchanged one", async () => {
    const guess = { connection: { ...connection, password: "old password" } };

    expect((await update(guess, { canUpdateParams: false })).status).toBe(403);
    expect((await update(guess)).status).toBe(200);
    expect(testConnection).not.toHaveBeenCalled();
  });

  it("lets the next query re-check a failed server cert on an unchanged re-save", async () => {
    jest
      .mocked(getDataSourceById)
      .mockResolvedValue({ ...datasource, verifyServerCert: false });

    const res = await update(
      { connection: { ...connection, password: "" } },
      { canUpdateParams: false },
    );

    expect(res.status).toBe(200);
    expect(testConnection).not.toHaveBeenCalled();
    expect(jest.mocked(saveDataSource).mock.calls[0][2]).toMatchObject({
      verifyServerCert: null,
    });
  });

  it("leaves the connection alone when none is sent", async () => {
    const res = await update({ name: "Renamed" });

    expect(res.status).toBe(200);
    expect(testConnection).not.toHaveBeenCalled();
    expect(jest.mocked(saveDataSource).mock.calls[0][2]).not.toHaveProperty(
      "params",
    );
  });
});
