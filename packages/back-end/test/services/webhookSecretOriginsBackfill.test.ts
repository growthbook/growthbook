import { backfillWebhookSecretOrigins } from "back-end/src/services/webhookSecretOriginsBackfill";
import { getCollection } from "back-end/src/util/mongo.util";
import { connectTestMongo, disconnectTestMongo } from "../test-helpers";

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
  const secret = (id: string, allowedOrigins?: string[]) => ({
    id,
    organization,
    key: id.toUpperCase(),
    value: "v",
    ...(allowedOrigins ? { allowedOrigins } : {}),
  });
  await getCollection("webhooksecrets").insertMany([
    secret("in_url"),
    secret("in_header", []),
    secret("unused"),
    secret("listed", ["https://kept.example"]),
  ]);
  await getCollection("eventwebhooks").insertOne({
    organizationId: organization,
    url: "https://events.example/hook?t={{IN_URL}}",
    headers: { Authorization: "Bearer {{ LISTED }}" },
  });
  await getCollection("webhooks").insertOne({
    organization,
    endpoint: "https://sdk.example/hook",
    headers: JSON.stringify({ "X-Token": "{{IN_HEADER}}" }),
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
      unused: [],
      listed: ["https://kept.example"],
    });
  });

  it("doesn't widen a secret from a webhook added after it ran", async () => {
    await setup();
    await backfillWebhookSecretOrigins();
    await getCollection("eventwebhooks").insertOne({
      organizationId: organization,
      url: "https://later.example/hook?t={{UNUSED}}",
    });
    await backfillWebhookSecretOrigins();
    expect((await originsById()).unused).toEqual([]);
  });
});
