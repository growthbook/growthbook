import {
  notificationTypes,
  type NotificationRecipient,
} from "shared/validators";
import type { Context } from "back-end/src/models/BaseModel";
import { getDefinition } from "back-end/src/notifications/registry";
import {
  emailChannel,
  emailStateForUser,
} from "back-end/src/notifications/channels/email";
import {
  slackBlocks,
  slackDmChannel,
} from "back-end/src/notifications/channels/slackDm";
import { plainDetail, slackDetail } from "back-end/src/notifications/mentions";
import type {
  Hydrated,
  ItemEvent,
  NotificationEvent,
  Rendered,
} from "back-end/src/notifications/types";
import { getUserById, getUsersByIds } from "back-end/src/models/UserModel";
import {
  isEmailEnabled,
  sendNotificationEmail,
} from "back-end/src/services/email";
import {
  lookupSlackUserByEmail,
  openSlackDirectMessage,
  postSlackMessageResult,
} from "back-end/src/services/slack/slackWebApi";
import { slackEmailCache } from "back-end/src/notifications/slackUsers";
import "back-end/src/notifications/definitions";
import { rowContext } from "back-end/src/notifications/hydrate";
import { entity, ev, guy, platform, row } from "./fixtures";

jest.mock("back-end/src/models/UserModel", () => ({
  getUserById: jest.fn(),
  getUsersByIds: jest.fn(),
}));
jest.mock("back-end/src/services/email", () => ({
  isEmailEnabled: jest.fn(),
  sendNotificationEmail: jest.fn(),
}));
jest.mock("back-end/src/services/slack/slackWebApi", () => ({
  lookupSlackUserByEmail: jest.fn(),
  openSlackDirectMessage: jest.fn(),
  postSlackMessageResult: jest.fn(),
}));
jest.mock("back-end/src/services/slackNotificationsApp", () => ({
  isSlackNotificationsConfigured: () => true,
}));
jest.mock("back-end/src/util/slackToken", () => ({
  decryptSlackBotToken: () => "xoxb-test",
}));

const BODY = "Can [@Ana](mention:user/u_ana) check this?\nSecond line";
const feature: Hydrated = {
  name: "checkout-flow",
  title: "Raise rollout",
  exists: true,
  canView: true,
};
const priyaH: Hydrated = { name: "Priya", exists: true, canView: true };
const platformH: Hydrated = { name: "Platform", exists: true, canView: true };

function render(
  type: string,
  e: NotificationEvent,
  recipient: NotificationRecipient = guy,
): Rendered {
  const def = getDefinition(type);
  if (!def) throw new Error(`missing ${type}`);
  return def.render(e, feature, {
    recipient,
    actor: priyaH,
    team: recipient.type === "team" ? platformH : null,
  });
}

const comment = { commentId: "c1", reviewComment: BODY };

const item = (
  topic: ItemEvent["topic"],
  says: Pick<ItemEvent["says"], "active" | "passive">,
): ItemEvent => {
  const { id, date, name, actor, actorId, entity } = ev("published");
  return {
    id,
    date,
    name,
    actor,
    actorId,
    entity,
    topic,
    says: { icon: "", detail: null, ...says },
    version: null,
    participants: [],
    projects: [],
    deletedName: null,
  };
};

