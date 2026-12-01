import { backfillWebhookSecretOrigins } from "back-end/src/services/webhookSecretOriginsBackfill";
import { touchDefinitionsVersion } from "back-end/src/models/DefinitionsVersionModel";
import { getCollection } from "back-end/src/util/mongo.util";
import { connectTestMongo, disconnectTestMongo } from "../test-helpers";

jest.mock("back-end/src/models/DefinitionsVersionModel", () => ({
  touchDefinitionsVersion: jest.fn(),
}));

beforeAll(connectTestMongo, 30000);
afterAll(disconnectTestMongo);

const COLLECTIONS = [
  "organizations",
  "webhooksecrets",
  "eventwebhooks",
  "webhooks",
  "definitionsversions",
];
beforeEach(async () => {
  for (const name of COLLECTIONS) await getCollection(name).deleteMany({});
});

const organization = "org";

async function setup() {
  await getCollection("organizations").insertOne({ id: organization });
  const secret = (id: string, allowedOrigins?: string[], key = id) => ({
    id,
    organization,
    key,
    value: "v",
    ...(allowedOrigins ? { allowedOrigins } : {}),
  });
  await getCollection("webhooksecrets").insertMany([
    secret("in_url"),
    secret("in_header", [], "IN\\HEADER"),
    secret("in_host"),
    secret("unused"),
    secret("listed", ["https://kept.example"]),
  ]);
  await getCollection("eventwebhooks").insertMany([
    {
      organizationId: organization,
      url: "https://events.example/hook?t={{in_url}}",
      headers: { Authorization: "Bearer {{ listed }}" },
    },
    { organizationId: organization, url: "https://{{in_host}}.example/hook" },
  ]);
  await getCollection("webhooks").insertOne({
    organization,
    endpoint: "https://sdk.example/hook",
    headers: JSON.stringify({ "X-Token": "{{IN\\HEADER}}" }),
  });
}

const originsById = async () =>
  Object.fromEntries(
    (
      await getCollection<{ id: string; allowedOrigins?: string[] }>(
        "webhooksecrets",
      )
        .find({ organization })
        .toArray()
    ).map((s) => [s.id, s.allowedOrigins]),
  );

describe("backfillWebhookSecretOrigins", () => {
  it("gives secrets without origins those of the webhooks using them", async () => {
    await setup();
    await backfillWebhookSecretOrigins();
    expect(await originsById()).toEqual({
      in_url: ["https://events.example"],
      in_header: ["https://sdk.example"],
      in_host: [],
      unused: [],
      listed: ["https://kept.example"],
    });
  });

  it("doesn't widen a secret from a webhook added after it ran", async () => {
    await setup();
    await backfillWebhookSecretOrigins();
    await getCollection("eventwebhooks").insertOne({
      organizationId: organization,
      url: "https://later.example/hook?t={{unused}}",
    });
    await backfillWebhookSecretOrigins();
    expect((await originsById()).unused).toEqual([]);
  });

  it("retries an organization whose run failed", async () => {
    await setup();
    jest
      .mocked(touchDefinitionsVersion)
      .mockRejectedValueOnce(new Error("boom"));
    const done = async () =>
      !!(await getCollection("organizations").findOne({ id: organization }))
        ?.webhookSecretOriginsBackfilledAt;
    await backfillWebhookSecretOrigins();
    expect(await done()).toBe(false);
    await backfillWebhookSecretOrigins();
    expect(await done()).toBe(true);
  });
});
