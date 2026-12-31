import {
  answerAsks,
  applyReviewersPatch,
  askAnswered,
  askFulfilled,
  expandPolicyReviewers,
  liveReviewers,
  mergeRequestedReviewers,
  reviewerEntries,
  reviewerKey,
  reviewerState,
  type ReviewerVerdict,
  teamMembersLookup,
  verdictsFromFeatureReviews,
  verdictsFromRevisionReviews,
  withReviewerKeys,
} from "../../src/revisions/reviewers";
import type {
  RequestedReviewer,
  ReviewerRef,
} from "../../src/validators/review-requests";

const now = new Date("2026-10-19T09:00:00Z");
const later = new Date("2026-10-20T09:00:00Z");
const opts = { requestedByUserId: "u_priya", now };

const user = (
  userId: string,
  extra: Partial<RequestedReviewer> = {},
): RequestedReviewer =>
  ({
    type: "user",
    userId,
    requestedByUserId: "u_priya",
    dateRequested: now,
    dateRemoved: null,
    ...extra,
  }) as RequestedReviewer;
const team = (
  teamId: string,
  extra: Partial<RequestedReviewer> = {},
): RequestedReviewer =>
  ({
    type: "team",
    teamId,
    requestedByUserId: "u_priya",
    dateRequested: now,
    dateRemoved: null,
    ...extra,
  }) as RequestedReviewer;

describe("expandPolicyReviewers", () => {
  it("adds each required team once as an ask", () => {
    const out = expandPolicyReviewers(
      [
        { requiredApproverTeams: ["team_a", "team_b"] },
        { requiredApproverTeams: ["team_a"] },
        {},
      ],
      opts,
    );
    expect(out).toEqual([team("team_a"), team("team_b")]);
  });

  it("skips teams that no longer exist", () => {
    const out = expandPolicyReviewers(
      [{ requiredApproverTeams: ["team_a", "team_gone"] }],
      { ...opts, existingTeamIds: ["team_a"] },
    );
    expect(out.map(reviewerKey)).toEqual(["team:team_a"]);
  });
});

describe("withReviewerKeys", () => {
  it("keys live asks only, once each", () => {
    expect(
      withReviewerKeys([
        user("u_guy"),
        team("team_a"),
        user("u_gone", { dateRemoved: now }),
      ]).reviewerKeys,
    ).toEqual(["user:u_guy", "team:team_a"]);
  });
});

describe("reviewerState", () => {
  const membersOf = teamMembersLookup({
    members: [
      { id: "u_sam", teams: ["team_a"] },
      { id: "u_idris", teams: ["team_a"] },
    ],
  });

  it("is awaiting with no verdicts", () => {
    expect(reviewerState(user("u_guy"), [])).toBe("awaiting");
  });

  it("is not-reviewed once the revision is closed", () => {
    expect(reviewerState(user("u_guy"), [], () => [], true)).toBe(
      "not-reviewed",
    );
  });

  it("keeps verdicts once the revision is closed", () => {
    const verdicts = verdictsFromFeatureReviews([
      { userId: "u_guy", status: "approved" },
      { userId: "u_sam", status: "changes-requested" },
      { userId: "u_idris", status: "approved-stale" },
    ]);
    const closed = (id: string) =>
      reviewerState(user(id), verdicts, () => [], true);
    expect(closed("u_guy")).toBe("approved");
    expect(closed("u_sam")).toBe("changes");
    expect(closed("u_idris")).toBe("stale");
  });

  it("lets changes requested outrank approval for a team", () => {
    const verdicts = verdictsFromRevisionReviews([
      { userId: "u_sam", decision: "approve" },
      { userId: "u_idris", decision: "request-changes" },
      { userId: "u_other", decision: "comment" },
    ]);
    expect(reviewerState(team("team_a"), verdicts, membersOf)).toBe("changes");
  });

  it("leaves no verdict for a reviewer who resolved their change request", () => {
    const verdicts = verdictsFromRevisionReviews([
      { userId: "u_sam", decision: "approve" },
      { userId: "u_sam", decision: "request-changes", resolved: true },
      { userId: "u_idris", decision: "request-changes" },
    ]);
    expect(verdicts.map((v) => [v.userId, v.decision])).toEqual([
      ["u_idris", "changes-requested"],
    ]);
  });

  it("keeps a generic reviewer's latest decision", () => {
    const verdicts = verdictsFromRevisionReviews([
      { userId: "u_sam", decision: "request-changes", stale: true },
      { userId: "u_sam", decision: "approve" },
    ]);
    expect(verdicts).toEqual([
      {
        userId: "u_sam",
        decision: "approved",
        stale: false,
        dateCreated: null,
      },
    ]);
  });
});

