import type { RequestedReviewer } from "shared/validators";
import type { ReqContext } from "back-end/types/request";
import type { ReviewTarget } from "back-end/src/reviews/targets";
import { saveReviewers } from "back-end/src/reviews/reviewersPatch";
import { loadReviewTarget } from "back-end/src/reviews/targets";
import { dispatchFeatureRevisionEvent } from "back-end/src/services/featureRevisionEvents";
import { getRevisionWebhookAdapter } from "back-end/src/events/revisionWebhookAdapters";

jest.mock("back-end/src/reviews/targets", () => ({
  loadReviewTarget: jest.fn(),
  policyRequiredTeamIds: jest.fn(async () => new Set(["team_policy"])),
}));
jest.mock("back-end/src/services/featureRevisionEvents", () => ({
  dispatchFeatureRevisionEvent: jest.fn(),
}));
jest.mock("back-end/src/events/revisionWebhookAdapters", () => ({
  getRevisionWebhookAdapter: jest.fn(),
}));

const dispatchFeature = dispatchFeatureRevisionEvent as jest.Mock;
const genericDispatch = jest.fn();
(getRevisionWebhookAdapter as jest.Mock).mockReturnValue({
  dispatch: genericDispatch,
});

const context = {
  org: {
    members: [
      { id: "u_priya", teams: [] },
      { id: "u_guy", teams: [] },
      { id: "u_bryce", teams: ["team_a"] },
      { id: "u_new", teams: [] },
    ],
  },
  teams: [
    { id: "team_a", name: "A" },
    { id: "team_policy", name: "Policy" },
  ],
  auditUser: { type: "dashboard", id: "u_priya", name: "Priya", email: "p@x" },
} as unknown as ReqContext;

const asked = new Date("2026-10-19T09:00:00Z");
const ask = (
  ref: { type: "user"; userId: string } | { type: "team"; teamId: string },
): RequestedReviewer => ({
  ...ref,
  requestedByUserId: "u_priya",
  dateRequested: asked,
  dateRemoved: null,
});

function featureTarget(
  requestedReviewers: RequestedReviewer[],
  status = "pending-review",
) {
  let stored = requestedReviewers;
  const writes: RequestedReviewer[][] = [];
  const target = {
    engine: "feature",
    ref: { engine: "feature", featureId: "f", version: 2 },
    status,
    feature: { id: "f" },
    revision: {
      version: 2,
      reviews: [
        {
          userId: "u_guy",
          status: "approved",
          timestamp: new Date("2026-10-19T10:00:00Z"),
        },
      ],
    },
    requestedReviewers,
    reviewerScope: { model: "feature", feature: { project: "" }, projects: [] },
    setRequestedReviewers: async (
      compute: (c: RequestedReviewer[]) => RequestedReviewer[] | null,
    ) => {
      const next = compute(stored);
      if (next === null) return;
      stored = next;
      writes.push(next);
    },
  } as unknown as ReviewTarget;
  (loadReviewTarget as jest.Mock).mockImplementation(async () => ({
    ...target,
    requestedReviewers: stored,
  }));
  return { target, writes };
}

beforeEach(() => {
  dispatchFeature.mockClear();
  genericDispatch.mockClear();
});

