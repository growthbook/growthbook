import { toRecipient } from "shared/validators";
import {
  buildRows,
  currentTeamIds,
  duplicateKeyOpIndexes,
  normalizeRecipients,
  planSends,
  pushChannelsFor,
  reopenRecipients,
  rowPushChannels,
  rowsToReopen,
  ruleFilter,
} from "back-end/src/notifications/pipeline";
import { foldOps } from "back-end/src/notifications/rowQueries";
import {
  entityFilter,
  foldFilter,
  foldKey,
  refKey,
} from "back-end/src/notifications/entities";
import { getDefinition } from "back-end/src/notifications/registry";
import "back-end/src/notifications/definitions";
import type { NotificationDefinition } from "back-end/src/notifications/types";
import {
  ORG,
  ana,
  dashboardUser,
  entity,
  ev,
  guy,
  platform,
  priya,
  row,
} from "./fixtures";

function def(type: string): NotificationDefinition {
  const d = getDefinition(type);
  if (!d) throw new Error(`missing ${type}`);
  return d;
}

const where = {
  type: "reviews.requested",
  "entity.type": "feature",
  "entity.id": "feat_x",
  "entity.version": 5,
};

describe("normalizeRecipients", () => {
  it("removes the actor and names each recipient once, in stored field order", () => {
    const out = normalizeRecipients(
      [priya, guy, { userId: "u_guy", type: "user" } as typeof guy, platform],
      "u_priya",
    );
    expect(out).toEqual([guy, platform]);
    expect(Object.keys(out[0])).toEqual(["type", "userId"]);
  });

  it("never expands a team into its members", () => {
    expect(normalizeRecipients([platform], null)).toEqual([platform]);
  });
});

describe("buildRows", () => {
  it("stores ids and a priority: recipient, type, entity, comment and event", () => {
    const e = ev("commented", { commentId: "c1", mentioned: [ana] });
    expect(buildRows(e, def("mentions.created"))).toEqual([
      {
        recipient: ana,
        priority: "important",
        type: "mentions.created",
        entity,
        commentId: "c1",
        eventId: e.id,
        eventDate: e.date,
      },
    ]);
  });

  it("keys only comment-following types on the comment", () => {
    const e = ev("reviewRequested", { commentId: "c1" });
    expect(buildRows(e, def("reviews.requested"))[0].commentId).toBe(null);
  });
});

describe("foldOps", () => {
  it("inserts when no row is open, else folds a different, not newer event", () => {
    const now = new Date("2026-10-22T10:00:00Z");
    const eventDate = new Date("2026-10-22T09:59:00Z");
    const [insert, fold] = foldOps(
      ORG,
      [
        {
          recipient: {
            teamId: "team_platform",
            type: "team",
          } as typeof platform,
          type: "reviews.requested",
          entity: {
            version: 5,
            id: "feat_x",
            type: "feature",
          } as typeof entity,
          commentId: null,
          eventId: "event-9",
          eventDate,
          priority: "normal",
        },
      ],
      now,
      () => "ntf_new",
    );
    const key = {
      organization: ORG,
      recipient: platform,
      type: "reviews.requested",
      entity,
      commentId: null,
      open: true,
    };
    const written = {
      priority: "normal",
      eventId: "event-9",
      eventDate,
      readBy: [],
      dateCreated: now,
      dateUpdated: now,
    };
    expect(insert).toEqual({
      updateOne: {
        filter: key,
        update: {
          $setOnInsert: {
            id: "ntf_new",
            resolvedAt: null,
            ...written,
            stateEventDate: eventDate,
          },
        },
        upsert: true,
      },
    });
    // The state date only moves forward: a newer event may hold the row open.
    // The new event shows as written, not under an edit of the one before.
    expect(fold).toEqual({
      updateOne: {
        filter: {
          ...key,
          eventId: { $ne: "event-9" },
          eventDate: { $not: { $gt: eventDate } },
        },
        update: {
          $set: written,
          $max: { stateEventDate: eventDate },
          $unset: { editEventId: "", editEventDate: "" },
        },
      },
    });
    // The filter's embedded documents become the inserted row: fixed order.
    const filter = (insert as { updateOne: { filter: Record<string, object> } })
      .updateOne.filter;
    expect(Object.keys(filter.recipient)).toEqual(["type", "teamId"]);
    expect(Object.keys(filter.entity)).toEqual(["type", "id", "version"]);
  });

  it("finds the ops that lost a concurrent insert race", () => {
    expect(
      duplicateKeyOpIndexes({
        writeErrors: [
          { code: 11000, index: 2 },
          { err: { code: 11000, index: 0 } },
          { code: 121, index: 1 },
        ],
      }),
    ).toEqual([2, 0]);
    expect(duplicateKeyOpIndexes(new Error("x"))).toEqual([]);
  });
});

