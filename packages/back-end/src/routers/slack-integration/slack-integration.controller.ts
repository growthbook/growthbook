import {
  SlackNotificationPreviewBody,
  SlackNotificationSettingsBody,
  SlackWorkspaceConnectionFrontEndInterface,
  SlackLinkBody,
  SlackLinkConsent,
  SlackAccountLink,
} from "shared/validators";
import type { Response } from "express";
import {
  SlackIntegrationInterface,
  SlackOAuthIntegrationInterface,
} from "shared/types/slack-integration";
import { EventName } from "shared/types/events/base-types";
import {
  buildSlackSettingsPreview,
  sendSlackSettingsTest,
} from "back-end/src/services/slack/slackSettingsPreview";
import { AuthRequest } from "back-end/src/types/AuthRequest";
import { ApiErrorResponse } from "back-end/types/api";
import { getContextFromReq } from "back-end/src/services/organizations";
import { assertLoginGrantsStoredSuperAdmin } from "back-end/src/services/auth";
import {
  getSlackLinkConsent,
  getSlackAccountLinks,
} from "back-end/src/services/slack/slackIdentity";
import * as SlackIntegration from "back-end/src/models/SlackIntegrationModel";
import {
  addSlackChannelToWorkspace,
  connectSlackOAuthIntegration,
  connectSlackOAuthInstallFromSession,
  deleteSlackOAuthIntegration,
  disconnectSlackWorkspace,
  getSlackOAuthAuthorizeUrl,
  getSlackOAuthIntegrationById,
  isSlackOAuthConfigured,
  listSlackOAuthConnections,
  listSlackWorkspaceChannels,
  setSlackAssistantEnabled,
  type SlackChannelOption,
  updateSlackOAuthIntegration,
} from "back-end/src/services/slackIntegration";
import {
  completeSlackNotificationsInstall,
  disconnectSlackNotifications,
  getSlackNotificationsAuthorizeUrl,
  isSlackNotificationsConfigured,
  listSlackNotificationsConnections,
} from "back-end/src/services/slackNotificationsApp";

// region GET /integrations/slack

type GetSlackIntegrationsRequest = AuthRequest<
  Record<string, never>,
  Record<string, never>,
  Record<string, never>
>;

type GetSlackIntegrationsResponse = {
  slackIntegrations: SlackIntegrationInterface[];
};

type GetSlackOAuthIntegrationsResponse = {
  slackConnections: SlackWorkspaceConnectionFrontEndInterface[];
  slackIntegrations: SlackOAuthIntegrationInterface[];
  oauthConfigured: boolean;
};

/**
 * GET /integrations/slack
 * Get all integrations/slack resources
 * @param req
 * @param res
 */
export const getSlackIntegrations = async (
  req: GetSlackIntegrationsRequest,
  res: Response<GetSlackIntegrationsResponse | ApiErrorResponse>,
) => {
  const context = getContextFromReq(req);

  if (!context.permissions.canManageIntegrations()) {
    context.permissions.throwPermissionError();
  }

  const slackIntegrations = await SlackIntegration.getSlackIntegrations(
    context.org.id,
  );

  return res.json({ slackIntegrations });
};

// endregion GET /integrations/slack

export const getSlackOAuthConnections = async (
  req: GetSlackIntegrationsRequest,
  res: Response<GetSlackOAuthIntegrationsResponse | ApiErrorResponse>,
) => {
  const context = getContextFromReq(req);

  if (!context.permissions.canManageIntegrations()) {
    context.permissions.throwPermissionError();
  }

  const connections = await listSlackOAuthConnections(context);
  return res.json({
    ...connections,
    oauthConfigured: isSlackOAuthConfigured(),
  });
};

type GetSlackOAuthConnectionRequest = AuthRequest<
  Record<string, never>,
  { id: string },
  Record<string, never>
>;

type GetSlackOAuthConnectionResponse = {
  slackIntegration: SlackOAuthIntegrationInterface;
};

