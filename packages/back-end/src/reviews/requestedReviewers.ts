import {
  ANY_REVIEW_FOOTPRINT,
  featureReviewCandidateProjects,
  getRevisionReviewRequirement,
  liveRevisionFromFeature,
} from "shared/util";
import { getRolePermissions, Permissions } from "shared/permissions";
import {
  entityProjects,
  expandPolicyReviewers,
  reviewerKey,
  mergeRequestedReviewers,
  type Revision,
  type RevisionTargetType,
  type ReviewerVerdict,
  verdictsFromFeatureReviews,
  verdictsFromRevisionReviews,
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
import { notificationCenterOnFor } from "back-end/src/middleware/requireNotificationCenter";
import type { ReviewTarget } from "back-end/src/reviews/targets";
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

// Whose review rights let someone rule on a draft, before its change is
// measured. A Feature Flag takes its own Project or a governing Targeting
// Project with its own rule, as the review endpoint asks; any other
// object takes every Project it is in.
export type ReviewerScope =
  | {
      model: "feature";
      feature: Pick<FeatureInterface, "project">;
      projects: string[];
    }
  | { model: RevisionTargetType; projects: string[] };

export function featureReviewerScope(
  context: Context,
  feature: FeatureInterface,
  revision: FeatureRevisionInterface,
): ReviewerScope {
  return {
    model: "feature",
    feature,
    projects: featureReviewCandidateProjects(
      feature,
      context.org.settings,
      revision,
    ),
  };
}

export function genericReviewerScope(
  revision: Pick<Revision, "target">,
): ReviewerScope {
  return {
    model: revision.target.type,
    projects: entityProjects(revision.target.snapshot),
  };
}

// Assignment is never authority: this only decides whether to warn.
export function reviewerChecks(
  context: Context,
  scope: ReviewerScope,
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
      return scope.model === "feature"
        ? permissions.canReviewFeatureDrafts(
            scope.feature,
            ANY_REVIEW_FOOTPRINT,
            scope.projects,
          )
        : permissions.canReviewRevision(
            scope.model,
            scope.projects,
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

export function requesterUserId(context: Context): string | null {
  return eventUserPersonId(context.auditUser);
}

// While the notification center is off a review request adds no asks, as
// before asks existed: the stored list comes back unchanged.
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
  if (!notificationCenterOnFor(context)) return previous ?? [];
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

export function targetVerdicts(target: ReviewTarget): ReviewerVerdict[] {
  return target.engine === "feature"
    ? verdictsFromFeatureReviews(target.revision.reviews)
    : verdictsFromRevisionReviews(target.revision.reviews);
}
