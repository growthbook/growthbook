import {
  notificationTypes,
  recipientKey,
  type NotificationRecipient,
  type ReviewerRef,
} from "shared/validators";
import {
  getDefinition,
  getDefinitions,
  isNotificationEvent,
} from "back-end/src/notifications/registry";
import "back-end/src/notifications/definitions";
import { buildRows } from "back-end/src/notifications/pipeline";
import {
  fulfilledTeamIds,
  reasonFor,
} from "back-end/src/notifications/definitions/reviews.shared";
import { toRevisionEvent } from "back-end/src/notifications/revisionEvent";
import type {
  Hydrated,
  NotificationDefinition,
  RevisionEvent,
} from "back-end/src/notifications/types";
import {
  badgeCount,
  collapseTeamRows,
  directPairTokens,
  hideMentionedComments,
  isUnread,
  teamCommentIds,
  unpairedTeamRows,
  visibleRows,
} from "back-end/src/notifications/center";
import { rowsToLazySettle } from "back-end/src/notifications/readSettle";
import {
  ana,
  dashboardUser,
  entity,
  ev,
  featurePayload,
  guy,
  platform,
  priya,
  row,
  bryce,
  storedEvent,
} from "./fixtures";

function def(type: string): NotificationDefinition {
  const d = getDefinition(type);
  if (!d) throw new Error(`missing ${type}`);
  return d;
}

// Everything an event does: the rows it writes, and the rules it fires.
function outcome(e: RevisionEvent) {
  const rows = getDefinitions()
    .filter((d) => d.on.includes(e.name))
    .flatMap((d) =>
      buildRows(e, d).map(
        (r) =>
          `${r.type} ${recipientKey(r.recipient)}${r.commentId ? ` #${r.commentId}` : ""}`,
      ),
    )
    .sort();
  const rules: string[] = [];
  for (const d of getDefinitions()) {
    for (const [kind, list] of [
      ["close", d.closesOn],
      ["reopen", d.reopensOn],
      ["update", d.updatesOn],
      ["remove", d.removesOn],
    ] as const) {
      for (const rule of list ?? []) {
        if (rule.events.includes(e.name)) {
          rules.push(`${kind} ${d.type} by ${rule.match}`);
        }
      }
    }
  }
  return { rows, rules: rules.sort() };
}

const hydrated = (over: Partial<Hydrated> = {}): Hydrated => ({
  name: "feat_x",
  title: "Ramp week two",
  exists: true,
  canView: true,
  ...over,
});
const priyaH = { name: "Priya", exists: true, canView: true };
const platformH = { name: "Platform", exists: true, canView: true };

function render(
  type: string,
  e: RevisionEvent | null,
  recipient: NotificationRecipient = guy,
  entityH: Hydrated = hydrated(),
) {
  return def(type).render(e, entityH, {
    recipient,
    actor: e ? priyaH : null,
    team: recipient.type === "team" ? platformH : null,
  });
}

const BODY = "Look [@Ana](mention:user/u_ana)";

const settledIds = (...args: Parameters<typeof rowsToLazySettle>) =>
  rowsToLazySettle(...args).map((r) => r.id);

describe("event registry", () => {
  it("listens to every resource's review events, and only those", () => {
    for (const r of ["feature", "savedGroup", "constant", "config"]) {
      expect(isNotificationEvent(`${r}.revision.reviewersChanged`)).toBe(true);
      expect(isNotificationEvent(`${r}.revision.commentDeleted`)).toBe(true);
    }
    expect(isNotificationEvent("feature.revision.rebased")).toBe(false);
    expect(isNotificationEvent("feature.updated")).toBe(false);
  });

  it("lists exactly the registered definitions", () => {
    expect(
      getDefinitions()
        .map((d) => d.type)
        .sort(),
    ).toEqual([...notificationTypes].sort());
  });
});

