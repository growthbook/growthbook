import { purposeFilter } from "back-end/src/models/SlackWorkspaceConnectionModel";
import {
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
  const linked = {
    configured: true,
    connections: [notifications],
    links: [link],
    userId: "u_guy",
  };
  const cases: [
    string,
    Partial<Parameters<typeof slackDmTarget>[0]>,
    boolean,
  ][] = [
    [
      "both apps installed for one org coexist",
      { connections: [assistant, notifications] },
      true,
    ],
    ["only GrowthBot installed", { connections: [assistant] }, false],
    ["user not linked", { links: [] }, false],
    [
      "linked in another workspace",
      { links: [{ ...link, slackTeamId: "T2" }] },
      false,
    ],
    ["app credentials missing", { configured: false }, false],
  ];
  it.each(cases)("%s", (label, over, expected) => {
    expect(slackDmTarget({ ...linked, ...over }) !== null).toBe(expected);
  });
});

describe("slack blocks", () => {
  it("escapes the title", () => {
    expect(
      slackBlocks(
        { title: "Priya asked you to review <x> & y", icon: "eye" },
        null,
        null,
      )[0],
    ).toMatchObject({
      text: { text: "*Priya asked you to review &lt;x&gt; &amp; y*" },
    });
  });
});
