import { ANY_REVIEW_FOOTPRINT } from "shared/util";
import type { Revision } from "shared/enterprise";
import type { FeatureInterface } from "shared/types/feature";
import type { FeatureRevisionInterface } from "shared/types/feature-revision";
import type { ReqContext } from "back-end/types/request";
import {
  featureReviewRights,
  genericReviewRights,
  verdictRights,
} from "back-end/src/reviews/rights";

const FOOTPRINT = { scope: "environments", environments: ["production"] };

jest.mock("back-end/src/services/features", () => ({
  getFeatureReviewFootprint: jest.fn(async () => FOOTPRINT),
  getFeatureReviewApproverProjects: jest.fn(async () => ["prj_target"]),
}));
jest.mock("back-end/src/models/FeatureRevisionModel", () => ({
  getRevision: jest.fn(async () => null),
}));

describe("verdictRights", () => {
  const open = {
    inReview: true,
    ownDraft: false,
    holdsReview: true,
    blockedFromApproving: false,
  };

  it("offers both verdicts to a reviewer", () => {
    expect(verdictRights(open)).toEqual({
      canApprove: true,
      canRequestChanges: true,
    });
  });

  it("keeps request-changes for a contributor barred from approving", () => {
    expect(verdictRights({ ...open, blockedFromApproving: true })).toEqual({
      canApprove: false,
      canRequestChanges: true,
    });
  });

  it("offers neither to the author, outside review, or without review rights", () => {
    const none = { canApprove: false, canRequestChanges: false };
    expect(verdictRights({ ...open, ownDraft: true })).toEqual(none);
    expect(verdictRights({ ...open, inReview: false })).toEqual(none);
    expect(verdictRights({ ...open, holdsReview: false })).toEqual(none);
  });
});

type Atoms = {
  draft?: boolean;
  comment?: boolean;
  review?: boolean;
  revert?: boolean;
  delete?: boolean;
};

function contextWith({
  atoms = {},
  userId = "u_me",
  requireReviews = [],
  reviewFeature,
}: {
  atoms?: Atoms;
  userId?: string;
  requireReviews?: unknown[];
  reviewFeature?: (footprint: unknown, projects: string[]) => boolean;
}) {
  const canReviewFeatureDrafts = jest.fn(
    (_feature: unknown, footprint: unknown, projects: string[] = []) =>
      reviewFeature ? reviewFeature(footprint, projects) : !!atoms.review,
  );
  const context = {
    userId,
    actorId: userId,
    org: { id: "org", settings: { requireReviews } },
    teams: [],
    authorRightsAllow: () => true,
    hasPremiumFeature: () => true,
    permissions: {
      canReviewFeatureDrafts,
      canEditFeatureDrafts: () => !!atoms.draft,
      canRevertFeature: () => !!atoms.revert,
      canDeleteFeature: () => !!atoms.delete,
      canAddComment: () => !!atoms.comment,
      canRevisionAction: (_model: string, action: keyof Atoms) =>
        !!atoms[action],
      throwPermissionError: () => {
        throw new Error("permission denied");
      },
    },
  } as unknown as ReqContext;
  return { context, canReviewFeatureDrafts };
}

const feature = {
  id: "flag",
  organization: "org",
  project: "prj_main",
  targetingProjects: ["prj_target"],
  archived: false,
  defaultValue: "false",
  valueType: "boolean",
  rules: [],
  environmentSettings: { production: { enabled: true, rules: [] } },
} as unknown as FeatureInterface;

function featureDraft(
  overrides: Partial<FeatureRevisionInterface> = {},
): FeatureRevisionInterface {
  return {
    organization: "org",
    featureId: "flag",
    version: 3,
    baseVersion: 2,
    status: "pending-review",
    createdBy: { type: "dashboard", id: "u_author", name: "A", email: "a@x" },
    contributors: ["u_author"],
    ...overrides,
  } as unknown as FeatureRevisionInterface;
}

