import { Revision, reviewCycleOf } from "shared/enterprise";
import {
  eventUserIdentity,
  type NotificationEntity,
  type RequestedReviewer,
} from "shared/validators";
import type { FeatureInterface } from "shared/types/feature";
import type { FeatureRevisionInterface } from "shared/types/feature-revision";
import type { Context } from "back-end/src/models/BaseModel";
import { getFeature } from "back-end/src/models/FeatureModel";
import {
  getRevision,
  setFeatureRevisionRequestedReviewers,
} from "back-end/src/models/FeatureRevisionModel";
import { getAdapter } from "back-end/src/revisions";
import { isRevisionAuthor } from "back-end/src/revisions/revisionAuthority";
import { getLiveRevisionForFeature } from "back-end/src/services/features";
import {
  featurePolicyRules,
  featureReviewerScope,
  genericReviewerScope,
  type ReviewerScope,
} from "back-end/src/reviews/requestedReviewers";
import { BadRequestError, NotFoundError } from "back-end/src/util/errors";

export const reviewEngines = ["feature", "generic"] as const;
export type ReviewEngine = (typeof reviewEngines)[number];

export type ReviewRef =
  | { engine: "feature"; featureId: string; version: number }
  | { engine: "generic"; id: string };

export function parseReviewRef(engine: string, ref: string): ReviewRef {
  if (engine === "feature") {
    const i = ref.lastIndexOf(":");
    const featureId = i > 0 ? ref.slice(0, i) : "";
    const version = i > 0 ? Number(ref.slice(i + 1)) : NaN;
    if (!featureId || !Number.isInteger(version) || version < 1) {
      throw new BadRequestError(
        "Expected a Feature Flag review reference like <featureId>:<version>",
      );
    }
    return { engine, featureId, version };
  }
  if (engine === "generic") {
    if (!ref.startsWith("rev_")) {
      throw new BadRequestError("Expected a revision id like rev_…");
    }
    return { engine, id: ref };
  }
  throw new BadRequestError(`Unknown review engine: ${engine}`);
}

export function reviewRefKey(ref: ReviewRef): string {
  return ref.engine === "feature" ? `${ref.featureId}:${ref.version}` : ref.id;
}

export type ReviewTarget = {
  ref: ReviewRef;
  // The entity and revision under review, as notifications name it.
  target: NotificationEntity;
  status: string;
  reviewCycle: number;
  authorId: string | null;
  contributors: string[];
  requestedReviewers: RequestedReviewer[];
  reviewerScope: ReviewerScope;
  // Author, contributor, or draft authority over the object. Never review authority.
  canManageAsks: boolean;
  setRequestedReviewers(
    compute: (current: RequestedReviewer[]) => RequestedReviewer[] | null,
  ): Promise<void>;
} & (
  | {
      engine: "feature";
      feature: FeatureInterface;
      revision: FeatureRevisionInterface;
    }
  | { engine: "generic"; revision: Revision }
);

export async function loadReviewTarget(
  context: Context,
  ref: ReviewRef,
): Promise<ReviewTarget> {
  const actorId = context.actorId;
  if (ref.engine === "feature") {
    const feature = await getFeature(context, ref.featureId);
    if (!feature) throw new NotFoundError("Could not find Feature Flag");
    const revision = await getRevision({
      context,
      organization: context.org.id,
      featureId: feature.id,
      feature,
      version: ref.version,
    });
    if (!revision) throw new NotFoundError("Could not find revision");
    const authorId = eventUserIdentity(revision.createdBy);
    const contributors = revision.contributors ?? [];
    return {
      engine: "feature",
      ref,
      feature,
      revision,
      target: { type: "feature", id: feature.id, version: ref.version },
      status: revision.status,
      reviewCycle: reviewCycleOf(revision),
      authorId,
      contributors,
      requestedReviewers: revision.requestedReviewers ?? [],
      reviewerScope: featureReviewerScope(context, feature, revision),
      canManageAsks:
        (!!actorId &&
          (authorId === actorId || contributors.includes(actorId))) ||
        context.permissions.canEditFeatureDrafts(feature),
      setRequestedReviewers: async (compute) => {
        const next = compute(revision.requestedReviewers ?? []);
        if (next === null) return;
        await setFeatureRevisionRequestedReviewers(revision, next);
      },
    };
  }

  const revision = await context.models.revisions.getByIdReadable(ref.id);
  if (!revision) throw new NotFoundError("Could not find revision");
  const adapter = getAdapter(revision.target.type);
  const snapshot = revision.target.snapshot as Record<string, unknown>;
  const contributors = revision.contributors ?? [];
  const canManageAsks =
    isRevisionAuthor(revision.authorId, actorId) ||
    (!!actorId && contributors.includes(actorId)) ||
    (adapter.canManageDrafts
      ? adapter.canManageDrafts(context, snapshot)
      : adapter.canUpdate(context, snapshot));
  return {
    engine: "generic",
    ref,
    revision,
    target: {
      type: revision.target.type,
      id: revision.target.id,
      revisionId: revision.id,
    },
    status: revision.status,
    reviewCycle: reviewCycleOf(revision),
    authorId: revision.authorId ?? null,
    contributors,
    requestedReviewers: revision.requestedReviewers ?? [],
    reviewerScope: genericReviewerScope(revision),
    canManageAsks,
    setRequestedReviewers: async (compute) => {
      let skipped = false;
      const updated = await context.models.revisions.setRequestedReviewers(
        revision.id,
        (existing) => {
          const next = compute(existing.requestedReviewers ?? []);
          skipped = next === null;
          return next;
        },
        // Asks carry no authority. The caller checked canManageAsks, or, to
        // answer asks, that the one asked may comment.
        {
          authorizedByFlow:
            "review asks gated by canManageAsks, or answered by the one asked",
        },
      );
      if (!updated && !skipped) {
        throw new NotFoundError("Could not find revision");
      }
    },
  };
}

export function requiredApproverTeamIds(
  rules: { requiredApproverTeams?: string[] }[],
): string[] {
  return [...new Set(rules.flatMap((r) => r.requiredApproverTeams ?? []))];
}

export function genericPolicyRules(
  context: Context,
  revision: Revision,
): { requiredApproverTeams?: string[] }[] {
  return (
    getAdapter(revision.target.type).reviewRequirementForRevision?.(
      context,
      revision,
    )?.rules ?? []
  );
}

// Judged with the same rule evaluation the publish gate uses. Never stored on
// an ask.
export async function policyRequiredTeamIds(
  context: Context,
  target: ReviewTarget,
): Promise<Set<string>> {
  const rules =
    target.engine === "feature"
      ? featurePolicyRules(
          context,
          target.feature,
          target.revision,
          await getLiveRevisionForFeature(context, target.feature),
        )
      : genericPolicyRules(context, target.revision);
  return new Set(requiredApproverTeamIds(rules));
}
