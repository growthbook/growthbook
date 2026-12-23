import {
  OAuthAccessPolicy,
  OrganizationInterface,
  OrganizationSettings,
} from "shared/types/organization";
import { oauthAccessPolicyValidator } from "../validators/oauth";

// Cosmetic only: nothing trusts the prefix, see isOAuthClientAllowed.
export const ORG_OAUTH_APP_CLIENT_ID_PREFIX = "gbapp_";

// Unset falls back to the PAT kill switch, which covered OAuth tokens before this
// setting existed; upgradeOrganizationDoc pins the result on the org doc.
// config.yml values arrive unvalidated, so an unrecognized one fails closed.
export function getOAuthAccessPolicy(
  settings: OrganizationSettings | undefined,
): OAuthAccessPolicy {
  const configured: unknown = settings?.oauthAccess;
  if (configured === undefined || configured === null) {
    return settings?.disablePersonalAccessTokens ? "none" : "any";
  }
  const parsed = oauthAccessPolicyValidator.safeParse(configured);
  return parsed.success ? parsed.data : "none";
}

// `officialClientForOrg` is the org that registered the client (null for public DCR
// clients); it comes from the client doc at issuance and is stamped on the token.
export function isOAuthClientAllowed(
  org: Pick<OrganizationInterface, "id" | "settings">,
  officialClientForOrg: string | null,
): boolean {
  const policy = getOAuthAccessPolicy(org.settings);
  if (policy === "org-apps") return officialClientForOrg === org.id;
  return policy === "any";
}
