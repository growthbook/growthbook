import { DataSourceInterface } from "shared/types/datasource";
import { PostgresConnectionParams } from "shared/types/integrations/postgres";
import {
  encryptParams,
  getServerCertCheck,
  mergeParams,
} from "back-end/src/services/datasource";
import { recordServerCertVerification } from "back-end/src/models/DataSourceModel";
import { SourceIntegrationInterface } from "back-end/src/types/Integration";

jest.mock("back-end/src/models/DataSourceModel", () => ({
  recordServerCertVerification: jest.fn().mockResolvedValue(undefined),
}));

const params: PostgresConnectionParams = {
  user: "u",
  host: "db",
  database: "d",
  password: "p",
  port: 5432,
  ssl: "true",
  defaultSchema: "",
  caCert: "CA",
};

function datasource(
  verifyServerCert?: boolean | null,
): DataSourceInterface & { type: "postgres" } {
  return {
    id: "ds_1",
    name: "",
    description: "",
    organization: "org_1",
    type: "postgres",
    params: encryptParams(params),
    settings: {},
    projects: [],
    dateCreated: null,
    dateUpdated: null,
    verifyServerCert,
  };
}

describe("getServerCertCheck", () => {
  beforeEach(() => jest.clearAllMocks());

  it("is strict once verified", () => {
    expect(getServerCertCheck(datasource(true))).toEqual({ lenient: false });
  });

  it("is lenient and records nothing for a known failure", () => {
    expect(getServerCertCheck(datasource(false))).toEqual({ lenient: true });
  });

  it.each([undefined, null])(
    "is lenient and records the result when unset (%s)",
    (flag) => {
      const ds = datasource(flag);
      const check = getServerCertCheck(ds);
      expect(check.lenient).toBe(true);

      check.onChecked?.(true, null);
      expect(recordServerCertVerification).toHaveBeenLastCalledWith(ds, true);
      check.onChecked?.(false, "UNABLE_TO_VERIFY_LEAF_SIGNATURE");
      expect(recordServerCertVerification).toHaveBeenLastCalledWith(ds, false);
    },
  );

  it("does not throw when recording fails", async () => {
    jest
      .mocked(recordServerCertVerification)
      .mockRejectedValueOnce(new Error("mongo down"));
    getServerCertCheck(datasource()).onChecked?.(true, null);
    await new Promise(process.nextTick);
  });
});

describe("mergeParams", () => {
  function integration(verifyServerCert?: boolean) {
    const ds = datasource(verifyServerCert);
    return {
      stored: ds,
      integration: {
        datasource: ds,
        params,
      } as SourceIntegrationInterface<"postgres">,
    };
  }

  it("tests a replaced CA strictly", () => {
    const { integration: i } = integration(false);
    mergeParams(i, { caCert: "NEW" });
    expect(i.datasource.verifyServerCert).toBe(true);
  });

  it("leaves the stored data source untouched and unrecordable", () => {
    const { integration: i, stored } = integration();
    const storedParams = stored.params;
    mergeParams(i, { database: "other" });

    expect(stored.verifyServerCert).toBeUndefined();
    expect(stored.params).toBe(storedParams);
    // Recording matches on the stored ciphertext, so a draft never lands
    expect(i.datasource.params).not.toBe(storedParams);
  });
});