describe("featureReviewRights", () => {
  it("lets a Targeting Project's reviewer rule, asked with the endpoint's footprint and projects", async () => {
    // Review rights in the targeting project only, as in strict mode.
    const { context, canReviewFeatureDrafts } = contextWith({
      reviewFeature: (footprint, projects) =>
        footprint === ANY_REVIEW_FOOTPRINT || projects.includes("prj_target"),
    });
    const rights = await featureReviewRights(context, feature, featureDraft());
    expect(rights.canApprove).toBe(true);
    expect(rights.canRequestChanges).toBe(true);
    expect(canReviewFeatureDrafts).toHaveBeenLastCalledWith(
      feature,
      FOOTPRINT,
      ["prj_target"],
    );
  });

  it("lets a comment-only member comment, never rule", async () => {
    const { context } = contextWith({ atoms: { comment: true } });
    const rights = await featureReviewRights(context, feature, featureDraft());
    expect(rights).toMatchObject({
      canComment: true,
      canApprove: false,
      canRequestChanges: false,
      // As on the Feature Flag page: the description is a draft edit.
      canEditDescription: false,
    });
  });

  it("bars a contributor from approving under blockSelfApproval only", async () => {
    const { context } = contextWith({
      atoms: { review: true },
      requireReviews: [
        {
          requireReviewOn: true,
          blockSelfApproval: true,
          environments: [],
          projects: [],
        },
      ],
    });
    const rights = await featureReviewRights(
      context,
      feature,
      featureDraft({ contributors: ["u_author", "u_me"] }),
    );
    expect(rights.canApprove).toBe(false);
    expect(rights.canRequestChanges).toBe(true);
  });

  it("gives the author no verdict", async () => {
    const { context } = contextWith({
      atoms: { review: true },
      userId: "u_author",
    });
    const rights = await featureReviewRights(context, feature, featureDraft());
    expect(rights.canApprove).toBe(false);
    expect(rights.canRequestChanges).toBe(false);
  });

  it("asks nothing about review outside the review cycle", async () => {
    const { context, canReviewFeatureDrafts } = contextWith({
      atoms: { review: true, draft: true },
    });
    const rights = await featureReviewRights(
      context,
      feature,
      featureDraft({ status: "draft" }),
    );
    expect(rights.canRequestChanges).toBe(false);
    expect(rights.canRequestReview).toBe(true);
    expect(canReviewFeatureDrafts).not.toHaveBeenCalled();
  });

  it("splits draft-only rights the way the feature endpoints do", async () => {
    // The author without draft authority keeps discard, recall and reopen.
    const { context } = contextWith({ userId: "u_author" });
    const rights = await featureReviewRights(context, feature, featureDraft());
    expect(rights).toMatchObject({
      canRecall: true,
      canDiscard: true,
      canReopen: true,
      canEditTitle: false,
      canRequestReview: false,
    });
  });
});

describe("genericReviewRights", () => {
  const revision = (overrides: Partial<Revision> = {}) =>
    ({
      id: "rev_1",
      authorId: "u_author",
      contributors: ["u_author"],
      status: "pending-review",
      reviews: [],
      activityLog: [],
      target: {
        type: "constant",
        id: "cst_1",
        snapshot: { id: "cst_1", project: "", value: "1", archived: false },
        proposedChanges: [{ op: "replace", path: "/value", value: "2" }],
      },
      ...overrides,
    }) as unknown as Revision;

  it("lets a reviewer rule and bars a blocked contributor from approving", async () => {
    const { context } = contextWith({
      atoms: { review: true },
      requireReviews: [
        {
          requireReviewOn: true,
          blockSelfApproval: true,
          environments: [],
          projects: [],
        },
      ],
    });
    expect(await genericReviewRights(context, revision())).toMatchObject({
      canApprove: true,
      canRequestChanges: true,
    });
    const asContributor = await genericReviewRights(
      context,
      revision({ contributors: ["u_author", "u_me"] }),
    );
    expect(asContributor.canApprove).toBe(false);
    expect(asContributor.canRequestChanges).toBe(true);
  });

  it("lets a comment-only member comment, never rule", async () => {
    const { context } = contextWith({ atoms: { comment: true } });
    expect(await genericReviewRights(context, revision())).toMatchObject({
      canComment: true,
      canApprove: false,
      canRequestChanges: false,
    });
  });

  it("keeps title and description edits to draft authority", async () => {
    const { context } = contextWith({ userId: "u_author" });
    expect(await genericReviewRights(context, revision())).toMatchObject({
      canApprove: false,
      canRecall: true,
      canReopen: true,
      canDiscard: true,
      canEditTitle: false,
      canEditDescription: false,
    });
  });
});
