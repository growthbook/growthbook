import { webcrypto } from "node:crypto";
import crypto from "crypto";
import { OrganizationInterface } from "shared/types/organization";
import {
  EventUserApiKey,
  EventUserRequestedBy,
} from "shared/types/events/event-types";
import { ApiKeyInterface } from "shared/types/apikey";
import omit from "lodash/omit";
import { actsAsUser } from "shared/permissions";
import { isExpired } from "shared/api-key-expiration";
import {
  APP_ORIGIN,
  IS_MULTI_ORG,
  SECRET_API_KEY,
  SECRET_API_KEY_ROLE,
} from "back-end/src/util/secrets";
import { logger } from "back-end/src/util/logger";
import {
  getCollection,
  removeMongooseFields,
} from "back-end/src/util/mongo.util";
import { BadRequestError } from "back-end/src/util/errors";
import { findAllOrganizations } from "back-end/src/models/OrganizationModel";
import {
  ApiKeyModel,
  COLLECTION_NAME as API_KEY_COLLECTION,
} from "back-end/src/models/ApiKeyModel";
import { hashToken } from "back-end/src/util/oauth-token.util";

// The shape of a stored secret key hash.
export const HASHED_API_KEY = /^[0-9a-f]{64}$/;

// Stored values a presented key can match: its hash, or itself for SDK keys and
// not-yet-hashed secrets. Never a hash as-is, so a leaked hash isn't a credential.
export function apiKeyLookupValues(key: string): string[] {
  return HASHED_API_KEY.test(key) ? [hashToken(key)] : [hashToken(key), key];
}

// A stored key value as it should be stored: hashed, unless it already is.
export function hashedApiKey(stored: string): string {
  return HASHED_API_KEY.test(stored) ? stored : hashToken(stored);
}

/**
 * Verifies if the provided API key is for a user in the organization.
 * We need to use a {@link Partial<ApiKeyInterface>} so if it is incomplete, i.e. does not have userId,
 * then it will return false as we are expecting this property.
 */
export const isApiKeyForUserInOrganization = (
  { userId }: Partial<ApiKeyInterface>,
  organization: Partial<OrganizationInterface>,
): boolean => {
  if (!userId) return false;

  // Cannot verify because organization has no members
  if (!organization.members) return false;

  return !!organization.members.find((m) => m.id === userId);
};

export const roleForApiKey = (
  apiKey: Pick<ApiKeyInterface, "role" | "userId" | "secret" | "scoped">,
): string | null => {
  // This role stuff is only for secret keys, not SDK keys
  if (!apiKey.secret) return null;

  // PATs take the user's role, capped by their own only when scoped
  if (apiKey.userId) return (apiKey.scoped && apiKey.role) || null;

  // If there's a role assigned, return that
  if (apiKey.role) return apiKey.role;

  // At this stage, we assume it's a secret key with full organizational access, like the initial secret API keys
  return "admin";
};

export async function generateEncryptionKey(): Promise<string> {
  const key = await webcrypto.subtle.generateKey(
    {
      name: "AES-CBC",
      length: 128,
    },
    true,
    ["encrypt", "decrypt"],
  );
  return Buffer.from(await webcrypto.subtle.exportKey("raw", key)).toString(
    "base64",
  );
}

export function generateSigningKey(prefix: string = "", bytes = 32): string {
  return (
    prefix + crypto.randomBytes(bytes).toString("base64").replace(/[=/+]/g, "")
  );
}

export function migrateApiKey(legacyDoc: unknown) {
  // `actAs` replaced requesterHeader (where "required" acted as the member)
  // and requesterPermissions, both dropped here once read.
  const { requesterHeader } = legacyDoc as { requesterHeader?: string };
  const obj = omit(legacyDoc as ApiKeyInterface, [
    "requesterHeader",
    "requesterPermissions",
  ]) as ApiKeyInterface;
  return {
    ...obj,
    role: roleForApiKey(obj) || undefined,
    dateUpdated: obj.dateUpdated ?? obj.dateCreated,
    limitAccessByEnvironment: obj.limitAccessByEnvironment ?? false,
    environments: obj.environments ?? [],
    ...(!obj.actAs &&
      requesterHeader === "required" && { actAs: "user" as const }),
  };
}