describe("toRevisionEvent", () => {
  it("validates the payload against the registry and reads its fields", () => {
    const stored = storedEvent(
      "approved",
      featurePayload({
        contributors: ["u_bryce", "u_priya"],
        reviewer: { type: "dashboard", id: "u_guy" },
        reviewComment: BODY,
        commentId: "c1",
        anchor: { type: "comment", id: "c0" },
        mentionedUserIds: ["u_ana"],
        mentionedTeamIds: ["team_platform"],
        fulfilledTeamIds: ["team_platform"],
      }),
      { actor: "u_guy" },
    );
    expect(toRevisionEvent(stored)).toEqual({
      id: stored.id,
      date: stored.dateCreated,
      name: "feature.revision.approved",
      verb: "approved",
      actor: dashboardUser("u_guy"),
      actorId: "u_guy",
      entity,
      authorId: "u_priya",
      contributorIds: ["u_bryce"],
      requestedReviewers: [guy, platform],
      added: [],
      removed: [],
      reRequested: [],
      fulfilledTeamIds: ["team_platform"],
      commentId: "c1",
      anchor: { type: "comment", id: "c0" },
      mentioned: [ana, platform],
      reviewComment: BODY,
      previousComment: null,
      threadParticipantIds: [],
    });
  });

  it("checks only the fields notifications read", () => {
    // Stored events lose empty objects, e.g. rules: {}; that is no reason to drop it.
    const { rules, ...withoutRules } = featurePayload();
    expect(rules).toBeDefined();
    expect(
      toRevisionEvent(storedEvent("reviewRequested", withoutRules))?.entity,
    ).toEqual(entity);
    // Without the entity there is nothing to notify about.
    const { feature, ...withoutFeature } = featurePayload();
    expect(feature).toBeDefined();
    expect(
      toRevisionEvent(storedEvent("reviewRequested", withoutFeature)),
    ).toBe(null);
    expect(
      toRevisionEvent(
        storedEvent("approved", featurePayload({ commentId: 7 })),
      ),
    ).toBe(null);
  });

  it("omits the version of a revision saved before versions", () => {
    const e = toRevisionEvent(
      storedEvent(
        "reviewRequested",
        featurePayload({ version: 0, reviewComment: null }),
      ),
    );
    expect(e?.entity).toEqual({ type: "feature", id: "feat_x" });
  });

  it("ignores events that are not revision review events", () => {
    expect(
      toRevisionEvent(
        storedEvent("reviewRequested", featurePayload(), {
          resource: "experiment",
        }),
      ),
    ).toBe(null);
  });
});

