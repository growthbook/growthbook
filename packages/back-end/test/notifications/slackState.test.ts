import {
  slackDmTarget,
  slackLookupFailed,
  slackState,
} from "back-end/src/notifications/channels/slackDm";
import { mentionedRefs } from "back-end/src/events/reviewSnapshots";
import type { Context } from "back-end/src/models/BaseModel";

const notifications = {
  teamId: "T1",
  purpose: "notifications" as const,
  teamName: "Acme",
};
const assistant = { teamId: "T2", purpose: "assistant" as const };
const link = {
  slackTeamId: "T1",
  slackUserId: "U1",
  growthbookUserId: "u_bob",
};

describe("slackState", () => {
  it("is not installed without the app or its connection", () => {
    expect(
      slackState({
        configured: false,
        connections: [notifications],
        links: [link],
        userId: "u_bob",
      }),
    ).toEqual({ slack: "not-installed" });
    // GrowthBot's connection never counts.
    expect(
      slackState({
        configured: true,
        connections: [assistant],
        links: [link],
        userId: "u_bob",
      }),
    ).toEqual({ slack: "not-installed" });
  });

  it("tells linked from unlinked users in the workspace", () => {
    const args = { configured: true, connections: [notifications] };
    expect(slackState({ ...args, links: [link], userId: "u_bob" })).toEqual({
      slack: "linked",
      workspaceName: "Acme",
    });
    expect(
      slackState({
        ...args,
        links: [],
        userId: "u_dave",
        emailVerified: true,
        emailMatches: new Map([["T1", null]]),
      }),
    ).toEqual({
      slack: "unlinked",
      reason: "no-slack-user",
      workspaceName: "Acme",
    });
  });

  it("links by email when there is no explicit link", () => {
    const args = { configured: true, connections: [notifications] };
    expect(
      slackState({
        ...args,
        links: [],
        userId: "u_dave",
        emailVerified: true,
        emailMatches: new Map([["T1", "U9"]]),
      }),
    ).toEqual({ slack: "linked", workspaceName: "Acme" });
    expect(
      slackDmTarget({
        ...args,
        links: [link],
        userId: "u_bob",
        emailMatches: new Map([["T1", "U9"]]),
      }),
    ).toEqual({ teamId: "T1", slackUserId: "U1" });
  });

  it("says why a user is unlinked", () => {
    const args = {
      configured: true,
      connections: [notifications],
      links: [],
      userId: "u_dave",
    };
    expect(slackState({ ...args, emailVerified: false }).reason).toBe(
      "unverified-email",
    );
    expect(
      slackState({ ...args, emailVerified: true, emailMatches: new Map() })
        .reason,
    ).toBe("lookup-failed");
  });
});

describe("slackLookupFailed", () => {
  const args = {
    configured: true,
    connections: [notifications],
    links: [],
    userId: "u_dave",
    emailVerified: true,
  };

  it("is true only when a lookup failed and nothing else found them", () => {
    expect(slackLookupFailed({ ...args, emailMatches: new Map() })).toBe(true);
    expect(
      slackLookupFailed({ ...args, emailMatches: new Map([["T1", null]]) }),
    ).toBe(false);
    expect(
      slackLookupFailed({ ...args, emailMatches: new Map([["T1", "U9"]]) }),
    ).toBe(false);
    expect(
      slackLookupFailed({
        ...args,
        emailVerified: false,
        emailMatches: new Map(),
      }),
    ).toBe(false);
    expect(slackLookupFailed({ ...args, links: [link], userId: "u_bob" })).toBe(
      false,
    );
  });
});

describe("mentionedRefs", () => {
  it("keeps members and teams of this org only", () => {
    const context = {
      org: { members: [{ id: "u_ana" }] },
      teams: [{ id: "team_a" }],
    } as unknown as Pick<Context, "org" | "teams">;
    expect(
      mentionedRefs(
        context,
        "[@Ana](mention:user/u_ana) [@X](mention:user/u_x) [@A](mention:team/team_a) [@B](mention:team/team_b)",
      ),
    ).toEqual([
      { type: "user", userId: "u_ana" },
      { type: "team", teamId: "team_a" },
    ]);
  });
});