// Cross-organization DB operation, lives outside of ApiKeyModel due to a circular dependency with auth middleware
export async function dangerousLookupOrganizationByApiKey(
  key: string,
): Promise<ApiKeyInterface & { isVisualEditorKey?: boolean }> {
  // If self-hosting on a single org and using a hardcoded secret key
  if (!IS_MULTI_ORG && SECRET_API_KEY && key === SECRET_API_KEY) {
    const { organizations: orgs } = await findAllOrganizations(1, "");
    if (orgs.length === 1) {
      return migrateApiKey({
        id: "SECRET_API_KEY",
        key: SECRET_API_KEY,
        secret: true,
        organization: orgs[0].id,
        role: SECRET_API_KEY_ROLE,
        dateCreated: new Date(),
      });
    }
  }

  const lookupValues = apiKeyLookupValues(key);
  const doc = await getCollection<ApiKeyInterface>(API_KEY_COLLECTION).findOne({
    $or: [
      { key: { $in: lookupValues } },
      { previousKey: { $in: lookupValues } },
    ],
  });

  if (!doc || !doc.organization) {
    throw new Error("Invalid API key");
  }

  const migrated = {
    ...migrateApiKey(removeMongooseFields(doc)),
    // Migrating drops an unscoped personal token's role, which is the only
    // thing that marks the visual editor's key.
    isVisualEditorKey:
      !!doc.userId && !doc.scoped && doc.role === "visualEditor",
  };

  // A rotated key's replaced secret only works until its grace period ends.
  if (
    !lookupValues.includes(migrated.key) &&
    !(
      migrated.previousKeyExpiresAt && !isExpired(migrated.previousKeyExpiresAt)
    )
  ) {
    throw new Error(
      migrated.userId
        ? `This personal access token was rotated and its previous secret has expired. Use the new secret shown when it was rotated, or create a new token at ${APP_ORIGIN}/account/personal-access-tokens`
        : `This API key was rotated and its previous secret has expired. Use the new secret shown when it was rotated, or ask an admin to create a new key at ${APP_ORIGIN}/settings/keys`,
    );
  }

  // The one expiry check for every caller. The attempt is recorded first so a
  // lapsed key's `lastUsed` shows whether something still depends on it.
  if (isExpired(migrated.expiresAt)) {
    await ApiKeyModel.dangerousRecordUsageByKey(
      key,
      migrated.organization,
    ).catch((err) =>
      logger.warn(
        { err, apiKeyId: migrated.id },
        "Failed to record API key usage",
      ),
    );
    // OAuth clients refresh on their own; anything else needs a person to replace it.
    throw new Error(
      migrated.oauthClientId
        ? "This API key has expired"
        : migrated.userId
          ? `This personal access token has expired. Create a new one at ${APP_ORIGIN}/account/personal-access-tokens`
          : `This API key has expired. An admin can create a new one at ${APP_ORIGIN}/settings/keys`,
    );
  }

  return migrated;
}

export const REQUESTED_BY_HEADER = "x-growthbook-requested-by";

type LookedUpMember = {
  id: string;
  name?: string;
  email: string;
  suspended?: boolean;
};
type MemberLookup = {
  byId: (id: string) => Promise<LookedUpMember | null>;
  byEmail: (email: string) => Promise<LookedUpMember | null>;
};

function headerValue(value: string | string[] | undefined): string | null {
  const first = (Array.isArray(value) ? value[0] : value)?.trim();
  return first || null;
}

// Resolves `X-GrowthBook-Requested-By` to an organization member by user id, then email.
// Null when the header is absent. Throws when it names nobody in the
// organization, so attribution never silently falls back to the key alone.
export async function resolveRequestedBy(
  value: string | string[] | undefined,
  organization: Pick<OrganizationInterface, "members">,
  lookup: MemberLookup,
): Promise<EventUserRequestedBy | null> {
  const named = headerValue(value);
  if (!named) return null;

  const memberIds = new Set((organization.members ?? []).map((m) => m.id));
  const user = memberIds.has(named)
    ? await lookup.byId(named)
    : await lookup.byEmail(named);
  if (!user || !memberIds.has(user.id)) {
    throw new BadRequestError(
      `X-GrowthBook-Requested-By does not match a member of this organization: ${named}`,
    );
  }
  if (user.suspended) {
    throw new BadRequestError(
      `X-GrowthBook-Requested-By names a suspended user: ${named}`,
    );
  }
  return { id: user.id, name: user.name || "", email: user.email };
}

// The actor an API key request records: a personal token as its owner, an org
// key under its own name with the member it named.
export function apiKeyEventUser({
  apiKeyId,
  key,
  owner,
  requester,
}: {
  apiKeyId: string;
  key: Pick<ApiKeyInterface, "description" | "actAs">;
  owner: { id: string; name?: string; email: string } | null;
  requester: EventUserRequestedBy | null;
}): EventUserApiKey {
  if (owner) {
    return {
      type: "api_key",
      apiKey: apiKeyId,
      id: owner.id,
      name: owner.name || "",
      email: owner.email,
    };
  }
  return {
    type: "api_key",
    apiKey: apiKeyId,
    name: key.description || "",
    ...(requester && {
      requestedBy: requester,
      ...(actsAsUser(key) && { assumedRole: true }),
    }),
  };
}

// Applies a credential's rules to X-GrowthBook-Requested-By: personal and OAuth
// tokens already act as their user, and a User key requires it.
export async function resolveRequestedByFor(
  value: string | string[] | undefined,
  orgKey: Pick<ApiKeyInterface, "actAs"> | null,
  organization: Pick<OrganizationInterface, "members">,
  lookup: MemberLookup,
): Promise<EventUserRequestedBy | null> {
  if (!orgKey) {
    if (headerValue(value)) {
      throw new BadRequestError(
        "X-GrowthBook-Requested-By is only for organization API keys. Personal access and OAuth tokens already act as their user.",
      );
    }
    return null;
  }
  const requestedBy = await resolveRequestedBy(value, organization, lookup);
  if (!requestedBy && actsAsUser(orgKey)) {
    throw new BadRequestError(
      "This API key requires an X-GrowthBook-Requested-By header naming an organization member",
    );
  }
  return requestedBy;
}
