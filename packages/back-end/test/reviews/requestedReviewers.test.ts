import type { RequestedReviewer } from "shared/validators";
import type { FeatureInterface } from "shared/types/feature";
import type { FeatureRevisionInterface } from "shared/types/feature-revision";
import type { Context } from "back-end/src/models/BaseModel";
import { notificationCenterOnFor } from "back-end/src/middleware/requireNotificationCenter";
import { getLiveRevisionForFeature } from "back-end/src/services/features";
import {
  buildRequestedReviewers,
  featureReviewerScope,
  reviewerChecks,
} from "back-end/src/reviews/requestedReviewers";
import { prepareFeatureReviewRequest } from "back-end/src/reviews/featureReviewRequest";

jest.mock("back-end/src/middleware/requireNotificationCenter", () => ({
  notificationCenterOnFor: jest.fn(() => true),
}));
jest.mock("back-end/src/services/features", () => ({
  getLiveRevisionForFeature: jest.fn(),
}));

const flagOn = notificationCenterOnFor as jest.Mock;
const readLive = getLiveRevisionForFeature as jest.Mock;

beforeEach(() => {
  flagOn.mockReset();
  flagOn.mockReturnValue(true);
  readLive.mockReset();
});

// Review rights in one Project each. Strict mode is the default, and both
// other Projects carry their own review rule.
const reviewerIn = (id: string, project: string) => ({
  id,
  role: "noaccess",
  limitAccessByEnvironment: false,
  environments: [],
  projectRoles: [
    {
      project,
      role: "flag_reviewer",
      limitAccessByEnvironment: false,
      environments: [],
    },
  ],
});

const context = {
  teams: [],
  auditUser: { type: "dashboard", id: "u_priya", name: "P", email: "p@x" },
  org: {
    id: "org_1",
    customRoles: [
      {
        id: "flag_reviewer",
        description: "",
        policies: ["ReadData", "FlagsReview"],
      },
    ],
    members: [
      reviewerIn("u_main", "prj_main"),
      reviewerIn("u_target", "prj_target"),
      reviewerIn("u_other", "prj_other"),
    ],
    settings: {
      requireReviews: ["prj_target", "prj_other"].map((project) => ({
        requireReviewOn: true,
        resetReviewOnChange: false,
        environments: [],
        projects: [project],
      })),
    },
  },
} as unknown as Context;

const feature = {
  id: "flag",
  project: "prj_main",
  targetingProjects: ["prj_target"],
} as unknown as FeatureInterface;
const draft = {
  featureId: "flag",
  version: 3,
  status: "draft",
} as unknown as FeatureRevisionInterface;

describe("reviewerChecks for a Feature Flag", () => {
  const { canReview } = reviewerChecks(
    context,
    featureReviewerScope(context, feature, draft),
  );
  const canApprove = (userId: string) => canReview({ type: "user", userId });

  it("knows a strict-mode Targeting Project's reviewer can approve", () => {
    expect(canApprove("u_target")).toBe(true);
  });

  it("still takes a reviewer of the flag's own Project alone", () => {
    expect(canApprove("u_main")).toBe(true);
  });

  it("does not count a Project the flag does not target", () => {
    expect(canApprove("u_other")).toBe(false);
  });
});

describe("asks while the notification center is off", () => {
  const ask: RequestedReviewer = {
    type: "user",
    userId: "u_target",
    requestedByUserId: "u_bryce",
    dateRequested: new Date("2026-10-01T00:00:00Z"),
    dateRemoved: null,
  };
  const policyRules = [{ requiredApproverTeams: ["team_policy"] }];
  const manual = [{ type: "user" as const, userId: "u_main" }];

  it("leaves the stored asks as they are: no policy team, no named reviewer", () => {
    flagOn.mockReturnValue(false);
    expect(
      buildRequestedReviewers({
        context,
        previous: [ask],
        policyRules,
        manual,
      }),
    ).toEqual([ask]);
    expect(
      buildRequestedReviewers({
        context,
        previous: undefined,
        policyRules,
        manual,
      }),
    ).toEqual([]);
  });

  it("asks the policy team and the named reviewer while it is on", () => {
    const out = buildRequestedReviewers({
      context: {
        ...context,
        teams: [{ id: "team_policy", name: "Policy" }],
      } as unknown as Context,
      previous: [],
      policyRules,
      manual,
    });
    expect(
      out.map((r) => (r.type === "team" ? r.teamId : r.userId)).sort(),
    ).toEqual(["team_policy", "u_main"]);
  });

  it("makes a Feature Flag request write no asks and check no names", async () => {
    flagOn.mockReturnValue(false);
    await expect(
      prepareFeatureReviewRequest({
        context,
        feature,
        revision: draft,
        reviewers: [{ type: "user", userId: "u_ghost" }],
        allowNonApprovers: false,
      }),
    ).resolves.toBeUndefined();
    expect(readLive).not.toHaveBeenCalled();
  });
});
