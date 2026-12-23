import { z } from "zod";
import { createBaseSchemaWithPrimaryKey } from "./base-model";
import { projectMemberRole, roleRule } from "./organization";
import { confirmRulesValidator } from "./confirmations";

// Who an org key's requests act as: itself, or the member a request names.
export const actAsValidator = z.enum(["system", "user"]);

export const apiKeySchema = createBaseSchemaWithPrimaryKey({
  key: z.string(),
}).safeExtend({
  id: z.string().optional(),
  environment: z.string().optional(),
  project: z.string().optional(),
  description: z.string().optional(),
  userId: z
    .string()
    .optional()
    .describe(
      "If present, the API Key is a Personal Access Token (PAT) for the given user",
    ),
  role: z
    .string()
    .optional()
    .describe(
      "Base role for org API keys. For scoped PATs, the role the token is capped at; ignored for other PATs (user's role applies)",
    ),
  scoped: z
    .boolean()
    .optional()
    .describe(
      "PATs only. When true, the token's access is the intersection of its user's permissions and this key's role, environment and project settings",
    ),
  encryptSDK: z.boolean().optional(),
  encryptionKey: z.string().optional(),
  secret: z
    .boolean()
    .optional()
    .describe(
      "Only false or undefined for legacy SDK Endpoint keys. Always true for API Keys and PATs",
    ),
  limitAccessByEnvironment: z
    .boolean()
    .describe(
      "Org API keys and scoped PATs. When true, restrict access to the listed environments",
    ),
  environments: z
    .array(z.string())
    .describe(
      "Org API keys and scoped PATs. Allowed environments when limitAccessByEnvironment is true",
    ),
  additionalRoles: z
    .array(roleRule)
    .optional()
    .describe(
      "Org API keys and scoped PATs. Extra roles granted alongside the base role, same shape as member additionalRoles",
    ),
  projectRoles: z
    .array(projectMemberRole)
    .optional()
    .describe(
      "Org API keys and scoped PATs. Project-specific role overrides, same shape as member projectRoles",
    ),
  actAs: actAsValidator
    .optional()
    .describe(
      "Org API keys only. `system` (default): requests act as the key, and a member named with `X-GrowthBook-Requested-By` is only recorded. `user`: every request must name a member with that header and acts as them, within the key's role",
    ),
  disabled: z
    .boolean()
    .optional()
    .describe(
      "When true, the key is rejected on authentication but not deleted",
    ),
  disabledBy: z
    .string()
    .nullable()
    .optional()
    .describe(
      "User who set `disabled`. A member can undo their own disable but not an admin's.",
    ),
  lastUsed: z
    .date()
    .nullable()
    .optional()
    .describe(
      "Timestamp of the most recent successful authentication. `null` means the key has never been used. `undefined` means the key predates usage tracking.",
    ),
  expiresAt: z
    .date()
    .nullable()
    .optional()
    .describe(
      "When set, the key is rejected after this time. Used by OAuth access tokens. Absent/null for classic API keys and PATs.",
    ),
  expirationNotice: z
    .enum(["expiring", "expired"])
    .nullable()
    .optional()
    .describe(
      "Furthest expiration event already emitted for this key, so the sweep notifies once per stage. Cleared if the expiration is pushed back out.",
    ),
  oauthClientId: z
    .string()
    .optional()
    .describe(
      "OAuth client that was issued this access token. Absent for classic API keys and PATs.",
    ),
  officialClientForOrg: z
    .string()
    .nullable()
    .optional()
    .describe(
      "Stamped at issuance: the org that registered the OAuth client, or null for public (DCR) clients. The OAuth access policy trusts this, not the client ID.",
    ),
  scopes: z
    .array(z.string())
    .optional()
    .describe(
      "OAuth scopes granted at issuance. Stored for audit; Phase 1 tokens act as the full user (PAT-equivalent).",
    ),
  confirmRules: confirmRulesValidator
    .nullable()
    .optional()
    .describe(
      "Actions this key can't complete until a person confirms them. Null or absent means off.",
    ),
  keyIssuedAt: z
    .date()
    .optional()
    .describe(
      "When the current secret was issued. Absent means `dateCreated`; set on rotation, and the expiration policy's maximum lifetime runs from it.",
    ),
  previousKey: z
    .string()
    .optional()
    .describe(
      "The secret a rotation replaced, still accepted until `previousKeyExpiresAt`.",
    ),
  previousKeyExpiresAt: z
    .date()
    .nullable()
    .optional()
    .describe("When `previousKey` stops being accepted."),
  previousKeyLastUsed: z
    .date()
    .nullable()
    .optional()
    .describe(
      "Most recent authentication with `previousKey`. `null` means it hasn't been used since the rotation.",
    ),
});

export const secretApiKey = apiKeySchema
  .omit({ id: true, secret: true, environment: true, project: true })
  .safeExtend({ id: z.string(), secret: z.literal(true) });

export const secretApiKeyRedacted = secretApiKey.omit({
  key: true,
  previousKey: true,
});