describe("askFulfilled", () => {
  const membersOf = (teamId: string) =>
    teamId === "team_a" ? ["u_sam", "u_x"] : [];

  it("fulfills a team ask with any one member's current verdict", () => {
    for (const status of ["approved", "changes-requested"] as const) {
      const verdicts = verdictsFromFeatureReviews([
        { userId: "u_sam", status },
      ]);
      expect(askFulfilled(team("team_a"), verdicts, membersOf)).toBe(true);
    }
  });

  it("ignores stale verdicts and non-members", () => {
    const verdicts = verdictsFromFeatureReviews([
      { userId: "u_sam", status: "approved-stale" },
      { userId: "u_out", status: "approved" },
    ]);
    expect(askFulfilled(team("team_a"), verdicts, membersOf)).toBe(false);
  });

  it("fulfills a user ask only with their own current verdict", () => {
    const verdicts = verdictsFromRevisionReviews([
      { userId: "u_guy", decision: "request-changes" },
    ]);
    expect(askFulfilled(user("u_guy"), verdicts, () => [])).toBe(true);
    expect(askFulfilled(user("u_sam"), verdicts, () => [])).toBe(false);
  });
});

describe("reviewerEntries", () => {
  const summary = (entries: ReturnType<typeof reviewerEntries>) =>
    entries.map((e) => [
      e.kind,
      e.kind === "user" ? `user:${e.userId}` : reviewerKey(e.ask),
      e.state,
    ]);
  const membersOf = teamMembersLookup({
    members: [
      { id: "u_bob", teams: ["team_rev"] },
      { id: "u_carol", teams: ["team_rev"] },
    ],
  });

  it("lists a member's verdict under their own id and drops the team ask", () => {
    const out = reviewerEntries({
      asks: [team("team_rev")],
      verdicts: verdictsFromRevisionReviews([
        { userId: "u_bob", decision: "request-changes" },
      ]),
      membersOf,
    });
    expect(out).toEqual([
      {
        kind: "user",
        userId: "u_bob",
        state: "changes",
        previousState: null,
        viaTeamId: "team_rev",
        ask: team("team_rev"),
      },
    ]);
  });

  it("shows everyone who reviewed, asked or not, then unfulfilled asks", () => {
    const out = reviewerEntries({
      asks: [
        team("team_rev"),
        user("u_guy"),
        user("u_gone", { dateRemoved: now }),
      ],
      verdicts: verdictsFromRevisionReviews([
        { userId: "u_bob", decision: "request-changes" },
        { userId: "u_carol", decision: "approve" },
        { userId: "u_stranger", decision: "approve" },
      ]),
      membersOf,
    });
    expect(summary(out)).toEqual([
      ["user", "user:u_bob", "changes"],
      ["user", "user:u_carol", "approved"],
      ["user", "user:u_stranger", "approved"],
      ["ask", "user:u_guy", "awaiting"],
    ]);
    const stranger = out[2];
    expect(stranger.kind === "user" && stranger.viaTeamId).toBeNull();
  });

  it("lists unasked commenters last, once, unless something else lists them", () => {
    const out = reviewerEntries({
      asks: [user("u_guy"), team("team_rev")],
      verdicts: verdictsFromRevisionReviews([
        { userId: "u_carol", decision: "approve" },
      ]),
      membersOf,
      participants: ["u_dee", "u_carol", "u_guy", "u_bob", "u_dee"],
    });
    expect(summary(out)).toEqual([
      ["user", "user:u_carol", "approved"],
      ["ask", "user:u_guy", "awaiting"],
      ["user", "user:u_dee", "commented"],
      ["user", "user:u_bob", "commented"],
    ]);
  });

  it("keeps a user with only a stale verdict in one row and reopens their team's ask", () => {
    const out = reviewerEntries({
      asks: [user("u_bob"), team("team_rev")],
      verdicts: [{ userId: "u_bob", decision: "approved", stale: true }],
      membersOf,
      closed: true,
    });
    expect(summary(out)).toEqual([
      ["user", "user:u_bob", "stale"],
      ["ask", "team:team_rev", "not-reviewed"],
    ]);
  });

  it("says what a stale verdict was", () => {
    const out = reviewerEntries({
      asks: [],
      verdicts: [
        { userId: "u_bob", decision: "approved", stale: true },
        { userId: "u_carol", decision: "changes-requested", stale: true },
      ],
      membersOf,
    });
    expect(out.map((e) => [e.state, e.previousState])).toEqual([
      ["stale", "approved"],
      ["stale", "changes"],
    ]);
  });
});

