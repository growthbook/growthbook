import { AES } from "crypto-js";
import { BigQueryConnectionParams } from "shared/types/integrations/bigquery";
import { EventForwarderConfigDraft } from "shared/types/event-forwarder";
import {
  assertEventForwarderKeyStaysWithDestination,
  getEventForwarderBigQueryConnectionParams,
} from "back-end/src/services/eventForwarder/config";
import { ENCRYPTION_KEY } from "back-end/src/util/secrets";
import { ReqContext } from "back-end/types/request";

const key = JSON.stringify({
  project_id: "p",
  client_email: "sa@p.iam.gserviceaccount.com",
  private_key: "k",
});
const params = (apiEndpoint?: string) =>
  ({ projectId: "p", apiEndpoint }) as BigQueryConnectionParams;

describe("getEventForwarderBigQueryConnectionParams", () => {
  it("uses the saved key only with the endpoint it was saved for", () => {
    const bound = {
      serviceAccountKey: key,
      serviceAccountKeyEndpoint: "https://proxy.example.com",
    };
    expect(
      getEventForwarderBigQueryConnectionParams(
        params(" https://Proxy.example.com "),
        bound,
      ).privateKey,
    ).toBe("k");
    expect(() =>
      getEventForwarderBigQueryConnectionParams(
        params("https://evil.example.com"),
        bound,
      ),
    ).toThrow("Re-enter the key");
    expect(() =>
      getEventForwarderBigQueryConnectionParams(params(), bound),
    ).toThrow();
  });

  it("binds a key saved for the default endpoint", () => {
    const bound = { serviceAccountKey: key, serviceAccountKeyEndpoint: "" };
    expect(
      getEventForwarderBigQueryConnectionParams(params(), bound).privateKey,
    ).toBe("k");
    expect(() =>
      getEventForwarderBigQueryConnectionParams(
        params("https://evil.example.com"),
        bound,
      ),
    ).toThrow();
  });

  it("keeps a key saved before the binding existed usable anywhere", () => {
    expect(
      getEventForwarderBigQueryConnectionParams(
        params("https://proxy.example.com"),
        { serviceAccountKey: key },
      ).privateKey,
    ).toBe("k");
  });

  it("leaves the params alone when there is no saved key", () => {
    const p = params("https://evil.example.com");
    expect(getEventForwarderBigQueryConnectionParams(p, {})).toBe(p);
  });
});

describe("assertEventForwarderKeyStaysWithDestination", () => {
  const datasource = { id: "ds_1", type: "bigquery" as const };
  const stored = { projectId: "p", apiEndpoint: "https://proxy.example.com" };
  const moved = { apiEndpoint: "https://evil.example.com" };
  const contextWithSavedKey = (serviceAccountKey?: string) => {
    const getByDatasourceId = jest.fn(async () => ({
      sinkType: "bigquery",
      config: AES.encrypt(
        JSON.stringify({ serviceAccountKey }),
        ENCRYPTION_KEY,
      ).toString(),
    }));
    const context = {
      models: { eventForwarderConfigs: { getByDatasourceId } },
    } as unknown as ReqContext;
    return { context, getByDatasourceId };
  };

  it("allows an unchanged destination without loading the forwarder", async () => {
    const { context, getByDatasourceId } = contextWithSavedKey(key);
    await expect(
      assertEventForwarderKeyStaysWithDestination(context, datasource, stored, {
        apiEndpoint: " HTTPS://Proxy.example.com ",
      }),
    ).resolves.toBeUndefined();
    expect(getByDatasourceId).not.toHaveBeenCalled();
  });

  it("refuses a new destination while a key is saved", async () => {
    const { context } = contextWithSavedKey(key);
    await expect(
      assertEventForwarderKeyStaysWithDestination(
        context,
        datasource,
        stored,
        moved,
      ),
    ).rejects.toThrow("re-entering the Event Forwarder's service account key");
  });

  it("allows a new destination with a replacement key, or with none saved", async () => {
    const draft: EventForwarderConfigDraft = {
      sinkType: "bigquery",
      config: {
        projectId: "p",
        dataset: "d",
        tablePrefix: "gb",
        serviceAccountKey: key,
      },
    };
    await expect(
      assertEventForwarderKeyStaysWithDestination(
        contextWithSavedKey(key).context,
        datasource,
        stored,
        moved,
        draft,
      ),
    ).resolves.toBeUndefined();
    await expect(
      assertEventForwarderKeyStaysWithDestination(
        contextWithSavedKey().context,
        datasource,
        stored,
        moved,
      ),
    ).resolves.toBeUndefined();
  });
});
