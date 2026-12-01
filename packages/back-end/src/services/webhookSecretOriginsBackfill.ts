import { referencedWebhookSecrets } from "shared/validators";
import { touchDefinitionsVersion } from "back-end/src/models/DefinitionsVersionModel";
import { logger } from "back-end/src/util/logger";
import { getCollection } from "back-end/src/util/mongo.util";
import { renderedWebhookOrigin } from "back-end/src/util/secrets";

type Secret = {
  id: string;
  organization: string;
  key: string;
  value: string;
  allowedOrigins?: string[];
};

// Before origins were required, a secret without them went to any origin.
const NO_ORIGINS = {
  $or: [
    { allowedOrigins: { $exists: false } },
    { allowedOrigins: { $size: 0 } },
  ],
};

// Marks an org done, so a webhook added later can't widen an empty list.
const DONE_FIELD = "webhookSecretOriginsBackfilledAt";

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
  const origins = new Map<string, Set<string>>();
  for (const { url, headers } of webhooks) {
    if (!url) continue;
    const origin = renderedWebhookOrigin(url, values);
    if (!origin) continue;
    const text = `${url} ${
      typeof headers === "string" ? headers : JSON.stringify(headers ?? {})
    }`;
    for (const key of referencedWebhookSecrets(text)) {
      origins.set(key, (origins.get(key) ?? new Set()).add(origin));
    }
  }
  return origins;
}

async function backfillOrganization(organization: string): Promise<void> {
  const secrets = await getCollection<Secret>("webhooksecrets")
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
  if (!pending.length) return;
  const done = new Set(
    (
      await getCollection<{ id: string }>("organizations")
        .find(
          { id: { $in: pending }, [DONE_FIELD]: { $exists: true } },
          { projection: { id: 1 } },
        )
        .toArray()
    ).map((org) => org.id),
  );
  for (const organization of pending) {
    if (done.has(organization)) continue;
    // One organization that fails stays pending and must not stop the rest.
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