describe("mergeRequestedReviewers", () => {
  it("carries live asks forward, opened again, and adds new ones", () => {
    const previous = [
      user("u_guy"),
      user("u_gone", { dateRemoved: now }),
      team("team_old", { dateAnswered: later }),
    ];
    const policy = expandPolicyReviewers(
      [{ requiredApproverTeams: ["team_a"] }],
      { ...opts, now: later },
    );
    const out = mergeRequestedReviewers({
      previous,
      policy,
      manual: [{ type: "user", userId: "u_sam" }],
      ...opts,
      now: later,
    });
    expect(out).toEqual([
      user("u_guy"),
      user("u_gone", { dateRemoved: now }),
      team("team_old", { dateAnswered: null }),
      user("u_sam", { dateRequested: later }),
      team("team_a", { dateRequested: later }),
    ]);
  });

  it("re-asking a removed reviewer revives them", () => {
    const out = mergeRequestedReviewers({
      previous: [user("u_guy", { dateRemoved: now })],
      policy: [],
      manual: [{ type: "user", userId: "u_guy" }],
      ...opts,
      now: later,
    });
    expect(liveReviewers(out)).toHaveLength(1);
    expect(out[0]).toMatchObject({ dateRequested: later, dateRemoved: null });
  });

  it("dedupes a team named manually and by policy into one ask", () => {
    const out = mergeRequestedReviewers({
      previous: [],
      policy: expandPolicyReviewers(
        [{ requiredApproverTeams: ["team_a"] }],
        opts,
      ),
      manual: [{ type: "team", teamId: "team_a" }],
      ...opts,
    });
    expect(out).toHaveLength(1);
  });
});