// Event in → rows written, and rows closed, reopened, updated or removed.
describe.each<{
  name: string;
  event: () => RevisionEvent;
  rows: string[];
  rules: string[];
}>([
  {
    name: "reviewRequested asks every requested member and team, and ends the recall news",
    event: () => ev("reviewRequested"),
    rows: [
      "reviews.requested team:team_platform",
      "reviews.requested user:u_guy",
    ],
    rules: ["close reviews.recalled by entity"],
  },
  {
    name: "reviewersChanged asks the added and re-requested, closes the removed",
    event: () =>
      ev("reviewersChanged", {
        added: [ana],
        reRequested: [guy],
        removed: [platform],
      }),
    rows: ["reviews.requested user:u_ana", "reviews.requested user:u_guy"],
    rules: ["close reviews.requested by removed"],
  },
  {
    name: "a verdict tells the author and contributors and closes the asks it answers",
    event: () =>
      ev("approved", {
        actor: dashboardUser("u_guy"),
        actorId: "u_guy",
        fulfilledTeamIds: ["team_platform"],
      }),
    rows: ["reviews.verdict user:u_priya", "reviews.verdict user:u_bryce"],
    rules: [
      "close mentions.created by reviewer",
      "close reviews.requested by reviewer",
    ],
  },
  {
    name: "a verdict with mentions asks only those it does not already tell",
    event: () =>
      ev("changesRequested", {
        actor: dashboardUser("u_guy"),
        actorId: "u_guy",
        commentId: "c1",
        mentioned: [ana, priya],
        reviewComment: BODY,
      }),
    rows: [
      "mentions.created user:u_ana #c1",
      "reviews.verdict user:u_priya",
      "reviews.verdict user:u_bryce",
    ],
    rules: [
      "close mentions.created by reviewer",
      "close reviews.requested by reviewer",
    ],
  },
  {
    name: "a withdrawn verdict tells the author and reopens the ask",
    event: () =>
      ev("reviewRetracted", {
        actor: dashboardUser("u_guy"),
        actorId: "u_guy",
      }),
    rows: ["reviews.retracted user:u_priya", "reviews.retracted user:u_bryce"],
    rules: ["reopen reviews.requested by reviewer"],
  },
  {
    name: "a comment tells participants, and the mentioned through mentions",
    event: () =>
      ev("commented", {
        actor: dashboardUser("u_guy"),
        actorId: "u_guy",
        commentId: "c1",
        mentioned: [ana, bryce],
        reviewComment: BODY,
      }),
    rows: [
      "mentions.created user:u_ana #c1",
      "mentions.created user:u_bryce #c1",
      "reviews.commented team:team_platform #c1",
      "reviews.commented user:u_priya #c1",
    ],
    rules: [],
  },
  {
    name: "an edit asks only the newly mentioned and updates the comment's rows",
    event: () =>
      ev("commentEdited", {
        actor: dashboardUser("u_guy"),
        actorId: "u_guy",
        commentId: "c1",
        mentioned: [ana, priya],
        previousComment: BODY,
        reviewComment: `${BODY} and [@Priya](mention:user/u_priya)`,
      }),
    rows: ["mentions.created user:u_priya #c1"],
    rules: [
      "remove reviews.commented by mentioned",
      "update mentions.created by comment",
      "update reviews.commented by comment",
      "update reviews.verdict by note",
    ],
  },
  {
    name: "a deleted comment removes its rows, or its text where it was a verdict's note",
    event: () =>
      ev("commentDeleted", {
        actor: dashboardUser("u_guy"),
        actorId: "u_guy",
        commentId: "c1",
      }),
    rows: [],
    rules: [
      "remove mentions.created by comment",
      "remove reviews.commented by comment",
      "update reviews.verdict by note",
    ],
  },
  ...(["published", "discarded", "recalled"] as const).map((verb) => ({
    name: `${verb} tells participants and closes everything on the draft`,
    event: () => ev(verb),
    rows: [
      `reviews.${verb} team:team_platform`,
      `reviews.${verb} user:u_guy`,
      `reviews.${verb} user:u_bryce`,
    ],
    rules: [
      "close mentions.created by entity",
      "close reviews.commented by entity",
      ...(verb === "recalled" ? [] : ["close reviews.recalled by entity"]),
      "close reviews.requested by entity",
      "close reviews.retracted by entity",
      "close reviews.verdict by entity",
    ],
  })),
])("$name", ({ event, rows, rules }) => {
  it("writes and closes the expected rows", () => {
    expect(outcome(event())).toEqual({ rows: [...rows].sort(), rules });
  });
});

describe("priority", () => {
  // Priya wrote the draft, Bryce edited it, Guy and Platform review it.
  const priorities = (verb: Parameters<typeof ev>[0]) =>
    getDefinitions()
      .filter((d) => d.on.some((name) => name === ev(verb).name))
      .flatMap((d) =>
        buildRows(ev(verb, { actorId: "u_someone" }), d).map(
          (r) => `${recipientKey(r.recipient)} ${r.priority}`,
        ),
      )
      .sort();

  it("counts a comment as important only to the people it mentions", () => {
    const e = ev("commented", { commentId: "c1", mentioned: [ana] });
    const of = (type: string) =>
      new Set(buildRows(e, def(type)).map((r) => r.priority));
    expect(of("reviews.commented")).toEqual(new Set(["normal"]));
    expect(of("mentions.created")).toEqual(new Set(["important"]));
  });

  it("counts a publish as important to who drafted it, not its reviewers", () => {
    expect(priorities("published")).toEqual([
      "team:team_platform normal",
      "user:u_bryce important",
      "user:u_guy normal",
      "user:u_priya important",
    ]);
  });

  it("counts a recall as important to no one", () => {
    expect(priorities("recalled").every((p) => p.endsWith("normal"))).toBe(
      true,
    );
  });
});