describe("ruleFilter", () => {
  const requested = def("reviews.requested");

  it("reaches every row of the type on the entity", () => {
    expect(ruleFilter(requested, ev("published"), "entity")).toEqual(where);
  });

  it("reaches the reviewer's ask and the teams their verdict fulfilled", () => {
    const e = ev("approved", {
      actor: dashboardUser("u_guy"),
      actorId: "u_guy",
      fulfilledTeamIds: ["team_platform"],
    });
    expect(ruleFilter(requested, e, "reviewer")).toEqual({
      ...where,
      recipient: { $in: [guy, platform] },
    });
    // A key acting as itself answers nobody's ask.
    expect(
      ruleFilter(requested, ev("approved", { actorId: null }), "reviewer"),
    ).toBe(null);
  });

  it("reaches the asks the event removed", () => {
    const e = ev("reviewersChanged", { removed: [platform], added: [ana] });
    expect(ruleFilter(requested, e, "removed")).toEqual({
      ...where,
      recipient: { $in: [platform] },
    });
    expect(ruleFilter(requested, ev("reviewersChanged"), "removed")).toBe(null);
  });

  it("reaches the rows that came from the event's comment", () => {
    const commented = def("reviews.commented");
    expect(
      ruleFilter(
        commented,
        ev("commentDeleted", { commentId: "c1" }),
        "comment",
      ),
    ).toEqual({ ...where, type: "reviews.commented", commentId: "c1" });
    expect(ruleFilter(commented, ev("commentDeleted"), "comment")).toBe(null);
  });
});

describe("reopen", () => {
  const live = {
    name: "feat_x",
    exists: true,
    canView: true,
    status: "pending-review",
    fulfilledTeams: ["team_platform"],
  };

  it("keeps the user and the teams no verdict still satisfies", () => {
    const data = { type: "team" as const, teamId: "team_data" };
    expect(reopenRecipients([guy, platform, data], live)).toEqual([guy, data]);
  });

  it("reopens nothing on a closed or missing draft", () => {
    expect(reopenRecipients([guy], { ...live, status: "published" })).toEqual(
      [],
    );
    expect(reopenRecipients([guy], undefined)).toEqual([]);
  });

  it("reopens no ask that was withdrawn, nor on a draft out of review", () => {
    const asks = [guy, platform].map((r) => ({
      ...r,
      requestedByUserId: "u_priya",
      dateRequested: new Date(),
    }));
    expect(reopenRecipients([guy, ana], { ...live, asks })).toEqual([guy]);
    expect(reopenRecipients([guy], { ...live, asks, status: "draft" })).toEqual(
      [],
    );
  });

  it("reopens each recipient's latest settled ask, unless one is open", () => {
    const at = (h: number) => new Date(`2026-10-22T0${h}:00:00Z`);
    const rows = [
      row({ id: "old", open: false, resolvedAt: at(2), dateCreated: at(1) }),
      row({ id: "new", open: false, resolvedAt: at(4), dateCreated: at(3) }),
      row({ id: "t_open", recipient: platform }),
      row({
        id: "t_old",
        recipient: platform,
        open: false,
        resolvedAt: at(2),
      }),
    ];
    expect(rowsToReopen(rows, [guy, platform, ana])).toEqual(["new"]);
  });
});

describe("entities", () => {
  it("writes a recipient's type first, whatever order it came in", () => {
    const user = toRecipient({ userId: "u_1", type: "user" } as typeof guy);
    const team = toRecipient({
      teamId: "t_1",
      type: "team",
    } as typeof platform);
    expect(Object.keys(user)).toEqual(["type", "userId"]);
    expect(Object.keys(team)).toEqual(["type", "teamId"]);
  });

  it("filters on the variant field, null when the entity names no revision", () => {
    expect(
      entityFilter({ type: "config", id: "cfg_1", revisionId: "rev_2" }),
    ).toEqual({
      "entity.type": "config",
      "entity.id": "cfg_1",
      "entity.revisionId": "rev_2",
    });
    expect(entityFilter({ type: "feature", id: "f" })).toEqual({
      "entity.type": "feature",
      "entity.id": "f",
      "entity.version": null,
    });
  });

  it("keys refs and fold keys by type, id, revision and comment", () => {
    expect(refKey(entity)).toBe("feature:feat_x@5");
    expect(refKey({ type: "user", id: "u_1" })).toBe("user:u_1");
    expect(foldKey(row({ commentId: "c1" }))).toBe(
      "reviews.requested|feature:feat_x@5|c1",
    );
    expect(foldFilter([row(), row({ id: "dup" })])).toEqual({
      $or: [{ ...where, commentId: null }],
    });
  });
});

