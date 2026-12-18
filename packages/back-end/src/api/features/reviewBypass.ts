import { actionCovers } from "shared/util";
import { RECOMMENDED_CONFIRM_ACTIONS } from "shared/validators";
import type { ConfirmRule } from "shared/validators";
import type { ApiRequestLocals } from "back-end/types/api";

export type ReviewBypassRequest = Pick<
  ApiRequestLocals,
  "context" | "isJwtAuth" | "apiKey"
>;

const BYPASS_SETTING = "REST API always bypasses approval requirements";

// Holds every recommended action in every environment, so no write the setting
// could wave through runs before the member confirms it
const confirmsRiskyWrites = (rules: ConfirmRule[] | null | undefined) =>
  !!rules &&
  RECOMMENDED_CONFIRM_ACTIONS.every((action) =>
    rules.some(
      (rule) =>
        !rule.environments?.length &&
        rule.actions.some((covering) => actionCovers(covering, action)),
    ),
  );

const isUnconfirmedSignIn = (req: ReviewBypassRequest) =>
  !!req.context.apiKeyData?.oauthClientId &&
  !confirmsRiskyWrites(req.context.apiKeyData.confirmRules);

// API keys only: a session caller, the in-app assistant included, has no key.
// An OAuth token is an app signed in as a member, so the setting reaches it only
// when that member confirms what it does
export function canUseRestApiBypassSetting(req: ReviewBypassRequest): boolean {
  return (
    !req.isJwtAuth &&
    !!req.apiKey &&
    !isUnconfirmedSignIn(req) &&
    !!req.context.org.settings?.restApiBypassesReviews
  );
}

// Added to a refusal that points at the setting, which alone won't clear it
// for a sign-in
export const signInBypassNote = (req: ReviewBypassRequest, message: string) =>
  message.includes(BYPASS_SETTING) && isUnconfirmedSignIn(req)
    ? " An app connected by sign-in uses that setting only when it requires the member's confirmation for at least the recommended actions in every environment. Reconnect the app with confirmations on to change that."
    : "";

/** For a flag, or an experiment whose start publishes its flags' drafts. */
export function canBypassReviewChecks(
  req: ReviewBypassRequest,
  resource: { project?: string; projects?: string[] },
): boolean {
  return (
    canUseRestApiBypassSetting(req) ||
    req.context.permissions.canBypassFlagApprovalChecks(resource, "feature")
  );
}
