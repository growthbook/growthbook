import mongoose from "mongoose";
import { getRolePermissions, Permissions } from "shared/permissions";
import type { Revision } from "shared/enterprise";
import type { FeatureInterface } from "shared/types/feature";
import type { FeatureRevisionInterface } from "shared/types/feature-revision";
import type { OrganizationInterface } from "shared/types/organization";
import type { Context } from "back-end/src/models/BaseModel";
import { getEnvironmentIdsFromOrg } from "back-end/src/util/organization.util";
import { getRevision } from "back-end/src/models/FeatureRevisionModel";
import {
  featureReviewRights,
  genericReviewRights,
  verdictRefusals,
  verdictRights,
  type VerdictFacts,
  type VerdictRefusal,
} from "back-end/src/reviews/rights";

// Every revision read goes through this; none should happen.
const findOne = jest
  .spyOn(mongoose.Model, "findOne")
  .mockImplementation(
    () =>
      ({ select: async () => null }) as unknown as ReturnType<
        typeof mongoose.Model.findOne
      >,
  );

describe("verdictRefusals", () => {
  const open: VerdictFacts = {
    inReview: true,
    ownDraft: false,
    holdsReview: true,
    blockedFromApproving: false,
  };
  const cases: {
    name: string;
    change: Partial<VerdictFacts>;
    approve: VerdictRefusal[];
    requestChanges: VerdictRefusal[];
  }[] = [
    {
      name: "nothing to a reviewer",
      change: {},
      approve: [],
      requestChanges: [],
    },
    {
      name: "a caller with no review rights",
      change: { holdsReview: false },
      approve: ["no-review-authority"],
      requestChanges: ["no-review-authority"],
    },
    {
      name: "the author",
      change: { ownDraft: true },
      approve: ["own-draft"],
      requestChanges: ["own-draft"],
    },
    {
      name: "only the approval of a barred contributor",
      change: { blockedFromApproving: true },
      approve: ["blocked-contributor"],
      requestChanges: [],
    },
    {
      name: "a revision that is not in review",
      change: { inReview: false },
      approve: ["not-in-review"],
      requestChanges: ["not-in-review"],
    },
  ];

  it.each(cases)("refuses $name", ({ change, approve, requestChanges }) => {
    const facts = { ...open, ...change };
    expect(verdictRefusals("approve", facts)).toEqual(approve);
    expect(verdictRefusals("request-changes", facts)).toEqual(requestChanges);
    expect(verdictRights(facts)).toEqual({
      canApprove: !approve.length,
      canRequestChanges: !requestChanges.length,
    });
  });
});

const ENV = "production";

const member = (id: string, role: string, project?: string) => ({
  id,
  role: project ? "noaccess" : role,
  limitAccessByEnvironment: false,
  environments: [],
  projectRoles: project
    ? [{ project, role, limitAccessByEnvironment: false, environments: [] }]
    : [],
});

const reviewRule = (
  projects: string[],
  extra: Record<string, unknown> = {},
) => ({
  requireReviewOn: true,
  resetReviewOnChange: false,
  environments: [],
  projects,
  ...extra,
});

function orgWith(requireReviews: unknown[]): OrganizationInterface {
  return {
    id: "org_rights",
    name: "Rights",
    ownerEmail: "owner@test.com",
    url: "",
    dateCreated: new Date(),
    customRoles: [
      {
        id: "flag_reviewer",
        description: "",
        policies: ["ReadData", "FlagsReview"],
      },
      {
        id: "flag_commenter",
        description: "",
        policies: ["ReadData", "Comments"],
      },
    ],
    members: [
      member("u_author", "flag_reviewer"),
      member("u_reviewer", "flag_reviewer"),
      member("u_commenter", "flag_commenter"),
      member("u_target", "flag_reviewer", "prj_target"),
      member("u_other", "flag_reviewer", "prj_other"),
    ],
    settings: {
      environments: [{ id: ENV, description: "" }],
      requireReviews,
    },
  } as unknown as OrganizationInterface;
}

// What a signed-in member's request context answers, without the models a
// full context opens.
function contextAs(org: OrganizationInterface, userId: string): Context {
  const member = org.members.find((m) => m.id === userId);
  if (!member) throw new Error(`no member ${userId}`);
  return {
    org,
    userId,
    actorId: userId,
    keyActingAsItself: null,
    teams: [],
    environments: getEnvironmentIdsFromOrg(org),
    permissions: new Permissions(getRolePermissions(member, org, [])),
    hasPremiumFeature: () => true,
    authorRightsAllow: () => true,
  } as unknown as Context;
}

// Strict mode is the default: the Targeting Project's own rule governs.
const targetingOrg = orgWith([
  reviewRule(["prj_target"]),
  reviewRule(["prj_other"]),
]);

const feature = {
  id: "flag",
  organization: "org_rights",
  project: "prj_main",
  targetingProjects: ["prj_target"],
  version: 2,
  archived: false,
  defaultValue: "false",
  valueType: "boolean",
  owner: "",
  rules: [],
  environmentSettings: { [ENV]: { enabled: true, rules: [] } },
} as unknown as FeatureInterface;

const live = {
  organization: "org_rights",
  featureId: "flag",
  version: 2,
  baseVersion: 1,
  status: "published",
  defaultValue: "false",
  rules: [],
  environmentsEnabled: { [ENV]: true },
  createdBy: { type: "dashboard", id: "u_admin", name: "A", email: "a@x" },
} as unknown as FeatureRevisionInterface;