describe("rendering from the event", () => {
  it("asks a member, or a team by name", () => {
    const e = ev("reviewRequested", { reviewComment: "Ready for a look" });
    expect(render("reviews.requested", e)).toEqual({
      title: "Priya asked you to review feat_x (Ramp week two)",
      icon: "clipboard",
      sentence: {
        actorName: "Priya",
        verb: "asked you to review",
        objectName: "feat_x",
        title: "Ramp week two",
      },
      detail: "Ready for a look",
    });
    expect(render("reviews.requested", e, platform).title).toBe(
      "Priya asked Platform to review feat_x (Ramp week two)",
    );
  });

  it("says again only to whoever the event re-requested", () => {
    const e = ev("reviewersChanged", { added: [ana], reRequested: [guy] });
    expect(render("reviews.requested", e, guy).title).toBe(
      "Priya asked you to review feat_x (Ramp week two) again",
    );
    expect(render("reviews.requested", e, ana).title).toBe(
      "Priya asked you to review feat_x (Ramp week two)",
    );
  });

  it("names the verdict", () => {
    expect(render("reviews.verdict", ev("approved"), priya).title).toBe(
      "Priya approved feat_x (Ramp week two)",
    );
    expect(
      render("reviews.verdict", ev("changesRequested"), priya),
    ).toMatchObject({
      title: "Priya requested changes on feat_x (Ramp week two)",
      icon: "plus-minus",
    });
    // An edited note names the reviewer's verdict on the draft, as it stands.
    const edited = ev("commentEdited", { reviewComment: "Now with tests" });
    const verdicts = [
      {
        userId: "u_priya",
        decision: "changes-requested" as const,
        stale: true,
        dateCreated: new Date("2026-10-19T09:00:00Z"),
      },
      {
        userId: "u_priya",
        decision: "approved" as const,
        stale: true,
        dateCreated: new Date("2026-10-19T10:00:00Z"),
      },
      {
        userId: "u_bryce",
        decision: "changes-requested" as const,
        stale: false,
      },
    ];
    expect(
      render("reviews.verdict", edited, priya, hydrated({ verdicts })),
    ).toMatchObject({
      title: "Priya approved feat_x (Ramp week two)",
      detail: "Now with tests",
    });
    // With no verdict left to name, it still reads as a review.
    expect(render("reviews.verdict", edited, priya).title).toBe(
      "Priya reviewed feat_x (Ramp week two)",
    );
  });

  it("shows the comment as the event wrote it, mention tokens kept", () => {
    const e = ev("commented", { reviewComment: BODY });
    expect(render("reviews.commented", e).detail).toBe(BODY);
    expect(render("mentions.created", e, platform).title).toBe(
      "Priya mentioned Platform on feat_x (Ramp week two)",
    );
  });

  it("renders without detail when the event is gone", () => {
    expect(render("mentions.created", null)).toMatchObject({
      title: "Someone mentioned you on feat_x (Ramp week two)",
      detail: null,
    });
  });

  it("degrades without access or after deletion", () => {
    const e = ev("commented", { reviewComment: BODY });
    expect(
      render("reviews.commented", e, guy, hydrated({ canView: false })),
    ).toMatchObject({
      title: "Priya commented on a draft you no longer have access to",
      detail: null,
    });
    expect(
      render("reviews.commented", e, guy, hydrated({ exists: false })).title,
    ).toBe("Priya commented on a deleted draft");
    // A lookup that failed claims neither.
    expect(
      render(
        "reviews.commented",
        e,
        guy,
        hydrated({ exists: false, canView: false, failed: true }),
      ),
    ).toMatchObject({ title: "Priya commented on a draft", detail: null });
  });

  it("derives the reason from the event and the definition", () => {
    const e = ev("commented");
    expect(reasonFor("reviews.commented", e, priya)).toBe("author");
    expect(reasonFor("reviews.commented", e, bryce)).toBe("contributor");
    expect(reasonFor("reviews.commented", e, platform)).toBe("team");
    expect(reasonFor("reviews.requested", e, guy)).toBe("direct");
    expect(reasonFor("mentions.created", e, priya)).toBe("mention");
    expect(reasonFor("reviews.requested", null, guy)).toBe("direct");
  });
});

