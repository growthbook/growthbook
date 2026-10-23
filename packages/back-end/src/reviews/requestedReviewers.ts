import {
  ANY_REVIEW_FOOTPRINT,
  getRevisionReviewRequirement,
  liveRevisionFromFeature,
} from "shared/util";
import { getRolePermissions, Permissions } from "shared/permissions";
import type { RevisionModel as RevisionPermissionModel } from "shared/permissions";
import {
  expandPolicyReviewers,
  reviewerKey,
  mergeRequestedReviewers,
} from "shared/enterprise";
import {
  eventUserPersonId,
  type RequestedReviewer,
  type ReviewerInput,
  type ReviewerRef,
} from "shared/validators";
import type { FeatureInterface } from "shared/types/feature";
import type { FeatureRevisionInterface } from "shared/types/feature-revision";
import type { Context } from "back-end/src/models/BaseModel";
import { BadRequestError } from "back-end/src/util/errors";
import { getEnvironments } from "back-end/src/util/organization.util";

// The picker shows this as a warning and re-sends with allowNonApprovers.
export class NonApproverReviewerError extends BadRequestError {
  public readonly userIds: string[];
  constructor(userIds: string[]) {
    super(
      `${userIds.join(", ")} cannot approve this draft. Send allowNonApprovers to ask anyway.`,
    );
    this.name = "NonApproverReviewerError";
    this.userIds = userIds;
  }
}

export type ReviewerCheck = (reviewer: ReviewerRef) => boolean;

// Unknown reviewers are always refused; non-approvers only unless allowed.
export function validateReviewers(
  reviewers: ReviewerInput[],
  {
    exists,
    canReview,
    allowNonApprovers,
  }: {
    exists: ReviewerCheck;
    canReview: ReviewerCheck;
    allowNonApprovers: boolean;
  },
): void {
  const missing = reviewers.filter((r) => !exists(r));
  if (missing.length) {
    throw new BadRequestError(
      `Unknown reviewer: ${missing.map(reviewerKey).join(", ")}`,
    );
  }
  if (allowNonApprovers) return;
  const refused = reviewers.flatMap((r) =>
    r.type === "user" && !canReview(r) ? [r.userId] : [],
  );
  if (refused.length) throw new NonApproverReviewerError(refused);
}

// Team existence for teams; review rights in the entity's projects for users.
// Assignment is never authority: this only decides whether to warn.
export function reviewerChecks(
  context: Context,
  model: RevisionPermissionModel,
  projects: string[],
): { exists: ReviewerCheck; canReview: ReviewerCheck } {
  const teams = context.teams ?? [];
  const members = context.org.members ?? [];
  return {
    exists: (r) =>
      r.type === "team"
        ? teams.some((t) => t.id === r.teamId)
        : members.some((m) => m.id === r.userId),
    canReview: (r) => {
      if (r.type === "team") return true;
      const member = members.find((m) => m.id === r.userId);
      if (!member) return false;
      const permissions = new Permissions(
        getRolePermissions(member, context.org, teams),
      );
      return permissions.canReviewRevision(
        model,
        projects,
        ANY_REVIEW_FOOTPRINT,
      );
    },
  };
}

export function featurePolicyRules(
  context: Context,
  feature: FeatureInterface,
  revision: FeatureRevisionInterface,
  live: FeatureRevisionInterface,
): { requiredApproverTeams?: string[] }[] {
  const requirement = getRevisionReviewRequirement({
    feature,
    baseRevision: { ...live, ...liveRevisionFromFeature(live, feature) },
    revision,
    orgEnvironments: getEnvironments(context.org),
    settings: context.org.settings,
    requireApprovalsLicensed: context.hasPremiumFeature("require-approvals"),
  });
  return requirement.rules;
}

// The user behind this request, or null for an API key without one or the system.
export function requesterUserId(context: Context): string | null {
  return eventUserPersonId(context.auditUser);
}

export function buildRequestedReviewers({
  context,
  previous,
  policyRules,
  manual,
  now = new Date(),
}: {
  context: Context;
  previous: RequestedReviewer[] | undefined;
  policyRules: { requiredApproverTeams?: string[] }[];
  manual: ReviewerInput[];
  now?: Date;
}): RequestedReviewer[] {
  const requestedByUserId = requesterUserId(context);
  return mergeRequestedReviewers({
    previous,
    policy: expandPolicyReviewers(policyRules, {
      requestedByUserId,
      now,
      existingTeamIds: (context.teams ?? []).map((t) => t.id),
    }),
    manual,
    requestedByUserId,
    now,
  });
}