export const getSlackOAuthConnection = async (
  req: GetSlackOAuthConnectionRequest,
  res: Response<GetSlackOAuthConnectionResponse | ApiErrorResponse>,
) => {
  const context = getContextFromReq(req);

  if (!context.permissions.canManageIntegrations()) {
    context.permissions.throwPermissionError();
  }

  const slackIntegration = await getSlackOAuthIntegrationById({
    context,
    id: req.params.id,
  });
  if (!slackIntegration) {
    return res.status(404).json({ message: "Not found" });
  }

  return res.json({ slackIntegration });
};

type PutSlackOAuthConnectionRequest = AuthRequest<
  SlackNotificationSettingsBody,
  { id: string }
>;

export const putSlackOAuthConnection = async (
  req: PutSlackOAuthConnectionRequest,
  res: Response<GetSlackOAuthConnectionResponse | ApiErrorResponse>,
) => {
  const context = getContextFromReq(req);

  if (!context.permissions.canManageIntegrations()) {
    context.permissions.throwPermissionError();
  }

  const slackIntegration = await updateSlackOAuthIntegration({
    context,
    id: req.params.id,
    updates: req.body,
  });
  if (!slackIntegration) {
    return res.status(404).json({ message: "Not found" });
  }

  return res.json({ slackIntegration });
};

// region POST /integrations/slack/connect

type PostSlackOAuthConnectRequest = AuthRequest<
  { teamId?: string },
  Record<string, never>,
  Record<string, never>
>;

type PostSlackOAuthConnectResponse = {
  url: string;
};

export const postSlackOAuthConnect = async (
  req: PostSlackOAuthConnectRequest,
  res: Response<PostSlackOAuthConnectResponse | ApiErrorResponse>,
) => {
  const context = getContextFromReq(req);

  if (!context.permissions.canManageIntegrations()) {
    context.permissions.throwPermissionError();
  }

  return res.json({
    url: getSlackOAuthAuthorizeUrl(context, req.body.teamId),
  });
};

// endregion POST /integrations/slack/connect

// region POST /integrations/slack/oauth-callback

type PostSlackOAuthCallbackRequest = AuthRequest<{
  code: string;
  state: string;
}>;

type PostSlackOAuthCallbackResponse = {
  slackConnection: SlackWorkspaceConnectionFrontEndInterface;
  slackIntegration: SlackOAuthIntegrationInterface | null;
};

export const postSlackOAuthCallback = async (
  req: PostSlackOAuthCallbackRequest,
  res: Response<PostSlackOAuthCallbackResponse | ApiErrorResponse>,
) => {
  const context = getContextFromReq(req);

  if (!context.permissions.canManageIntegrations()) {
    context.permissions.throwPermissionError();
  }

  const result = await connectSlackOAuthIntegration({
    context,
    code: req.body.code,
    state: req.body.state,
  });

  return res.json(result);
};

// endregion POST /integrations/slack/oauth-callback

// region POST /integrations/slack/oauth-install

// Slack-initiated install (App Directory "Add to Slack"): `code` with no signed
// `state`. Authorized by the logged-in session + this permission check + the
// org confirmed in the UI (X-Organization header).
type PostSlackOAuthInstallRequest = AuthRequest<{
  code: string;
}>;

type PostSlackOAuthInstallResponse = {
  slackConnection: SlackWorkspaceConnectionFrontEndInterface;
  slackIntegration: SlackOAuthIntegrationInterface | null;
};

export const postSlackOAuthInstall = async (
  req: PostSlackOAuthInstallRequest,
  res: Response<PostSlackOAuthInstallResponse | ApiErrorResponse>,
) => {
  const context = getContextFromReq(req);

  if (!context.permissions.canManageIntegrations()) {
    context.permissions.throwPermissionError();
  }

  const result = await connectSlackOAuthInstallFromSession({
    context,
    code: req.body.code,
  });

  return res.json(result);
};

// endregion POST /integrations/slack/oauth-install

// region GET /integrations/slack/channels

type GetSlackWorkspaceChannelsRequest = AuthRequest<
  Record<string, never>,
  Record<string, never>,
  { teamId?: string; cursor?: string }
