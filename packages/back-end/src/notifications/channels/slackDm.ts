import type {
  SlackUserLinkInterface,
  SlackWorkspaceConnectionInterface,
} from "shared/validators";
import type { Context } from "back-end/src/models/BaseModel";
import { decryptSlackBotToken } from "back-end/src/util/slackToken";
import { getUserById, getUsersByIds } from "back-end/src/models/UserModel";
import {
  lookupSlackUserByEmail,
  openSlackDirectMessage,
  postSlackMessageResult,
} from "back-end/src/services/slack/slackWebApi";
import { isSlackNotificationsConfigured } from "back-end/src/services/slackNotificationsApp";
import { registerChannel } from "back-end/src/notifications/registry";
import type {
  Channel,
  Rendered,
  RowContext,
} from "back-end/src/notifications/types";
import {
  contextLine,
  headline,
} from "back-end/src/notifications/definitions/reviews.shared";
import {
  escapeMrkdwn,
  parseMentions,
  slackDetail,
} from "back-end/src/notifications/mentions";
import {
  lookupEmail,
  resolveSlackUserIds,
  type SlackEmailLookup,
} from "back-end/src/notifications/slackUsers";

// Available only with the notifications app installed for this org AND the
// user found in that same workspace: by an explicit link first, else by
// verified email. GrowthBot's connection never counts.
export function slackDmTarget({
  configured,
  connections,
  links,
  userId,
  emailMatches = new Map(),
}: {
  configured: boolean;
  connections: Pick<SlackWorkspaceConnectionInterface, "teamId" | "purpose">[];
  links: Pick<
    SlackUserLinkInterface,
    "slackTeamId" | "slackUserId" | "growthbookUserId"
  >[];
  userId: string;
  // teamId -> this user's email match (see resolveSlackUserIds).
  emailMatches?: Map<string, string | null>;
}): { teamId: string; slackUserId: string } | null {
  if (!configured) return null;
  for (const connection of connections) {
    if (connection.purpose !== "notifications") continue;
    const link = links.find(
      (l) =>
        l.slackTeamId === connection.teamId && l.growthbookUserId === userId,
    );
    if (link)
      return { teamId: connection.teamId, slackUserId: link.slackUserId };
    const matched = emailMatches.get(connection.teamId);
    if (matched) return { teamId: connection.teamId, slackUserId: matched };
  }
  return null;
}

// Slack quotes one line per ">".
const quote = (text: string) =>
  text
    .split("\n")
    .map((line) => `> ${line}`)
    .join("\n");

// detail is already mrkdwn (see slackDetail).
export function slackBlocks(
  rendered: Rendered,
  detail: string | null,
  url: string | null,
  context: RowContext | null = null,
) {
  const body = rendered.body ? escapeMrkdwn(rendered.body) : null;
  const where = context
    ? contextLine([context.name, context.title, context.version])
    : null;
  return [
    {
      type: "section",
      text: { type: "mrkdwn", text: `*${escapeMrkdwn(headline(rendered))}*` },
    },
    ...(body || detail
      ? [
          {
            type: "section",
            text: { type: "mrkdwn", text: body ?? quote(detail ?? "") },
          },
        ]
      : []),
    ...(url
      ? [
          {
            type: "actions",
            elements: [
              {
                type: "button",
                text: { type: "plain_text", text: rendered.opens ?? "Review" },
                url,
              },
            ],
          },
        ]
      : []),
    ...(where
      ? [
          {
            type: "context",
            elements: [{ type: "mrkdwn", text: escapeMrkdwn(where) }],
          },
        ]
      : []),
  ];
}

export { escapeMrkdwn };

// Slack allows about one message a second per workspace; serialize per team
// in this process. Multiple instances rely on the job's retry.
const queues = new Map<string, Promise<unknown>>();
const SPACING_MS = 1100;

function serializePerTeam<T>(teamId: string, fn: () => Promise<T>): Promise<T> {
  const prior = queues.get(teamId) ?? Promise.resolve();
  const next = prior
    .catch(() => undefined)
    .then(async () => {
      try {
        return await fn();
      } finally {
        await new Promise((r) => setTimeout(r, SPACING_MS));
      }
    });
  queues.set(teamId, next);
  next
    .finally(() => {
      if (queues.get(teamId) === next) queues.delete(teamId);
    })
    .catch(() => undefined);
  return next;
}

function emailLookupFor(
  connection: Pick<
    SlackWorkspaceConnectionInterface,
    "encryptedBotAccessToken"
  >,
): SlackEmailLookup {
  const token = decryptSlackBotToken(connection.encryptedBotAccessToken);
  return async (email) =>
    token ? lookupSlackUserByEmail({ token, email }) : undefined;
}

type SlackTargetArgs = Parameters<typeof slackState>[0];

