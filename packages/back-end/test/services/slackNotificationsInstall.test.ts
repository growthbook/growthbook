import { purposeFilter } from "back-end/src/models/SlackWorkspaceConnectionModel";
import {
  escapeMrkdwn,
  slackBlocks,
  slackDmTarget,
} from "back-end/src/notifications/channels/slackDm";

describe("Slack connections by purpose", () => {
  it("treats rows without a stored purpose as GrowthBot's", () => {
    expect(purposeFilter("assistant")).toEqual({
      purpose: { $in: ["assistant", null] },
    });
    expect(purposeFilter("notifications")).toEqual({
      purpose: "notifications",
    });
  });
});

describe("slack-dm availability", () => {
  const notifications = { teamId: "T1", purpose: "notifications" as const };
  const assistant = { teamId: "T1", purpose: "assistant" as const };
  const link = {
    slackTeamId: "T1",
    slackUserId: "U1",
    growthbookUserId: "u_guy",
  };
  const cases: [string, Parameters<typeof slackDmTarget>[0], boolean][] = [
    [
      "app installed and user linked",
      {
        configured: true,
        connections: [notifications],
        links: [link],
        userId: "u_guy",
      },
      true,
    ],
    [
      "both apps installed for one org coexist",
      {
        configured: true,
        connections: [assistant, notifications],
        links: [link],
        userId: "u_guy",
      },
      true,
    ],
    [
      "only GrowthBot installed",
      {
        configured: true,
        connections: [assistant],
        links: [link],
        userId: "u_guy",
      },
      false,
    ],
    [
      "notifications app revoked, GrowthBot stays",
      {
        configured: true,
        connections: [assistant],
        links: [link],
        userId: "u_guy",
      },
      false,
    ],
    [
      "user not linked",
      {
        configured: true,
        connections: [notifications],
        links: [],
        userId: "u_guy",
      },
      false,
    ],
    [
      "linked in another workspace",
      {
        configured: true,
        connections: [notifications],
        links: [{ ...link, slackTeamId: "T2" }],
        userId: "u_guy",
      },
      false,
    ],
    [
      "app credentials missing",
      {
        configured: false,
        connections: [notifications],
        links: [link],
        userId: "u_guy",
      },
      false,
    ],
  ];
  it.each(cases)("%s", (label, input, expected) => {
    expect(slackDmTarget(input) !== null).toBe(expected);
  });

  it("targets the linked Slack user", () => {
    expect(
      slackDmTarget({
        configured: true,
        connections: [notifications],
        links: [link],
        userId: "u_guy",
      }),
    ).toEqual({ teamId: "T1", slackUserId: "U1" });
  });
});

describe("slack blocks", () => {
  it("escapes text and links the button", () => {
    const blocks = slackBlocks(
      { title: "Priya asked you to review <x> & y", icon: "eye" },
      "LGTM",
      "https://app.example.com/reviews/feature/x/5",
    );
    expect(blocks).toHaveLength(3);
    expect(escapeMrkdwn("<a> & b")).toBe("&lt;a&gt; &amp; b");
    expect(JSON.stringify(blocks)).toContain(
      "https://app.example.com/reviews/feature/x/5",
    );
  });
});
