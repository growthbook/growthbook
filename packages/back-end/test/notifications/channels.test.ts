import {
  notificationTypes,
  type NotificationRecipient,
} from "shared/validators";
import type { Context } from "back-end/src/models/BaseModel";
import { getDefinition } from "back-end/src/notifications/registry";
import { emailChannel } from "back-end/src/notifications/channels/email";
import {
  slackBlocks,
  slackDmChannel,
} from "back-end/src/notifications/channels/slackDm";
import { plainDetail, slackDetail } from "back-end/src/notifications/mentions";
import type {
  Hydrated,
  Rendered,
  RevisionEvent,
} from "back-end/src/notifications/types";
import { getUserById, getUsersByIds } from "back-end/src/models/UserModel";
import {
  isEmailEnabled,
  sendNotificationEmail,
} from "back-end/src/services/email";
import {
  openSlackDirectMessage,
  postSlackMessageResult,
} from "back-end/src/services/slack/slackWebApi";
import "back-end/src/notifications/definitions";
import { ev, guy, platform, row } from "./fixtures";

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
  e: RevisionEvent,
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

// Every type, as each channel would send it.
const cases: [string, string, RevisionEvent, NotificationRecipient][] = [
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
    expect(blocks[0]).toEqual({
      type: "section",
      text: { type: "mrkdwn", text: `*${title}*` },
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
    await emailChannel.deliver(ctx, {
      row: row({ type: "mentions.created", commentId: "c1" }),
      userId: "u_guy",
      rendered,
      url: "https://app/x",
    });
    expect(sendNotificationEmail).toHaveBeenCalledWith({
      to: "guy@example.com",
      title: "Priya mentioned you on checkout-flow (Raise rollout)",
      body: "Can @Ana check this?\nSecond line",
      url: "https://app/x",
    });
  });

  it("is not available for an unverified email", async () => {
    jest.mocked(isEmailEnabled).mockReturnValue(true);
    jest.mocked(getUserById).mockResolvedValue({
      id: "u_guy",
      email: "guy@example.com",
      verified: false,
    } as Awaited<ReturnType<typeof getUserById>>);
    expect(await emailChannel.isAvailable(ctx, "u_guy")).toBe(false);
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
    });
    expect(openSlackDirectMessage).toHaveBeenCalledWith({
      token: "xoxb-test",
      slackUserId: "U_GUY",
    });
    const args = jest.mocked(postSlackMessageResult).mock.calls[0][0];
    expect(args.text).toBe(
      "Priya asked you to review checkout-flow (Raise rollout) again",
    );
    expect(JSON.stringify(args.blocks)).toContain("<@U_ANA>");
  });
});