async function loadSlackTarget(
  ctx: Context,
  userId: string,
): Promise<{
  args: SlackTargetArgs;
  connections: SlackWorkspaceConnectionInterface[];
}> {
  const configured = isSlackNotificationsConfigured();
  const connections = configured
    ? await ctx.models.slackWorkspaceConnections.dangerousGetForPurpose(
        "notifications",
      )
    : [];
  const args: SlackTargetArgs = {
    configured,
    connections,
    links: [],
    userId,
  };
  if (!connections.length) return { args, connections };
  if (ctx.userId === userId) {
    args.links = await ctx.models.slackUserLinks.getCurrentUserLinks();
  }
  if (slackDmTarget(args)) return { args, connections };

  const user = await getUserById(userId);
  args.emailVerified = !!user && lookupEmail(user) !== null;
  if (!user || !args.emailVerified) return { args, connections };
  const emailMatches = new Map<string, string | null>();
  for (const connection of connections) {
    const resolved = await resolveSlackUserIds({
      teamId: connection.teamId,
      users: [user],
      links: new Map(),
      lookup: emailLookupFor(connection),
    });
    const match = resolved.get(userId);
    if (match !== undefined) emailMatches.set(connection.teamId, match);
  }
  args.emailMatches = emailMatches;
  return { args, connections };
}

// No target, and a workspace's email lookup failed rather than finding no
// Slack user: the answer is unknown, not "unavailable".
export function slackLookupFailed(args: SlackTargetArgs): boolean {
  if (slackDmTarget(args) || args.emailVerified !== true) return false;
  return args.connections.some(
    (c) => c.purpose === "notifications" && !args.emailMatches?.has(c.teamId),
  );
}

// Throws on a failed lookup, so a send is tried again instead of skipped.
async function resolveTarget(ctx: Context, userId: string) {
  const { args, connections } = await loadSlackTarget(ctx, userId);
  if (slackLookupFailed(args)) throw new Error("Slack user lookup failed");
  return { target: slackDmTarget(args), connections };
}

async function mentionedSlackUserIds(
  ctx: Context,
  connection: SlackWorkspaceConnectionInterface,
  userIds: string[],
): Promise<Map<string, string>> {
  const memberIds = userIds.filter((id) =>
    ctx.org.members.some((m) => m.id === id),
  );
  if (!memberIds.length) return new Map();
  const [links, users] = await Promise.all([
    ctx.models.slackUserLinks.getSlackUserIdsInTeam(
      connection.teamId,
      memberIds,
    ),
    getUsersByIds(memberIds),
  ]);
  const resolved = await resolveSlackUserIds({
    teamId: connection.teamId,
    users: memberIds.map(
      (id) => users.find((u) => u.id === id) ?? { id, email: null },
    ),
    links,
    lookup: emailLookupFor(connection),
  });
  const out = new Map<string, string>();
  for (const [id, slackUserId] of resolved) {
    if (slackUserId) out.set(id, slackUserId);
  }
  return out;
}

export type SlackNotificationsState = {
  slack: "linked" | "unlinked" | "not-installed";
  // Why an installed workspace has no Slack user for them.
  reason?: "no-slack-user" | "unverified-email" | "lookup-failed";
  workspaceName?: string;
  slackHandle?: string;
};

// Pure half of slackStateForUser.
export function slackState({
  emailVerified,
  ...args
}: Omit<Parameters<typeof slackDmTarget>[0], "connections"> & {
  connections: Pick<
    SlackWorkspaceConnectionInterface,
    "teamId" | "purpose" | "teamName"
  >[];
  emailVerified?: boolean;
}): SlackNotificationsState {
  const installed = args.configured
    ? args.connections.filter((c) => c.purpose === "notifications")
    : [];
  if (!installed.length) return { slack: "not-installed" };
  const target = slackDmTarget(args);
  const connection =
    installed.find((c) => c.teamId === target?.teamId) ?? installed[0];
  const workspace = connection.teamName
    ? { workspaceName: connection.teamName }
    : {};
  if (target) return { slack: "linked", ...workspace };
  const reason: SlackNotificationsState["reason"] =
    emailVerified === false
      ? "unverified-email"
      : installed.some((c) => args.emailMatches?.get(c.teamId) === null)
        ? "no-slack-user"
        : "lookup-failed";
  return { slack: "unlinked", reason, ...workspace };
}

export async function slackStateForUser(
  ctx: Context,
  userId: string,
): Promise<SlackNotificationsState> {
  return slackState((await loadSlackTarget(ctx, userId)).args);
}

export const slackDmChannel: Channel = {
  id: "slack-dm",
  isAvailable: async (ctx, userId) =>
    (await resolveTarget(ctx, userId)).target !== null,
  deliver: async (ctx, { userId, rendered, url, context }) => {
    const { target, connections } = await resolveTarget(ctx, userId);
    if (!target) return "unavailable";
    const connection = connections.find((c) => c.teamId === target.teamId);
    const token = connection
      ? decryptSlackBotToken(connection.encryptedBotAccessToken)
      : null;
    if (!connection || !token) {
      throw new Error("Slack notifications token unavailable");
    }
    const mentioned = rendered.detail
      ? parseMentions(rendered.detail).flatMap((m) =>
          m.type === "user" ? [m.userId] : [],
        )
      : [];
    const detail = rendered.detail
      ? slackDetail(
          rendered.detail,
          await mentionedSlackUserIds(ctx, connection, mentioned),
        )
      : null;
    await serializePerTeam(target.teamId, async () => {
      const channel = await openSlackDirectMessage({
        token,
        slackUserId: target.slackUserId,
      });
      if (!channel) throw new Error("Could not open a Slack DM");
      const result = await postSlackMessageResult({
        token,
        channel,
        text: headline(rendered),
        blocks: slackBlocks(rendered, detail, url, context),
      });
      if (!result.ok) {
        throw new Error(`Slack DM failed: ${result.error ?? "unknown error"}`);
      }
    });
    return "sent";
  },
};

registerChannel(slackDmChannel);