function featureDraft(
  overrides: Partial<FeatureRevisionInterface> = {},
): FeatureRevisionInterface {
  return {
    ...live,
    version: 3,
    baseVersion: 2,
    status: "pending-review",
    createdBy: { type: "dashboard", id: "u_author", name: "A", email: "a@x" },
    contributors: ["u_author"],
    rules: [
      {
        id: "fr_1",
        type: "force",
        value: "true",
        description: "",
        enabled: true,
        condition: "",
        environments: [ENV],
      },
    ],
    ...overrides,
  } as unknown as FeatureRevisionInterface;
}

const rightsFor = (
  org: OrganizationInterface,
  userId: string,
  draft = featureDraft(),
) =>
  featureReviewRights(contextAs(org, userId), feature, draft, {
    live,
    base: live,
  });

beforeEach(() => findOne.mockClear());

describe("featureReviewRights", () => {
  it("lets a strict-mode Targeting Project's reviewer rule, as the endpoint asks", async () => {
    const rights = await rightsFor(targetingOrg, "u_target");
    expect(rights.canApprove).toBe(true);
    expect(rights.canRequestChanges).toBe(true);
  });

  it("refuses a reviewer of a Project the flag does not target", async () => {
    // Passes the endpoint's coarse gate, which counts every strict Project
    // with its own rule, and fails the check against the change.
    const rights = await rightsFor(targetingOrg, "u_other");
    expect(rights.canApprove).toBe(false);
    expect(rights.canRequestChanges).toBe(false);
  });

  it("reads no revision: the adapter's live and base are enough", async () => {
    await rightsFor(targetingOrg, "u_target");
    expect(findOne).not.toHaveBeenCalled();
    // The spy does see a revision read.
    await getRevision({
      context: contextAs(targetingOrg, "u_target"),
      organization: "org_rights",
      featureId: "flag",
      feature,
      version: 2,
    });
    expect(findOne).toHaveBeenCalledTimes(1);
  });

  it("bars a contributor from approving under blockSelfApproval only", async () => {
    const contributed = featureDraft({
      contributors: ["u_author", "u_reviewer"],
    });
    const blocking = orgWith([
      reviewRule(["prj_main"], { blockSelfApproval: true }),
    ]);
    expect(await rightsFor(blocking, "u_reviewer", contributed)).toMatchObject({
      canApprove: false,
      canRequestChanges: true,
    });
    const open = orgWith([reviewRule(["prj_main"])]);
    expect(await rightsFor(open, "u_reviewer", contributed)).toMatchObject({
      canApprove: true,
      canRequestChanges: true,
    });
  });

  it("gives the author no verdict, even with review rights", async () => {
    const rights = await rightsFor(targetingOrg, "u_author");
    expect(rights.canApprove).toBe(false);
    expect(rights.canRequestChanges).toBe(false);
  });

  // Every review page asks, whatever the revision's state.
  it.each(["draft", "published", "discarded"] as const)(
    "answers for a %s revision with no verdict",
    async (status) => {
      expect(
        await rightsFor(targetingOrg, "u_target", featureDraft({ status })),
      ).toMatchObject({ canApprove: false, canRequestChanges: false });
    },
  );

  it("answers for the first revision, which is its own base", async () => {
    const first = featureDraft({
      version: 1,
      baseVersion: 0,
      status: "published",
    });
    expect(
      await featureReviewRights(
        contextAs(targetingOrg, "u_target"),
        feature,
        first,
        { live, base: first },
      ),
    ).toMatchObject({ canApprove: false, canRequestChanges: false });
  });

  it("lets a comment-only member comment, never rule", async () => {
    expect(await rightsFor(targetingOrg, "u_commenter")).toMatchObject({
      canComment: true,
      canApprove: false,
      canRequestChanges: false,
      // As on the Feature Flag page: the description is a draft edit.
      canEditDescription: false,
    });
  });

  it("keeps discard, recall and reopen for an author with no draft authority", async () => {
    expect(await rightsFor(targetingOrg, "u_author")).toMatchObject({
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
  const blocking = orgWith([reviewRule([], { blockSelfApproval: true })]);

  it("lets a reviewer rule and bars a blocked contributor from approving", async () => {
    expect(
      await genericReviewRights(contextAs(blocking, "u_reviewer"), revision()),
    ).toMatchObject({ canApprove: true, canRequestChanges: true });
    expect(
      await genericReviewRights(
        contextAs(blocking, "u_reviewer"),
        revision({ contributors: ["u_author", "u_reviewer"] }),
      ),
    ).toMatchObject({ canApprove: false, canRequestChanges: true });
  });

  it("keeps recall, reopen and discard for the author, and no verdict", async () => {
    expect(
      await genericReviewRights(contextAs(blocking, "u_author"), revision()),
    ).toMatchObject({
      canApprove: false,
      canRequestChanges: false,
      canRecall: true,
      canReopen: true,
      canDiscard: true,
      canEditTitle: false,
      canEditDescription: false,
    });
  });

  it("lets a comment-only member comment, never rule", async () => {
    expect(
      await genericReviewRights(contextAs(blocking, "u_commenter"), revision()),
    ).toMatchObject({
      canComment: true,
      canApprove: false,
      canRequestChanges: false,
    });
  });
});
