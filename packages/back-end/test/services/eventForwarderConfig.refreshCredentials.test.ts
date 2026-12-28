import { AES } from "crypto-js";
import { BigQueryConnectionParams } from "shared/types/integrations/bigquery";
import { BigQueryEventForwarderStoredConfig } from "shared/types/event-forwarder";
import { EventForwarderConfigInterface } from "shared/validators";
import {
  buildNormalizedEventForwarderSinkPayloadForTest,
  getDraftWithDatasourceBigQueryKey,
} from "back-end/src/services/eventForwarder/config";
import { ENCRYPTION_KEY } from "back-end/src/util/secrets";

const keyJson = (privateKey: string) =>
  JSON.stringify({
    project_id: "p",
    client_email: "sa@p.iam.gserviceaccount.com",
    private_key_id: `${privateKey}-id`,
    private_key: privateKey,
  });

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
      serviceAccountKeyEndpoint: "https://old.example.com",
    }),
    ENCRYPTION_KEY,
  ).toString(),
} as EventForwarderConfigInterface;

function storedConfigFor(serviceAccountJson: string) {
  const params = {
    projectId: "p",
    clientEmail: "sa@p.iam.gserviceaccount.com",
    privateKey: "new",
    apiEndpoint: "https://new.example.com",
    serviceAccountJson,
  } as BigQueryConnectionParams;
  const draft = getDraftWithDatasourceBigQueryKey(existing, params);
  if (!draft) throw new Error("Expected a draft");
  return buildNormalizedEventForwarderSinkPayloadForTest(
    draft,
    params,
    existing,
  ) as BigQueryEventForwarderStoredConfig;
}

describe("getDraftWithDatasourceBigQueryKey", () => {
  it("replaces the stored key with a newly uploaded one", () => {
    expect(storedConfigFor(keyJson("new"))).toMatchObject({
      projectId: "p",
      dataset: "d",
      tablePrefix: "gb",
      serviceAccountKey: keyJson("new"),
      serviceAccountKeyEndpoint: "https://new.example.com",
    });
  });

  it("ignores uploaded JSON that a REST key update left behind", () => {
    const { serviceAccountKey } = storedConfigFor(keyJson("old"));
    expect(JSON.parse(serviceAccountKey ?? "").private_key).toBe("new");
  });

  it("returns nothing when the data source has no key", () => {
    expect(
      getDraftWithDatasourceBigQueryKey(existing, {
        authType: "auto",
      } as BigQueryConnectionParams),
    ).toBeNull();
  });
});