>;

type GetSlackWorkspaceChannelsResponse = {
  channels: SlackChannelOption[];
  nextCursor: string | null;
  teamId: string;
};

// Channels available to connect in the org's Slack workspace (for the
// add-channel picker on the settings page).
export const getSlackWorkspaceChannels = async (
  req: GetSlackWorkspaceChannelsRequest,
  res: Response<GetSlackWorkspaceChannelsResponse | ApiErrorResponse>,
) => {
  const context = getContextFromReq(req);

  if (!context.permissions.canManageIntegrations()) {
    context.permissions.throwPermissionError();
  }

  const disconnected = new AbortController();
  res.on("close", () => disconnected.abort());

  const result = await listSlackWorkspaceChannels({
    context,
    teamId: req.query.teamId,
    cursor: req.query.cursor,
    signal: disconnected.signal,
  });
  if (disconnected.signal.aborted) return;

  return res.json(result);
};

// endregion GET /integrations/slack/channels

// region POST /integrations/slack/channels

type PostSlackChannelRequest = AuthRequest<{
  teamId?: string;
  channelId: string;
}>;

type PostSlackChannelResponse = {
  slackIntegration: SlackOAuthIntegrationInterface;
};

// Connect a channel picked in the UI: the bot joins it (public channels) and a
// per-channel connection is created with the workspace's credentials.
export const postSlackChannel = async (
  req: PostSlackChannelRequest,
  res: Response<PostSlackChannelResponse | ApiErrorResponse>,
) => {
  const context = getContextFromReq(req);

  if (!context.permissions.canManageIntegrations()) {
    context.permissions.throwPermissionError();
  }

  const slackIntegration = await addSlackChannelToWorkspace({
    context,
    teamId: req.body.teamId,
    channelId: req.body.channelId,
  });

  return res.json({ slackIntegration });
};

// endregion POST /integrations/slack/channels

// region POST /integrations/slack/disconnect

type PostSlackDisconnectRequest = AuthRequest<{ teamId?: string }>;

// Disconnect a whole Slack workspace — removes its connection + every channel.
export const postSlackDisconnect = async (
  req: PostSlackDisconnectRequest,
  res: Response<{ deleted: number } | ApiErrorResponse>,
) => {
  const context = getContextFromReq(req);

  if (!context.permissions.canManageIntegrations()) {
    context.permissions.throwPermissionError();
  }

  const result = await disconnectSlackWorkspace({
    context,
    teamId: req.body.teamId,
  });

  return res.json(result);
};

export const postSlackLinkConsent = async (
  req: AuthRequest<{ state: string }>,
  res: Response<SlackLinkConsent>,
) => {
  return res.json(
    await getSlackLinkConsent(getContextFromReq(req), req.body.state),
  );
};

export const postSlackLink = async (
  req: AuthRequest<SlackLinkBody>,
  res: Response<{ linked: boolean } | ApiErrorResponse>,
) => {
  const context = getContextFromReq(req);
  if (req.body.organizationId !== context.org.id) {
    return res.status(403).json({
      message:
        "Switch to the GrowthBook organization connected to this Slack workspace to link your account.",
    });
  }
  // The assistant acts as the linked user with their stored super admin
  await assertLoginGrantsStoredSuperAdmin(req);
  await context.models.slackUserLinks.linkCurrentUser(req.body.state);
  return res.json({ linked: true });
};

export const getMySlackLinks = async (
  req: AuthRequest,
  res: Response<{ links: SlackAccountLink[] }>,
) => res.json({ links: await getSlackAccountLinks(getContextFromReq(req)) });

export const deleteMySlackLink = async (
  req: AuthRequest<
    Pick<SlackAccountLink, "slackTeamId" | "slackUserId" | "linkId">
  >,
  res: Response<{ unlinked: boolean }>,
) =>
  res.json({
    unlinked: await getContextFromReq(
      req,
    ).models.slackUserLinks.unlinkCurrentUser(req.body),
  });