describe("push channel resolution", () => {
  const none = { typeChannels: [], muted: [], teamAsks: [] };
  const base = {
    defaults: { "slack-dm": true, email: false, "in-app": true },
    type: "reviews.requested",
    priority: "important" as const,
    entity,
    orgEnabled: {},
  };

  it("pushes nothing for a muted entity, whatever else is set", () => {
    const settings = {
      typeChannels: [
        {
          type: "reviews.requested" as const,
          priority: "important" as const,
          channels: ["email" as const],
        },
      ],
      muted: [{ type: "feature" as const, id: "feat_x" }],
      teamAsks: [{ teamId: "team_a", channels: ["slack-dm" as const] }],
    };
    expect(pushChannelsFor({ ...base, settings })).toEqual([]);
    expect(pushChannelsFor({ ...base, settings, viaTeamId: "team_a" })).toEqual(
      [],
    );
    expect(
      pushChannelsFor({
        ...base,
        settings: { ...none, muted: [{ type: "saved-group", id: "feat_x" }] },
      }),
    ).toEqual(["slack-dm"]);
  });

  it("uses the team's opt-in for an ask that came through a team", () => {
    const settings = {
      ...none,
      typeChannels: [
        {
          type: "reviews.requested" as const,
          priority: "important" as const,
          channels: ["email" as const],
        },
      ],
      teamAsks: [{ teamId: "team_a", channels: ["slack-dm" as const] }],
    };
    expect(pushChannelsFor({ ...base, settings, viaTeamId: "team_a" })).toEqual(
      ["slack-dm"],
    );
    // No opt-in for this team: nothing, not the type's choice.
    expect(pushChannelsFor({ ...base, settings, viaTeamId: "team_b" })).toEqual(
      [],
    );
  });

  it("pushes a team's news only to who chose both that kind and the team", () => {
    const news = {
      ...base,
      type: "reviews.commented",
      priority: "normal" as const,
      defaults: { "slack-dm": false },
      viaTeamId: "team_a",
    };
    const settings = {
      ...none,
      teamAsks: [{ teamId: "team_a", channels: ["slack-dm" as const] }],
    };
    expect(pushChannelsFor({ ...news, settings })).toEqual([]);
    const typeChannels = [
      {
        type: "reviews.commented" as const,
        priority: "normal" as const,
        channels: ["slack-dm" as const, "email" as const],
      },
    ];
    expect(
      pushChannelsFor({ ...news, settings: { ...settings, typeChannels } }),
    ).toEqual(["slack-dm"]);
  });

  it("uses the type's channels for a direct ask, then the defaults", () => {
    expect(
      pushChannelsFor({
        ...base,
        settings: {
          ...none,
          typeChannels: [
            {
              type: "reviews.requested",
              priority: "important" as const,
              channels: ["email"],
            },
            {
              type: "reviews.verdict",
              priority: "important" as const,
              channels: [],
            },
          ],
        },
      }),
    ).toEqual(["email"]);
    expect(
      pushChannelsFor({
        ...base,
        type: "reviews.verdict",
        settings: {
          ...none,
          typeChannels: [
            {
              type: "reviews.verdict",
              priority: "important" as const,
              channels: [],
            },
          ],
        },
      }),
    ).toEqual([]);
    expect(pushChannelsFor({ ...base, settings: none })).toEqual(["slack-dm"]);
  });

  it("filters every step by the org's and the user's switches", () => {
    const settings = {
      ...none,
      typeChannels: [
        {
          type: "reviews.requested" as const,
          priority: "important" as const,
          channels: ["slack-dm" as const, "email" as const],
        },
      ],
      teamAsks: [
        {
          teamId: "team_a",
          channels: ["slack-dm" as const, "email" as const],
        },
      ],
    };
    expect(
      pushChannelsFor({ ...base, settings, orgEnabled: { email: false } }),
    ).toEqual(["slack-dm"]);
    expect(
      pushChannelsFor({
        ...base,
        settings: {
          ...settings,
          channelsEnabled: { email: true, "slack-dm": false },
        },
        viaTeamId: "team_a",
      }),
    ).toEqual(["email"]);
  });
});