describe("fulfilledTeamIds", () => {
  const ask = (teamId: string) => ({
    type: "team" as const,
    teamId,
    requestedByUserId: "u_priya",
    dateRequested: new Date("2026-10-19T09:00:00Z"),
  });

  it("counts live team asks with a current verdict from a member", () => {
    const members: Record<string, string[]> = {
      team_platform: ["u_guy"],
      team_data: ["u_ann"],
    };
    expect(
      fulfilledTeamIds(
        [ask("team_platform"), ask("team_data")],
        [
          {
            userId: "u_guy",
            decision: "approved",
            dateCreated: new Date("2026-10-19T10:00:00Z"),
            stale: false,
          },
        ],
        (teamId) => members[teamId] ?? [],
      ),
    ).toEqual(["team_platform"]);
  });
});

// A late event finds no row a newer event closed; the live revision says
// whether that newer event settled the ask.
describe("asks against the live revision", () => {
  const before = new Date("2026-10-22T08:00:00Z");
  const since = new Date("2026-10-22T09:00:00Z");
  const after = new Date("2026-10-22T10:00:00Z");
  const asked = (r: ReviewerRef, dateRemoved: Date | null = null) => ({
    ...r,
    requestedByUserId: "u_priya",
    dateRequested: since,
    dateRemoved,
  });
  const verdict = (
    userId: string,
    dateCreated: Date | null,
    stale = false,
  ) => ({
    userId,
    decision: "approved" as const,
    stale,
    dateCreated,
  });
  const membersOf = (teamId: string) =>
    teamId === "team_platform" ? ["u_guy", "u_ann"] : [];
  const inReview = (over: Partial<Hydrated> = {}) =>
    hydrated({
      status: "pending-review",
      asks: [asked(guy), asked(platform)],
      verdicts: [],
      ...over,
    });
  const open = (type: string, recipient: ReviewerRef, live: Hydrated) =>
    def(type).stillOpen?.({ recipient, since, live, membersOf });

  it("keeps a review ask open until answered since, withdrawn or out of review", () => {
    const type = "reviews.requested";
    expect(open(type, guy, inReview())).toBe(true);
    // A verdict from before the ask: asked again.
    expect(
      open(type, guy, inReview({ verdicts: [verdict("u_guy", before)] })),
    ).toBe(true);
    expect(
      open(type, guy, inReview({ verdicts: [verdict("u_guy", null)] })),
    ).toBe(true);
    expect(
      open(type, guy, inReview({ verdicts: [verdict("u_guy", after)] })),
    ).toBe(false);
    expect(
      open(type, guy, inReview({ verdicts: [verdict("u_guy", after, true)] })),
    ).toBe(false);
    // Any member answers the team's ask.
    expect(
      open(type, platform, inReview({ verdicts: [verdict("u_ann", after)] })),
    ).toBe(false);
    expect(
      open(type, platform, inReview({ verdicts: [verdict("u_bob", after)] })),
    ).toBe(true);
    expect(
      open(type, guy, inReview({ asks: [asked(guy, after), asked(platform)] })),
    ).toBe(false);
    // Dismissed or commented on since the ask, first ask or not.
    expect(
      open(
        type,
        platform,
        inReview({ asks: [{ ...asked(platform), dateAnswered: after }] }),
      ),
    ).toBe(false);
    expect(open(type, ana, inReview())).toBe(false);
    for (const status of ["draft", "published", "merged", "discarded"]) {
      expect(open(type, guy, inReview({ status }))).toBe(false);
    }
    expect(open(type, guy, inReview({ exists: false }))).toBe(false);
    // What the factory did not load settles nothing.
    expect(
      open(type, guy, hydrated({ status: undefined, asks: undefined })),
    ).toBe(true);
  });

  it("keeps a mention open until the person, or a member of a team asked to review, answers since", () => {
    const type = "mentions.created";
    expect(open(type, ana, inReview())).toBe(true);
    expect(
      open(type, guy, inReview({ verdicts: [verdict("u_guy", after)] })),
    ).toBe(false);
    expect(
      open(type, guy, inReview({ verdicts: [verdict("u_guy", before)] })),
    ).toBe(true);
    expect(
      open(type, platform, inReview({ verdicts: [verdict("u_ann", after)] })),
    ).toBe(false);
    expect(
      open(
        type,
        platform,
        inReview({ asks: [asked(guy)], verdicts: [verdict("u_ann", after)] }),
      ),
    ).toBe(true);
    // A mention on a published draft still stands.
    expect(open(type, ana, inReview({ status: "published" }))).toBe(true);
  });

  it("has no live test for an info row", () => {
    for (const d of getDefinitions().filter((d) => d.kind === "info")) {
      expect(d.stillOpen).toBeUndefined();
    }
  });

  it("lazily settles an ask answered since its row's event, withdrawn or out of review", () => {
    const live = (over: Partial<Hydrated> = {}) =>
      new Map([["feature:feat_x@5", inReview(over)]]);
    const rows = [
      row({ id: "ntf_g", recipient: guy, eventDate: since }),
      row({
        id: "ntf_m",
        recipient: ana,
        type: "mentions.created",
        commentId: "c1",
        eventDate: before,
        stateEventDate: since,
      }),
    ];
    const settle = (over: Partial<Hydrated>) =>
      settledIds(rows, live(over), membersOf);
    expect(settle({})).toEqual([]);
    expect(
      settle({
        verdicts: [verdict("u_guy", after), verdict("u_ana", after)],
      }),
    ).toEqual(["ntf_g", "ntf_m"]);
    expect(
      settle({
        verdicts: [verdict("u_guy", before), verdict("u_ana", before)],
      }),
    ).toEqual([]);
    expect(settle({ asks: [asked(platform)] })).toEqual(["ntf_g"]);
    expect(settle({ status: "draft" })).toEqual(["ntf_g"]);
  });
});