export const postSlackAssistant = async (
  req: AuthRequest<{ teamId?: string; enabled: boolean }>,
  res: Response<{ enabled: boolean } | ApiErrorResponse>,
) => {
  const context = getContextFromReq(req);
  if (!context.permissions.canManageIntegrations()) {
    context.permissions.throwPermissionError();
  }
  return res.json(
    await setSlackAssistantEnabled({
      context,
      teamId: req.body.teamId,
      enabled: req.body.enabled,
    }),
  );
};

// endregion POST /integrations/slack/disconnect

// region GET /integrations/slack/:id

type GetSlackIntegrationRequest = AuthRequest<
  Record<string, never>,
  { id: string },
  Record<string, never>
>;

type GetSlackIntegrationResponse = {
  slackIntegration: SlackIntegrationInterface;
};

/**
 * GET /integrations/slack/:id
 * Get one integrations/slack resource by ID
 * @param req
 * @param res
 */
export const getSlackIntegration = async (
  req: GetSlackIntegrationRequest,
  res: Response<GetSlackIntegrationResponse | ApiErrorResponse>,
) => {
  const context = getContextFromReq(req);

  if (!context.permissions.canManageIntegrations()) {
    context.permissions.throwPermissionError();
  }

  const { id } = req.params;

  const slackIntegration = await SlackIntegration.getSlackIntegration({
    slackIntegrationId: id,
    organizationId: context.org.id,
  });
  if (!slackIntegration) {
    return res.status(404).json({ message: "Not found" });
  }

  return res.json({
    slackIntegration,
  });
};

// endregion GET /integrations/slack/:id

// region POST /integrations/slack

type CreateSlackIntegrationRequest = AuthRequest<{
  name: string;
  description: string;
  projects: string[];
  environments: string[];
  events: EventName[];
  tags: string[];
  slackAppId: string;
  slackSigningKey: string;
  slackIncomingWebHook: string;
}>;

type CreateSlackIntegrationResponse = {
  slackIntegration: SlackIntegrationInterface;
};

/**
 * POST /integrations/slack
 * Create a integrations/slack resource
 * @param req
 * @param res
 */
export const postSlackIntegration = async (
  req: CreateSlackIntegrationRequest,
  res: Response<CreateSlackIntegrationResponse | ApiErrorResponse>,
) => {
  const context = getContextFromReq(req);

  if (!context.permissions.canManageIntegrations()) {
    context.permissions.throwPermissionError();
  }

  const {
    name,
    events,
    description,
    environments,
    projects,
    slackAppId,
    slackSigningKey,
    slackIncomingWebHook,
    tags,
  } = req.body;

  const created = await SlackIntegration.createSlackIntegration({
    organizationId: context.org.id,
    name,
    events,
    description,
    environments,
    projects,
    slackAppId,
    slackSigningKey,
    slackIncomingWebHook,
    tags,
    linkedByUserId: req.userId as string,
  });

  return res.json({ slackIntegration: created });
};

// endregion POST /integrations/slack

// region PUT /integrations/slack/:id

type PutSlackIntegrationRequest = AuthRequest<
  {
    name: string;
    description: string;
    projects: string[];
    environments: string[];
    events: EventName[];
    tags: string[];
    slackAppId: string;
    slackSigningKey: string;
    slackIncomingWebHook: string;
  },
  { id: string }
>;

type PutSlackIntegrationResponse = {
  status: number;
};

/**
 * PUT /integrations/slack/:id
 * Update one integrations/slack resource
 * @param req
 * @param res
 */
export const putSlackIntegration = async (
  req: PutSlackIntegrationRequest,
  res: Response<PutSlackIntegrationResponse | ApiErrorResponse>,
) => {
  const context = getContextFromReq(req);

  if (!context.permissions.canManageIntegrations()) {
    context.permissions.throwPermissionError();
  }
  const {
    name,
    events,
    description,
    environments,
    projects,
    slackAppId,
    slackSigningKey,
    slackIncomingWebHook,
    tags,
  } = req.body;

  const successful = await SlackIntegration.updateSlackIntegration(
    {
      organizationId: context.org.id,
      slackIntegrationId: req.params.id,
    },
    {
      name,
      events,
      description,
      environments,
      projects,
      slackAppId,
      slackSigningKey,
      slackIncomingWebHook,
      tags,
    },
  );

  const status = successful ? 200 : 404;

  res.status(status).json({
    status,
  });
};

