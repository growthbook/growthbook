import type {
  SlackWorkspaceConnectionFrontEndInterface,
  SlackWorkspaceConnectionInterface,
} from "shared/validators";
import type { ReqContext } from "back-end/types/request";
import {
  APP_ORIGIN,
  SLACK_NOTIFICATIONS_CLIENT_ID,
  SLACK_NOTIFICATIONS_CLIENT_SECRET,
} from "back-end/src/util/secrets";
import { cancellableFetch } from "back-end/src/util/http.util";
import { encryptSlackBotToken } from "back-end/src/util/slackToken";
import {
  assertSlackOAuthState,
  encodeSlackOAuthState,
  SLACK_AUTHORIZE_URL,
  SLACK_OAUTH_ACCESS_URL,
  slackOAuthAccessResponseSchema,
  SlackOAuthAccessSuccess,
  slackWorkspaceConnectionToFrontEnd,
} from "back-end/src/services/slackIntegration";

// Only what DMs need. Separate from GrowthBot's scopes and token.
export const SLACK_NOTIFICATIONS_SCOPES = [
  "chat:write",
  "im:write",
  "users:read.email",
] as const;

export const isSlackNotificationsConfigured = () =>
  !!SLACK_NOTIFICATIONS_CLIENT_ID && !!SLACK_NOTIFICATIONS_CLIENT_SECRET;

export const getSlackNotificationsRedirectUri = () =>
  `${APP_ORIGIN}/integrations/slack/notifications`;

function assertConfigured() {
  if (!isSlackNotificationsConfigured()) {
    throw new Error("The Slack notifications app is not configured");
  }
}

export function getSlackNotificationsAuthorizeUrl(
  context: ReqContext,
  teamId?: string,
): string {
  assertConfigured();
  const url = new URL(SLACK_AUTHORIZE_URL);
  url.searchParams.set("client_id", SLACK_NOTIFICATIONS_CLIENT_ID);
  url.searchParams.set("scope", SLACK_NOTIFICATIONS_SCOPES.join(","));
  url.searchParams.set("redirect_uri", getSlackNotificationsRedirectUri());
  if (teamId) url.searchParams.set("team", teamId);
  url.searchParams.set(
    "state",
    encodeSlackOAuthState({
      orgId: context.org.id,
      userId: context.userId,
      teamId,
    }),
  );
  return url.toString();
}

async function exchangeCode(code: string): Promise<SlackOAuthAccessSuccess> {
  assertConfigured();
  const { responseWithoutBody: response, stringBody } = await cancellableFetch(
    SLACK_OAUTH_ACCESS_URL,
    {
      method: "POST",
      headers: {
        Authorization: `Basic ${Buffer.from(
          `${SLACK_NOTIFICATIONS_CLIENT_ID}:${SLACK_NOTIFICATIONS_CLIENT_SECRET}`,
        ).toString("base64")}`,
        "Content-Type": "application/x-www-form-urlencoded",
      },
      body: new URLSearchParams({
        code,
        redirect_uri: getSlackNotificationsRedirectUri(),
      }).toString(),
    },
    { maxTimeMs: 15000, maxContentSize: 1024 * 256 },
  );
  let body: unknown;
  try {
    body = JSON.parse(stringBody);
  } catch {
    throw new Error("Slack returned an invalid OAuth response");
  }
  const parsed = slackOAuthAccessResponseSchema.safeParse(body);
  if (!parsed.success) {
    throw new Error("Slack returned an invalid OAuth response");
  }
  if (!response.ok) {
    throw new Error(`Slack OAuth exchange failed: ${response.statusText}`);
  }
  if (!parsed.data.ok) {
    throw new Error(`Slack OAuth exchange failed: ${parsed.data.error}`);
  }
  return parsed.data;
}

async function saveConnection(
  context: ReqContext,
  oauth: SlackOAuthAccessSuccess,
  expectedTeamId?: string,
): Promise<SlackWorkspaceConnectionInterface> {
  const teamId = oauth.team?.id;
  if (!teamId) throw new Error("Slack did not return a workspace id");
  if (expectedTeamId && expectedTeamId !== teamId) {
    throw new Error("Slack installed the app into a different workspace");
  }
  return context.models.slackWorkspaceConnections.upsertForTeam(
    teamId,
    {
      encryptedBotAccessToken: encryptSlackBotToken(oauth.access_token),
      appId: oauth.app_id,
      teamName: oauth.team?.name,
      enterpriseId: oauth.enterprise?.id,
      enterpriseName: oauth.enterprise?.name,
      botUserId: oauth.bot_user_id,
      authedUserId: oauth.authed_user?.id,
      scope: oauth.scope,
      isEnterpriseInstall: oauth.is_enterprise_install,
      installedByUserId: context.userId || undefined,
    },
    "notifications",
  );
}

export async function completeSlackNotificationsInstall({
  context,
  code,
  state,
}: {
  context: ReqContext;
  code: string;
  // Absent for a Slack-initiated install, authorized by the session instead.
  state?: string;
}): Promise<SlackWorkspaceConnectionFrontEndInterface> {
  const expectedTeamId = state
    ? assertSlackOAuthState({ state, context }).teamId
    : undefined;
  const oauth = await exchangeCode(code);
  return slackWorkspaceConnectionToFrontEnd(
    await saveConnection(context, oauth, expectedTeamId),
  );
}

export async function listSlackNotificationsConnections(
  context: ReqContext,
): Promise<SlackWorkspaceConnectionFrontEndInterface[]> {
  return (
    await context.models.slackWorkspaceConnections.getForPurpose(
      "notifications",
    )
  ).map(slackWorkspaceConnectionToFrontEnd);
}

// GrowthBook side only; GrowthBot's connection to the same workspace stays.
export async function disconnectSlackNotifications(
  context: ReqContext,
  teamId: string,
): Promise<boolean> {
  return context.models.slackWorkspaceConnections.deleteForTeam(
    teamId,
    "notifications",
  );
}
