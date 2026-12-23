import { z } from "zod";
import { baseSchema, createBaseSchemaWithPrimaryKey } from "./base-model";
import { projectMemberRole, roleRule } from "./organization";
import { confirmRulesValidator } from "./confirmations";

/**
 * What the user allowed on the consent page, applied to every access token the
 * grant mints. Same fields a personal access token takes: without `scopedRole`
 * the token acts with the user's own permissions. Null or absent (grants from
 * before consent asked) means the user's own permissions, with no confirmations.
 */
export const oauthTokenPermissionsValidator = z.strictObject({
  scopedRole: z.string().optional(),
  limitAccessByEnvironment: z.boolean().optional(),
  environments: z.array(z.string()).optional(),
  additionalRoles: z.array(roleRule).optional(),
  projectRoles: z.array(projectMemberRole).optional(),
  confirmRules: confirmRulesValidator.nullable().optional(),
});

export type OAuthTokenPermissions = z.infer<
  typeof oauthTokenPermissionsValidator
>;

// "org-apps" allows only OAuth apps registered by this organization's admins.
export const oauthAccessPolicyValidator = z.enum(["any", "org-apps", "none"]);
export type OAuthAccessPolicy = z.infer<typeof oauthAccessPolicyValidator>;

/**
 * Public OAuth clients registered via DCR (RFC 7591). No org scoping.
 * DCR is unauthenticated, so `expiresAt` + TTL bound growth (idle window
 * reset on token issuance).
 */
export const oauthClientValidator = z
  .object({
    clientId: z.string(),
    clientName: z.string().optional(),
    redirectUris: z.array(z.string()).min(1),
    tokenEndpointAuthMethod: z.literal("none"),
    grantTypes: z.array(z.string()),
    responseTypes: z.array(z.string()),
    scope: z.string().optional(),
    clientUri: z.string().optional(),
    dateCreated: z.date(),
    expiresAt: z.date(),
  })
  .strict();

export type OAuthClientInterface = z.infer<typeof oauthClientValidator>;

const oauthAppRedirectUri = z
  .string()
  .url()
  .refine((uri) => {
    // Zod runs this even after .url() fails, so it must not throw.
    try {
      const { protocol, hostname } = new URL(uri);
      // Plain http is only safe on loopback, where the code never leaves the machine.
      return (
        protocol === "https:" ||
        (protocol === "http:" && LOOPBACK_HOSTS.includes(hostname))
      );
    } catch {
      return false;
    }
  }, "Redirect URIs must use https (http is allowed only for localhost)");

export const oauthAppPropsValidator = z
  .object({
    clientName: z.string().trim().min(1).max(100),
    redirectUris: z.array(oauthAppRedirectUri).min(1).max(10),
    clientUri: z.string().url().optional().or(z.literal("")),
  })
  .strict();

export type OAuthAppProps = z.infer<typeof oauthAppPropsValidator>;

/**
 * Confidential OAuth clients registered by an org's admins ("OAuth apps" in
 * the product). Own collection; the BaseModel `id` is the OAuth `client_id`.
 */
export const orgOAuthClientValidator = baseSchema.safeExtend({
  clientName: z.string(),
  redirectUris: z.array(z.string()).min(1),
  clientUri: z.string(),
  clientSecretHash: z.string(),
  createdBy: z.string(),
});

export type OrgOAuthClientInterface = z.infer<typeof orgOAuthClientValidator>;

/** Admin-facing shape of an org OAuth app; never includes the secret hash. */
export type OAuthAppInterface = Omit<
  OrgOAuthClientInterface,
  "id" | "organization" | "clientSecretHash"
> & { clientId: string };

/**
 * Short-lived authorization codes. Primary key is the hashed code
 * (`codeHash`); globally unique so the public token endpoint can look up a
 * code before it knows the organization.
 */
export const oauthAuthCodeValidator = createBaseSchemaWithPrimaryKey({
  codeHash: z.string(),
}).safeExtend({
  id: z.string().optional(),
  clientId: z.string(),
  userId: z.string(),
  redirectUri: z.string(),
  codeChallenge: z.string(),
  codeChallengeMethod: z.literal("S256"),
  scope: z.string().optional(),
  resource: z.string().optional(),
  permissions: oauthTokenPermissionsValidator.nullable().optional(),
  used: z.boolean(),
  expiresAt: z.date(),
});

export type OAuthAuthCodeInterface = z.infer<typeof oauthAuthCodeValidator>;

/**
 * Rotating refresh tokens. Primary key is the hashed token (`tokenHash`);
 * globally unique for the same bootstrap-before-org reason as auth codes.
 * `consumedAt` (not delete) makes replay distinguishable for reuse detection
 * (RFC 9700 §4.14.2).
 */
export const oauthRefreshTokenValidator = createBaseSchemaWithPrimaryKey({
  tokenHash: z.string(),
}).safeExtend({
  id: z.string().optional(),
  clientId: z.string(),
  userId: z.string(),
  scope: z.string().optional(),
  resource: z.string().optional(),
  expiresAt: z.date(),
  consumedAt: z.date().optional(),
});

