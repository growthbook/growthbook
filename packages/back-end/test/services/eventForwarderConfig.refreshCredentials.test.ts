import { AES } from "crypto-js";
import { BigQueryConnectionParams } from "shared/types/integrations/bigquery";
import { BigQueryEventForwarderStoredConfig } from "shared/types/event-forwarder";
import { EventForwarderConfigInterface } from "shared/validators";
import {
  decryptEventForwarderConfigModel,
  refreshEventForwarderConfigCredentials,
} from "back-end/src/services/eventForwarder/config";
import { ENCRYPTION_KEY } from "back-end/src/util/secrets";
import { ReqContext } from "back-end/types/request";

const keyJson = (privateKey: string) =>
  JSON.stringify({
    project_id: "p",
    client_email: "sa@p.iam.gserviceaccount.com",
    private_key_id: `${privateKey}-id`,
    private_key: privateKey,
  });

async function refresh(params: Partial<BigQueryConnectionParams>) {
  const existing = {
    datasourceId: "ds_1",
    sinkType: "bigquery",
    status: "ready",
    config: AES.encrypt(
      JSON.stringify({
        projectId: "p",
        dataset: "d",
        tablePrefix: "gb",
        serviceAccountKey: keyJson("old"),
        serviceAccountKeyEndpoint: "",
      }),
      ENCRYPTION_KEY,
    ).toString(),
  } as EventForwarderConfigInterface;
  const context = {
    models: {
      eventForwarderConfigs: {
        getByDatasourceId: async () => existing,
        update: async (
          model: EventForwarderConfigInterface,
          changes: Partial<EventForwarderConfigInterface>,
        ) => ({ ...model, ...changes }),
      },
    },
  } as unknown as ReqContext;

  const updated = await refreshEventForwarderConfigCredentials(
    context,
    { id: "ds_1", organization: "org_1", projects: [], type: "bigquery" },
    params as BigQueryConnectionParams,
  );
  if (!updated) throw new Error("Expected a config");
  return decryptEventForwarderConfigModel<BigQueryEventForwarderStoredConfig>(
    updated,
  );
}

describe("refreshEventForwarderConfigCredentials (BigQuery)", () => {
  const params = {
    projectId: "p",
    clientEmail: "sa@p.iam.gserviceaccount.com",
  };

  it("replaces the stored key with a newly uploaded one", async () => {
    const config = await refresh({
      ...params,
      privateKey: "new",
      serviceAccountJson: keyJson("new"),
    });
    expect(config.serviceAccountKey).toBe(keyJson("new"));
    expect(config).toMatchObject({
      projectId: "p",
      dataset: "d",
      tablePrefix: "gb",
    });
  });

  it("ignores uploaded JSON that a REST key update left behind", async () => {
    const config = await refresh({
      ...params,
      privateKey: "new",
      serviceAccountJson: keyJson("old"),
    });
    expect(JSON.parse(config.serviceAccountKey ?? "").private_key).toBe("new");
  });

  it("keeps the stored key when the data source has none", async () => {
    const config = await refresh({ authType: "auto" });
    expect(config.serviceAccountKey).toBe(keyJson("old"));
  });
});
