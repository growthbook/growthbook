import { AES } from "crypto-js";
import mongoose from "mongoose";
import type { Request } from "express";
import type { OrganizationInterface } from "shared/types/organization";
import { BigQueryConnectionParams } from "shared/types/integrations/bigquery";
import { BigQueryEventForwarderStoredConfig } from "shared/types/event-forwarder";
import { ReqContextClass } from "back-end/src/services/context";
import { getDataSourceById } from "back-end/src/models/DataSourceModel";
import { encryptParams } from "back-end/src/services/datasource";
import { updateDataSourceWithChecks } from "back-end/src/services/datasourceChanges";
import { decryptEventForwarderConfigModel } from "back-end/src/services/eventForwarder/config";
import { ENCRYPTION_KEY } from "back-end/src/util/secrets";
import { setupApp } from "../api/api.setup";

const mockKeysWithoutWriteAccess = new Set<string>();

// Jest maps several drivers to this one stub, so extend it instead of replacing it
jest.mock("@google-cloud/bigquery", () => {
  const stub = jest.requireActual("@google-cloud/bigquery");
  stub.BigQuery = class {
    constructor(private options: { credentials: { private_key: string } }) {}
    async createQueryJob({ query }: { query: string }) {
      if (
        /create\s/i.test(query) &&
        mockKeysWithoutWriteAccess.has(this.options.credentials.private_key)
      ) {
        throw new Error("Access Denied");
      }
      return [
        { getQueryResults: async () => [[]], getMetadata: async () => [{}] },
      ];
    }
  };
  return stub;
});
jest.mock("node-fetch", () => ({
  ...jest.requireActual("node-fetch"),
  __esModule: true,
  default: async () => ({ ok: true, json: async () => ({ ok: true }) }),
}));

const ORG_ID = "org_refresh_credentials";

describe("saving a BigQuery data source with an Event Forwarder", () => {
  setupApp();
  let context: ReqContextClass;

  beforeEach(async () => {
    mockKeysWithoutWriteAccess.clear();
    context = new ReqContextClass({
      org: {
        id: ORG_ID,
        members: [],
        settings: {},
      } as unknown as OrganizationInterface,
      auditUser: { type: "api_key", apiKey: "key_test" },
      role: "admin",
      req: { query: {}, headers: {}, body: {} } as unknown as Request,
    });
    context.hasPremiumFeature = () => true;

    const dates = { dateCreated: new Date(), dateUpdated: new Date() };
    await mongoose.connection.collection("datasources").insertOne({
      id: "ds_1",
      organization: ORG_ID,
      name: "BigQuery",
      type: "bigquery",
      projects: [],
      settings: {},
      params: encryptParams({
        authType: "json",
        projectId: "p",
        clientEmail: "sa@p.iam.gserviceaccount.com",
        privateKey: "query-only",
        serviceAccountJson: JSON.stringify({ private_key: "query-only" }),
      } as BigQueryConnectionParams),
      ...dates,
    });
    await mongoose.connection.collection("eventForwarderConfigs").insertOne({
      id: "efc_1",
      organization: ORG_ID,
      datasourceId: "ds_1",
      projects: [],
      topic: "event_forwarder_bigquery",
      schemaId: 0,
      sinkType: "bigquery",
      status: "ready",
      connectorName: "ds_1",
      connectorId: "ds_1",
      lastProvisioningError: "",
      config: AES.encrypt(
        JSON.stringify({
          projectId: "p",
          dataset: "d",
          tablePrefix: "gb",
          serviceAccountKey: JSON.stringify({ private_key: "old" }),
          serviceAccountKeyEndpoint: "",
        }),
        ENCRYPTION_KEY,
      ).toString(),
      ...dates,
    });
  });

  async function save(params: Partial<BigQueryConnectionParams>) {
    const datasource = await getDataSourceById(context, "ds_1");
    if (!datasource) throw new Error("Expected a data source");
    const { eventForwarderWarning } = await updateDataSourceWithChecks(
      context,
      datasource,
      { params },
    );
    const forwarder =
      await context.models.eventForwarderConfigs.getByDatasourceId("ds_1");
    if (!forwarder) throw new Error("Expected an Event Forwarder");
    const { serviceAccountKey } =
      decryptEventForwarderConfigModel<BigQueryEventForwarderStoredConfig>(
        forwarder,
      );
    return {
      warning: eventForwarderWarning,
      privateKey: JSON.parse(serviceAccountKey ?? "").private_key,
    };
  }

  it("moves the forwarder to a newly submitted key", async () => {
    expect(await save({ privateKey: "new" })).toEqual({
      warning: undefined,
      privateKey: "new",
    });
  });

  it("keeps the forwarder's key when the new one can't write", async () => {
    mockKeysWithoutWriteAccess.add("new");
    expect(await save({ privateKey: "new" })).toEqual({
      warning: expect.stringContaining("Access Denied"),
      privateKey: "old",
    });
  });

  it("keeps the forwarder's own key when no key is submitted", async () => {
    expect(await save({ privateKey: "", defaultDataset: "other" })).toEqual({
      warning: undefined,
      privateKey: "old",
    });
  });
});