// endregion PUT /integrations/slack/:id

// region DELETE /integrations/slack/:id

type DeleteSlackIntegrationRequest = AuthRequest<null, { id: string }>;

type DeleteSlackIntegrationResponse = {
  status: number;
};

/**
 * DELETE /integrations/slack/:id
 * Delete one integrations/slack resource by ID
 * @param req
 * @param res
 */
export const deleteSlackIntegration = async (
  req: DeleteSlackIntegrationRequest,
  res: Response<DeleteSlackIntegrationResponse | ApiErrorResponse>,
) => {
  const context = getContextFromReq(req);
  if (!context.permissions.canManageIntegrations()) {
    context.permissions.throwPermissionError();
  }
  const successful =
    (await deleteSlackOAuthIntegration({
      context,
      id: req.params.id,
    })) ||
    (await SlackIntegration.deleteSlackIntegration({
      slackIntegrationId: req.params.id,
      organizationId: context.org.id,
    }));

  const status = successful ? 200 : 404;

  res.status(status).json({
    status,
  });
};

// endregion DELETE /integrations/slack/:id

export const postSlackPreview = async (
  req: AuthRequest<SlackNotificationPreviewBody>,
  res: Response,
) => {
  const { message, card } = await buildSlackSettingsPreview(
    getContextFromReq(req),
    req.body.eventName,
    req.body.notificationSettings,
  );
  res.setHeader("Cache-Control", "no-store");
  res.json({
    message,
    image: card ? `data:image/png;base64,${card.png.toString("base64")}` : null,
  });
};
export const postSlackTest = async (
  req: AuthRequest<SlackNotificationPreviewBody, { id: string }>,
  res: Response,
) => {
  const result = await sendSlackSettingsTest(
    getContextFromReq(req),
    req.params.id,
    req.body.eventName,
    req.body.notificationSettings,
  );
  res.json(result);
};

// region /integrations/slack/notifications (separate notifications app)

function assertCanManageIntegrations(req: AuthRequest) {
  const context = getContextFromReq(req);
  if (!context.permissions.canManageIntegrations()) {
    context.permissions.throwPermissionError();
  }
  return context;
}

export const getSlackNotificationsApp = async (
  req: AuthRequest,
  res: Response,
) => {
  const context = assertCanManageIntegrations(req);
  return res.json({
    configured: isSlackNotificationsConfigured(),
    connections: await listSlackNotificationsConnections(context),
  });
};

export const postSlackNotificationsConnect = async (
  req: AuthRequest<{ teamId?: string }>,
  res: Response,
) => {
  const context = assertCanManageIntegrations(req);
  return res.json({
    url: getSlackNotificationsAuthorizeUrl(context, req.body.teamId),
  });
};

export const postSlackNotificationsOAuthCallback = async (
  req: AuthRequest<{ code: string; state: string }>,
  res: Response,
) => {
  const context = assertCanManageIntegrations(req);
  return res.json({
    slackConnection: await completeSlackNotificationsInstall({
      context,
      code: req.body.code,
      state: req.body.state,
    }),
  });
};

export const postSlackNotificationsOAuthInstall = async (
  req: AuthRequest<{ code: string }>,
  res: Response,
) => {
  const context = assertCanManageIntegrations(req);
  return res.json({
    slackConnection: await completeSlackNotificationsInstall({
      context,
      code: req.body.code,
    }),
  });
};

export const deleteSlackNotificationsConnection = async (
  req: AuthRequest<unknown, { teamId: string }>,
  res: Response,
) => {
  const context = assertCanManageIntegrations(req);
  return res.json({
    deleted: await disconnectSlackNotifications(context, req.params.teamId),
  });
};

// endregion /integrations/slack/notifications