describe("planSends", () => {
  const optedIn = {
    typeChannels: [],
    muted: [],
    teamAsks: [{ teamId: "team_a", channels: ["email" as const] }],
  };
  const teamRow = row({
    id: "ntf_t",
    recipient: toRecipient({ type: "team", teamId: "team_a" }),
  });

  it("plans one send per (row, user, channel) and never for the actor", () => {
    const plans = planSends({
      rows: [row({ id: "ntf_u", recipient: guy }), teamRow],
      def: def("reviews.requested"),
      settingsByUser: new Map([
        ["u_bryce", optedIn],
        ["u_priya", optedIn],
      ]),
      teamOptIns: new Map([["team_a", ["u_bryce", "u_priya"]]]),
      orgEnabled: {},
      actorUserId: "u_priya",
      org: {
        members: [
          { id: "u_guy" },
          { id: "u_bryce", teams: ["team_a"] },
          { id: "u_priya", teams: ["team_a"] },
        ],
      },
    });
    expect(plans).toEqual([
      { rowId: "ntf_u", userId: "u_guy", channel: "slack-dm" },
      { rowId: "ntf_t", userId: "u_bryce", channel: "email" },
    ]);
  });

  it("plans nothing for someone who left the team or the org", () => {
    const plans = planSends({
      rows: [row({ id: "ntf_u", recipient: guy }), teamRow],
      def: def("reviews.requested"),
      // Their saved team choice outlives their membership.
      settingsByUser: new Map([["u_bryce", optedIn]]),
      teamOptIns: new Map([["team_a", ["u_bryce"]]]),
      orgEnabled: {},
      actorUserId: null,
      org: { members: [{ id: "u_bryce", teams: [] }] },
    });
    expect(plans).toEqual([]);
  });

  it("sends once to someone asked directly and through a team, from their own ask", () => {
    const viaTeam = {
      typeChannels: [],
      muted: [],
      teamAsks: [{ teamId: "team_a", channels: ["slack-dm" as const] }],
    };
    const plans = planSends({
      rows: [teamRow, row({ id: "ntf_u", recipient: guy })],
      def: def("reviews.requested"),
      settingsByUser: new Map([["u_guy", viaTeam]]),
      teamOptIns: new Map([["team_a", ["u_guy"]]]),
      orgEnabled: {},
      actorUserId: null,
      org: { members: [{ id: "u_guy", teams: ["team_a"] }] },
    });
    expect(plans).toEqual([
      { rowId: "ntf_u", userId: "u_guy", channel: "slack-dm" },
    ]);
  });
});

describe("rowPushChannels", () => {
  const base = {
    def: def("reviews.requested"),
    settings: null,
    orgEnabled: {},
  };

  it("reaches the user a row names, and a team row's current members", () => {
    expect(
      rowPushChannels({ ...base, row: row(), userId: "u_guy", teamIds: [] }),
    ).toEqual(["slack-dm"]);
    expect(
      rowPushChannels({ ...base, row: row(), userId: "u_bryce", teamIds: [] }),
    ).toEqual([]);
    const teamRow = row({ recipient: platform });
    const viaTeam = {
      ...base,
      settings: {
        typeChannels: [],
        muted: [],
        teamAsks: [{ teamId: "team_platform", channels: ["email" as const] }],
      },
      row: teamRow,
      userId: "u_bryce",
    };
    expect(rowPushChannels({ ...viaTeam, teamIds: ["team_platform"] })).toEqual(
      ["email"],
    );
    expect(rowPushChannels({ ...viaTeam, teamIds: [] })).toEqual([]);
  });

  it("reaches no one who has left the org", () => {
    expect(
      rowPushChannels({ ...base, row: row(), userId: "u_guy", teamIds: null }),
    ).toEqual([]);
  });

  it("follows the choices as they stand", () => {
    const at = { ...base, row: row(), userId: "u_guy", teamIds: [] };
    expect(
      rowPushChannels({
        ...at,
        settings: {
          typeChannels: [],
          muted: [{ type: "feature", id: "feat_x" }],
          teamAsks: [],
        },
      }),
    ).toEqual([]);
    expect(
      rowPushChannels({ ...at, orgEnabled: { "slack-dm": false } }),
    ).toEqual([]);
  });
});

describe("currentTeamIds", () => {
  it("reads a member's teams, and null for someone not in the org", () => {
    const org = {
      members: [{ id: "u_bryce", teams: ["team_a"] }, { id: "u_ana" }],
    };
    expect(currentTeamIds(org, "u_bryce")).toEqual(["team_a"]);
    expect(currentTeamIds(org, "u_ana")).toEqual([]);
    expect(currentTeamIds(org, "u_gone")).toBe(null);
  });
});