// Every type, as each channel would send it.
const cases: [string, string, NotificationEvent, NotificationRecipient][] = [
  [
    "watched.rollout",
    "Priya published changes to checkout-flow (Raise rollout)",
    ev("published"),
    guy,
  ],
  [
    "watched.lifecycle",
    "checkout-flow (Raise rollout) was archived",
    {
      ...item("watched.lifecycle", {
        active: "archived",
        passive: "was archived",
      }),
      actor: { type: "system" },
    },
    guy,
  ],
  [
    "watched.results",
    "checkout-flow (Raise rollout) is ready to ship",
    item("watched.results", { active: null, passive: "is ready to ship" }),
    guy,
  ],
  [
    "watched.health",
    "checkout-flow (Raise rollout) has no data",
    item("watched.health", { active: null, passive: "has no data" }),
    guy,
  ],
  [
    "watched.details",
    "Priya edited checkout-flow (Raise rollout)",
    item("watched.details", { active: "edited", passive: "was edited" }),
    guy,
  ],
  [
    "reviews.requested",
    "Priya asked you to review checkout-flow (Raise rollout)",
    ev("reviewRequested"),
    guy,
  ],
  [
    "reviews.requested",
    "Priya asked you to review checkout-flow (Raise rollout) again",
    ev("reviewersChanged", { reRequested: [guy] }),
    guy,
  ],
  [
    "reviews.requested",
    "Priya asked Platform to review checkout-flow (Raise rollout) again",
    ev("reviewersChanged", { reRequested: [platform] }),
    platform,
  ],
  [
    "reviews.verdict",
    "Priya approved checkout-flow (Raise rollout)",
    ev("approved", { reviewComment: BODY }),
    guy,
  ],
  [
    "reviews.verdict",
    "Priya requested changes on checkout-flow (Raise rollout)",
    ev("changesRequested", { reviewComment: BODY }),
    guy,
  ],
  [
    "reviews.retracted",
    "Priya withdrew their review of checkout-flow (Raise rollout)",
    ev("reviewRetracted"),
    guy,
  ],
  [
    "reviews.commented",
    "Priya commented on checkout-flow (Raise rollout)",
    ev("commented", comment),
    guy,
  ],
  [
    "mentions.created",
    "Priya mentioned you on checkout-flow (Raise rollout)",
    ev("commented", { ...comment, mentioned: [guy] }),
    guy,
  ],
  [
    "mentions.created",
    "Priya mentioned Platform on checkout-flow (Raise rollout)",
    ev("commented", { ...comment, mentioned: [platform] }),
    platform,
  ],
  [
    "reviews.published",
    "Priya published checkout-flow (Raise rollout)",
    ev("published"),
    guy,
  ],
  [
    "reviews.discarded",
    "Priya discarded checkout-flow (Raise rollout)",
    ev("discarded"),
    guy,
  ],
  [
    "reviews.recalled",
    "Priya recalled the review of checkout-flow (Raise rollout)",
    ev("recalled"),
    guy,
  ],
];

describe("channel rendering", () => {
  it("covers every notification type", () => {
    expect([...new Set(cases.map(([type]) => type))].sort()).toEqual(
      [...notificationTypes].sort(),
    );
  });

  it.each(cases)("%s: %s", (type, title, e, recipient) => {
    const rendered = render(type, e, recipient);
    expect(rendered.title).toBe(title);
    const blocks = slackBlocks(rendered, null, "https://app/x");
    // The draft title moves to the context line.
    expect(blocks[0]).toEqual({
      type: "section",
      text: {
        type: "mrkdwn",
        text: `*${title.replace(" (Raise rollout)", "")}*`,
      },
    });
    expect(blocks[blocks.length - 1]).toMatchObject({ type: "actions" });
  });

  it("shows the comment text from the event, mentions per channel", () => {
    const rendered = render("reviews.commented", ev("commented", comment));
    expect(rendered.detail).toBe(BODY);
    expect(plainDetail(rendered.detail)).toBe(
      "Can @Ana check this?\nSecond line",
    );
    const detail = slackDetail(
      rendered.detail ?? "",
      new Map([["u_ana", "U_ANA"]]),
    );
    expect(slackBlocks(rendered, detail, null)[1]).toEqual({
      type: "section",
      text: {
        type: "mrkdwn",
        text: "> Can <@U_ANA> check this?\n> Second line",
      },
    });
  });

  it("shows the edited text once the edit event folds in", () => {
    const rendered = render(
      "reviews.commented",
      ev("commentEdited", {
        ...comment,
        reviewComment: "Fixed the typo",
        previousComment: BODY,
      }),
    );
    expect(rendered.detail).toBe("Fixed the typo");
  });
});