export type OAuthRefreshTokenInterface = z.infer<
  typeof oauthRefreshTokenValidator
>;

/**
 * Durable per-(org, client, user) grant — outlives rotating tokens so revoke
 * has a target. `revoked` closes the revoke-vs-refresh race (issuance
 * re-checks after write) and gives reuse detection a family to tear down.
 *
 * `expiresAt` is bumped with each refresh-token lifetime (+ margin) on
 * issuance/consent/revoke; TTL-safe because expired refresh tokens are
 * rejected before the grant is consulted.
 */
export const oauthGrantValidator = createBaseSchemaWithPrimaryKey({
  id: z.string(),
}).safeExtend({
  clientId: z.string(),
  userId: z.string(),
  scope: z.string().optional(),
  resource: z.string().optional(),
  permissions: oauthTokenPermissionsValidator.nullable().optional(),
  revoked: z.boolean(),
  // Last revoked, kept through a later consent so work a revoked sign-in
  // scheduled never runs.
  revokedAt: z.date().nullable().optional(),
  expiresAt: z.date(),
});

export type OAuthGrantInterface = z.infer<typeof oauthGrantValidator>;

// Schemes that run or render content in the browser instead of handing off to an app.
const UNSAFE_REDIRECT_SCHEMES = [
  "javascript:",
  "data:",
  "vbscript:",
  "file:",
  "blob:",
  "about:",
  "filesystem:",
  "intent:",
];

export const LOOPBACK_HOSTS = ["localhost", "127.0.0.1", "[::1]"];

export function isSafeOAuthRedirectUri(uri: string): boolean {
  try {
    const url = new URL(uri);
    // Plain http only to loopback (RFC 8252 §8.3); anything else sends the code in cleartext.
    if (url.protocol === "http:") return LOOPBACK_HOSTS.includes(url.hostname);
    return !UNSAFE_REDIRECT_SCHEMES.includes(url.protocol);
  } catch {
    return false;
  }
}

// What the consent page shows as the code's destination: null for loopback (noise),
// else the parsed URI without credentials and with punycode hosts, so it can't mimic another host.
export function getOAuthRedirectDestination(
  redirectUri?: string,
): string | null {
  if (!redirectUri) return null;
  try {
    const url = new URL(redirectUri);
    const isWeb = url.protocol === "http:" || url.protocol === "https:";
    if (isWeb && LOOPBACK_HOSTS.includes(url.hostname)) return null;
    url.username = "";
    url.password = "";
    return url.href;
  } catch {
    return null;
  }
}

// Generous bounds for registration metadata; real clients register one or two redirect URIs.
export const OAUTH_DCR_MAX_LIST_ITEMS = 10;
export const OAUTH_DCR_MAX_URI_LENGTH = 2048;
const MAX_NAME_LENGTH = 256;
const MAX_SCOPE_LENGTH = 1024;
const MAX_TOKEN_LENGTH = 100;

const dcrOptionalUri = z
  .string()
  .max(OAUTH_DCR_MAX_URI_LENGTH)
  .url()
  .optional()
  .or(z.literal(""));
const dcrTokenList = z
  .array(z.string().max(MAX_TOKEN_LENGTH))
  .max(OAUTH_DCR_MAX_LIST_ITEMS)
  .optional();

/** RFC 7591 registration request body (public MCP clients).
 * Not `.strict()` — clients (e.g. Cursor) send optional metadata like logo_uri.
 * Unknown keys are stripped; only fields we care about are kept.
 */
export const oauthDcrRequestValidator = z.object({
  redirect_uris: z
    .array(
      z
        .string()
        .max(OAUTH_DCR_MAX_URI_LENGTH)
        .url()
        .refine(
          isSafeOAuthRedirectUri,
          "Redirect URI must be https, loopback http, or an app scheme",
        ),
    )
    .min(1)
    .max(OAUTH_DCR_MAX_LIST_ITEMS),
  // Accepted but not honored: DCR clients are always registered as public (RFC 7591 §3.2.1).
  token_endpoint_auth_method: z.string().max(MAX_TOKEN_LENGTH).optional(),
  grant_types: dcrTokenList,
  response_types: dcrTokenList,
  client_name: z.string().max(MAX_NAME_LENGTH).optional(),
  client_uri: dcrOptionalUri,
  logo_uri: dcrOptionalUri,
  tos_uri: dcrOptionalUri,
  policy_uri: dcrOptionalUri,
  scope: z.string().max(MAX_SCOPE_LENGTH).optional(),
  contacts: z
    .array(z.string().max(MAX_NAME_LENGTH))
    .max(OAUTH_DCR_MAX_LIST_ITEMS)
    .optional(),
});

export type OAuthDcrRequest = z.infer<typeof oauthDcrRequestValidator>;