describe("applyReviewersPatch", () => {
  const membersOf = teamMembersLookup({
    members: [
      { id: "u_sam", teams: ["team_a"] },
      { id: "u_idris", teams: ["team_a"] },
    ],
  });
  const at = (iso: string) => new Date(iso);
  const verdict = (
    userId: string,
    dateCreated: Date,
    extra: Partial<ReviewerVerdict> = {},
  ): ReviewerVerdict => ({
    userId,
    decision: "approved",
    stale: false,
    dateCreated,
    ...extra,
  });
  const patchOpts = (verdicts: ReviewerVerdict[] = []) => ({
    verdicts,
    membersOf,
    requestedByUserId: "u_ana",
    now: later,
  });
  const guy = { type: "user" as const, userId: "u_guy" };
  const sam = { type: "user" as const, userId: "u_sam" };
  const teamA = { type: "team" as const, teamId: "team_a" };

  it("adds, removes and re-requests in one pass", () => {
    const out = applyReviewersPatch(
      [user("u_guy"), user("u_old")],
      {
        add: [teamA],
        remove: [{ type: "user", userId: "u_old" }],
        reRequest: [guy],
      },
      patchOpts([verdict("u_guy", at("2026-10-19T10:00:00Z"))]),
    );
    expect(out).toEqual({
      ok: true,
      list: [
        user("u_guy", { requestedByUserId: "u_ana", dateRequested: later }),
        user("u_old", { dateRemoved: later }),
        team("team_a", { requestedByUserId: "u_ana", dateRequested: later }),
      ],
      change: {
        added: [teamA],
        removed: [{ type: "user", userId: "u_old" }],
        reRequested: [guy],
      },
    });
  });

  it("drops no-ops from the change", () => {
    const out = applyReviewersPatch(
      [user("u_guy")],
      { add: [guy, guy], remove: [{ type: "user", userId: "u_nobody" }] },
      patchOpts(),
    );
    expect(out.ok && out.change).toEqual({
      added: [],
      removed: [],
      reRequested: [],
    });
    expect(out.ok && out.list).toEqual([user("u_guy")]);
  });

  it("revives a removed reviewer in place", () => {
    const out = applyReviewersPatch(
      [user("u_guy", { dateRemoved: now }), team("team_a")],
      { add: [guy] },
      patchOpts(),
    );
    expect(out.ok && liveReviewers(out.list).map(reviewerKey)).toEqual([
      "user:u_guy",
      "team:team_a",
    ]);
    expect(out.ok && out.list[0]).toMatchObject({
      dateRequested: later,
      dateRemoved: null,
    });
  });

  it("refuses removing an ask the policy requires right now", () => {
    expect(
      applyReviewersPatch(
        [team("team_a")],
        { remove: [teamA] },
        {
          ...patchOpts(),
          requiredByPolicy: (r) => r.type === "team",
        },
      ),
    ).toEqual({ ok: false, error: "policy", reviewer: teamA });
  });

  it("refuses the same reviewer in two lists", () => {
    expect(
      applyReviewersPatch(
        [user("u_guy")],
        { add: [guy], remove: [guy] },
        patchOpts(),
      ),
    ).toEqual({ ok: false, error: "conflict", reviewer: guy });
  });

  describe("re-review", () => {
    it("refuses someone who has not reviewed", () => {
      expect(
        applyReviewersPatch([user("u_guy")], { reRequest: [guy] }, patchOpts()),
      ).toEqual({ ok: false, error: "not-reviewed", reviewer: guy });
    });

    describe("after the draft changed and a verdict went stale", () => {
      const stale = [
        verdict("u_guy", at("2026-10-19T10:00:00Z"), {
          decision: "changes-requested",
          stale: true,
        }),
      ];
      const asked = { requestedByUserId: "u_ana", dateRequested: later };

      it("asks again someone who was asked by name", () => {
        const out = applyReviewersPatch(
          [user("u_guy")],
          { reRequest: [guy] },
          patchOpts(stale),
        );
        expect(out.ok && out.change.reRequested).toEqual([guy]);
        expect(out.ok && out.list).toEqual([user("u_guy", asked)]);
      });

      it("asks by name someone who reviewed without being asked", () => {
        const out = applyReviewersPatch(
          [team("team_a")],
          { reRequest: [guy] },
          patchOpts(stale),
        );
        expect(out.ok && out.change.reRequested).toEqual([guy]);
        expect(out.ok && out.list.map(reviewerKey)).toEqual([
          "team:team_a",
          "user:u_guy",
        ]);
      });

      it("treats picking them again as asking again", () => {
        const out = applyReviewersPatch(
          [user("u_guy")],
          { add: [guy] },
          patchOpts(stale),
        );
        expect(out.ok && out.change).toEqual({
          added: [],
          removed: [],
          reRequested: [guy],
        });
        expect(out.ok && out.list).toEqual([user("u_guy", asked)]);
      });

      it("drops asking a second time before they answered", () => {
        const reasked = [user("u_guy", asked)];
        for (const patch of [{ reRequest: [guy] }, { add: [guy] }]) {
          const out = applyReviewersPatch(reasked, patch, {
            ...patchOpts(stale),
            now: at("2026-10-21T09:00:00Z"),
          });
          expect(out.ok && out.change.reRequested).toEqual([]);
          expect(out.ok && out.list).toEqual(reasked);
        }
      });

      it("lists them as stale until asked again, then as awaiting with what they said", () => {
        expect(
          reviewerEntries({
            asks: [user("u_guy")],
            verdicts: stale,
            membersOf,
          }).map((e) => [e.kind, e.state]),
        ).toEqual([["user", "stale"]]);
        const reasked = [user("u_guy", asked)];
        expect(
          reviewerEntries({ asks: reasked, verdicts: stale, membersOf }),
        ).toEqual([
          {
            kind: "ask",
            state: "awaiting",
            ask: reasked[0],
            previousState: "changes",
          },
        ]);
      });
    });

    it("asks by name someone who reviewed without being asked", () => {
      const out = applyReviewersPatch(
        [team("team_a")],
        { reRequest: [sam] },
        patchOpts([verdict("u_sam", at("2026-10-19T10:00:00Z"))]),
      );
      expect(out.ok && out.change.reRequested).toEqual([sam]);
      expect(out.ok && out.list.map(reviewerKey)).toEqual([
        "team:team_a",
        "user:u_sam",
      ]);
    });

    it("re-requests a team whose ask a member fulfilled", () => {
      const verdicts = [verdict("u_sam", at("2026-10-19T10:00:00Z"))];
      const out = applyReviewersPatch(
        [team("team_a")],
        { reRequest: [teamA] },
        patchOpts(verdicts),
      );
      expect(out.ok && out.list).toEqual([
        team("team_a", { requestedByUserId: "u_ana", dateRequested: later }),
      ]);
      expect(
        applyReviewersPatch([], { reRequest: [teamA] }, patchOpts(verdicts)),
      ).toEqual({ ok: false, error: "not-reviewed", reviewer: teamA });
    });

    it("drops asking again before the reviewer answered", () => {
      const reasked = [user("u_guy", { dateRequested: later })];
      const out = applyReviewersPatch(
        reasked,
        { reRequest: [guy] },
        patchOpts([verdict("u_guy", at("2026-10-19T10:00:00Z"))]),
      );
      expect(out.ok && out.change.reRequested).toEqual([]);
      expect(out.ok && out.list).toEqual(reasked);
    });

    it("leaves the ask open until a newer verdict, and shows the previous one", () => {
      const reasked = [user("u_guy", { dateRequested: later })];
      const before = [verdict("u_guy", at("2026-10-19T10:00:00Z"))];
      expect(askFulfilled(reasked[0], before, membersOf)).toBe(false);
      expect(
        reviewerEntries({ asks: reasked, verdicts: before, membersOf }),
      ).toEqual([
        {
          kind: "ask",
          state: "awaiting",
          ask: reasked[0],
          previousState: "approved",
        },
      ]);
      const after = [verdict("u_guy", at("2026-10-21T09:00:00Z"))];
      expect(askFulfilled(reasked[0], after, membersOf)).toBe(true);
    });

    it("keeps a re-requested team's earlier verdict as its previous state", () => {
      const reasked = [team("team_a", { dateRequested: later })];
      const verdicts = [
        verdict("u_sam", at("2026-10-19T10:00:00Z"), {
          decision: "changes-requested",
        }),
      ];
      const entries = reviewerEntries({ asks: reasked, verdicts, membersOf });
      expect(entries.map((e) => [e.kind, e.state])).toEqual([
        ["user", "changes"],
        ["ask", "awaiting"],
      ]);
      const teamEntry = entries[1];
      expect(teamEntry.kind === "ask" && teamEntry.previousState).toBe(
        "changes",
      );
    });

    describe("answered without a verdict", () => {
      const answeredAt = at("2026-10-21T09:00:00Z");
      const before = [verdict("u_guy", at("2026-10-19T10:00:00Z"))];

      it("closes a re-ask and lists their own verdict, until asked again", () => {
        const answered = user("u_guy", {
          dateRequested: later,
          dateAnswered: answeredAt,
        });
        expect(askFulfilled(answered, before, membersOf)).toBe(true);
        expect(
          reviewerEntries({ asks: [answered], verdicts: before, membersOf }),
        ).toEqual([
          {
            kind: "user",
            userId: "u_guy",
            state: "approved",
            previousState: null,
            viaTeamId: null,
            ask: answered,
          },
        ]);
        const out = applyReviewersPatch(
          [answered],
          { reRequest: [guy] },
          { ...patchOpts(before), now: at("2026-10-22T09:00:00Z") },
        );
        expect(out.ok && out.change.reRequested).toEqual([guy]);
        expect(out.ok && askFulfilled(out.list[0], before, membersOf)).toBe(
          false,
        );
      });

      it("keeps a first ask awaiting a verdict", () => {
        const answered = user("u_guy", { dateAnswered: answeredAt });
        expect(askAnswered(answered)).toBe(true);
        expect(askFulfilled(answered, [], membersOf)).toBe(false);
        expect(
          reviewerEntries({ asks: [answered], verdicts: [], membersOf }).map(
            (e) => [e.kind, e.state],
          ),
        ).toEqual([["ask", "awaiting"]]);
      });

      it("answers the member's own and their teams' open asks, once", () => {
        const asks = [user("u_sam"), team("team_a"), user("u_guy")];
        const first = answerAsks(asks, {
          userId: "u_sam",
          verdicts: [],
          membersOf,
          now: answeredAt,
        });
        expect(first.answered).toEqual([sam, teamA]);
        expect(first.list.map((a) => a.dateAnswered ?? null)).toEqual([
          answeredAt,
          answeredAt,
          null,
        ]);
        expect(
          answerAsks(first.list, {
            userId: "u_sam",
            verdicts: [],
            membersOf,
            now: later,
          }).answered,
        ).toEqual([]);
      });

      it("answers only the ask it's given", () => {
        const asks = [user("u_sam"), team("team_a")];
        const answer = (only: ReviewerRef) =>
          answerAsks(asks, {
            userId: "u_sam",
            verdicts: [],
            membersOf,
            now: answeredAt,
            only,
          }).answered;
        expect(answer(sam)).toEqual([sam]);
        expect(answer(teamA)).toEqual([teamA]);
        expect(answer(guy)).toEqual([]);
      });

      it("leaves a team's ask to its other members when asked by name only", () => {
        const asks = [user("u_sam"), team("team_a")];
        const out = answerAsks(asks, {
          userId: "u_sam",
          verdicts: [],
          membersOf,
          now: answeredAt,
          byNameOnly: true,
        });
        expect(out.answered).toEqual([sam]);
        expect(out.list[1].dateAnswered ?? null).toBeNull();
      });
    });
  });
});