const ctx = {
  userId: "u_guy",
  org: { id: "org_notif", members: [{ id: "u_guy" }, { id: "u_ana" }] },
  models: {
    slackWorkspaceConnections: {
      dangerousGetForPurpose: jest.fn(async () => [
        {
          teamId: "T1",
          purpose: "notifications",
          encryptedBotAccessToken: "enc",
        },
      ]),
    },
    slackUserLinks: {
      getCurrentUserLinks: jest.fn(async () => [
        { slackTeamId: "T1", slackUserId: "U_GUY", growthbookUserId: "u_guy" },
      ]),
      getSlackUserIdsInTeam: jest.fn(async () => new Map([["u_ana", "U_ANA"]])),
    },
  },
} as unknown as Context;

describe("row context", () => {
  it("names the draft by its live title and version", () => {
    expect(rowContext(entity, feature)).toEqual({
      name: "checkout-flow",
      title: "Raise rollout",
      version: "v5",
    });
    expect(
      rowContext(
        { type: "saved-group", id: "grp_1", revisionId: "rev_1" },
        { name: "Beta", version: 3, exists: true, canView: true },
      ),
    ).toEqual({ name: "Beta", title: null, version: "v3" });
    expect(
      rowContext(
        { type: "constant", id: "c_1", revisionId: "rev_1" },
        { name: "Limit", exists: true, canView: true },
      ),
    ).toEqual({ name: "Limit", title: null, version: null });
  });

  it("is null for a draft the recipient cannot see", () => {
    expect(rowContext(entity, { ...feature, canView: false })).toBe(null);
    expect(rowContext(entity, { ...feature, exists: false })).toBe(null);
  });
});

const context = {
  name: "checkout-flow",
  title: "Raise rollout",
  version: "v5",
};

describe("slack layout", () => {
  it("bold sentence, quoted comment, Review button, muted draft line", () => {
    const rendered = render("reviews.requested", ev("reviewRequested"));
    expect(
      slackBlocks(rendered, "Can <@U_ANA> check?", "https://app/r", context),
    ).toEqual([
      {
        type: "section",
        text: {
          type: "mrkdwn",
          text: "*Priya asked you to review checkout-flow*",
        },
      },
      {
        type: "section",
        text: { type: "mrkdwn", text: "> Can <@U_ANA> check?" },
      },
      {
        type: "actions",
        elements: [
          {
            type: "button",
            text: { type: "plain_text", text: "Review" },
            url: "https://app/r",
          },
        ],
      },
      {
        type: "context",
        elements: [
          { type: "mrkdwn", text: "checkout-flow · Raise rollout · v5" },
        ],
      },
    ]);
  });

  it("drops the draft line when there is nothing to show", () => {
    const rendered = render("reviews.requested", ev("reviewRequested"));
    const types = slackBlocks(rendered, null, null, null).map((b) => b.type);
    expect(types).toEqual(["section"]);
  });
});

