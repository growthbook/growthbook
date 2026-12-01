import {
  referencedWebhookSecrets,
  WebhookSecretInterface,
} from "shared/validators";
import { touchDefinitionsVersion } from "back-end/src/models/DefinitionsVersionModel";
import { logger } from "back-end/src/util/logger";
import { getCollection } from "back-end/src/util/mongo.util";
import { renderedWebhookOrigin } from "back-end/src/util/secrets";

// Before origins were required, a secret without them went to any origin.
const NO_ORIGINS = {
  $or: [
    { allowedOrigins: { $exists: false } },
    { allowedOrigins: { $size: 0 } },
  ],
};

// Marks an org done, so a webhook added later can't widen an empty list.
const DONE_FIELD = "webhookSecretOriginsBackfilledAt";

// The header names and values sending fills in, as it parses them first.
function headerStrings(headers: unknown): string[] {
  try {
    const parsed = typeof headers === "string" ? JSON.parse(headers) : headers;
    return Object.entries(parsed ?? {}).flatMap(([k, v]) => [k, String(v)]);
  } catch {
    return [];
  }
}

// The origins sending would use for the webhooks referencing each secret.
async function getOriginsBySecret(
  organization: string,
  values: Record<string, string>,
): Promise<Map<string, Set<string>>> {
  const [eventWebhooks, sdkWebhooks] = await Promise.all([
    getCollection<{ url?: string; headers?: unknown }>("eventwebhooks")
      .find(
        { organizationId: organization },
        { projection: { url: 1, headers: 1 } },
      )
      .toArray(),
    getCollection<{ endpoint?: string; headers?: unknown }>("webhooks")
      .find({ organization }, { projection: { endpoint: 1, headers: 1 } })
      .toArray(),
  ]);
  const webhooks = [
    ...eventWebhooks.map((w) => ({ url: w.url, headers: w.headers })),
    ...sdkWebhooks.map((w) => ({ url: w.endpoint, headers: w.headers })),
  ];
  const placeholders = Object.fromEntries(
    Object.keys(values).map((key) => [key, "x"]),
  );
  const origins = new Map<string, Set<string>>();
  for (const { url, headers } of webhooks) {
    if (!url) continue;
    const origin = renderedWebhookOrigin(url, values);
    // A secret in the host would be published as part of the origin
    if (!origin || origin !== renderedWebhookOrigin(url, placeholders)) {
      continue;
    }
    const strings = [url, ...headerStrings(headers)];
    for (const key of strings.flatMap((s) => referencedWebhookSecrets(s))) {
      origins.set(key, (origins.get(key) ?? new Set()).add(origin));
    }
  }
  return origins;
}

async function backfillOrganization(organization: string): Promise<void> {
  const org = await getCollection("organizations").findOne(
    { id: organization },
    { projection: { [DONE_FIELD]: 1 } },
  );
  if (!org || org[DONE_FIELD]) return;
  const secrets = await getCollection<WebhookSecretInterface>("webhooksecrets")
    .find({ organization })
    .toArray();
  const origins = await getOriginsBySecret(
    organization,
    Object.fromEntries(secrets.map((s) => [s.key, s.value])),
  );
  const updates = secrets
    .filter((s) => !s.allowedOrigins?.length)
    .map((s) => ({
      id: s.id,
      key: s.key,
      allowedOrigins: [...(origins.get(s.key) ?? [])].sort(),
    }));
  if (updates.length) {
    logger.info(
      {
        organization,
        secrets: updates.map(({ key, allowedOrigins }) => ({
          key,
          allowedOrigins,
        })),
      },
      "Gave webhook secrets the origins of the webhooks using them; any left empty are no longer sent",
    );
    await getCollection("webhooksecrets").bulkWrite(
      updates.map(({ id, allowedOrigins }) => ({
        updateOne: {
          // Skipped if the secret got its own origins since it was read.
          filter: { organization, id, ...NO_ORIGINS },
          update: { $set: { allowedOrigins, dateUpdated: new Date() } },
        },
      })),
    );
    await touchDefinitionsVersion(organization);
  }
  // Marked only once written, so a failed run is retried on the next start
  await getCollection("organizations").updateOne(
    { id: organization },
    { $set: { [DONE_FIELD]: new Date() } },
  );
}

// Gives secrets without origins those of the webhooks already using them.
export async function backfillWebhookSecretOrigins(): Promise<void> {
  const pending: string[] = await getCollection("webhooksecrets").distinct(
    "organization",
    NO_ORIGINS,
  );
  for (const organization of pending) {
    // A failed org keeps its empty secrets unsent; the rest carry on
    try {
      await backfillOrganization(organization);
    } catch (e) {
      logger.error(
        { err: e, organization },
        "Failed to backfill webhook secret origins for an organization",
      );
    }
  }
}