describe("center read helpers", () => {
  const noTeams = () => [];
  const team = row({ id: "ntf_t", recipient: platform });
  const mine = row({ id: "ntf_u", recipient: guy });
  const other = row({
    id: "ntf_o",
    recipient: platform,
    entity: { type: "feature", id: "feat_y", version: 1 },
  });
  const seen = <T extends { id: string }>(rows: T[]) => rows.map((r) => r.id);
  const by = (actorId: string | null) => ({ actorId });

  it("hides the team row when I was named directly", () => {
    expect(seen(collapseTeamRows([team, mine, other]))).toEqual([
      "ntf_u",
      "ntf_o",
    ]);
  });

  it("collapses a team row whose pair is on another page", () => {
    expect(unpairedTeamRows([team, other])).toEqual([team, other]);
    expect(unpairedTeamRows([team, mine])).toEqual([]);
    expect(
      seen(collapseTeamRows([team, other], directPairTokens(mine))),
    ).toEqual(["ntf_o"]);
  });

  it("pairs an open team ask only with an open ask of mine", () => {
    const answered = { ...mine, open: false, resolvedAt: new Date() };
    // My answered row from an earlier cycle does not hide the new team ask.
    expect(seen(collapseTeamRows([team, answered]))).toEqual([
      "ntf_t",
      "ntf_u",
    ]);
    // A settled team row still folds under my row, so history shows it once.
    expect(collapseTeamRows([{ ...team, open: false }, answered])).toEqual([
      answered,
    ]);
  });

  it("keeps hiding a team's info copy after I read mine", () => {
    const info = { type: "reviews.commented" as const, commentId: "c1" };
    const teamInfo = { ...team, ...info };
    const myInfo = { ...mine, ...info, open: false };
    expect(collapseTeamRows([teamInfo, myInfo])).toEqual([myInfo]);
  });

  it("hides my team's copy of a comment that mentioned me", () => {
    const teamComment = {
      ...team,
      type: "reviews.commented" as const,
      commentId: "c1",
    };
    const nextComment = { ...teamComment, id: "ntf_c2", commentId: "c2" };
    expect(teamCommentIds([teamComment, nextComment, mine])).toEqual([
      "c1",
      "c2",
    ]);
    expect(
      seen(hideMentionedComments([teamComment, nextComment], ["c1"])),
    ).toEqual(["ntf_c2"]);
    const myMention = {
      ...mine,
      type: "mentions.created" as const,
      commentId: "c2",
    };
    expect(
      seen(hideMentionedComments([teamComment, nextComment, myMention])),
    ).toEqual(["ntf_t", "ntf_u"]);
  });

  it("reads a row as unread until I am in its readBy", () => {
    const read = { ...team, readBy: ["u_bryce"] };
    expect(isUnread(read, "u_bryce")).toBe(false);
    expect(isUnread(read, "u_guy")).toBe(true);
  });

  it("badges open asks once, read or not, and never my own action", () => {
    const readMine = {
      ...mine,
      entity: { type: "feature" as const, id: "feat_z", version: 1 },
      readBy: ["u_guy"],
    };
    expect(
      badgeCount(
        [
          { ...team, ...by("u_priya") },
          { ...readMine, ...by("u_priya") },
        ],
        "u_guy",
      ),
    ).toBe(2);
    expect(
      badgeCount(
        [
          { ...team, ...by("u_priya") },
          { ...mine, ...by("u_priya") },
        ],
        "u_guy",
      ),
    ).toBe(1);
    expect(
      seen(
        visibleRows(
          [
            { ...team, ...by("u_guy") },
            { ...other, ...by("u_ann") },
          ],
          "u_guy",
        ),
      ),
    ).toEqual(["ntf_o"]);
  });

  it("lazily settles team asks a member already fulfilled", () => {
    const rows = [
      team,
      row({ id: "ntf_d", recipient: { type: "team", teamId: "team_data" } }),
      mine,
      row({ id: "ntf_m", recipient: platform, type: "mentions.created" }),
    ];
    const map = new Map([
      [
        "feature:feat_x@5",
        hydrated({
          status: "pending-review",
          fulfilledTeams: ["team_platform"],
        }),
      ],
    ]);
    expect(settledIds(rows, map, noTeams)).toEqual(["ntf_t"]);
  });

  it("lazily settles open rows whose entity is finished, but not the news of its end", () => {
    const rows = [
      mine,
      row({ id: "ntf_b", type: "reviews.commented" }),
      row({ id: "ntf_p", type: "reviews.published" }),
    ];
    expect(
      settledIds(
        rows,
        new Map([["feature:feat_x@5", hydrated({ status: "published" })]]),
        noTeams,
      ),
    ).toEqual(["ntf_u", "ntf_b"]);
    expect(
      settledIds(
        rows,
        new Map([["feature:feat_x@5", hydrated({ status: "pending-review" })]]),
        noTeams,
      ),
    ).toEqual([]);
  });

  it("keeps what was said after the draft closed", () => {
    const closed = new Date("2026-12-02T00:00:00Z");
    const said = (id: string, day: string) =>
      row({
        id,
        type: "reviews.commented",
        eventDate: new Date(`2026-12-0${day}T00:00:00Z`),
      });
    expect(
      settledIds(
        [said("ntf_before", "1"), said("ntf_after", "3")],
        new Map([
          [
            "feature:feat_x@5",
            hydrated({ status: "published", endedAt: closed }),
          ],
        ]),
        noTeams,
      ),
    ).toEqual(["ntf_before"]);
  });

  it("never settles on a lookup that failed, only on one that found nothing", () => {
    const gone = { exists: false, canView: false };
    expect(
      settledIds(
        [mine],
        new Map([["feature:feat_x@5", hydrated({ ...gone, failed: true })]]),
        noTeams,
      ),
    ).toEqual([]);
    expect(
      settledIds(
        [mine],
        new Map([["feature:feat_x@5", hydrated(gone)]]),
        noTeams,
      ),
    ).toEqual(["ntf_u"]);
  });
});