describe("channel delivery", () => {
  beforeEach(() => jest.clearAllMocks());

  it("emails the title and the comment with plain mentions", async () => {
    jest.mocked(isEmailEnabled).mockReturnValue(true);
    jest.mocked(getUserById).mockResolvedValue({
      id: "u_guy",
      email: "guy@example.com",
      verified: true,
    } as Awaited<ReturnType<typeof getUserById>>);
    const rendered = render(
      "mentions.created",
      ev("commented", { ...comment, mentioned: [guy] }),
    );
    expect(await emailChannel.isAvailable(ctx, "u_guy")).toBe(true);
    expect(
      await emailChannel.deliver(ctx, {
        row: row({ type: "mentions.created", commentId: "c1" }),
        userId: "u_guy",
        rendered,
        url: "https://app/x",
        context,
      }),
    ).toBe("sent");
    expect(sendNotificationEmail).toHaveBeenCalledWith({
      to: "guy@example.com",
      title: "Priya mentioned you on checkout-flow",
      context: "Raise rollout · v5",
      body: "Can @Ana check this?\nSecond line",
      url: "https://app/x",
      opens: "Open review",
    });
  });

  it("skips, not sends, to a user deleted after the check", async () => {
    jest.mocked(isEmailEnabled).mockReturnValue(true);
    jest.mocked(getUserById).mockResolvedValue(null);
    expect(
      await emailChannel.deliver(ctx, {
        row: row(),
        userId: "u_guy",
        rendered: render("reviews.requested", ev("reviewRequested")),
        url: null,
        context: null,
      }),
    ).toBe("unavailable");
    expect(sendNotificationEmail).not.toHaveBeenCalled();
  });

  it("is not available for an unverified email", async () => {
    jest.mocked(isEmailEnabled).mockReturnValue(true);
    jest.mocked(getUserById).mockResolvedValue({
      id: "u_guy",
      email: "guy@example.com",
      verified: false,
    } as Awaited<ReturnType<typeof getUserById>>);
    expect(await emailChannel.isAvailable(ctx, "u_guy")).toBe(false);
    expect((await emailStateForUser("u_guy")).state).toBe("unverified");

    // The server's problem comes first: verifying wouldn't help yet.
    jest.mocked(isEmailEnabled).mockReturnValue(false);
    expect((await emailStateForUser("u_guy")).state).toBe("not-configured");
  });

  it("DMs the linked user with real Slack mentions", async () => {
    jest.mocked(getUsersByIds).mockResolvedValue([]);
    jest.mocked(openSlackDirectMessage).mockResolvedValue("D1");
    jest.mocked(postSlackMessageResult).mockResolvedValue({ ok: true });
    const rendered = render(
      "reviews.requested",
      ev("reviewersChanged", { reRequested: [guy], reviewComment: BODY }),
    );
    await slackDmChannel.deliver(ctx, {
      row: row(),
      userId: "u_guy",
      rendered,
      url: "https://app/x",
      context,
    });
    expect(openSlackDirectMessage).toHaveBeenCalledWith({
      token: "xoxb-test",
      slackUserId: "U_GUY",
    });
    const args = jest.mocked(postSlackMessageResult).mock.calls[0][0];
    expect(args.text).toBe("Priya asked you to review checkout-flow again");
    expect(JSON.stringify(args.blocks)).toContain("<@U_ANA>");
    expect(JSON.stringify(args.blocks)).toContain(
      "checkout-flow · Raise rollout · v5",
    );
  });
});

describe("slack email lookup", () => {
  // No explicit link: the DM target comes from the verified email.
  const unlinked = {
    ...ctx,
    models: {
      ...ctx.models,
      slackUserLinks: {
        ...ctx.models.slackUserLinks,
        getCurrentUserLinks: jest.fn(async () => []),
      },
    },
  } as unknown as Context;
  const deliverTo = () =>
    slackDmChannel.deliver(unlinked, {
      row: row(),
      userId: "u_guy",
      rendered: render("reviews.requested", ev("reviewRequested")),
      url: null,
      context: null,
    });

  beforeEach(() => {
    jest.clearAllMocks();
    slackEmailCache.clear();
    jest.mocked(getUserById).mockResolvedValue({
      id: "u_guy",
      email: "guy@example.com",
      verified: true,
    } as Awaited<ReturnType<typeof getUserById>>);
    jest.mocked(openSlackDirectMessage).mockResolvedValue("D1");
    jest.mocked(postSlackMessageResult).mockResolvedValue({ ok: true });
  });

  it("throws when the lookup fails, so the send is tried again", async () => {
    jest.mocked(lookupSlackUserByEmail).mockResolvedValue(undefined);
    await expect(
      slackDmChannel.isAvailable(unlinked, "u_guy"),
    ).rejects.toThrow();
    await expect(deliverTo()).rejects.toThrow();
    expect(openSlackDirectMessage).not.toHaveBeenCalled();
  });

  it("is unavailable when no Slack user has the email, and skips the send", async () => {
    jest.mocked(lookupSlackUserByEmail).mockResolvedValue(null);
    expect(await slackDmChannel.isAvailable(unlinked, "u_guy")).toBe(false);
    expect(await deliverTo()).toBe("unavailable");
    expect(openSlackDirectMessage).not.toHaveBeenCalled();
  });

  it("DMs the Slack user the email finds", async () => {
    jest.mocked(lookupSlackUserByEmail).mockResolvedValue("U_BY_EMAIL");
    expect(await slackDmChannel.isAvailable(unlinked, "u_guy")).toBe(true);
    expect(await deliverTo()).toBe("sent");
    expect(openSlackDirectMessage).toHaveBeenCalledWith({
      token: "xoxb-test",
      slackUserId: "U_BY_EMAIL",
    });
  });
});