describe("saveReviewers", () => {
  it("adds, removes and re-requests in one write and one event", async () => {
    const { target, writes } = featureTarget([
      ask({ type: "user", userId: "u_guy" }),
      ask({ type: "team", teamId: "team_a" }),
    ]);
    await saveReviewers(context, target, {
      allowNonApprovers: true,
      add: [
        { type: "user", userId: "u_new" },
        { type: "team", teamId: "team_a" },
      ],
      remove: [{ type: "team", teamId: "team_a_gone" }],
      reRequest: [{ type: "user", userId: "u_guy" }],
    });
    expect(writes).toHaveLength(1);
    expect(dispatchFeature).toHaveBeenCalledTimes(1);
    expect(dispatchFeature.mock.calls[0][3]).toBe("revision.reviewersChanged");
    expect(dispatchFeature.mock.calls[0][4]).toEqual({
      added: [{ type: "user", userId: "u_new" }],
      removed: [],
      reRequested: [{ type: "user", userId: "u_guy" }],
    });
  });

  it("lists all three changes in the one event", async () => {
    const { target } = featureTarget([
      ask({ type: "user", userId: "u_guy" }),
      ask({ type: "team", teamId: "team_a" }),
    ]);
    await saveReviewers(context, target, {
      allowNonApprovers: true,
      add: [{ type: "user", userId: "u_new" }],
      remove: [{ type: "team", teamId: "team_a" }],
      reRequest: [{ type: "user", userId: "u_guy" }],
    });
    expect(dispatchFeature).toHaveBeenCalledTimes(1);
    expect(dispatchFeature.mock.calls[0][4]).toEqual({
      added: [{ type: "user", userId: "u_new" }],
      removed: [{ type: "team", teamId: "team_a" }],
      reRequested: [{ type: "user", userId: "u_guy" }],
    });
  });

  it("writes nothing and emits nothing when nothing changes", async () => {
    const { target, writes } = featureTarget([
      ask({ type: "user", userId: "u_guy" }),
    ]);
    await saveReviewers(context, target, {
      allowNonApprovers: true,
      add: [{ type: "user", userId: "u_guy" }],
    });
    expect(writes).toHaveLength(0);
    expect(dispatchFeature).not.toHaveBeenCalled();
  });

  it("refuses re-requesting someone who has not reviewed", async () => {
    const { target, writes } = featureTarget([
      ask({ type: "user", userId: "u_bryce" }),
    ]);
    await expect(
      saveReviewers(context, target, {
        reRequest: [{ type: "user", userId: "u_bryce" }],
      }),
    ).rejects.toThrow(
      "Only a reviewer who has already reviewed can be asked again: user:u_bryce",
    );
    expect(writes).toHaveLength(0);
    expect(dispatchFeature).not.toHaveBeenCalled();
  });

  it("refuses removing a team the policy requires", async () => {
    const { target } = featureTarget([
      ask({ type: "team", teamId: "team_policy" }),
    ]);
    await expect(
      saveReviewers(context, target, {
        remove: [{ type: "team", teamId: "team_policy" }],
      }),
    ).rejects.toThrow("required by the review policy");
  });

  it("refuses re-requesting before review is requested", async () => {
    const { target } = featureTarget([], "draft");
    await expect(
      saveReviewers(context, target, {
        reRequest: [{ type: "user", userId: "u_guy" }],
      }),
    ).rejects.toThrow("Request a review before asking reviewers again");
  });

  it("saves asks on a draft without emitting", async () => {
    const { target, writes } = featureTarget([], "draft");
    await saveReviewers(context, target, {
      allowNonApprovers: true,
      add: [{ type: "user", userId: "u_new" }],
    });
    expect(writes).toHaveLength(1);
    expect(dispatchFeature).not.toHaveBeenCalled();
  });

  it("emits through the generic adapter for generic revisions", async () => {
    let stored: RequestedReviewer[] = [ask({ type: "user", userId: "u_guy" })];
    const target = {
      engine: "generic",
      ref: { engine: "generic", id: "rev_1" },
      status: "pending-review",
      revision: { id: "rev_1", target: { type: "saved-group" }, reviews: [] },
      requestedReviewers: stored,
      reviewerScope: { model: "saved-group", projects: [] },
      setRequestedReviewers: async (
        compute: (c: RequestedReviewer[]) => RequestedReviewer[] | null,
      ) => {
        stored = compute(stored) ?? stored;
      },
    } as unknown as ReviewTarget;
    (loadReviewTarget as jest.Mock).mockImplementation(async () => ({
      ...target,
      requestedReviewers: stored,
    }));
    await saveReviewers(context, target, {
      remove: [{ type: "user", userId: "u_guy" }],
    });
    expect(genericDispatch).toHaveBeenCalledTimes(1);
    expect(genericDispatch.mock.calls[0][2]).toEqual({
      type: "reviewersChanged",
      added: [],
      removed: [{ type: "user", userId: "u_guy" }],
      reRequested: [],
    });
  });
});
